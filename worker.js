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

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
  });
}

function getBaseUrl(request) {
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}`;
}

export default {
  async fetch(request, env) {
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
          preferredLangs: Array.isArray(body.preferredLangs) ? body.preferredLangs : ['eng', 'tel', 'hin'],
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
        const stremioType = rest[1];
        const rawId = decodeURIComponent(rest.slice(2).join('/').replace(/\.json$/i, ''));
        const idParts = rawId.split(':');
        const imdbId = rawId.startsWith('tt') ? idParts[0] : '';
        const seasonStr = rawId.startsWith('tmdb:') ? idParts[2] : idParts[1];
        const episodeStr = rawId.startsWith('tmdb:') ? idParts[3] : idParts[2];

        const [{ streams, cleanTitle, debug }, subtitles] = await Promise.all([
          resolveShowboxStreams({
            stremioId: rawId,
            stremioType,
            token: cfg.t,
            playbackMode: cfg.playbackMode || 'both',
          }),
          cfg.includeSubs && imdbId
            ? fetchSubtitlesForMedia({
                stremioType,
                imdbId,
                season: seasonStr ? Number(seasonStr) : null,
                episode: episodeStr ? Number(episodeStr) : null,
                preferredLangs: cfg.preferredLangs || [],
              })
            : Promise.resolve([]),
        ]);

        const sorted = sortStreamsByStarTier(streams);
        const formatted = sorted.map((s) => {
          const card = formatStreamCard(s, {
            formatter: cfg.formatter || DEFAULT_FORMATTER,
            cleanTitle,
            addonLabel: cfg.label || '',
            subtitles,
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
                title: `No streams returned\n${debug || rawId}`,
                url: 'https://febbox.com',
              },
            ],
          });
        }

        return jsonResp({ streams: formatted });
      }

      if (cfg && rest[0] === 'subtitles' && rest.length >= 3) {
        const stremioType = rest[1];
        const rawId = decodeURIComponent(rest.slice(2).join('/').replace(/\.json$/i, ''));
        const idParts = rawId.split(':');
        const imdbId = rawId.startsWith('tt') ? idParts[0] : '';
        const seasonStr = rawId.startsWith('tmdb:') ? idParts[2] : idParts[1];
        const episodeStr = rawId.startsWith('tmdb:') ? idParts[3] : idParts[2];

        const subs = imdbId
          ? await fetchSubtitlesForMedia({
              stremioType,
              imdbId,
              season: seasonStr ? Number(seasonStr) : null,
              episode: episodeStr ? Number(episodeStr) : null,
              preferredLangs: cfg.preferredLangs || [],
            })
          : [];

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
