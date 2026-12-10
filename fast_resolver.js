import { resolveShowboxStreams } from './showbox.js';

const UPSTREAM_BUDGET_MS = 22000; // Fail fast at 22s instead of hanging 60s+

export async function resolveStreamsFast(params) {
  let timer;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve({
        streams: [],
        cleanTitle: String(params.stremioId || ''),
        debug: `Upstream timed out after ${UPSTREAM_BUDGET_MS / 1000}s (FebBox/proxy congestion)`,
        timedOut: true,
      });
    }, UPSTREAM_BUDGET_MS);
  });

  try {
    const result = await Promise.race([
      resolveShowboxStreams(params),
      timeoutPromise,
    ]);
    return result;
  } finally {
    clearTimeout(timer);
  }
}
