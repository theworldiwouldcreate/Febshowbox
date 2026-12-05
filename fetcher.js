const _subCache = new Map();
const subtitleCache = {
  get(key) {
    const entry = _subCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.exp) {
      _subCache.delete(key);
      return null;
    }
    return entry.val;
  },
  set(key, val, ttlMs) {
    _subCache.set(key, { val, exp: Date.now() + ttlMs });
  },
};

const TMDB_API_KEY = '439c478a771f35c05022f9feabcca01c';
const OPENSUBS_V3_BASE = 'https://opensubtitles-v3.strem.io/subtitles';
const WYZIE_BASE = 'https://sub.wyzie.ru/search';
const TTL_6H = 6 * 60 * 60 * 1000;

const LANG_NAMES = {
  eng: 'English',
  en: 'English',
  tel: 'Telugu',
  te: 'Telugu',
  hin: 'Hindi',
  hi: 'Hindi',
  tam: 'Tamil',
  ta: 'Tamil',
  mal: 'Malayalam',
  ml: 'Malayalam',
  kan: 'Kannada',
  kn: 'Kannada',
  spa: 'Spanish',
  es: 'Spanish',
  fre: 'French',
  fra: 'French',
  fr: 'French',
  ger: 'German',
  deu: 'German',
  de: 'German',
  kor: 'Korean',
  ko: 'Korean',
  jpn: 'Japanese',
  ja: 'Japanese',
  ara: 'Arabic',
  ar: 'Arabic',
  por: 'Portuguese',
  pt: 'Portuguese',
};

function normalizeLangCode(code) {
  const c = String(code || '').toLowerCase().trim();
  const map2to3 = {
    en: 'eng',
    te: 'tel',
    hi: 'hin',
    ta: 'tam',
    ml: 'mal',
    kn: 'kan',
    es: 'spa',
    fr: 'fra',
    de: 'deu',
    ko: 'kor',
    ja: 'jpn',
    ar: 'ara',
    pt: 'por',
  };
  return map2to3[c] || c || 'eng';
}

export function getLanguageDisplay(code) {
  const c = String(code || '').toLowerCase().trim();
  return LANG_NAMES[c] || c.toUpperCase();
}

async function fetchJsonWithTimeout(url, ms = 6500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json, text/plain, */*',
      },
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    if (!text) return null;
    return JSON.parse(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveImdbId(rawId, stremioType) {
  const idStr = String(rawId || '').trim();
  if (idStr.startsWith('tt')) return idStr.split(':')[0];
  if (!idStr.startsWith('tmdb:')) return '';

  const tmdbId = idStr.split(':')[1];
  if (!tmdbId) return '';

  const mediaType = stremioType === 'series' ? 'tv' : 'movie';
  const cacheKey = `imdb:from:tmdb:${mediaType}:${tmdbId}`;
  const cached = subtitleCache.get(cacheKey);
  if (cached) return cached;

  const extUrl = `https://api.themoviedb.org/3/${mediaType}/${tmdbId}/external_ids?api_key=${TMDB_API_KEY}`;
  const data = await fetchJsonWithTimeout(extUrl, 5000);
  const imdbId =
    data && typeof data.imdb_id === 'string' && data.imdb_id.startsWith('tt')
      ? data.imdb_id
      : '';

  if (imdbId) {
    subtitleCache.set(cacheKey, imdbId, TTL_6H);
  }
  return imdbId;
}

export async function fetchSubtitlesForMedia({ stremioType, imdbId, season, episode, preferredLangs = [] }) {
  const rawStr = String(imdbId || '').trim();
  const resolvedId = await resolveImdbId(rawStr, stremioType);
  const tmdbNum = rawStr.startsWith('tmdb:') ? rawStr.split(':')[1] : '';
  const queryId = resolvedId && resolvedId.startsWith('tt') ? resolvedId : tmdbNum;

  if (!queryId) return [];

  const resourceType = stremioType === 'series' ? 'series' : 'movie';
  const hasEpisode =
    resourceType === 'series' &&
    season != null &&
    episode != null &&
    !Number.isNaN(Number(season)) &&
    !Number.isNaN(Number(episode));

  const lookupId = hasEpisode ? `${queryId}:${Number(season)}:${Number(episode)}` : queryId;
  const cacheKey = `subs:v5:${resourceType}:${lookupId}`;
  let subs = subtitleCache.get(cacheKey);

  if (!subs) {
    const requests = [];

    if (resolvedId && resolvedId.startsWith('tt')) {
      const osLookup = hasEpisode
        ? `${resolvedId}:${Number(season)}:${Number(episode)}`
        : resolvedId;
      requests.push(fetchJsonWithTimeout(`${OPENSUBS_V3_BASE}/${resourceType}/${osLookup}.json`, 6500));
    } else {
      requests.push(Promise.resolve(null));
    }

    const wyzieUrl = hasEpisode
      ? `${WYZIE_BASE}?id=${encodeURIComponent(queryId)}&season=${Number(season)}&episode=${Number(episode)}`
      : `${WYZIE_BASE}?id=${encodeURIComponent(queryId)}`;
    requests.push(fetchJsonWithTimeout(wyzieUrl, 6500));

    const [osRes, wyzieRes] = await Promise.allSettled(requests);
    const combined = [];
    const seenUrls = new Set();

    const osData = osRes.status === 'fulfilled' ? osRes.value : null;
    if (osData && Array.isArray(osData.subtitles)) {
      for (const s of osData.subtitles) {
        const subUrl = s?.url || s?.download_url || s?.subDownloadLink;
        if (!subUrl || seenUrls.has(subUrl)) continue;
        seenUrls.add(subUrl);
        const lang = normalizeLangCode(s.lang || s.language || s.iso639);
        combined.push({
          id: String(s.id || `os-${lang}-${combined.length + 1}`),
          url: subUrl,
          lang,
        });
      }
    }

    const wyzieData = wyzieRes.status === 'fulfilled' ? wyzieRes.value : null;
    const wyzieList = Array.isArray(wyzieData)
      ? wyzieData
      : Array.isArray(wyzieData?.subtitles)
      ? wyzieData.subtitles
      : [];

    for (const item of wyzieList) {
      const subUrl = item?.url || item?.download_url || item?.file;
      if (!subUrl || seenUrls.has(subUrl)) continue;
      seenUrls.add(subUrl);
      const lang = normalizeLangCode(item.language || item.lang || item.iso || item.langCode);
      combined.push({
        id: String(item.id || `wyzie-${lang}-${combined.length + 1}`),
        url: subUrl,
        lang,
      });
    }

    subs = combined;
    if (subs.length > 0) {
      subtitleCache.set(cacheKey, subs, TTL_6H);
    }
  }

  const prefSet = new Set((preferredLangs || []).map(normalizeLangCode));
  const sorted = [...subs].sort((a, b) => {
    const aPref = prefSet.has(a.lang) ? 0 : 1;
    const bPref = prefSet.has(b.lang) ? 0 : 1;
    if (aPref !== bPref) return aPref - bPref;
    if (a.lang === 'eng' && b.lang !== 'eng') return -1;
    if (b.lang === 'eng' && a.lang !== 'eng') return 1;
    return 0;
  });

  const perLangCount = new Map();
  const filtered = [];
  for (const sub of sorted) {
    if (prefSet.size > 0 && !prefSet.has(sub.lang)) continue;
    const count = perLangCount.get(sub.lang) || 0;
    if (count >= 4) continue;
    perLangCount.set(sub.lang, count + 1);
    filtered.push(sub);
    if (filtered.length >= 24) break;
  }

  // If preferred regional languages had no matches in the fetched list, still return available subs rather than nothing
  return filtered.length > 0 ? filtered : sorted.slice(0, 16);
}
