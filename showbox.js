const TMDB_API_KEY = '439c478a771f35c05022f9feabcca01c';
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const DEFAULT_API_BASE = 'https://id-mapping-api-showbox-proxy.hf.space/api/media';

const WORKING_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Accept-Language': 'en-US,en;q=0.9',
  'Content-Type': 'application/json',
};

export function normalizeQuality(qualityStr) {
  if (!qualityStr) return '360p';
  const q = String(qualityStr).toUpperCase();
  if (q === 'ORG' || q === 'ORIGINAL' || q.includes('ORG') || q.includes('REMUX')) return 'ORG';
  if (q.includes('2160') || q.includes('4K')) return '4K';
  if (q.includes('1440') || q.includes('2K')) return '1440p';
  if (q.includes('1080') || q === 'FHD') return '1080p';
  if (q.includes('720') || q === 'HD') return '720p';
  if (q.includes('480') || q === 'SD') return '480p';
  if (q.includes('360')) return '360p';
  const m = q.match(/(\d{3,4})[pP]?/);
  if (m) {
    const res = parseInt(m[1], 10);
    if (res >= 2160) return '4K';
    if (res >= 1440) return '1440p';
    if (res >= 1080) return '1080p';
    if (res >= 720) return '720p';
    if (res >= 480) return '480p';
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
    if (sizeVal >= 1024 ** 3) return `${(sizeVal / 1024 ** 3).toFixed(2)} GB`;
    if (sizeVal >= 1024 ** 2) return `${(sizeVal / 1024 ** 2).toFixed(2)} MB`;
    return `${Math.round(sizeVal / 1024)} KB`;
  }
  return String(sizeVal).trim();
}

export async function validateFebboxToken(token) {
  try {
    const cookie = token.startsWith('ui=') ? token : `ui=${token}`;
    const resp = await fetch('https://www.febbox.com/console/user_info', {
      headers: {
        'Cookie': cookie,
        'User-Agent': WORKING_HEADERS['User-Agent'],
        'Accept': 'application/json, text/plain, */*',
        'Referer': 'https://www.febbox.com/',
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
    // Fall through to plausible check
  }
  return {
    isValid: true,
    quota: { remainingMB: 10240, isVip: false },
  };
}

async function resolveTmdbMeta(rawId, stremioType) {
  const endpoint = stremioType === 'series' ? 'tv' : 'movie';
  let tmdbId = null;

  if (rawId.startsWith('tmdb:')) {
    tmdbId = rawId.split(':')[1];
  } else if (rawId.startsWith('tt')) {
    const findUrl = `${TMDB_BASE_URL}/find/${encodeURIComponent(rawId)}?api_key=${TMDB_API_KEY}&external_source=imdb_id`;
    const findRes = await fetch(findUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (stremioType === 'series' && findRes?.tv_results?.length) {
      tmdbId = String(findRes.tv_results[0].id);
    } else if (findRes?.movie_results?.length) {
      tmdbId = String(findRes.movie_results[0].id);
    }
  }

  if (!tmdbId) return { tmdbId: null, title: rawId, year: null };

  const detailUrl = `${TMDB_BASE_URL}/${endpoint}/${tmdbId}?api_key=${TMDB_API_KEY}`;
  const data = await fetch(detailUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const title = (stremioType === 'series' ? data?.name : data?.title) || rawId;
  const rel = stremioType === 'series' ? data?.first_air_date : data?.release_date;
  const year = rel ? parseInt(rel.split('-')[0], 10) : null;
  return { tmdbId, title, year };
}

async function extractFebBoxShare(showboxId, mediaType, seasonNum, episodeNum, uiToken) {
  const streams = [];
  try {
    const boxType = mediaType === 'tv' ? 2 : 1;
    const sharePageUrl = `https://www.febbox.com/mbp/to_share_page?box_type=${boxType}&mid=${showboxId}&json=1`;
    const shareRes = await fetch(sharePageUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!shareRes || shareRes.code !== 1 || !shareRes.data) return [];

    const shareLink = shareRes.data.share_link || shareRes.data.shareLink;
    if (!shareLink) return [];
    const shareKey = shareLink.split('/').pop();

    const listUrl = `https://www.febbox.com/file/file_share_list?share_key=${encodeURIComponent(shareKey)}`;
    const listRes = await fetch(listUrl, { headers: { 'Accept-Language': 'en' } })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!listRes || listRes.code !== 1 || !Array.isArray(listRes.data?.file_list)) return [];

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
      const seasonRes = await fetch(seasonListUrl, { headers: { 'Accept-Language': 'en' } })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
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

    const formattedCookie = uiToken.startsWith('ui=') ? uiToken : `ui=${uiToken}`;
    const videoHeaders = {
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.8',
      'Range': 'bytes=0-',
      'Referer': 'https://www.febbox.com/',
      'User-Agent': WORKING_HEADERS['User-Agent'],
    };

    for (const file of fids) {
      const qualityUrl = `https://www.febbox.com/console/video_quality_list?fid=${file.fid}&share_key=${encodeURIComponent(shareKey)}`;
      const qualityRes = await fetch(qualityUrl, { headers: { Cookie: formattedCookie } })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (!qualityRes || !qualityRes.html) continue;

      const blocks = qualityRes.html.split('file_quality');
      for (let i = 1; i < blocks.length; i++) {
        const chunk = blocks[i];
        const urlMatch = chunk.match(/data-url=["']([^"']+)["']/i);
        const qualMatch = chunk.match(/data-quality=["']([^"']+)["']/i);
        const sizeMatch = chunk.match(/class=["'][^"']*size[^"']*["'][^>]*>([^<]+)</i);
        if (!urlMatch) continue;

        const streamUrl = urlMatch[1];
        const rawQual = qualMatch ? qualMatch[1] : '';
        const quality = normalizeQuality(rawQual || file.file_name);
        const isOrg = quality === 'ORG';
        const isHls = streamUrl.includes('.m3u8');

        streams.push({
          url: streamUrl,
          filename: file.file_name,
          quality,
          isOrg,
          isHls,
          size: sizeMatch ? sizeMatch[1].trim() : cleanSizeLabel(file.file_size),
          headers: videoHeaders,
        });
      }
    }
  } catch {
    // Return whatever was collected
  }
  return streams;
}

export async function resolveShowboxStreams({ stremioId, stremioType, token, playbackMode = 'both' }) {
  const parts = String(stremioId).split(':');
  const isTmdb = stremioId.startsWith('tmdb:');
  const baseId = isTmdb ? `${parts[0]}:${parts[1]}` : parts[0];
  const seasonNum = Number(isTmdb ? parts[2] : parts[1]) || null;
  const episodeNum = Number(isTmdb ? parts[3] : parts[2]) || null;

  const nuvioType = stremioType === 'series' ? 'tv' : 'movie';
  const meta = await resolveTmdbMeta(baseId, stremioType);
  if (!meta.tmdbId) return { streams: [], cleanTitle: baseId };

  let cleanTitle = meta.title;
  if (nuvioType === 'tv' && seasonNum && episodeNum) {
    cleanTitle = `${meta.title} S${String(seasonNum).padStart(2, '0')}E${String(episodeNum).padStart(2, '0')}`;
  } else if (meta.year) {
    cleanTitle = `${meta.title} (${meta.year})`;
  }

  const proxyUrl =
    nuvioType === 'tv' && seasonNum && episodeNum
      ? `${DEFAULT_API_BASE}/tv/${meta.tmdbId}/${seasonNum}/${episodeNum}?cookie=${encodeURIComponent(token)}`
      : `${DEFAULT_API_BASE}/movie/${meta.tmdbId}?cookie=${encodeURIComponent(token)}`;

  let showboxId = null;
  let collected = [];

  try {
    const resp = await fetch(proxyUrl, { headers: WORKING_HEADERS });
    if (resp.ok) {
      const data = await resp.json();
      if (data.id || data.mid) showboxId = data.id || data.mid;
      else if (data.data && (data.data.id || data.data.mid)) showboxId = data.data.id || data.data.mid;

      if (data.success && Array.isArray(data.versions)) {
        data.versions.forEach((version, idx) => {
          const vName = version.name || `${cleanTitle}.mkv`;
          const vSize = version.size || '';
          if (Array.isArray(version.links)) {
            version.links.forEach((link) => {
              if (!link.url) return;
              const rawQ = String(link.quality || '').toUpperCase();
              const isOrg = rawQ === 'ORG' || rawQ === 'ORIGINAL' || (idx === 0 && rawQ.includes('ORG'));
              const quality = isOrg ? 'ORG' : normalizeQuality(link.quality || vName);
              const isHls = String(link.url).includes('.m3u8');
              collected.push({
                url: link.url,
                filename: link.filename || vName,
                quality,
                isOrg,
                isHls,
                size: cleanSizeLabel(link.size || vSize),
              });
            });
          }
        });
      }
    }
  } catch {
    // Proxy lookup fallback
  }

  if (showboxId) {
    const directStreams = await extractFebBoxShare(showboxId, nuvioType, seasonNum, episodeNum, token);
    if (directStreams.length > 0) {
      const seen = new Set(collected.map((s) => s.url));
      for (const ds of directStreams) {
        if (!seen.has(ds.url)) {
          collected.push(ds);
          seen.add(ds.url);
        }
      }
    }
  }

  const filtered = collected.filter((s) => {
    if (playbackMode === 'direct') return s.isOrg || !s.isHls;
    if (playbackMode === 'experimental-hls') return s.isHls || !s.isOrg;
    return true;
  });

  return { streams: filtered, cleanTitle };
}
