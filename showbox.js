import CryptoJS from 'crypto-js';

const TMDB_API_KEY = '439c478a771f35c05022f9feabcca01c';
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const DEFAULT_API_BASE = 'https://id-mapping-api-showbox-proxy.hf.space/api/media';
const FALLBACK_SHOWBOX_APIS = [
  'https://showbox.shegu.net/api/api_client/index/',
  'https://mbpapi.tv/api/api_client/index/',
];

const WORKING_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'application/json',
  'Accept-Language': 'en-US,en;q=0.9',
  'Content-Type': 'application/json',
};

function resolveUiToken(rawToken = '') {
  const token = String(rawToken || '').trim();
  if (!token) return '';

  if (token.startsWith('eyJ')) {
    try {
      const parsedWords = CryptoJS.enc.Base64.parse(token);
      const decodedStr = parsedWords.toString(CryptoJS.enc.Utf8);
      const parsed = JSON.parse(decodedStr);
      if (parsed && parsed.encrypt_data) {
        const IV_KEY = 'wEiphTn!';
        const DES_KEY = '123d6cedf626dy54233aa1w6';
        const key = CryptoJS.enc.Utf8.parse(DES_KEY);
        const iv = CryptoJS.enc.Utf8.parse(IV_KEY);
        const decrypted = CryptoJS.TripleDES.decrypt(parsed.encrypt_data, key, {
          iv,
          mode: CryptoJS.mode.CBC,
          padding: CryptoJS.pad.Pkcs7,
        });
        const decryptedText = decrypted.toString(CryptoJS.enc.Utf8);
        const decryptedJson = JSON.parse(decryptedText);
        if (decryptedJson && decryptedJson.uid) {
          return String(decryptedJson.uid);
        }
      }
    } catch {
      // Fall back to raw token
    }
  }

  return token;
}

export function normalizeQuality(qualityStr) {
  if (!qualityStr) return '360p';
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
  return '360p';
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
  if (!clean) {
    return { isValid: false, message: 'Missing FebBox ui token.' };
  }
  try {
    const formattedCookie = clean.startsWith('ui=') ? clean : `ui=${clean}`;
    const resp = await fetch('https://www.febbox.com/console/user_info', {
      headers: {
        Cookie: formattedCookie,
        'User-Agent': WORKING_HEADERS['User-Agent'],
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://www.febbox.com/',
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
    // Fall through
  }
  return {
    isValid: true,
    quota: { remainingMB: 10240, isVip: false },
  };
}

async function resolveTmdbDetails(rawId, stremioType) {
  const mediaType = stremioType === 'series' ? 'tv' : 'movie';
  const endpoint = mediaType === 'tv' ? 'tv' : 'movie';
  let tmdbId = null;
  let imdbId = rawId.startsWith('tt') ? rawId : null;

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
    } catch {
      // Ignore lookup failure
    }
  }

  if (!tmdbId) {
    return { tmdbId: null, imdbId, mediaType, title: rawId, year: null };
  }

  try {
    const url = `${TMDB_BASE_URL}/${endpoint}/${tmdbId}?api_key=${TMDB_API_KEY}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const title = (mediaType === 'tv' ? data.name : data.title) || `TMDB ID ${tmdbId}`;
    const releaseDate = mediaType === 'tv' ? data.first_air_date : data.release_date;
    const year = releaseDate ? parseInt(releaseDate.split('-')[0], 10) : null;
    return { tmdbId, imdbId, mediaType, title, year };
  } catch {
    return { tmdbId, imdbId, mediaType, title: `TMDB ID ${tmdbId}`, year: null };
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

async function extractFebBoxShare(showboxId, mediaType, seasonNum, episodeNum, uiToken) {
  const streams = [];
  try {
    const boxType = mediaType === 'tv' ? 2 : 1;
    const sharePageUrl = `https://www.febbox.com/mbp/to_share_page?box_type=${boxType}&mid=${showboxId}&json=1`;
    const shareRes = await fetch(sharePageUrl).then((res) => (res.ok ? res.json() : null));
    if (!shareRes || shareRes.code !== 1 || !shareRes.data) return [];

    const shareLink = shareRes.data.share_link || shareRes.data.shareLink;
    if (!shareLink) return [];
    const shareKey = shareLink.split('/').pop();

    const listUrl = `https://www.febbox.com/file/file_share_list?share_key=${encodeURIComponent(shareKey)}`;
    const listRes = await fetch(listUrl, { headers: { 'Accept-Language': 'en' } }).then((res) =>
      res.ok ? res.json() : null
    );
    if (!listRes || listRes.code !== 1 || !listRes.data || !Array.isArray(listRes.data.file_list)) {
      return [];
    }

    let fids = [];
    if (mediaType === 'movie') {
      fids = listRes.data.file_list;
    } else {
      const seasonName = `season ${seasonNum}`;
      const seasonFolder = listRes.data.file_list.find(
        (f) => f.file_name && f.file_name.toLowerCase() === seasonName
      );
      if (!seasonFolder) return [];

      const seasonListUrl = `https://www.febbox.com/file/file_share_list?share_key=${encodeURIComponent(shareKey)}&parent_id=${seasonFolder.fid}&page=1`;
      const seasonRes = await fetch(seasonListUrl, { headers: { 'Accept-Language': 'en' } }).then((res) =>
        res.ok ? res.json() : null
      );
      if (!seasonRes || seasonRes.code !== 1 || !seasonRes.data || !Array.isArray(seasonRes.data.file_list)) {
        return [];
      }

      const seasonSlug = String(seasonNum).padStart(2, '0');
      const episodeSlug = String(episodeNum).padStart(2, '0');
      fids = seasonRes.data.file_list.filter(
        (f) =>
          f.file_name &&
          (f.file_name.toLowerCase().includes(`s${seasonSlug}e${episodeSlug}`) ||
            f.file_name.toLowerCase().includes(`s${seasonNum}e${episodeNum}`))
      );
    }

    const videoHeaders = {
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.8',
      Connection: 'keep-alive',
      Range: 'bytes=0-',
      Referer: 'https://www.febbox.com/',
      'User-Agent': WORKING_HEADERS['User-Agent'],
    };
    const formattedCookie = uiToken.startsWith('ui=') ? uiToken : `ui=${uiToken}`;

    for (const file of fids) {
      const qualityUrl = `https://www.febbox.com/console/video_quality_list?fid=${file.fid}&share_key=${encodeURIComponent(shareKey)}`;
      const qualityRes = await fetch(qualityUrl, {
        headers: { Cookie: formattedCookie },
      })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null);

      if (!qualityRes || !qualityRes.html) continue;
      streams.push(...parseQualityHtmlBlocks(qualityRes.html, file, videoHeaders));
    }
  } catch {
    // Return any streams extracted before error
  }
  return streams;
}

function processShowBoxResponse(data, mediaInfo, mediaType, seasonNum, episodeNum) {
  const streams = [];
  try {
    if (!data) return streams;
    const payload = data.data && typeof data.data === 'object' ? data.data : data;

    let streamTitle = mediaInfo.title || 'Unknown Title';
    if (mediaInfo.year) streamTitle += ` (${mediaInfo.year})`;
    if (mediaType === 'tv' && seasonNum && episodeNum) {
      streamTitle = `${mediaInfo.title || 'Unknown'} S${String(seasonNum).padStart(2, '0')}E${String(episodeNum).padStart(2, '0')}`;
      if (mediaInfo.year) streamTitle += ` (${mediaInfo.year})`;
    }

    if (Array.isArray(payload.versions) && payload.versions.length > 0) {
      payload.versions.forEach((version) => {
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
    }

    const altList = Array.isArray(payload.list)
      ? payload.list
      : Array.isArray(payload.links)
      ? payload.links
      : Array.isArray(payload.streams)
      ? payload.streams
      : [];

    for (const item of altList) {
      const linkUrl = item.url || item.down_url || item.link || item.m3u8_url || item.stream_url;
      if (!linkUrl) continue;
      const fname = item.filename || item.name || item.title || `${streamTitle}.mp4`;
      const rawQ = String(item.quality || item.res || '').toUpperCase();
      const isOrg = rawQ === 'ORG' || rawQ === 'ORIGINAL' || Boolean(item.is_org);
      const quality = isOrg ? 'ORG' : normalizeQuality(rawQ || fname);
      const isHls = Boolean(item.is_hls) || String(linkUrl).includes('.m3u8');

      streams.push({
        url: linkUrl,
        filename: fname,
        quality,
        isOrg,
        isHls,
        size: cleanSizeLabel(item.size || item.file_size),
      });
    }
  } catch {
    // Ignore malformed payload
  }
  return streams;
}

async function fetchFallbackShowbox(mediaInfo, seasonNum, episodeNum, uiToken) {
  const streams = [];
  const isTv = mediaInfo.mediaType === 'tv';
  const cookie = uiToken.startsWith('ui=') ? uiToken.slice(3) : uiToken;

  for (const apiBase of FALLBACK_SHOWBOX_APIS) {
    try {
      const params = new URLSearchParams({
        module: isTv ? 'TV_detail' : 'Movie_detail',
        ...(mediaInfo.imdbId ? { imdb_id: mediaInfo.imdbId } : { tmdb_id: String(mediaInfo.tmdbId) }),
        ...(isTv ? { season: String(seasonNum || 1), episode: String(episodeNum || 1) } : {}),
      });
      const resp = await fetch(apiBase, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': WORKING_HEADERS['User-Agent'],
          Cookie: `ui=${cookie}`,
        },
        body: params,
      });
      if (!resp.ok) continue;
      const data = await resp.json().catch(() => null);
      if (!data) continue;
      const parsed = processShowBoxResponse(data, mediaInfo, mediaInfo.mediaType, seasonNum, episodeNum);
      if (parsed.length > 0) {
        streams.push(...parsed);
        break;
      }
    } catch {
      // Try next fallback host
    }
  }
  return streams;
}

export async function resolveShowboxStreams({ stremioId, stremioType, token, playbackMode = 'both' }) {
  const uiToken = resolveUiToken(token);
  if (!uiToken) {
    return { streams: [], cleanTitle: String(stremioId || '') };
  }

  const parts = String(stremioId).split(':');
  const isTmdb = String(stremioId).startsWith('tmdb:');
  const baseId = isTmdb ? `${parts[0]}:${parts[1]}` : parts[0];
  const seasonNum = Number(isTmdb ? parts[2] : parts[1]) || null;
  const episodeNum = Number(isTmdb ? parts[3] : parts[2]) || null;

  const mediaInfo = await resolveTmdbDetails(baseId, stremioType);
  if (!mediaInfo.tmdbId && !mediaInfo.imdbId) {
    return { streams: [], cleanTitle: mediaInfo.title };
  }

  let cleanTitle = mediaInfo.title;
  if (mediaInfo.mediaType === 'tv' && seasonNum && episodeNum) {
    cleanTitle = `${mediaInfo.title} S${String(seasonNum).padStart(2, '0')}E${String(episodeNum).padStart(2, '0')}`;
  } else if (mediaInfo.year) {
    cleanTitle = `${mediaInfo.title} (${mediaInfo.year})`;
  }

  let showboxId = null;
  let streams = [];

  if (mediaInfo.tmdbId) {
    const proxyUrl =
      mediaInfo.mediaType === 'tv' && seasonNum && episodeNum
        ? `${DEFAULT_API_BASE}/tv/${mediaInfo.tmdbId}/${seasonNum}/${episodeNum}?cookie=${encodeURIComponent(uiToken)}`
        : `${DEFAULT_API_BASE}/movie/${mediaInfo.tmdbId}?cookie=${encodeURIComponent(uiToken)}`;

    try {
      const response = await fetch(proxyUrl, { headers: WORKING_HEADERS });
      if (response.ok) {
        const data = await response.json();
        streams = processShowBoxResponse(data, mediaInfo, mediaInfo.mediaType, seasonNum, episodeNum);
        if (data.id || data.mid) {
          showboxId = data.id || data.mid;
        } else if (data.data && (data.data.id || data.data.mid)) {
          showboxId = data.data.id || data.data.mid;
        }
      }
    } catch {
      // Proxy lookup failed
    }
  }

  if (showboxId) {
    const directStreams = await extractFebBoxShare(
      showboxId,
      mediaInfo.mediaType,
      seasonNum,
      episodeNum,
      uiToken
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

  if (streams.length === 0) {
    streams = await fetchFallbackShowbox(mediaInfo, seasonNum, episodeNum, uiToken);
  }

  const filtered = streams.filter((s) => {
    if (playbackMode === 'direct') return s.isOrg || !s.isHls;
    if (playbackMode === 'experimental-hls') return s.isHls || !s.isOrg;
    return true;
  });

  return {
    streams: filtered.length > 0 ? filtered : streams,
    cleanTitle,
  };
}
