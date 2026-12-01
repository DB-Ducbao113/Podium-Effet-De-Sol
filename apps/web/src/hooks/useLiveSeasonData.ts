import { useMemo } from "react";
import {
  getCalendarBySeason,
  getRaceResults,
  getStandings,
} from "../data/championship";
import { DETAILED_RACE_RESULTS_2024 } from "../data/championship/detailedResults2024";
import { DETAILED_RACE_RESULTS_2026 } from "../data/championship/detailedResults2026";
import { useChampionshipStore } from "../store/useChampionshipStore";
import type {
  ConstructorStanding,
  DetailedRaceResult,
  DriverStanding,
  GrandPrixRound,
  RaceResult,
  SeasonYear,
} from "../types";

export function toRaceResultSummary(
  race: DetailedRaceResult,
): RaceResult | null {
  if (race.status !== "completed" || !Array.isArray(race.entries) || race.entries.length < 3) {
    return null;
  }
  const [p1, p2, p3] = race.entries;
  if (!p1 || !p2 || !p3) return null;

  return {
    round: race.round,
    grandPrix: race.grandPrix,
    circuit: race.circuit,
    season: race.season,
    date: race.date,
    dataSource: race.dataSource,
    dataUpdatedAt: race.dataUpdatedAt,
    podium: {
      p1: {
        driver: p1.driverName,
        team: p1.teamName,
        time: p1.timeOrGap,
        points: p1.points,
      },
      p2: {
        driver: p2.driverName,
        team: p2.teamName,
        gap: p2.timeOrGap,
        points: p2.points,
      },
      p3: {
        driver: p3.driverName,
        team: p3.teamName,
        gap: p3.timeOrGap,
        points: p3.points,
      },
    },
    fastestLap: race.fastestLap ?? {
      driver: p1.driverName,
      team: p1.teamName,
      time: "—",
    },
  };
}

export function mergeRaceSummaries(
  season: SeasonYear,
  staticSummaries: readonly RaceResult[],
  liveDetailed?: readonly DetailedRaceResult[],
): RaceResult[] {
  if (season !== 2026 || !Array.isArray(liveDetailed) || liveDetailed.length === 0) {
    return [...staticSummaries];
  }

  const byRound = new Map<number, RaceResult>();
  for (const summary of staticSummaries) {
    byRound.set(summary.round, summary);
  }

  const maxStaticRound = staticSummaries.reduce(
    (max, item) => (item.round > max ? item.round : max),
    0,
  );

  for (const race of liveDetailed) {
    if (!race || race.isSynthesized) continue;
    const summary = toRaceResultSummary(race);
    if (!summary) continue;
    if (race.round > maxStaticRound || !byRound.has(race.round)) {
      byRound.set(race.round, summary);
    }
  }

  return [...byRound.values()].sort((a, b) => a.round - b.round);
}

export function mergeCalendarCompletion(
  season: SeasonYear,
  staticCalendar: readonly GrandPrixRound[],
  liveDetailed?: readonly DetailedRaceResult[],
): GrandPrixRound[] {
  if (season !== 2026 || !Array.isArray(liveDetailed) || liveDetailed.length === 0) {
    return [...staticCalendar];
  }

  const completedRounds = new Set(
    liveDetailed
      .filter((r) => r && !r.isSynthesized && r.status === "completed" && r.entries.length > 0)
      .map((r) => r.round),
  );

  if (completedRounds.size === 0) return [...staticCalendar];

  return staticCalendar.map((gp) => {
    if (!completedRounds.has(gp.round) || gp.status === "completed") {
      return gp;
    }
    return {
      ...gp,
      status: "completed" as const,
      sessions: {
        ...gp.sessions,
        race: gp.sessions.race
          ? { ...gp.sessions.race, status: "finished" as const }
          : gp.sessions.race,
      },
    };
  });
}

export function resolveLiveStandings(
  season: SeasonYear,
  staticStandings: ReturnType<typeof getStandings>,
  liveStandings?: {
    drivers: DriverStanding[];
    constructors: ConstructorStanding[];
  },
) {
  if (
    season !== 2026 ||
    !liveStandings?.drivers?.length ||
    !liveStandings?.constructors?.length
  ) {
    return staticStandings;
  }
  return {
    ...staticStandings,
    drivers: liveStandings.drivers,
    constructors: liveStandings.constructors,
  };
}

export function useLiveSeasonData(season: SeasonYear) {
  const liveStandings = useChampionshipStore(
    (s) => s.calculatedStandings[season],
  );
  const liveDetailed = useChampionshipStore((s) => s.detailedResults[season]);

  const standings = useMemo(
    () => resolveLiveStandings(season, getStandings(season), liveStandings),
    [liveStandings, season],
  );

  const detailedResults = useMemo<DetailedRaceResult[]>(() => {
    if (season === 2026 && Array.isArray(liveDetailed) && liveDetailed.length > 0) {
      return liveDetailed;
    }
    if (season === 2026) return DETAILED_RACE_RESULTS_2026;
    if (season === 2024) return DETAILED_RACE_RESULTS_2024;
    return Array.isArray(liveDetailed) ? liveDetailed : [];
  }, [liveDetailed, season]);

  const results = useMemo(
    () => mergeRaceSummaries(season, getRaceResults(season), detailedResults),
    [detailedResults, season],
  );

  const calendar = useMemo(
    () => mergeCalendarCompletion(season, getCalendarBySeason(season), detailedResults),
    [detailedResults, season],
  );

  const latestResult = useMemo<RaceResult | undefined>(
    () => results[results.length - 1],
    [results],
  );

  return {
    standings,
    results,
    detailedResults,
    calendar,
    latestResult,
  };
}
