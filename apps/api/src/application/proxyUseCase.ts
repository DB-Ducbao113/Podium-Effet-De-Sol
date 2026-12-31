import type { ProxyResult } from '@peds/contracts';
import type { ProxyPolicy } from '../domain/proxyPolicy';
import { BoundedCache } from '../infrastructure/boundedCache';
import { fetchJson, UpstreamError } from '../infrastructure/fetchJson';

export class ProxyUseCase {
  private readonly cache: BoundedCache<unknown>;
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(private readonly policy: ProxyPolicy) {
    this.cache = new BoundedCache(policy.maximumCacheEntries);
  }

  async execute(cacheKey: string): Promise<ProxyResult> {
    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && now - cached.storedAt < this.policy.cacheTtlMs) {
      return { status: 200, payload: cached.payload, cacheState: 'HIT' };
    }

    const existing = this.inflight.get(cacheKey);
    if (existing) return this.resolvePending(existing, cached, 'SHARED');

    const task = fetchJson(`${this.policy.origin}/${cacheKey}`, this.policy);
    this.inflight.set(cacheKey, task);
    try {
      const payload = await task;
      this.cache.set(cacheKey, payload);
      return { status: 200, payload, cacheState: 'MISS' };
    } catch (error) {
      return this.failureResult(error, cached);
    } finally {
      this.inflight.delete(cacheKey);
    }
  }

  private async resolvePending(
    pending: Promise<unknown>,
    cached: ReturnType<BoundedCache<unknown>['get']>,
    cacheState: 'SHARED',
  ): Promise<ProxyResult> {
    try {
      return { status: 200, payload: await pending, cacheState };
    } catch (error) {
      return this.failureResult(error, cached);
    }
  }

  private failureResult(
    error: unknown,
    cached: ReturnType<BoundedCache<unknown>['get']>,
  ): ProxyResult {
    const upstreamStatus =
      error instanceof UpstreamError ? error.status : undefined;
    const isRateLimited = upstreamStatus === 429;
    const isClientError =
      upstreamStatus !== undefined &&
      upstreamStatus >= 400 &&
      upstreamStatus < 500 &&
      !isRateLimited;

    // Only transient upstream failures (429/5xx) may be masked with stale data.
    // A 4xx response means the request itself is invalid or unknown and must
    // never be rewritten into a misleading 503 or answered from stale cache.
    if (
      !isClientError &&
      cached &&
      Date.now() - cached.storedAt < this.policy.staleMaxAgeMs
    ) {
      return {
        status: 200,
        payload: cached.payload,
        cacheState: 'STALE',
        warning: '110 - Response is stale',
      };
    }

    if (isRateLimited) {
      return { status: 429, payload: { error: 'rate-limited' } };
    }
    if (isClientError && upstreamStatus !== undefined) {
      return {
        status: upstreamStatus,
        payload: {
          error:
            upstreamStatus === 404
              ? 'Upstream resource not found'
              : 'Upstream request rejected',
        },
      };
    }
    return {
      status: 503,
      payload: { error: 'Upstream is temporarily unavailable' },
    };
  }
}
