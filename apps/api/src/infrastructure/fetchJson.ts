import type { ProxyPolicy } from '../domain/proxyPolicy';

export class UpstreamError extends Error {
  constructor(
    public readonly status: number,
    message = 'Upstream request failed',
    public readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number.parseInt(header, 10);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(seconds * 1000, 1500);
}

export async function fetchJson(
  url: string,
  policy: ProxyPolicy,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= policy.maximumRetries; attempt += 1) {
    try {
      const response = await fetcher(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'PODIUM-Effet-de-Sol/1.0' },
        signal: AbortSignal.timeout(policy.timeoutMs),
      });
      if (!response.ok) {
        const retryAfterMs =
          response.status === 429
            ? parseRetryAfterMs(response.headers?.get?.('Retry-After') ?? null)
            : undefined;
        throw new UpstreamError(response.status, 'Upstream request failed', retryAfterMs);
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      const retryable =
        !(error instanceof UpstreamError) ||
        error.status === 429 ||
        error.status >= 500;
      if (!retryable || attempt === policy.maximumRetries) break;
      const delayMs =
        error instanceof UpstreamError && error.retryAfterMs !== undefined
          ? error.retryAfterMs
          : 100 * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}
