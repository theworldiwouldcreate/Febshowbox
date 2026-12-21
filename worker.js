import { validateFebboxToken, resolveShowboxStreams } from './showbox.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function decodeConfig(encoded) {
  if (!encoded) return {};
  try {
    const norm = String(encoded).replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '';
    const bin = atob(norm + pad);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return {};
  }
}

function mapToStremioStreams(resolved, formatter = 'compact') {
  const title = resolved.cleanTitle || 'Stream';
  return (resolved.streams || []).map((s) => {
    const q = s.isOrg ? 'ORG' : s.quality || '720p';
    const sizePart = s.size ? ` • ${s.size}` : '';
    const name =
      formatter === 'minimal'
        ? q
        : formatter === 'badge'
          ? `[${q}] FebBox`
          : `ShowBoxFeb\n${q}`;

    const behaviorHints = {
      notWebReady: false,
      ...(s.filename ? { filename: s.filename } : {}),
      ...(Number(s.sizeBytes) > 0 ? { videoSize: Number(s.sizeBytes) } : {}),
    };

    const entry = {
      name,
      title: `${title}\n${s.isOrg ? 'ORG' : 'HLS'}${sizePart}`,
      url: s.url,
      behaviorHints,
    };

    if (s.headers && typeof s.headers === 'object') {
      entry.behaviorHints.proxyHeaders = { request: s.headers };
    }

    return entry;
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

    if (url.pathname === '/health') {
      return jsonResp({ ok: true, kvBound: Boolean(env.SHARE_MAP_KV) });
    }

    const manifestIdx = parts.indexOf('manifest.json');
    if (manifestIdx !== -1) {
      return jsonResp({
        id: 'org.theworldiwouldcreate.febshowbox',
        version: '1.0.0',
        name: 'FebShow',
        description: 'ShowBox & FebBox resolver',
        resources: ['stream'],
        types: ['movie', 'series'],
        idPrefixes: ['tt', 'tmdb:'],
        catalogs: [],
      });
    }

    const streamIdx = parts.indexOf('stream');
    if (streamIdx !== -1 && parts.length >= streamIdx + 3) {
      const configSegment = streamIdx > 0 ? parts[streamIdx - 1] : '';
      const cfg = decodeConfig(configSegment);
      const stremioType = parts[streamIdx + 1];
      const rawId = decodeURIComponent(
        parts.slice(streamIdx + 2).join('/').replace(/\.json$/i, '')
      );
      const token =
        cfg.uiToken || cfg.token || cfg.cookie || url.searchParams.get('cookie') || '';
      const playbackMode = cfg.playbackMode || 'both';
      const formatter = cfg.formatter || 'compact';
      const wantDebugCard = url.searchParams.get('debug') === '1' || Boolean(cfg.debugCard);

      if (rawId === 'check-cookie') {
        const check = await validateFebboxToken(token);
        return jsonResp({ streams: [], check });
      }

      const resolved = await resolveShowboxStreams({
        stremioId: rawId,
        stremioType,
        token,
        playbackMode,
        kv: env.SHARE_MAP_KV || null,
        searchProxyUrl: cfg.searchProxyUrl || env.SEARCH_PROXY_URL || '',
      });

      const streams = mapToStremioStreams(resolved, formatter);

      if (streams.length === 0 && wantDebugCard) {
        streams.push({
          name: 'FebShow Debug',
          title: `No streams returned\n${resolved.debug || 'unknown'}`,
          url: 'https://example.invalid/debug.mp4',
        });
      }

      if (ctx?.waitUntil && resolved.debug) {
        ctx.waitUntil(Promise.resolve());
      }

      return jsonResp({ streams });
    }

    return jsonResp({ error: 'Not found' }, 404);
  },
};
