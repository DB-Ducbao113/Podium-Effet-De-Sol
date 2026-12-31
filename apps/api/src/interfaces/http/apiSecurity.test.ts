import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkerEnvironment } from "@peds/contracts";
import jolpicaHandler from "./jolpica";
import openF1Handler from "./openf1";

const environment: WorkerEnvironment = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "https://trusted.example",
  ASSETS: { fetch: async () => new Response("asset") },
};

afterEach(() => vi.restoreAllMocks());

describe("Cloudflare Fetch API security boundary", () => {
  it("rejects an arbitrary Jolpica path without fetching", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await jolpicaHandler(
      new Request("https://podium.example/api/jolpica?path=admin/secrets"),
      environment,
    );
    expect(response.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("accepts the legacy Jolpica path-query contract and caps page size", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response('{"MRData":{}}', {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const response = await jolpicaHandler(
      new Request(
        "https://podium.example/api/jolpica?path=ergast%2Ff1%2F2026%2Fresults.json&limit=999",
      ),
      environment,
    );
    expect(response.status).toBe(200);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("limit=100");
  });

  it("accepts the frontend Jolpica path contract", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response('{"MRData":{}}', {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const response = await jolpicaHandler(
      new Request(
        "https://podium.example/api/jolpica/ergast/f1/2025/sprint.json?offset=2",
      ),
      environment,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("max-age=300");
    expect(response.headers.get("Cache-Control")).toContain("s-maxage=900");
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain(
      "ergast/f1/2025/sprint.json",
    );
  });

  it("serves cached Jolpica payloads from Cloudflare Edge Cache without hitting upstream", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const cachedResponse = new Response('{"MRData":{"total":"1"}}', {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    const matchSpy = vi.fn().mockResolvedValue(cachedResponse);
    const putSpy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("caches", {
      default: { match: matchSpy, put: putSpy },
    });

    try {
      const response = await jolpicaHandler(
        new Request(
          "https://podium.example/api/jolpica?path=ergast%2Ff1%2F2026%2Fresults.json&limit=100&offset=0",
        ),
        environment,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("X-Cache")).toBe("EDGE-HIT");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(matchSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects unknown OpenF1 parameters without fetching", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await openF1Handler(
      new Request("https://podium.example/api/openf1/sessions?upstream=evil"),
      environment,
    );
    expect(response.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects parameters that are not supported by the selected OpenF1 endpoint", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const driversResponse = await openF1Handler(
      new Request(
        "https://podium.example/api/openf1?endpoint=drivers&year=2026",
      ),
      environment,
    );
    expect(driversResponse.status).toBe(400);
    await expect(driversResponse.json()).resolves.toEqual({
      error: "Unsupported parameter",
    });

    const sessionResultResponse = await openF1Handler(
      new Request(
        "https://podium.example/api/openf1?endpoint=session_result&session_key=11428&year=2026",
      ),
      environment,
    );
    expect(sessionResultResponse.status).toBe(400);
    await expect(sessionResultResponse.json()).resolves.toEqual({
      error: "Unsupported parameter",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("forwards only filters supported by the selected OpenF1 endpoint", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const response = await openF1Handler(
      new Request(
        "https://podium.example/api/openf1/drivers?session_key=11428&driver_number=12&limit=50",
      ),
      environment,
    );
    expect(response.status).toBe(200);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain(
      "drivers?session_key=11428&driver_number=12&limit=50",
    );
  });

  it("passes upstream OpenF1 4xx responses through instead of masking them as 503", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("No results found.", { status: 404 }),
      )
      .mockResolvedValueOnce(
        new Response("Bad request", { status: 400 }),
      );

    const notFound = await openF1Handler(
      new Request(
        "https://podium.example/api/openf1/session_result?session_key=999999",
      ),
      environment,
    );
    expect(notFound.status).toBe(404);
    await expect(notFound.json()).resolves.toEqual({
      error: "Upstream resource not found",
    });

    const badRequest = await openF1Handler(
      new Request(
        "https://podium.example/api/openf1/location?session_key=999999&date%3E%3D=not-a-date",
      ),
      environment,
    );
    expect(badRequest.status).toBe(400);
    await expect(badRequest.json()).resolves.toEqual({
      error: "Upstream request rejected",
    });
  });

  it("retries transient Jolpica 5xx failures before returning a response", async () => {
    let attempt = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      attempt += 1;
      if (attempt < 3) {
        return new Response("bad gateway", { status: 503 });
      }
      return new Response('{"MRData":{}}', {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const response = await jolpicaHandler(
      new Request(
        "https://podium.example/api/jolpica?path=ergast%2Ff1%2F2026%2Fresults.json&limit=100&offset=300",
      ),
      environment,
    );
    expect(response.status).toBe(200);
    expect(attempt).toBe(3);
  }, 10_000);

  it("caps OpenF1 page size before forwarding", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const response = await openF1Handler(
      new Request(
        "https://podium.example/api/openf1/sessions?limit=999999&meeting_key=123456",
      ),
      environment,
    );
    expect(response.status).toBe(200);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("limit=500");
  });

  it("allows the bounded session classification endpoint", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const response = await openF1Handler(
      new Request(
        "https://podium.example/api/openf1/session_result?session_key=9668&limit=100",
      ),
      environment,
    );
    expect(response.status).toBe(200);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain(
      "session_result?session_key=9668",
    );
  });

  it("rejects an untrusted browser origin", async () => {
    const response = await openF1Handler(
      new Request("https://podium.example/api/openf1/sessions", {
        headers: { Origin: "https://evil.example" },
      }),
      environment,
    );
    expect(response.status).toBe(403);
  });

  it("answers CORS preflight without contacting upstream", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await openF1Handler(
      new Request("https://podium.example/api/openf1/sessions", {
        method: "OPTIONS",
        headers: { Origin: "https://trusted.example" },
      }),
      environment,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://trusted.example",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns JSON for unsupported methods", async () => {
    const response = await openF1Handler(
      new Request("https://podium.example/api/openf1/sessions", {
        method: "POST",
      }),
      environment,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual({
      error: "Method not allowed",
    });
  });

  it("retries transient OpenF1 429 once on classification endpoints and never caches 429 in Edge Cache", async () => {
    const matchSpy = vi.fn().mockResolvedValue(undefined);
    const putSpy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("caches", {
      default: { match: matchSpy, put: putSpy },
    });

    try {
      let attempt = 0;
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        attempt += 1;
        if (attempt === 1) {
          return new Response('{"error":"rate-limited"}', {
            status: 429,
            headers: { "Retry-After": "0" },
          });
        }
        return new Response('[{"session_key":11428}]', {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });

      const okRes = await openF1Handler(
        new Request("https://podium.example/api/openf1?endpoint=sessions&year=2026&meeting_key=99101"),
        environment,
      );
      expect(okRes.status).toBe(200);
      expect(attempt).toBe(2);
      expect(putSpy).toHaveBeenCalledTimes(1);

      // Negative control: persistent 429 returns 429 and is NEVER written to Edge Cache.
      putSpy.mockClear();
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response('{"error":"rate-limited"}', {
          status: 429,
          headers: { "Retry-After": "0" },
        }),
      );
      const failRes = await openF1Handler(
        new Request("https://podium.example/api/openf1?endpoint=sessions&year=2026&meeting_key=99102"),
        environment,
      );
      expect(failRes.status).toBe(429);
      expect(putSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
