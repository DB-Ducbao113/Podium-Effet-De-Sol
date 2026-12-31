import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BASELINE_CUTOFF_BY_SEASON } from "../../../data/championship/baselineCutoff";
import { DETAILED_RACE_RESULTS_2026 } from "../../../data/championship/detailedResults2026";
import {
  CONSTRUCTOR_STANDINGS_2026,
  DRIVER_STANDINGS_2026,
} from "../../../data/championship/standings";
import type { DetailedRaceResult } from "../../../types";

// Use a fixed synthetic post-cutoff round so this test never depends on the
// mutable real 2026 snapshot (which may already include the season finale).
vi.mock("../../../data/championship/baselineCutoff", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../data/championship/baselineCutoff")
    >();
  return {
    ...actual,
    BASELINE_CUTOFF_BY_SEASON: {
      ...actual.BASELINE_CUTOFF_BY_SEASON,
      2026: {
        ...actual.BASELINE_CUTOFF_BY_SEASON[2026],
        completedRounds: 23,
        final: false,
      },
    },
  };
});

vi.mock("../../../data/championship/calendar", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../data/championship/calendar")
    >();
  const lastRound = actual.CALENDAR_2026[actual.CALENDAR_2026.length - 1]!;
  const qatarFixture = {
    ...lastRound,
    round: 24,
    name: "Qatar Grand Prix",
    officialName: "Formula 1 Qatar Airways Qatar Grand Prix 2026",
    circuit: "Lusail International Circuit",
    location: "Lusail",
    country: "Qatar",
    countryCode: "QA",
    flag: "🇶🇦",
    dates: "18 – 20 Dec 2026",
    status: "scheduled" as const,
    sessions: {
      fp1: { name: "Practice 1", dateStr: "Fri 18 Dec", timeStr: "14:30", status: "scheduled" as const },
      fp2: { name: "Practice 2", dateStr: "Fri 18 Dec", timeStr: "18:00", status: "scheduled" as const },
      fp3: { name: "Practice 3", dateStr: "Sat 19 Dec", timeStr: "15:30", status: "scheduled" as const },
      qualifying: { name: "Qualifying", dateStr: "Sat 19 Dec", timeStr: "19:00", status: "scheduled" as const },
      race: { name: "Race", dateStr: "Sun 20 Dec", timeStr: "18:00", status: "scheduled" as const },
    },
  };
  const calendar2026 = [...actual.CALENDAR_2026, qatarFixture];
  return {
    ...actual,
    CALENDAR_2026: calendar2026,
    getCalendarBySeason: (
      season: Parameters<typeof actual.getCalendarBySeason>[0],
    ) => (season === 2026 ? calendar2026 : actual.getCalendarBySeason(season)),
  };
});

const originalConsoleError = console.error;
beforeAll(() => {
  vi.spyOn(console, "error").mockImplementation((msg, ...rest) => {
    if (
      typeof msg === "string" &&
      msg.includes("useLayoutEffect does nothing on the server")
    ) {
      return;
    }
    originalConsoleError(msg, ...rest);
  });
});
afterAll(() => vi.restoreAllMocks());

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("Live 2026 store wiring across all championship, directory & entity routes", () => {
  it("renders synced post-cutoff round points & race classification on Home, Season, Race, Teams, Drivers, and Dossiers", async () => {
    const nextRound = BASELINE_CUTOFF_BY_SEASON[2026].completedRounds + 1;
    const baseAntPoints = DRIVER_STANDINGS_2026.find(
      (d) => d.driverId === "antonelli",
    )!.points;
    const baseMercPoints = CONSTRUCTOR_STANDINGS_2026.find(
      (c) => c.teamId === "mercedes",
    )!.points;

    const liveRace: DetailedRaceResult = {
      id: `race-2026-r${nextRound}-qatar-live`,
      season: 2026,
      round: nextRound,
      grandPrix: "Qatar Grand Prix",
      officialName: "Formula 1 Qatar Airways Qatar Grand Prix 2026",
      circuit: "Lusail International Circuit",
      location: "Lusail",
      country: "Qatar",
      date: "2026-12-20",
      dataSource: "OpenF1 Live Classification (Direct)",
      dataUpdatedAt: "2026-12-21",
      status: "completed",
      lapsTotal: 57,
      winner: {
        driver: "Andrea Kimi Antonelli",
        team: "Mercedes",
        time: "1:23:58.209",
      },
      entries: [
        {
          position: 1,
          driverId: "antonelli",
          driverName: "Andrea Kimi Antonelli",
          driverCode: "ANT",
          driverNumber: 12,
          teamId: "mercedes",
          teamName: "Mercedes",
          laps: 57,
          status: "Finished",
          timeOrGap: "1:23:58.209",
          points: 25,
        },
        {
          position: 2,
          driverId: "russell",
          driverName: "George Russell",
          driverCode: "RUS",
          driverNumber: 63,
          teamId: "mercedes",
          teamName: "Mercedes",
          laps: 57,
          status: "Finished",
          timeOrGap: "+31.476s",
          points: 18,
        },
        {
          position: 3,
          driverId: "piastri",
          driverName: "Oscar Piastri",
          driverCode: "PIA",
          driverNumber: 81,
          teamId: "mclaren",
          teamName: "McLaren",
          laps: 57,
          status: "Finished",
          timeOrGap: "+33.017s",
          points: 15,
        },
      ],
    };

    const storageMap = new Map<string, string>([
      [
        "f1_detailed_results_v3",
        JSON.stringify({
          2024: [],
          2025: [],
          2026: [...DETAILED_RACE_RESULTS_2026, liveRace],
        }),
      ],
    ]);

    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, v),
      removeItem: (k: string) => storageMap.delete(k),
    });

    vi.resetModules();

    const [
      { StormAppShell },
      { StormHomeRoute },
      { StormRaceRoute, StormSeasonRoute },
      { StormDriversRoute, StormTeamsRoute },
      { StormDriverDetailRoute, StormTeamDetailRoute },
    ] = await Promise.all([
      import("../StormAppShell"),
      import("./StormHomeRoute"),
      import("./StormSeasonRoute"),
      import("./StormDirectoryRoute"),
      import("./StormEntityRoute"),
    ]);

    const renderAt = (path: string) =>
      renderToStaticMarkup(
        <MemoryRouter initialEntries={[path]}>
          <StormAppShell>
            <Routes>
              <Route path="/" element={<StormHomeRoute />} />
              <Route path="/season/:year" element={<StormSeasonRoute />} />
              <Route
                path="/season/:year/race/:round"
                element={<StormRaceRoute />}
              />
              <Route path="/teams" element={<StormTeamsRoute />} />
              <Route path="/teams/:teamId" element={<StormTeamDetailRoute />} />
              <Route path="/drivers" element={<StormDriversRoute />} />
              <Route
                path="/drivers/:driverId"
                element={<StormDriverDetailRoute />}
              />
            </Routes>
          </StormAppShell>
        </MemoryRouter>,
      );

    const expectedAntPoints = String(baseAntPoints + 25);
    const expectedMercPoints = String(baseMercPoints + 43);

    // 1. Homepage reflects updated leader points & latest Qatar GP
    const homeHtml = renderAt("/");
    expect(homeHtml).toContain(expectedAntPoints);
    expect(homeHtml).toContain("Qatar");

    // 2. /season/2026?tab=standings reflects updated driver & constructor points
    const standingsHtml = renderAt("/season/2026?tab=standings");
    expect(standingsHtml).toContain(expectedAntPoints);
    expect(standingsHtml).toContain(expectedMercPoints);

    // 3. /season/2026?tab=results&round=<nextRound> renders live classification
    const resultsHtml = renderAt(`/season/2026?tab=results&round=${nextRound}`);
    expect(resultsHtml).toContain("1:23:58.209");
    expect(resultsHtml).toContain("+31.476s");

    // 4. /season/2026/race/<nextRound> renders full race route without 404
    const raceHtml = renderAt(`/season/2026/race/${nextRound}`);
    expect(raceHtml).not.toContain("404 · RACE CLASSIFICATION NOT FOUND");
    expect(raceHtml).toContain("1:23:58.209");

    // 5. /teams and /drivers reflect updated live totals
    const teamsHtml = renderAt("/teams?season=2026");
    expect(teamsHtml).toContain(expectedMercPoints);

    const driversHtml = renderAt("/drivers?season=2026");
    expect(driversHtml.indexOf("Andrea Kimi Antonelli")).toBeGreaterThan(-1);
    expect(driversHtml.indexOf("Andrea Kimi Antonelli")).toBeLessThan(
      driversHtml.indexOf("George Russell"),
    );

    // 6. Entity dossiers (/teams/mercedes & /drivers/antonelli) reflect updated live totals
    const teamDetailHtml = renderAt("/teams/mercedes?season=2026");
    expect(teamDetailHtml).toContain(expectedMercPoints);

    const driverDetailHtml = renderAt("/drivers/antonelli?season=2026");
    expect(driverDetailHtml).toContain(expectedAntPoints);
  }, 15_000);
});
