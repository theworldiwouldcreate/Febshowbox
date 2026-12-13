import { buildManifest } from './manifest.js';
import {
  normalizeFebboxToken,
  isPlausibleToken,
  encodeConfigToken,
  decodeConfigToken,
} from './crypto.js';
import { validateFebboxToken, resolveShowboxStreams } from './showbox.js';
import { formatStreamCard, sortStreamsByStarTier, DEFAULT_FORMATTER } from './formatters.js';
import { fetchSubtitlesForMedia } from './fetcher.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const EDGE_CACHE_TTL_SEC = 20 * 60;      // 20 minutes on Cloudflare Edge (0 Worker RAM)
const KV_CACHE_TTL_SEC = 6 * 60 * 60;    // 6 hours persistent episode stream cache in SHARE_MAP_KV

function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function getBaseUrl(request) {
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}`;
}

function extractAddonIdAndEpisode(restSegments) {
  const rawJoined = decodeURIComponent(restSegments.slice(2).join('/'));
  const withoutJson = rawJoined.replace(/\.json$/i, '');
  const idPart = withoutJson.split('/')[0];
  const parts = idPart.split(':');
  const isTmdb = idPart.startsWith('tmdb:');
  const mediaLookupId = isTmdb ? `${parts[0]}:${parts[1]}` : parts[0];
  const seasonStr = isTmdb ? parts[2] : parts[1];
  const episodeStr = isTmdb ? parts[3] : parts[2];

  return {
    rawId: idPart,
    mediaLookupId,
    season:
      seasonStr != null && seasonStr !== '' && !Number.isNaN(Number(seasonStr))
        ? Number(seasonStr)
        : null,
    episode:
      episodeStr != null && episodeStr !== '' && !Number.isNaN(Number(episodeStr))
        ? Number(episodeStr)
        : null,
  };
}

async function resolveAndCacheEpisode({ env, stremioType, rawId, token, playbackMode }) {
  const kvKey = `streams:${stremioType}:${rawId}:${playbackMode}`;

  if (env.SHARE_MAP_KV) {
    try {
      const existing = await env.SHARE_MAP_KV.get(kvKey, { type: 'json' });
      if (existing && Array.isArray(existing.streams) && existing.streams.length > 0) {
        return existing;
      }
    } catch (_) {}
  }

  const fresh = await resolveShowboxStreams({
    stremioId: rawId,
    stremioType,
    token,
    playbackMode,
    kv: env.SHARE_MAP_KV || null,
  });

  if (fresh && Array.isArray(fresh.streams) && fresh.streams.length > 0) {
    const payload = {
      streams: fresh.streams,
      cleanTitle: fresh.cleanTitle,
      debug: fresh.debug,
    };

    if (env.SHARE_MAP_KV) {
      await env.SHARE_MAP_KV.put(kvKey, JSON.stringify(payload), {
        expirationTtl: KV_CACHE_TTL_SEC,
      }).catch(() => {});
    }
    return payload;
  }

  return fresh;
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const baseUrl = getBaseUrl(request);
    const secret = env.CONFIG_SECRET || '';

    if (pathname === '/api/validate-token' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const cleanToken = normalizeFebboxToken(body.token);
      if (!isPlausibleToken(cleanToken)) {
        return jsonResp({ isValid: false, message: 'Token format looks invalid.' }, 400);
      }
      const result = await validateFebboxToken(cleanToken);
      return jsonResp(result);
    }

    if (pathname === '/api/create-config' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const cleanToken = normalizeFebboxToken(body.token);
      if (!isPlausibleToken(cleanToken)) {
        return jsonResp({ error: 'Valid FebBox ui cookie is required.' }, 400);
      }

      const configToken = await encodeConfigToken(
        {
          t: cleanToken,
          label: String(body.label || '').slice(0, 24),
          formatter: body.formatter || DEFAULT_FORMATTER,
          playbackMode: body.playbackMode || 'both',
          includeSubs: body.includeSubs !== false,
          preferredLangs: Array.isArray(body.preferredLangs)
            ? body.preferredLangs
            : ['eng', 'tel', 'hin'],
        },
        secret
      );

      return jsonResp({ configToken });
    }

    const parts = pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const configToken = parts[0];
      const rest = parts.slice(1);
      const cfg = await decodeConfigToken(configToken, secret);

      if (cfg && rest[0] === 'manifest.json') {
        return jsonResp(
          buildManifest({
            isConfigured: true,
            baseUrl,
            addonName: cfg.label || '',
          })
        );
      }

      if (cfg && rest[0] === 'stream' && rest.length >= 3) {
        const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
        const cacheKey = new Request(url.toString(), { method: 'GET' });

        if (edgeCache) {
          const cached = await edgeCache.match(cacheKey);
          if (cached) {
            return cached;
          }
        }

        const stremioType = rest[1];
        const { rawId, mediaLookupId, season, episode } = extractAddonIdAndEpisode(rest);
        const playbackMode = cfg.playbackMode || 'both';

        const resolvedData = await resolveAndCacheEpisode({
          env,
          stremioType,
          rawId,
          token: cfg.t,
          playbackMode,
        });

        // Background next-episode pre-warm in KV
        if (
          stremioType === 'series' &&
          season != null &&
          episode != null &&
          ctx &&
          typeof ctx.waitUntil === 'function'
        ) {
          const nextRawId = `${mediaLookupId}:${season}:${episode + 1}`;
          ctx.waitUntil(
            resolveAndCacheEpisode({
              env,
              stremioType,
              rawId: nextRawId,
              token: cfg.t,
              playbackMode,
            }).catch(() => {})
          );
        }

        // Background subtitle pre-fetch so stream response isn't delayed
        if (cfg.includeSubs && ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(
            fetchSubtitlesForMedia({
              stremioType,
              imdbId: mediaLookupId,
              season,
              episode,
              preferredLangs: cfg.preferredLangs || [],
            }).catch(() => [])
          );
        }

        const sorted = sortStreamsByStarTier(resolvedData.streams || []);
        const formatted = sorted.map((s) => {
          const card = formatStreamCard(s, {
            formatter: cfg.formatter || DEFAULT_FORMATTER,
            cleanTitle: resolvedData.cleanTitle,
            addonLabel: cfg.label || '',
            subtitles: [],
          });
          return {
            name: card.name,
            title: card.title,
            url: s.url,
            behaviorHints: {
              bingeGroup: `febshow-${cfg.formatter || DEFAULT_FORMATTER}`,
              ...(s.headers ? { notWebReady: true, proxyHeaders: { request: s.headers } } : {}),
            },
          };
        });

        if (formatted.length === 0) {
          return jsonResp({
            streams: [
              {
                name: '⚠️ FebShow Debug',
                title: `No streams returned\n${resolvedData.debug || rawId}`,
                url: 'https://febbox.com',
              },
            ],
          });
        }

        const response = jsonResp(
          { streams: formatted },
          200,
          { 'Cache-Control': `public, max-age=${EDGE_CACHE_TTL_SEC}` }
        );

        if (edgeCache && ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(edgeCache.put(cacheKey, response.clone()));
        }

        return response;
      }

      if (cfg && rest[0] === 'subtitles' && rest.length >= 3) {
        const stremioType = rest[1];
        const { mediaLookupId, season, episode } = extractAddonIdAndEpisode(rest);

        const subs = await fetchSubtitlesForMedia({
          stremioType,
          imdbId: mediaLookupId,
          season,
          episode,
          preferredLangs: cfg.preferredLangs || [],
        });

        return jsonResp({
          subtitles: subs.map((s, idx) => ({
            id: s.id || `febshow-sub-${idx + 1}`,
            url: s.url,
            lang: s.lang,
          })),
        });
      }
    }

    if (pathname === '/manifest.json') {
      return jsonResp(buildManifest({ isConfigured: false, baseUrl }));
    }

    if (env.ASSETS) {
      const assetResp = await env.ASSETS.fetch(request);
      if (assetResp && assetResp.status !== 404) {
        return assetResp;
      }
      if (pathname === '/' || pathname === '/configure') {
        return env.ASSETS.fetch(new Request(`${baseUrl}/index.html`, request));
      }
    }

    return new Response('Not Found', { status: 404, headers: CORS_HEADERS });
  },
};
