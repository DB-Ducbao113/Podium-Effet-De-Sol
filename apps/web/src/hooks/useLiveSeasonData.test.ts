import { describe, expect, it } from 'vitest';
import { getCalendarBySeason, getRaceResults, getStandings } from '../data/championship';
import { BASELINE_CUTOFF_BY_SEASON } from '../data/championship/baselineCutoff';
import { recalculateStandingsFromRaces } from '../services/standingsEngine';
import type { DetailedRaceResult } from '../types';
import {
  mergeCalendarCompletion,
  mergeRaceSummaries,
  resolveLiveStandings,
} from './useLiveSeasonData';

const nextRound = BASELINE_CUTOFF_BY_SEASON[2026].completedRounds + 1;

const liveNextRace: DetailedRaceResult = {
  id: `race-2026-r${nextRound}-live`,
  season: 2026,
  round: nextRound,
  grandPrix: 'Qatar Grand Prix',
  officialName: 'Formula 1 Qatar Airways Qatar Grand Prix 2026',
  circuit: 'Lusail International Circuit',
  location: 'Lusail',
  country: 'Qatar',
  date: '2026-11-29',
  dataSource: 'OpenF1 Live Classification (Direct)',
  dataUpdatedAt: '2026-12-01',
  status: 'completed',
  lapsTotal: 57,
  winner: { driver: 'Andrea Kimi Antonelli', team: 'Mercedes', time: '1:23:58.209' },
  entries: [
    {
      position: 1,
      driverId: 'antonelli',
      driverName: 'Andrea Kimi Antonelli',
      driverCode: 'ANT',
      driverNumber: 12,
      teamId: 'mercedes',
      teamName: 'Mercedes',
      laps: 57,
      status: 'Finished',
      timeOrGap: '1:23:58.209',
      points: 25,
    },
    {
      position: 2,
      driverId: 'russell',
      driverName: 'George Russell',
      driverCode: 'RUS',
      driverNumber: 63,
      teamId: 'mercedes',
      teamName: 'Mercedes',
      laps: 57,
      status: 'Finished',
      timeOrGap: '+31.476s',
      points: 18,
    },
    {
      position: 3,
      driverId: 'piastri',
      driverName: 'Oscar Piastri',
      driverCode: 'PIA',
      driverNumber: 81,
      teamId: 'mclaren',
      teamName: 'McLaren',
      laps: 57,
      status: 'Finished',
      timeOrGap: '+33.017s',
      points: 15,
    },
  ],
};

describe('useLiveSeasonData merge helpers', () => {
  it('merges newly completed 2026 live races into summaries, calendar, and standings', () => {
    const staticResults = getRaceResults(2026);
    const mergedResults = mergeRaceSummaries(2026, staticResults, [liveNextRace]);
    const latest = mergedResults[mergedResults.length - 1];
    expect(latest?.round).toBe(nextRound);
    expect(latest?.podium.p1.driver).toBe('Andrea Kimi Antonelli');
    expect(latest?.podium.p2.driver).toBe('George Russell');
    expect(latest?.podium.p3.driver).toBe('Oscar Piastri');

    const staticCal = getCalendarBySeason(2026);
    const mergedCal = mergeCalendarCompletion(2026, staticCal, [liveNextRace]);
    const targetRound = mergedCal.find((gp) => gp.round === nextRound);
    if (targetRound) {
      expect(targetRound.status).toBe('completed');
    }

    const staticStandings = getStandings(2026);
    const recalc = recalculateStandingsFromRaces(
      2026,
      [liveNextRace],
      staticStandings.drivers,
      staticStandings.constructors,
    );
    const resolved = resolveLiveStandings(2026, staticStandings, recalc);
    const antBase = staticStandings.drivers.find((d) => d.driverId === 'antonelli')!.points;
    const antLive = resolved.drivers.find((d) => d.driverId === 'antonelli')!.points;
    expect(antLive).toBe(antBase + 25);
  });

  it('keeps 2024 and 2025 historical seasons immutable regardless of live data', () => {
    const static2024 = getStandings(2024);
    const static2025 = getStandings(2025);
    expect(resolveLiveStandings(2024, static2024, { drivers: [], constructors: [] })).toBe(
      static2024,
    );
    expect(resolveLiveStandings(2025, static2025, { drivers: [], constructors: [] })).toBe(
      static2025,
    );
    const results2024 = getRaceResults(2024);
    expect(mergeRaceSummaries(2024, results2024, [liveNextRace])).toHaveLength(results2024.length);
  });
});
