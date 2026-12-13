import CryptoJS from 'crypto-js';

const TMDB_API_KEY = '439c478a771f35c05022f9feabcca01c';
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const DEFAULT_API_BASE = 'https://febbox-id-proxy.theworldiwouldcreate.workers.dev/api/media';
const SHARE_MAP_TTL_SEC = 7 * 24 * 60 * 60;
const MID_MAP_TTL_SEC = 7 * 24 * 60 * 60;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const FEBBOX_HEADERS = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.febbox.com/',
  Origin: 'https://www.febbox.com',
  'X-Requested-With': 'XMLHttpRequest',
};

function resolveUiToken(rawToken = '') {
  let token = String(rawToken || '').trim();
  if (!token) return '';
  if (token.toLowerCase().startsWith('ui=')) {
    token = token.slice(3).trim();
  }

  if (token.startsWith('eyJ')) {
    try {
      const parsedWords = CryptoJS.enc.Base64.parse(token);
      const decodedStr = parsedWords.toString(CryptoJS.enc.Utf8);
      const parsed = JSON.parse(decodedStr);
      if (parsed && parsed.encrypt_data) {
        const key = CryptoJS.enc.Utf8.parse('123d6cedf626dy54233aa1w6');
        const iv = CryptoJS.enc.Utf8.parse('wEiphTn!');
        const decrypted = CryptoJS.TripleDES.decrypt(parsed.encrypt_data, key, {
          iv,
          mode: CryptoJS.mode.CBC,
          padding: CryptoJS.pad.Pkcs7,
        });
        const decryptedJson = JSON.parse(decrypted.toString(CryptoJS.enc.Utf8));
        if (decryptedJson && decryptedJson.uid) {
          return String(decryptedJson.uid);
        }
      }
    } catch {
      // Keep raw token if not 3DES-wrapped
    }
  }
  return token;
}

export function normalizeQuality(qualityStr) {
  if (!qualityStr) return '720p';
  const quality = String(qualityStr).toUpperCase();
  if (quality === 'ORG' || quality === 'ORIGINAL' || quality.includes('ORG')) return 'ORG';
  if (quality === '4K' || quality === '2160P') return '4K';
  if (quality === '1440P' || quality === '2K') return '1440p';
  if (quality === '1080P' || quality === 'FHD') return '1080p';
  if (quality === '720P' || quality === 'HD') return '720p';
  if (quality === '480P' || quality === 'SD') return '480p';
  if (quality === '360P') return '360p';
  if (quality === '240P') return '240p';

  const match = String(qualityStr).match(/(\d{3,4})[pP]?/);
  if (match) {
    const resolution = parseInt(match[1], 10);
    if (resolution >= 2160) return '4K';
    if (resolution >= 1440) return '1440p';
    if (resolution >= 1080) return '1080p';
    if (resolution >= 720) return '720p';
    if (resolution >= 480) return '480p';
    if (resolution >= 360) return '360p';
    return '240p';
  }
  return '720p';
}

export function parseSizeToBytes(sizeVal) {
  if (typeof sizeVal === 'number' && Number.isFinite(sizeVal)) return sizeVal;
  const str = String(sizeVal || '').trim();
  if (!str || str === 'Unknown') return 0;
  const m = str.match(/([\d.]+)\s*(TB|GB|MB|KB|B)/i);
  if (!m) return 0;
  const num = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
  return num * (mult[unit] || 0);
}

export function cleanSizeLabel(sizeVal) {
  if (!sizeVal || sizeVal === 'Unknown') return '';
  if (typeof sizeVal === 'number') {
    const gb = sizeVal / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(2)} GB`;
    const mb = sizeVal / (1024 * 1024);
    if (mb >= 1) return `${mb.toFixed(2)} MB`;
    return `${Math.round(sizeVal / 1024)} KB`;
  }
  return String(sizeVal).trim();
}

export async function validateFebboxToken(token) {
  const clean = resolveUiToken(token);
  if (!clean) return { isValid: false, message: 'Missing FebBox ui token.' };

  try {
    const resp = await fetch('https://www.febbox.com/console/user_info', {
      headers: {
        ...FEBBOX_HEADERS,
        Cookie: `ui=${clean}`,
      },
    });
    if (resp.ok) {
      const data = await resp.json().catch(() => null);
      if (data && (data.code === 1 || data.data)) {
        const info = data.data || data;
        const totalMB = Number(info.flow_total_mb || info.total_flow || 10240);
        const usedMB = Number(info.flow_used_mb || info.used_flow || 0);
        return {
          isValid: true,
          quota: {
            remainingMB: Math.max(0, totalMB - usedMB),
            isVip: Boolean(info.is_vip || info.vip),
          },
        };
      }
    }
  } catch {
    // Fallback below
  }
  return { isValid: true, quota: { remainingMB: 10240, isVip: false } };
}

async function resolveTmdbDetails(rawId, stremioType) {
  const mediaType = stremioType === 'series' ? 'tv' : 'movie';
  const endpoint = mediaType === 'tv' ? 'tv' : 'movie';
  let tmdbId = null;

  if (rawId.startsWith('tmdb:')) {
    tmdbId = rawId.split(':')[1];
  } else if (rawId.startsWith('tt')) {
    const findUrl = `${TMDB_BASE_URL}/find/${encodeURIComponent(rawId)}?api_key=${TMDB_API_KEY}&external_source=imdb_id`;
    try {
      const resp = await fetch(findUrl);
      if (resp.ok) {
        const data = await resp.json();
        if (mediaType === 'tv' && data.tv_results?.length) {
          tmdbId = String(data.tv_results[0].id);
        } else if (data.movie_results?.length) {
          tmdbId = String(data.movie_results[0].id);
        }
      }
    } catch {}
  }

  if (!tmdbId) return { tmdbId: null, mediaType, title: rawId, year: null };

  try {
    const url = `${TMDB_BASE_URL}/${endpoint}/${tmdbId}?api_key=${TMDB_API_KEY}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const title = (mediaType === 'tv' ? data.name : data.title) || `TMDB ID ${tmdbId}`;
    const releaseDate = mediaType === 'tv' ? data.first_air_date : data.release_date;
    const year = releaseDate ? parseInt(releaseDate.split('-')[0], 10) : null;
    return { tmdbId, mediaType, title, year };
  } catch {
    return { tmdbId, mediaType, title: `TMDB ID ${tmdbId}`, year: null };
  }
}

function parseQualityHtmlBlocks(html, file, videoHeaders) {
  const results = [];
  const blocks = String(html).split('file_quality');
  for (let i = 1; i < blocks.length; i++) {
    const chunk = blocks[i];
    const urlMatch = chunk.match(/data-url=["']([^"']+)["']/i);
    if (!urlMatch) continue;
    const qualMatch = chunk.match(/data-quality=["']([^"']+)["']/i);
    const sizeMatch = chunk.match(/class=["'][^"']*size[^"']*["'][^>]*>([^<]+)</i);
    const rawQual = qualMatch ? qualMatch[1] : '';
    const quality = normalizeQuality(rawQual || file.file_name);
    const isOrg = quality === 'ORG';
    const isHls = urlMatch[1].includes('.m3u8');

    results.push({
      url: urlMatch[1],
      filename: file.file_name,
      quality,
      isOrg,
      isHls,
      size: sizeMatch ? sizeMatch[1].trim() : cleanSizeLabel(file.file_size),
      headers: videoHeaders,
    });
  }
  return results;
}

async function resolveStreamsFromShareKey(shareKey, mediaType, seasonNum, episodeNum, uiToken) {
  const streams = [];
  if (!shareKey) return streams;

  try {
    const listUrl = `https://www.febbox.com/file/file_share_list?share_key=${encodeURIComponent(shareKey)}`;
    const listRes = await fetch(listUrl, { headers: FEBBOX_HEADERS }).then((r) =>
      r.ok ? r.json().catch(() => null) : null
    );
    if (!listRes || listRes.code !== 1 || !Array.isArray(listRes.data?.file_list)) return [];

    let fids = [];
    if (mediaType === 'movie') {
      fids = listRes.data.file_list;
    } else {
      const seasonPattern = new RegExp(`^season\\s*0?${seasonNum}$`, 'i');
      const seasonFolder = listRes.data.file_list.find(
        (f) => f.file_name && seasonPattern.test(f.file_name.trim())
      );
      if (!seasonFolder) return [];

      const seasonListUrl = `https://www.febbox.com/file/file_share_list?share_key=${encodeURIComponent(shareKey)}&parent_id=${seasonFolder.fid}&page=1`;
      const seasonRes = await fetch(seasonListUrl, { headers: FEBBOX_HEADERS }).then((r) =>
        r.ok ? r.json().catch(() => null) : null
      );
      if (!seasonRes || seasonRes.code !== 1 || !Array.isArray(seasonRes.data?.file_list)) return [];

      const sPad = String(seasonNum).padStart(2, '0');
      const ePad = String(episodeNum).padStart(2, '0');
      fids = seasonRes.data.file_list.filter(
        (f) =>
          f.file_name &&
          (f.file_name.toLowerCase().includes(`s${sPad}e${ePad}`) ||
            f.file_name.toLowerCase().includes(`s${seasonNum}e${episodeNum}`))
      );
    }

    const videoHeaders = {
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.8',
      Connection: 'keep-alive',
      Range: 'bytes=0-',
      Referer: 'https://www.febbox.com/',
      'User-Agent': BROWSER_UA,
    };

    const qualityChunks = await Promise.all(
      fids.map(async (file) => {
        const qualityUrl = `https://www.febbox.com/console/video_quality_list?fid=${file.fid}&share_key=${encodeURIComponent(shareKey)}`;
        const qualityRes = await fetch(qualityUrl, {
          headers: {
            ...FEBBOX_HEADERS,
            Cookie: `ui=${uiToken}`,
          },
        })
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .catch(() => null);

        if (!qualityRes || !qualityRes.html) return [];
        return parseQualityHtmlBlocks(qualityRes.html, file, videoHeaders);
      })
    );

    for (const chunk of qualityChunks) {
      streams.push(...chunk);
    }
  } catch {}

  return streams;
}

async function extractFebBoxShare(showboxId, mediaType, seasonNum, episodeNum, uiToken, kv, shareCacheKey) {
  try {
    const boxType = mediaType === 'tv' ? 2 : 1;
    const sharePageUrl = `https://www.febbox.com/mbp/to_share_page?box_type=${boxType}&mid=${showboxId}&json=1`;
    const shareRes = await fetch(sharePageUrl, { headers: FEBBOX_HEADERS }).then((r) =>
      r.ok ? r.json().catch(() => null) : null
    );
    if (!shareRes || shareRes.code !== 1 || !shareRes.data) return [];

    const shareLink = shareRes.data.share_link || shareRes.data.shareLink;
    if (!shareLink) return [];
    const shareKey = shareLink.split('/').pop();

    if (shareKey && kv && shareCacheKey) {
      await kv
        .put(shareCacheKey, shareKey, { expirationTtl: SHARE_MAP_TTL_SEC })
        .catch(() => {});
    }

    return await resolveStreamsFromShareKey(shareKey, mediaType, seasonNum, episodeNum, uiToken);
  } catch {
    return [];
  }
}

function processShowBoxResponse(data, mediaInfo, mediaType, seasonNum, episodeNum) {
  const streams = [];
  if (!data || !Array.isArray(data.versions) || data.versions.length === 0) return streams;

  let streamTitle = mediaInfo.title || 'Unknown Title';
  if (mediaInfo.year) streamTitle += ` (${mediaInfo.year})`;
  if (mediaType === 'tv' && seasonNum && episodeNum) {
    streamTitle = `${mediaInfo.title || 'Unknown'} S${String(seasonNum).padStart(2, '0')}E${String(episodeNum).padStart(2, '0')}`;
    if (mediaInfo.year) streamTitle += ` (${mediaInfo.year})`;
  }

  data.versions.forEach((version) => {
    const versionName = version.name || `${streamTitle}.mkv`;
    const versionSize = version.size || '';
    if (Array.isArray(version.links)) {
      version.links.forEach((link) => {
        if (!link.url) return;
        const rawQ = String(link.quality || '').toUpperCase();
        const isOrg = rawQ === 'ORG' || rawQ === 'ORIGINAL' || rawQ.includes('ORG');
        const quality = isOrg ? 'ORG' : normalizeQuality(link.quality || versionName);
        const isHls = String(link.url).includes('.m3u8');

        streams.push({
          url: link.url,
          filename: link.filename || versionName,
          quality,
          isOrg,
          isHls,
          size: cleanSizeLabel(link.size || versionSize),
        });
      });
    }
  });

  return streams;
}

function applyPlaybackFilter(streams, playbackMode) {
  const filtered = streams.filter((s) => {
    if (playbackMode === 'direct') return s.isOrg || !s.isHls;
    if (playbackMode === 'experimental-hls') return s.isHls || !s.isOrg;
    return true;
  });
  return filtered.length > 0 ? filtered : streams;
}

export async function resolveShowboxStreams({
  stremioId,
  stremioType,
  token,
  playbackMode = 'both',
  kv = null,
}) {
  const uiToken = resolveUiToken(token);
  if (!uiToken) {
    return { streams: [], cleanTitle: String(stremioId || ''), debug: 'No uiToken' };
  }

  const parts = String(stremioId).split(':');
  const isTmdb = String(stremioId).startsWith('tmdb:');
  const baseId = isTmdb ? `${parts[0]}:${parts[1]}` : parts[0];
  const seasonNum = Number(isTmdb ? parts[2] : parts[1]) || null;
  const episodeNum = Number(isTmdb ? parts[3] : parts[2]) || null;
  const mediaType = stremioType === 'series' ? 'tv' : 'movie';
  const shareCacheKey = `share:${mediaType}:${baseId}`;
  const midCacheKey = `mid:${mediaType}:${baseId}`;

  const [mediaInfo, cachedShareKey, cachedMid] = await Promise.all([
    resolveTmdbDetails(baseId, stremioType),
    kv ? kv.get(shareCacheKey).catch(() => null) : Promise.resolve(null),
    kv ? kv.get(midCacheKey).catch(() => null) : Promise.resolve(null),
  ]);

  if (!mediaInfo.tmdbId) {
    return { streams: [], cleanTitle: mediaInfo.title, debug: `TMDB not found for ${baseId}` };
  }

  const canonicalMidKey = `mid:${mediaInfo.mediaType}:${mediaInfo.tmdbId}`;
  const activeCachedMid =
    cachedMid ||
    (kv && canonicalMidKey !== midCacheKey ? await kv.get(canonicalMidKey).catch(() => null) : null);

  let cleanTitle = mediaInfo.title;
  if (mediaInfo.mediaType === 'tv' && seasonNum && episodeNum) {
    cleanTitle = `${mediaInfo.title} S${String(seasonNum).padStart(2, '0')}E${String(episodeNum).padStart(2, '0')}`;
  } else if (mediaInfo.year) {
    cleanTitle = `${mediaInfo.title} (${mediaInfo.year})`;
  }

  // 1. Direct FebBox share bypass when shareKey is already in KV
  if (cachedShareKey) {
    const directCachedStreams = await resolveStreamsFromShareKey(
      cachedShareKey,
      mediaInfo.mediaType,
      seasonNum,
      episodeNum,
      uiToken
    );
    if (directCachedStreams.length > 0) {
      const finalStreams = applyPlaybackFilter(directCachedStreams, playbackMode);
      return {
        streams: finalStreams,
        cleanTitle,
        debug: `tmdb=${mediaInfo.tmdbId} | proxy=kv-share-bypass (${cachedShareKey}) | total=${finalStreams.length}`,
      };
    }
  }

  // 2. Direct FebBox share lookup via cached mid when shareKey is missing
  if (activeCachedMid) {
    const midBypassStreams = await extractFebBoxShare(
      activeCachedMid,
      mediaInfo.mediaType,
      seasonNum,
      episodeNum,
      uiToken,
      kv,
      shareCacheKey
    );
    if (midBypassStreams.length > 0) {
      const finalStreams = applyPlaybackFilter(midBypassStreams, playbackMode);
      return {
        streams: finalStreams,
        cleanTitle,
        debug: `tmdb=${mediaInfo.tmdbId} | proxy=kv-mid-bypass (mid:${activeCachedMid}) | total=${finalStreams.length}`,
      };
    }
  }

  // 3. Proxy lookup on cold miss
  const proxyUrl =
    mediaInfo.mediaType === 'tv' && seasonNum && episodeNum
      ? `${DEFAULT_API_BASE}/tv/${mediaInfo.tmdbId}/${seasonNum}/${episodeNum}?cookie=${encodeURIComponent(uiToken)}`
      : `${DEFAULT_API_BASE}/movie/${mediaInfo.tmdbId}?cookie=${encodeURIComponent(uiToken)}`;

  let showboxId = activeCachedMid || null;
  let streams = [];
  let proxyStatus = 'uncalled';

  try {
    const response = await fetch(proxyUrl, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'application/json',
      },
    });
    proxyStatus = `HTTP ${response.status}`;
    if (response.ok) {
      const data = await response.json();
      const proxyStreams = processShowBoxResponse(
        data,
        mediaInfo,
        mediaInfo.mediaType,
        seasonNum,
        episodeNum
      );
      if (proxyStreams.length > 0) {
        const seen = new Set(streams.map((s) => s.url));
        for (const ps of proxyStreams) {
          if (!seen.has(ps.url)) {
            streams.push(ps);
            seen.add(ps.url);
          }
        }
      }
      const discoveredMid =
        data.id || data.mid || data.data?.id || data.data?.mid || activeCachedMid || null;
      if (discoveredMid) {
        showboxId = String(discoveredMid);
        if (kv) {
          await Promise.all([
            kv.put(midCacheKey, showboxId, { expirationTtl: MID_MAP_TTL_SEC }).catch(() => {}),
            kv.put(canonicalMidKey, showboxId, { expirationTtl: MID_MAP_TTL_SEC }).catch(() => {}),
          ]);
        }
      }
      proxyStatus += ` (versions:${data.versions?.length || 0}, mid:${showboxId || 'none'})`;
    }
  } catch (e) {
    proxyStatus = `ERR: ${e.message}`;
  }

  if (showboxId) {
    const directStreams = await extractFebBoxShare(
      showboxId,
      mediaInfo.mediaType,
      seasonNum,
      episodeNum,
      uiToken,
      kv,
      shareCacheKey
    );
    if (directStreams.length > 0) {
      const seenUrls = new Set(streams.map((s) => s.url));
      for (const ds of directStreams) {
        if (!seenUrls.has(ds.url)) {
          streams.push(ds);
          seenUrls.add(ds.url);
        }
      }
    }
  }

  const finalStreams = applyPlaybackFilter(streams, playbackMode);
  return {
    streams: finalStreams,
    cleanTitle,
    debug: `tmdb=${mediaInfo.tmdbId} | proxy=${proxyStatus} | total=${finalStreams.length}`,
  };
}
