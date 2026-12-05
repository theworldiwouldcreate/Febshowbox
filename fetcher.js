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

async function fetchJsonWithTimeout(url, ms = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/json',
      },
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchSubtitlesForMedia({ stremioType, imdbId, season, episode, preferredLangs = [] }) {
  if (!imdbId || !imdbId.startsWith('tt')) return [];

  const resourceType = stremioType === 'series' ? 'series' : 'movie';
  const hasEpisode = resourceType === 'series' && season != null && episode != null;
  const lookupId = hasEpisode ? `${imdbId}:${Number(season)}:${Number(episode)}` : imdbId;

  const cacheKey = `subs:v2:${resourceType}:${lookupId}`;
  let subs = subtitleCache.get(cacheKey);

  if (!subs) {
    // Keep literal colons in OpenSubtitles v3 path (encoding ':' as '%3A' causes 404s)
    const osUrl = `${OPENSUBS_V3_BASE}/${resourceType}/${lookupId}.json`;
    const wyzieUrl = hasEpisode
      ? `${WYZIE_BASE}?id=${encodeURIComponent(imdbId)}&season=${Number(season)}&episode=${Number(episode)}`
      : `${WYZIE_BASE}?id=${encodeURIComponent(imdbId)}`;

    const [osRes, wyzieRes] = await Promise.allSettled([
      fetchJsonWithTimeout(osUrl, 6000),
      fetchJsonWithTimeout(wyzieUrl, 6000),
    ]);

    const combined = [];
    const seenUrls = new Set();

    const osData = osRes.status === 'fulfilled' ? osRes.value : null;
    if (osData && Array.isArray(osData.subtitles)) {
      for (const s of osData.subtitles) {
        if (!s?.url || seenUrls.has(s.url)) continue;
        seenUrls.add(s.url);
        const lang = normalizeLangCode(s.lang);
        combined.push({
          id: String(s.id || `os-${lang}-${combined.length + 1}`),
          url: s.url,
          lang,
        });
      }
    }

    const wyzieData = wyzieRes.status === 'fulfilled' ? wyzieRes.value : null;
    if (Array.isArray(wyzieData)) {
      for (const item of wyzieData) {
        if (!item?.url || seenUrls.has(item.url)) continue;
        seenUrls.add(item.url);
        const lang = normalizeLangCode(item.language || item.lang);
        combined.push({
          id: String(item.id || `wyzie-${lang}-${combined.length + 1}`),
          url: item.url,
          lang,
        });
      }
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

  return filtered.length > 0 ? filtered : sorted.slice(0, 16);
}
