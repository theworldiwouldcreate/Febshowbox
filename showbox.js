import CryptoJS from 'crypto-js';

const TMDB_API_KEY = '439c478a771f35c05022f9feabcca01c';
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const MBP_API_URL = 'https://mbpapi.shegu.net/api/api_client/index/';
const FEBBOX_BASE_URL = 'https://www.febcloud.com';

const APP_KEY = 'moviebox';
const APP_ID = 'com.tdo.showbox';
const DES_KEY = '123d6cedf626dy54233aa1w6';
const IV_KEY = 'wEiphTn!';

const SHARE_MAP_TTL_SEC = 7 * 24 * 60 * 60;
const MID_MAP_TTL_SEC = 7 * 24 * 60 * 60;
const MAX_PLAYER_FILES = 3;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const FEBBOX_HEADERS = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: `${FEBBOX_BASE_URL}/`,
  Origin: FEBBOX_BASE_URL,
  'X-Requested-With': 'XMLHttpRequest',
};

const QUALITY_RANK = {
  ORG: 6,
  Original: 6,
  '4K': 5,
  '1440p': 4,
  '1080p': 3,
  '720p': 2,
  '480p': 1,
  '360p': 0,
  '240p': -1,
  Unknown: -2,
};

function resolveUiToken(rawToken = '') {
  let token = String(rawToken || '').trim();
  if (
    (token.startsWith('"') && token.endsWith('"')) ||
    (token.startsWith("'") && token.endsWith("'"))
  ) {
    token = token.slice(1, -1).trim();
  }
  if (token.toLowerCase().startsWith('ui=')) {
    token = token.slice(3).trim();
  }

  if (token.startsWith('eyJ')) {
    try {
      const parsedWords = CryptoJS.enc.Base64.parse(token);
      const decodedStr = parsedWords.toString(CryptoJS.enc.Utf8);
      const parsed = JSON.parse(decodedStr);
      if (parsed && parsed.encrypt_data) {
        const key = CryptoJS.enc.Utf8.parse(DES_KEY);
        const iv = CryptoJS.enc.Utf8.parse(IV_KEY);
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
    const resp = await fetch(`${FEBBOX_BASE_URL}/console/user_info`, {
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

function signShowBoxPayload(moduleName, paramsObj) {
  const expiredDate = Math.floor(Date.now() / 1000) + 60 * 60 * 12;
  const queryJson = JSON.stringify({
    childmode: '0',
    app_version: '11.5',
    appid: APP_ID,
    module: moduleName,
    channel: 'Website',
    lang: 'en',
    expired_date: String(expiredDate),
    platform: 'android',
    ...paramsObj,
  });

  const key = CryptoJS.enc.Utf8.parse(DES_KEY);
  const iv = CryptoJS.enc.Utf8.parse(IV_KEY);
  const encrypted = CryptoJS.TripleDES.encrypt(queryJson, key, {
    iv,
    mode: CryptoJS.mode.CBC,
    padding: CryptoJS.pad.Pkcs7,
  }).toString();

  const appKeyMd5 = CryptoJS.MD5(APP_KEY).toString(CryptoJS.enc.Hex);
  const verify = CryptoJS.MD5(`${appKeyMd5}${DES_KEY}${encrypted}`).toString(CryptoJS.enc.Hex);
  const outerJson = JSON.stringify({
    app_key: appKeyMd5,
    verify,
    encrypt_data: encrypted,
  });
  const b64Data = CryptoJS.enc.Base64.stringify(CryptoJS.enc.Utf8.parse(outerJson));

  return new URLSearchParams({
    data: b64Data,
    appid: APP_ID,
    platform: 'android',
    version: '129',
    medium: 'Website',
  }).toString();
}

function normalizeTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

async function resolveMediaMeta(id, mediaType) {
  const raw = String(id).replace(/^tmdb:/i, '');
  const isImdb = raw.startsWith('tt');
  const endpoint = mediaType === 'tv' ? 'tv' : 'movie';
  const url = isImdb
    ? `${TMDB_BASE_URL}/find/${raw}?api_key=${TMDB_API_KEY}&external_source=imdb_id`
    : `${TMDB_BASE_URL}/${endpoint}/${raw}?api_key=${TMDB_API_KEY}`;

  try {
    const res = await fetch(url);
    if (!res.ok) return { tmdbId: isImdb ? null : raw, title: raw, year: null };
    const data = await res.json();
    const item = isImdb
      ? mediaType === 'tv'
        ? data.tv_results?.[0]
        : data.movie_results?.[0]
      : data;
    if (!item) return { tmdbId: null, title: raw, year: null };
    const date = item.first_air_date || item.release_date || '';
    return {
      tmdbId: String(item.id || raw),
      title: item.name || item.title || raw,
      year: date ? Number(date.slice(0, 4)) : null,
    };
  } catch {
    return { tmdbId: isImdb ? null : raw, title: raw, year: null };
  }
}

async function searchShowBoxDirect(title, year, mediaType, searchProxyUrl = '') {
  const formBody = signShowBoxPayload('Search5', {
    page: '1',
    type: 'all',
    keyword: title,
    pagelimit: '10',
  });

  const target = searchProxyUrl || MBP_API_URL;
  const res = await fetch(target, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': BROWSER_UA,
    },
    body: formBody,
  }).catch(() => null);

  if (!res || !res.ok) {
    return { ids: [], reason: `mbp_http_${res?.status || 'err'}` };
  }

  const json = await res.json().catch(() => null);
  const rawList = Array.isArray(json?.data) ? json.data : json?.data?.list || [];
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return { ids: [], reason: 'mbp_empty_list' };
  }

  const expectedBoxType = mediaType === 'tv' ? 2 : 1;
  const typedList = rawList.filter((item) => item?.box_type === expectedBoxType);
  const list = typedList.length > 0 ? typedList : rawList;
  const targetNorm = normalizeTitle(title);
  const targetYear = year ? String(year) : '';

  const scored = [...list].sort((a, b) => {
    const aScore =
      (normalizeTitle(a.title) === targetNorm ? 2 : 0) +
      (targetYear && String(a.year || '') === targetYear ? 1 : 0);
    const bScore =
      (normalizeTitle(b.title) === targetNorm ? 2 : 0) +
      (targetYear && String(b.year || '') === targetYear ? 1 : 0);
    return bScore - aScore;
  });

  const ids = scored
    .map((item) => item?.id || item?.mid)
    .filter(Boolean)
    .slice(0, 2);

  return { ids, reason: ids.length ? 'ok' : 'mbp_no_id' };
}

function isVideoFile(file) {
  if (!file || file.is_dir === 1) return false;
  const name = (file.file_name || '').toLowerCase();
  if (/\.(srt|ass|ssa|sub|vtt|txt|nfo|jpg|jpeg|png|webp|zip|rar)$/i.test(name)) return false;
  if (/\b(sample|trailer)\b/i.test(name)) return false;
  return true;
}

async function resolveTargetsFromShareKey(shareKey, mediaType, seasonNum, episodeNum) {
  if (!shareKey) return { shareKey: null, targets: [] };

  const rootUrl = `${FEBBOX_BASE_URL}/file/file_share_list?share_key=${encodeURIComponent(shareKey)}`;
  const rootRes = await fetch(rootUrl, {
    headers: { 'Accept-Language': 'en', 'User-Agent': BROWSER_UA },
  })
    .then((r) => (r.ok ? r.json().catch(() => null) : null))
    .catch(() => null);

  const rootFiles = rootRes?.data?.file_list || [];
  let targetFiles = [];

  if (mediaType === 'movie') {
    targetFiles = rootFiles.filter(isVideoFile);
  } else {
    const sNum = Number(seasonNum);
    const eNum = Number(episodeNum);
    const seasonRe = new RegExp(`^(?:season\\s*|s)?0*${sNum}$`, 'i');
    const seasonFolder = rootFiles.find((f) => seasonRe.test((f.file_name || '').trim()));
    let folderFiles = rootFiles;

    if (seasonFolder) {
      const seasonUrl = `${FEBBOX_BASE_URL}/file/file_share_list?share_key=${encodeURIComponent(shareKey)}&parent_id=${encodeURIComponent(seasonFolder.fid)}&page=1`;
      const seasonRes = await fetch(seasonUrl, {
        headers: { 'Accept-Language': 'en', 'User-Agent': BROWSER_UA },
      })
        .then((r) => (r.ok ? r.json().catch(() => null) : null))
        .catch(() => null);
      folderFiles = seasonRes?.data?.file_list || [];
    }

    const sPad = String(sNum).padStart(2, '0');
    const ePad = String(eNum).padStart(2, '0');
    targetFiles = folderFiles.filter((f) => {
      if (!isVideoFile(f)) return false;
      const n = (f.file_name || '').toLowerCase();
      return n.includes(`s${sPad}e${ePad}`) || n.includes(`s${sNum}e${eNum}`);
    });
  }

  return {
    shareKey,
    targets: targetFiles.slice(0, MAX_PLAYER_FILES).map((f) => ({
      shareKey,
      fid: f.fid,
      fileName: f.file_name || '',
      fileSize: f.file_size || '',
    })),
  };
}

async function resolveFebBoxTargets(showboxId, mediaType, seasonNum, episodeNum, kv, shareCacheKey) {
  const boxType = mediaType === 'tv' ? 2 : 1;
  const sharePageUrl = `${FEBBOX_BASE_URL}/mbp/to_share_page?box_type=${boxType}&mid=${encodeURIComponent(showboxId)}&json=1`;

  const shareRes = await fetch(sharePageUrl, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json, text/plain, */*' },
  })
    .then((r) => (r.ok ? r.json().catch(() => null) : null))
    .catch(() => null);

  const shareLink = shareRes?.data?.share_link || shareRes?.data?.shareLink;
  if (!shareLink) return { shareKey: null, targets: [] };

  const shareKey = shareLink.replace(/\/+$/, '').split('/').pop();
  if (shareKey && kv && shareCacheKey) {
    await kv.put(shareCacheKey, shareKey, { expirationTtl: SHARE_MAP_TTL_SEC }).catch(() => {});
  }

  return resolveTargetsFromShareKey(shareKey, mediaType, seasonNum, episodeNum);
}

async function fetchTargetStreams(target, uiCookie) {
  const headers = {
    Cookie: `ui=${uiCookie}`,
    Referer: `${FEBBOX_BASE_URL}/share/${encodeURIComponent(target.shareKey)}`,
    'User-Agent': BROWSER_UA,
    Accept: 'application/json, text/html, */*',
    'X-Requested-With': 'XMLHttpRequest',
  };

  const [playerSettled, orgSettled] = await Promise.allSettled([
    fetch(`${FEBBOX_BASE_URL}/file/player`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        fid: String(target.fid),
        share_key: String(target.shareKey),
      }).toString(),
    }).then((r) => (r.ok ? r.text().catch(() => '') : '')),
    fetch(`${FEBBOX_BASE_URL}/file/file_download`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        fid: String(target.fid),
        share_key: String(target.shareKey),
      }).toString(),
    })
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .catch(() => null),
  ]);

  const streams = [];
  const rawText = playerSettled.status === 'fulfilled' ? playerSettled.value : '';
  if (rawText) {
    const unescaped = rawText.replace(/\\u0026/gi, '&').replace(/\\\//g, '/');
    const blocks = unescaped.split('file_quality');
    for (let i = 1; i < blocks.length; i++) {
      const urlMatch = blocks[i].match(/data-url=["']([^"']+)["']/i);
      if (!urlMatch || /vip_only/i.test(urlMatch[1])) continue;
      const qualMatch = blocks[i].match(/data-quality=["']([^"']+)["']/i);
      const quality = normalizeQuality(qualMatch?.[1] || target.fileName);
      const isOrg = quality === 'ORG';
      streams.push({
        url: urlMatch[1],
        filename: target.fileName,
        quality,
        isOrg,
        isHls: urlMatch[1].includes('.m3u8'),
        size: cleanSizeLabel(target.fileSize),
        headers: { Referer: `${FEBBOX_BASE_URL}/`, 'User-Agent': BROWSER_UA },
      });
    }
  }

  const orgJson = orgSettled.status === 'fulfilled' ? orgSettled.value : null;
  const orgFirst = Array.isArray(orgJson?.data) ? orgJson.data[0] : orgJson?.data;
  const orgUrl = orgFirst?.download_url || orgFirst?.url || '';
  if (orgUrl && !streams.some((s) => s.isOrg)) {
    streams.unshift({
      url: orgUrl,
      filename: target.fileName,
      quality: 'ORG',
      isOrg: true,
      isHls: orgUrl.includes('.m3u8'),
      size: cleanSizeLabel(orgFirst?.file_size || target.fileSize),
      headers: { Referer: `${FEBBOX_BASE_URL}/`, 'User-Agent': BROWSER_UA },
    });
  }

  return streams;
}

export async function resolveShowboxStreams({
  stremioId,
  stremioType,
  token,
  playbackMode = 'both',
  kv = null,
  searchProxyUrl = '',
}) {
  const uiCookie = resolveUiToken(token);
  if (!uiCookie) {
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

  const [mediaMeta, cachedShareKey, cachedMid] = await Promise.all([
    resolveMediaMeta(baseId, stremioType),
    kv ? kv.get(shareCacheKey).catch(() => null) : Promise.resolve(null),
    kv ? kv.get(midCacheKey).catch(() => null) : Promise.resolve(null),
  ]);

  const cleanTitle =
    mediaType === 'tv' && seasonNum && episodeNum
      ? `${mediaMeta.title} S${String(seasonNum).padStart(2, '0')}E${String(episodeNum).padStart(2, '0')}`
      : mediaMeta.title;

  let resolved = { shareKey: cachedShareKey, targets: [] };
  let sourceTag = 'kv-share-bypass';

  if (cachedShareKey) {
    resolved = await resolveTargetsFromShareKey(cachedShareKey, mediaType, seasonNum, episodeNum);
  }

  if (!resolved.targets.length && cachedMid) {
    sourceTag = 'kv-mid-bypass';
    resolved = await resolveFebBoxTargets(
      cachedMid,
      mediaType,
      seasonNum,
      episodeNum,
      kv,
      shareCacheKey
    );
  }

  if (!resolved.targets.length) {
    sourceTag = 'search5-direct';
    const searchRes = await searchShowBoxDirect(
      mediaMeta.title,
      mediaMeta.year,
      mediaType,
      searchProxyUrl
    );
    for (const sbId of searchRes.ids) {
      if (kv) {
        await kv.put(midCacheKey, String(sbId), { expirationTtl: MID_MAP_TTL_SEC }).catch(() => {});
      }
      resolved = await resolveFebBoxTargets(
        sbId,
        mediaType,
        seasonNum,
        episodeNum,
        kv,
        shareCacheKey
      );
      if (resolved.targets.length) break;
    }
  }

  const chunks = await Promise.all(resolved.targets.map((t) => fetchTargetStreams(t, uiCookie)));
  const seen = new Set();
  const streams = [];
  for (const chunk of chunks) {
    for (const s of chunk) {
      if (!s.url || seen.has(s.url)) continue;
      seen.add(s.url);
      streams.push(s);
    }
  }

  streams.sort((a, b) => (QUALITY_RANK[b.quality] ?? -2) - (QUALITY_RANK[a.quality] ?? -2));

  const filtered = streams.filter((s) => {
    if (playbackMode === 'direct') return s.isOrg || !s.isHls;
    if (playbackMode === 'experimental-hls') return s.isHls || !s.isOrg;
    return true;
  });
  const finalStreams = filtered.length > 0 ? filtered : streams;

  return {
    streams: finalStreams,
    cleanTitle,
    debug: `tmdb=${mediaMeta.tmdbId || 'none'} | engine=${sourceTag} | share=${resolved.shareKey || 'none'} | total=${finalStreams.length}`,
  };
}
