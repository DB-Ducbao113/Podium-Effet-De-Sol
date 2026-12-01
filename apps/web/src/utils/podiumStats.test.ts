import { describe, expect, it } from 'vitest';
import { RACE_RESULTS_2026 } from '../data/championship/results';
import type { DetailedRaceResult, DetailedRaceResultEntry } from '../types';
import { driverPodiumResults, podiumForm, roundsWithResults } from './podiumStats';

const latestStatic = RACE_RESULTS_2026[RACE_RESULTS_2026.length - 1]!;
const latestRound = latestStatic.round;
const latestWinner = latestStatic.podium.p1.driver;

const entry = (
  position: number,
  driverId: string,
  driverName: string,
  points: number,
  timeOrGap: string,
): DetailedRaceResultEntry => ({
  position,
  driverId,
  driverName,
  driverCode: driverId.slice(0, 3).toUpperCase(),
  teamId: 'ferrari',
  teamName: 'Ferrari',
  laps: 57,
  status: 'Finished',
  timeOrGap,
  points,
});

const race = (
  round: number,
  entries: DetailedRaceResultEntry[],
  winnerTime = '1:30:00.000',
): DetailedRaceResult => ({
  id: `race-2026-r${round}`,
  season: 2026,
  round,
  grandPrix: `Round ${round} Grand Prix`,
  officialName: `Round ${round} Grand Prix`,
  circuit: `Round ${round} Circuit`,
  date: '01 Nov 2026',
  status: 'completed',
  lapsTotal: 57,
  winner: { driver: entries[0]?.driverName ?? '', team: 'Ferrari', time: winnerTime },
  entries,
});

describe('podiumStats podium sources', () => {
  it('falls back to published summaries when no detailed races exist', () => {
    const form = podiumForm(2026, [latestWinner]);
    expect(form).toHaveLength(5);
    expect(form[form.length - 1]).toEqual({ round: latestRound, position: 1, source: 'summary' });

    const results = driverPodiumResults(2026, [latestWinner]);
    expect(results[results.length - 1]?.round).toBe(latestRound);
    expect(results[results.length - 1]?.position).toBe(1);
    expect(results[results.length - 1]?.source).toBe('summary');
  });

  it('extends the last-five window with newer detailed rounds', () => {
    const next1 = latestRound + 1;
    const next2 = latestRound + 2;
    const races = [
      race(next1, [
        entry(1, 'leclerc', 'Charles Leclerc', 25, '1:30:00.000'),
        entry(2, 'hamilton', 'Lewis Hamilton', 18, '+3.200s'),
      ]),
      race(next2, [
        entry(1, 'hamilton', 'Lewis Hamilton', 25, '1:31:00.000'),
        entry(5, 'leclerc', 'Charles Leclerc', 10, '+22.000s'),
      ]),
    ];

    const form = podiumForm(2026, ['Charles Leclerc'], 5, races);
    expect(form.map((item) => item.round)).toEqual([
      latestRound - 2,
      latestRound - 1,
      latestRound,
      next1,
      next2,
    ]);
    expect(form[form.length - 2]).toEqual({ round: next1, position: 1, source: 'detailed' });
    expect(form[form.length - 1]).toEqual({ round: next2, position: null, source: 'detailed' });

    const results = driverPodiumResults(2026, ['Charles Leclerc'], 5, races);
    expect(results[results.length - 2]).toMatchObject({
      round: next1,
      position: 1,
      points: 25,
      gap: '1:30:00.000',
      source: 'detailed',
    });
    expect(results[results.length - 1]).toMatchObject({
      round: next2,
      position: null,
      points: null,
      gap: null,
      source: 'detailed',
    });
    expect(roundsWithResults(2026, races)).toBe(next2);
  });

  it('lets a detailed classification override the static summary for the same round', () => {
    const detailedLatest = race(latestRound, [
      entry(1, 'hamilton', 'Lewis Hamilton', 25, '1:30:00.000'),
      entry(4, 'winner_override', latestWinner, 12, '+14.000s'),
    ]);

    expect(podiumForm(2026, [latestWinner], 1, [detailedLatest])).toEqual([
      { round: latestRound, position: null, source: 'detailed' },
    ]);
    expect(driverPodiumResults(2026, [latestWinner], 1, [detailedLatest])[0]).toMatchObject({
      round: latestRound,
      position: null,
      points: null,
      source: 'detailed',
    });
    expect(roundsWithResults(2026, [detailedLatest])).toBe(latestRound);
  });

  it('ignores sprint-only shells that have no Grand Prix classification', () => {
    const sprintShell: DetailedRaceResult = {
      ...race(latestRound + 1, []),
      status: 'scheduled',
      entries: [],
      sprintEntries: [entry(1, 'leclerc', 'Charles Leclerc', 8, '')],
    };

    expect(podiumForm(2026, [latestWinner], 1, [sprintShell])).toEqual([
      { round: latestRound, position: 1, source: 'summary' },
    ]);
    expect(roundsWithResults(2026, [sprintShell])).toBe(latestRound);
  });
});