export function buildManifest({ isConfigured = false, baseUrl = '', addonName = '' } = {}) {
  const suffix = addonName ? ` (${addonName})` : '';
  const safeSlug = addonName ? addonName.toLowerCase().replace(/[^a-z0-9]+/g, '') : 'default';

  return {
    id: `com.theworldiwouldcreate.febshow.${safeSlug || 'default'}`,
    version: '1.0.0',
    name: `FebShow${suffix}`,
    description:
      `FebShow${suffix} — Unified FebBox + ShowBox Stremio addon with star-rated stream cards (5★ ORG to 1★ 360p) ` +
      'and automatic synchronized subtitles for movies & TV episodes.',
    logo: baseUrl ? `${baseUrl}/logo.png` : undefined,
    background: baseUrl ? `${baseUrl}/logo.png` : undefined,
    resources: ['stream', 'subtitles'],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'tmdb'],
    catalogs: [],
    behaviorHints: {
      configurable: true,
      configurationRequired: !isConfigured,
    },
  };
}
