import CryptoJS from 'crypto-js';

const TMDB_API_KEY = '439c478a771f35c05022f9feabcca01c';
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const MBP_API_URL = 'https://mbpapi.shegu.net/api/api_client/index/';
const ID_PROXY_BASE = 'https://febbox-id-proxy.theworldiwouldcreate.workers.dev/api/media';
const FEBBOX_BASE_URL = 'https://www.febcloud.com';

const APP_KEY = 'moviebox';
const APP_ID = 'com.tdo.showbox';
const DES_KEY = '123d6cedf626dy54233aa1w6';
const IV_KEY = 'wEiphTn!';

const SHARE_MAP_TTL_SEC = 7 * 24 * 60 * 60;
const MID_MAP_TTL_SEC = 7 * 24 * 60 * 60;
const MAX_PLAYER_FILES = 3;
const UPSTREAM_TIMEOUT_MS = 4500;
const FEBBOX_PLAYER_TIMEOUT_MS = 6000;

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

function fetchWithTimeout(url, options = {}, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

function normalizeUiToken(rawToken = '') {
  let trimmed = String(rawToken || '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (trimmed.toLowerCase().startsWith('ui=')) {
    trimmed = trimmed.slice(3).trim();
  }
  return trimmed;
}

function resolveUiToken(rawToken = '') {
  const token = normalizeUiToken(rawToken);
  if (!token) return '';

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
    const resp = await fetchWithTimeout(
      `${FEBBOX_BASE_URL}/console/user_info`,
      {
        headers: {
          ...FEBBOX_HEADERS,
          Cookie: `ui=${clean}`,
        },
      },
      UPSTREAM_TIMEOUT_MS
    );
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
    ? `${TMDB_BASE_URL}/find/${encodeURIComponent(raw)}?api_key=${TMDB_API_KEY}&external_source=imdb_id`
    : `${TMDB_BASE_URL}/${endpoint}/${encodeURIComponent(raw)}?api_key=${TMDB_API_KEY}`;

  try {
    const res = await fetchWithTimeout(url, {}, UPSTREAM_TIMEOUT_MS);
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

async function searchShowBoxWebFallback(title, mediaType) {
  const url = `https://www.showbox.media/search?keyword=${encodeURIComponent(title)}`;
  const res = await fetchWithTimeout(
    url,
    {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    },
    UPSTREAM_TIMEOUT_MS
  ).catch(() => null);

  if (!res || !res.ok) return [];
  const html = await res.text().catch(() => '');
  const pathPrefix = mediaType === 'tv' ? 'tv' : 'movie';
  const idRegex = new RegExp(`/${pathPrefix}/detail/(\\d+)`, 'gi');
  const ids = [];
  let match;
  while ((match = idRegex.exec(html)) !== null) {
    if (!ids.includes(match[1])) ids.push(match[1]);
    if (ids.length >= 2) break;
  }
  return ids;
}

async function searchShowBoxDirect(title, year, mediaType, searchProxyUrl = '') {
  const formBody = signShowBoxPayload('Search5', {
    page: '1',
    type: 'all',
    keyword: title,
    pagelimit: '10',
  });

  const target = searchProxyUrl || MBP_API_URL;
  const res = await fetchWithTimeout(
    target,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36',
      },
      body: formBody,
    },
    UPSTREAM_TIMEOUT_MS
  ).catch(() => null);

  if (!res || !res.ok) {
    return await searchShowBoxWebFallback(title, mediaType);
  }

  const json = await res.json().catch(() => null);
  if (Array.isArray(json?.ids) && json.ids.length > 0) {
    return json.ids.slice(0, 2).map(String);
  }

  const rawList = Array.isArray(json?.data) ? json.data : json?.data?.list || [];
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return await searchShowBoxWebFallback(title, mediaType);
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

  return scored
    .map((item) => item?.id || item?.mid)
    .filter(Boolean)
    .slice(0, 2)
    .map(String);
}

function isVideoFile(file) {
  if (!file || file.is_dir === 1) return false;
  const name = (file.file_name || '').toLowerCase();
  if (/\.(srt|ass|ssa|sub|vtt|txt|nfo|jpg|jpeg|png|webp|zip|rar)$/i.test(name)) return false;
  if (/\b(sample|trailer)\b/i.test(name)) return false;
  return true;
}

function fileQualityScore(file) {
  const n = (file?.file_name || '').toLowerCase();
  if (n.includes('2160p') || n.includes('4k')) return 4;
  if (n.includes('1440p') || n.includes('2k')) return 3;
  if (n.includes('1080p')) return 2;
  if (n.includes('720p')) return 1;
  return 0;
}

async function resolveTargetsFromShareKey(shareKey, mediaType, seasonNum, episodeNum) {
  if (!shareKey) return { shareKey: null, targets: [] };

  const rootUrl = `${FEBBOX_BASE_URL}/file/file_share_list?share_key=${encodeURIComponent(shareKey)}`;
  const rootRes = await fetchWithTimeout(
    rootUrl,
    { headers: { 'Accept-Language': 'en', 'User-Agent': BROWSER_UA } },
    UPSTREAM_TIMEOUT_MS
  )
    .then((r) => (r.ok ? r.json().catch(() => null) : null))
    .catch(() => null);

  if (rootRes?.code === -1) return { shareKey, targets: [] };
  const rootFiles = rootRes?.data?.file_list || [];
  let targetFiles = [];

  if (mediaType === 'movie') {
    targetFiles = rootFiles.filter(isVideoFile);
    if (targetFiles.length === 0) {
      const firstDir = rootFiles.find((f) => f && f.is_dir === 1);
      if (firstDir) {
        const subUrl = `${FEBBOX_BASE_URL}/file/file_share_list?share_key=${encodeURIComponent(shareKey)}&parent_id=${encodeURIComponent(firstDir.fid)}&page=1`;
        const subRes = await fetchWithTimeout(
          subUrl,
          { headers: { 'Accept-Language': 'en', 'User-Agent': BROWSER_UA } },
          UPSTREAM_TIMEOUT_MS
        )
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .catch(() => null);
        targetFiles = (subRes?.data?.file_list || []).filter(isVideoFile);
      }
    }
  } else {
    const sNum = Number(seasonNum);
    const eNum = Number(episodeNum);
    const seasonRe = new RegExp(`^(?:season\\s*|s)?0*${sNum}$`, 'i');
    const seasonFolder = rootFiles.find((f) => seasonRe.test((f.file_name || '').trim()));
    let folderFiles = rootFiles;

    if (seasonFolder) {
      const seasonUrl = `${FEBBOX_BASE_URL}/file/file_share_list?share_key=${encodeURIComponent(shareKey)}&parent_id=${encodeURIComponent(seasonFolder.fid)}&page=1`;
      const seasonRes = await fetchWithTimeout(
        seasonUrl,
        { headers: { 'Accept-Language': 'en', 'User-Agent': BROWSER_UA } },
        UPSTREAM_TIMEOUT_MS
      )
        .then((r) => (r.ok ? r.json().catch(() => null) : null))
        .catch(() => null);
      folderFiles = seasonRes?.data?.file_list || [];
    }

    const sPad = String(sNum).padStart(2, '0');
    const ePad = String(eNum).padStart(2, '0');
    const strictEpRe = new RegExp(
      `(?:s0*${sNum}e0*${eNum}(?!\\d)|\\b0*${sNum}x0*${eNum}\\b|(?:^|[\\s._-])(?:e|ep|episode)\\s*0*${eNum}(?!\\d))`,
      'i'
    );
    targetFiles = folderFiles.filter((f) => {
      if (!isVideoFile(f)) return false;
      const n = (f.file_name || '').toLowerCase();
      return n.includes(`s${sPad}e${ePad}`) || n.includes(`s${sNum}e${eNum}`) || strictEpRe.test(n);
    });
  }

  const capped = [...targetFiles]
    .sort((a, b) => fileQualityScore(b) - fileQualityScore(a))
    .slice(0, MAX_PLAYER_FILES);

  return {
    shareKey,
    targets: capped.map((f) => ({
      shareKey,
      fid: f.fid,
      fileName: f.file_name || '',
      fileSize: f.file_size || '',
      fileSizeBytes: Number(f.file_size_bytes) || 0,
    })),
  };
}

async function resolveFebBoxTargets(showboxId, mediaType, seasonNum, episodeNum, kv, shareCacheKey) {
  const boxType = mediaType === 'tv' ? 2 : 1;
  const sharePageUrl = `${FEBBOX_BASE_URL}/mbp/to_share_page?box_type=${boxType}&mid=${encodeURIComponent(showboxId)}&json=1`;

  const shareRes = await fetchWithTimeout(
    sharePageUrl,
    { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json, text/plain, */*' } },
    UPSTREAM_TIMEOUT_MS
  )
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

async function fetchFebboxWithRedirect(url, options, timeoutMs) {
  let res = await fetchWithTimeout(url, { ...options, redirect: 'manual' }, timeoutMs);
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (loc) {
      const nextUrl = new URL(loc, url).toString();
      res = await fetchWithTimeout(nextUrl, options, timeoutMs);
    }
  }
  return res;
}

function extractStreamsFromPlayerText(rawText, target) {
  const streams = [];
  if (!rawText) return streams;

  let jsonData = null;
  try {
    jsonData = JSON.parse(rawText);
  } catch {
    jsonData = null;
  }

  const qualityList =
    (Array.isArray(jsonData?.data?.quality_list) && jsonData.data.quality_list) ||
    (Array.isArray(jsonData?.data?.list) && jsonData.data.list) ||
    (Array.isArray(jsonData?.data?.sources) && jsonData.data.sources) ||
    null;

  if (qualityList) {
    for (const q of qualityList) {
      const url = q?.url || q?.hls_url || q?.m3u8 || q?.file || q?.src || '';
      if (!url || /vip_only/i.test(url)) continue;
      const quality = normalizeQuality(q?.quality || q?.label || q?.name || target.fileName);
      const isOrg = quality === 'ORG';
      streams.push({
        url,
        filename: target.fileName,
        quality,
        isOrg,
        isHls: url.includes('.m3u8'),
        size: cleanSizeLabel(q?.size || target.fileSize),
        sizeBytes: target.fileSizeBytes || 0,
        headers: { Referer: `${FEBBOX_BASE_URL}/`, 'User-Agent': BROWSER_UA },
      });
    }
  }

  if (streams.length === 0) {
    const scanSource = typeof jsonData?.html === 'string' && jsonData.html ? jsonData.html : rawText;
    const unescaped = scanSource.replace(/\\u0026/gi, '&').replace(/\\\//g, '/');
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
        sizeBytes: target.fileSizeBytes || 0,
        headers: { Referer: `${FEBBOX_BASE_URL}/`, 'User-Agent': BROWSER_UA },
      });
    }
  }

  return streams;
}

async function fetchTargetStreams(target, uiCookie) {
  const headers = {
    Cookie: `ui=${uiCookie}`,
    Referer: `${FEBBOX_BASE_URL}/share/${encodeURIComponent(target.shareKey)}`,
    'User-Agent': BROWSER_UA,
    Accept: 'application/json, text/html, */*',
    'X-Requested-With': 'XMLHttpRequest',
  };

  const body = new URLSearchParams({
    fid: String(target.fid),
    share_key: String(target.shareKey),
  }).toString();

  const [playerSettled, orgSettled] = await Promise.allSettled([
    fetchFebboxWithRedirect(
      `${FEBBOX_BASE_URL}/file/player`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      },
      FEBBOX_PLAYER_TIMEOUT_MS
    ).then((r) => (r.ok ? r.text().catch(() => '') : '')),
    fetchFebboxWithRedirect(
      `${FEBBOX_BASE_URL}/file/file_download`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      },
      FEBBOX_PLAYER_TIMEOUT_MS
    )
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .catch(() => null),
  ]);

  let rawText = playerSettled.status === 'fulfilled' ? playerSettled.value : '';
  let streams = extractStreamsFromPlayerText(rawText, target);

  if (streams.length === 0) {
    const v4Url = `${FEBBOX_BASE_URL}/file/player?fid=${encodeURIComponent(target.fid)}&share_key=${encodeURIComponent(target.shareKey)}&action=febbox_video_quality_list_v4`;
    rawText = await fetchFebboxWithRedirect(v4Url, { headers }, FEBBOX_PLAYER_TIMEOUT_MS)
      .then((r) => (r.ok ? r.text().catch(() => '') : ''))
      .catch(() => '');
    streams = extractStreamsFromPlayerText(rawText, target);
  }

  const orgJson = orgSettled.status === 'fulfilled' ? orgSettled.value : null;
  const orgFirst = Array.isArray(orgJson?.data) ? orgJson.data[0] : orgJson?.data;
  const orgUrl = orgFirst?.download_url || orgFirst?.url || orgFirst?.file_url || '';
  if (orgUrl && !streams.some((s) => s.isOrg)) {
    streams.unshift({
      url: orgUrl,
      filename: target.fileName,
      quality: 'ORG',
      isOrg: true,
      isHls: orgUrl.includes('.m3u8'),
      size: cleanSizeLabel(orgFirst?.file_size || target.fileSize),
      sizeBytes: Number(orgFirst?.file_size_bytes) || target.fileSizeBytes || 0,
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

  const canonicalMidKey = mediaMeta.tmdbId ? `mid:${mediaType}:${mediaMeta.tmdbId}` : midCacheKey;
  const activeMid =
    cachedMid ||
    (kv && canonicalMidKey !== midCacheKey ? await kv.get(canonicalMidKey).catch(() => null) : null);

  const cleanTitle =
    mediaType === 'tv' && seasonNum && episodeNum
      ? `${mediaMeta.title} S${String(seasonNum).padStart(2, '0')}E${String(episodeNum).padStart(2, '0')}`
      : mediaMeta.title;

  let resolved = { shareKey: cachedShareKey, targets: [] };
  let sourceTag = 'kv-share-bypass';

  if (cachedShareKey) {
    resolved = await resolveTargetsFromShareKey(cachedShareKey, mediaType, seasonNum, episodeNum);
  }

  if (!resolved.targets.length && activeMid) {
    sourceTag = 'kv-mid-bypass';
    resolved = await resolveFebBoxTargets(activeMid, mediaType, seasonNum, episodeNum, kv, shareCacheKey);
  }

  if (!resolved.targets.length) {
    sourceTag = 'search5-direct';
    const candidateIds = await searchShowBoxDirect(
      mediaMeta.title,
      mediaMeta.year,
      mediaType,
      searchProxyUrl
    );
    for (const sbId of candidateIds) {
      if (kv) {
        await Promise.all([
          kv.put(midCacheKey, sbId, { expirationTtl: MID_MAP_TTL_SEC }).catch(() => {}),
          kv.put(canonicalMidKey, sbId, { expirationTtl: MID_MAP_TTL_SEC }).catch(() => {}),
        ]);
      }
      resolved = await resolveFebBoxTargets(sbId, mediaType, seasonNum, episodeNum, kv, shareCacheKey);
      if (resolved.targets.length) break;
    }
  }

  if (!resolved.targets.length && mediaMeta.tmdbId) {
    const proxyUrl =
      mediaType === 'tv' && seasonNum && episodeNum
        ? `${ID_PROXY_BASE}/tv/${encodeURIComponent(mediaMeta.tmdbId)}/${seasonNum}/${episodeNum}?cookie=${encodeURIComponent(uiCookie)}`
        : `${ID_PROXY_BASE}/movie/${encodeURIComponent(mediaMeta.tmdbId)}?cookie=${encodeURIComponent(uiCookie)}`;

    const proxyJson = await fetchWithTimeout(
      proxyUrl,
      { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' } },
      UPSTREAM_TIMEOUT_MS
    )
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .catch(() => null);

    const proxyMid = proxyJson?.mid || proxyJson?.id || null;
    if (proxyMid) {
      sourceTag = 'id-proxy-fallback';
      if (kv) {
        await Promise.all([
          kv.put(midCacheKey, String(proxyMid), { expirationTtl: MID_MAP_TTL_SEC }).catch(() => {}),
          kv.put(canonicalMidKey, String(proxyMid), { expirationTtl: MID_MAP_TTL_SEC }).catch(() => {}),
        ]);
      }
      resolved = await resolveFebBoxTargets(
        String(proxyMid),
        mediaType,
        seasonNum,
        episodeNum,
        kv,
        shareCacheKey
      );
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

export async function getStreams({ id, mediaType = 'movie', seasonNum = null, episodeNum = null, settings = {} }) {
  const stremioId =
    mediaType === 'tv' && seasonNum && episodeNum
      ? `${id}:${seasonNum}:${episodeNum}`
      : String(id);
  const stremioType = mediaType === 'tv' ? 'series' : 'movie';
  const result = await resolveShowboxStreams({
    stremioId,
    stremioType,
    token: settings.uiToken || '',
    playbackMode: settings.playbackMode || 'both',
    kv: settings.kv || null,
    searchProxyUrl: settings.searchProxyUrl || '',
  });
  return { streams: result.streams, reason: result.streams.length ? 'ok' : 'no_streams', debug: result.debug };
}
