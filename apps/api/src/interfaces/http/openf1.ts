import type { WorkerEnvironment } from "@peds/contracts";
import {
  boundedInteger,
  firstQueryValue,
  validateQueryShape,
} from "@peds/security";
import { ProxyUseCase } from "../../application/proxyUseCase";
import {
  OPENF1_CLASSIFICATION_POLICY,
  OPENF1_POLICY,
} from "../../domain/proxyPolicy";
import {
  corsHeaders,
  guardRequest,
  jsonResponse,
  queryFromUrl,
  sendResult,
} from "./shared";

const endpoints = new Set([
  "sessions",
  "session_result",
  "drivers",
  "location",
  "car_data",
  "position",
  "race_control",
  "meetings",
]);
const SHARED_PARAMETERS = ["endpoint", "limit", "offset"] as const;
const endpointParameters = new Map<string, ReadonlySet<string>>([
  [
    "sessions",
    new Set([...SHARED_PARAMETERS, "session_key", "meeting_key", "year"]),
  ],
  [
    "session_result",
    new Set([...SHARED_PARAMETERS, "session_key", "driver_number"]),
  ],
  [
    "drivers",
    new Set([
      ...SHARED_PARAMETERS,
      "session_key",
      "meeting_key",
      "driver_number",
    ]),
  ],
  [
    "location",
    new Set([
      ...SHARED_PARAMETERS,
      "session_key",
      "driver_number",
      "date>=",
      "date<=",
    ]),
  ],
  [
    "car_data",
    new Set([
      ...SHARED_PARAMETERS,
      "session_key",
      "driver_number",
      "date>=",
      "date<=",
    ]),
  ],
  [
    "position",
    new Set([
      ...SHARED_PARAMETERS,
      "session_key",
      "driver_number",
      "date>=",
      "date<=",
    ]),
  ],
  [
    "race_control",
    new Set([
      ...SHARED_PARAMETERS,
      "session_key",
      "meeting_key",
      "driver_number",
      "date>=",
      "date<=",
    ]),
  ],
  [
    "meetings",
    new Set([...SHARED_PARAMETERS, "meeting_key", "year"]),
  ],
]);
const proxy = new ProxyUseCase(OPENF1_POLICY);
const classificationProxy = new ProxyUseCase(OPENF1_CLASSIFICATION_POLICY);
const OPENF1_EDGE_CACHE_ENDPOINTS = new Set([
  "sessions",
  "session_result",
  "drivers",
  "meetings",
]);
const OPENF1_EDGE_CACHE_CONTROL =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=3600";

function getEdgeCache(): Cache | null {
  const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
  return cacheStorage?.default ?? null;
}

export default async function openF1Handler(
  request: Request,
  environment: WorkerEnvironment,
): Promise<Response> {
  const cors = corsHeaders(request, environment);
  if (cors instanceof Response) return cors;
  cors.set("Cache-Control", "public, s-maxage=12, stale-while-revalidate=60");
  const earlyResponse = guardRequest(request, cors);
  if (earlyResponse) return earlyResponse;

  const url = new URL(request.url);
  const query = queryFromUrl(url);
  const pathEndpoint = decodeURIComponent(
    url.pathname.slice("/api/openf1/".length),
  ).replace(/^\/+/, "");
  if (pathEndpoint) {
    if (query.endpoint !== undefined) {
      return jsonResponse(
        { error: "Endpoint must be specified once" },
        400,
        cors,
      );
    }
    query.endpoint = pathEndpoint;
  }

  const endpoint = firstQueryValue(query.endpoint).replace(/^\/+/, "");
  const allowedParameters = endpointParameters.get(endpoint);
  if (!endpoints.has(endpoint) || !allowedParameters) {
    return jsonResponse({ error: "Unsupported OpenF1 endpoint" }, 400, cors);
  }
  const shape = validateQueryShape(query, allowedParameters, 10);
  if (!shape.ok) return jsonResponse({ error: shape.reason }, 400, cors);

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (key === "endpoint" || key === "limit" || key === "offset") continue;
    const normalized = firstQueryValue(value);
    if (normalized) params.set(key, normalized);
  }
  if (query.limit !== undefined) {
    params.set("limit", String(boundedInteger(query.limit, 500, 500)));
  }
  if (query.offset !== undefined) {
    params.set("offset", String(boundedInteger(query.offset, 0, 10_000)));
  }

  const upstreamKey = params.toString()
    ? `${endpoint}?${params.toString()}`
    : endpoint;
  const useEdgeCache = OPENF1_EDGE_CACHE_ENDPOINTS.has(endpoint);
  if (useEdgeCache) {
    cors.set("Cache-Control", OPENF1_EDGE_CACHE_CONTROL);
  }
  const edgeCache = useEdgeCache ? getEdgeCache() : null;
  const edgeCacheKey = edgeCache
    ? new Request(
      `https://edge-cache.podiumeds.internal/openf1/${upstreamKey}`,
      { method: "GET" },
    )
    : null;

  if (edgeCache && edgeCacheKey) {
    try {
      const edgeHit = await edgeCache.match(edgeCacheKey);
      if (edgeHit) {
        const hitHeaders = new Headers(cors);
        hitHeaders.set("Content-Type", "application/json; charset=utf-8");
        hitHeaders.set("X-Content-Type-Options", "nosniff");
        hitHeaders.set("X-Cache", "EDGE-HIT");
        return new Response(edgeHit.body, {
          status: edgeHit.status,
          headers: hitHeaders,
        });
      }
    } catch {
      // Fall through to isolate cache + upstream.
    }
  }

  const activeProxy = useEdgeCache ? classificationProxy : proxy;
  const result = await activeProxy.execute(upstreamKey);
  const response = sendResult(result, cors);

  if (edgeCache && edgeCacheKey && result.status === 200) {
    try {
      const cacheable = new Response(response.clone().body, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": OPENF1_EDGE_CACHE_CONTROL,
        },
      });
      await edgeCache.put(edgeCacheKey, cacheable);
    } catch {
      // Ignore edge cache write failures.
    }
  }

  return response;
}
