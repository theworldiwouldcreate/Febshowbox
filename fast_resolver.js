import { resolveShowboxStreams } from './showbox.js';

const UPSTREAM_BUDGET_MS = 35000;

export async function resolveStreamsFast(params) {
  let timer;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve({
        streams: [],
        cleanTitle: String(params.stremioId || ''),
        debug: `Timed out after ${UPSTREAM_BUDGET_MS / 1000}s waiting on upstream`,
        timedOut: true,
      });
    }, UPSTREAM_BUDGET_MS);
  });

  try {
    return await Promise.race([resolveShowboxStreams(params), timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}
