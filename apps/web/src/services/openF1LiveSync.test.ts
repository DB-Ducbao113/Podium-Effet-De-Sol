import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASELINE_CUTOFF_BY_SEASON } from '../data/championship/baselineCutoff';
import { CALENDAR_2026 } from '../data/championship/calendar';
import { DETAILED_RACE_RESULTS_2026 } from '../data/championship/detailedResults2026';
import { UNKNOWN_TEAM_ID } from '../types';
import { syncOpenF1LiveRaces2026 } from './openF1LiveSync';

// Pin the cutoff to round 22 so this test always exercises the next-round sync
// path even after the real 2026 snapshot advances to the final round 23.
vi.mock('../data/championship/baselineCutoff', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../data/championship/baselineCutoff')>();
  return {
    ...actual,
    BASELINE_CUTOFF_BY_SEASON: {
      ...actual.BASELINE_CUTOFF_BY_SEASON,
      2026: {
        ...actual.BASELINE_CUTOFF_BY_SEASON[2026],
        completedRounds: 22,
        final: false,
      },
    },
  };
});

const nextRound = BASELINE_CUTOFF_BY_SEASON[2026].completedRounds + 1;
const nextCalendarRound =
  CALENDAR_2026.find((gp) => gp.round === nextRound) ??
  CALENDAR_2026[CALENDAR_2026.length - 1]!;

function makeResultRows() {
  return [
    { position: 1, driver_number: 12, number_of_laps: 57, points: 25, duration: 5038.209, gap_to_leader: 0 },
    { position: 2, driver_number: 63, number_of_laps: 57, points: 18, duration: 5069.685, gap_to_leader: 31.476 },
    { position: 3, driver_number: 81, number_of_laps: 57, points: 15, duration: 5071.226, gap_to_leader: 33.017 },
    { position: 4, driver_number: 1, number_of_laps: 57, points: 12, gap_to_leader: 35.1 },
    { position: 5, driver_number: 16, number_of_laps: 57, points: 10, gap_to_leader: 38.4 },
    { position: 6, driver_number: 44, number_of_laps: 57, points: 8, gap_to_leader: 41.0 },
    { position: 7, driver_number: 3, number_of_laps: 57, points: 6, gap_to_leader: 44.2 },
    { position: 8, driver_number: 6, number_of_laps: 57, points: 4, gap_to_leader: 49.5 },
    { position: 9, driver_number: 55, number_of_laps: 57, points: 2, gap_to_leader: 55.1 },
    { position: 10, driver_number: 99, number_of_laps: 57, points: 1, gap_to_leader: '+1 lap' },
  ];
}

describe('syncOpenF1LiveRaces2026 resilience & mapping', () => {
  afterEach(() => vi.restoreAllMocks());

  it('falls back to direct read-only OpenF1 CORS when Worker proxy returns 429/503', async () => {
    const calls: { url: string; credentials?: RequestCredentials }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, credentials: init?.credentials });
      if (url.startsWith('/api/openf1')) {
        return new Response('{"error":"rate-limited"}', { status: 429 });
      }
      if (url.startsWith('https://api.openf1.org/v1/sessions')) {
        return new Response(
          JSON.stringify([
            {
              session_key: 11428,
              session_name: 'Race',
              date_start: '2026-11-29T16:00:00+00:00',
              date_end: '2026-11-29T18:00:00+00:00',
              location: nextCalendarRound.location,
              country_name: nextCalendarRound.country,
            },
            {
              session_key: 99999,
              session_name: 'Race',
              date_start: '2026-11-29T16:00:00+00:00',
              date_end: '2026-11-29T18:00:00+00:00',
              location: '',
              country_name: '',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://api.openf1.org/v1/session_result?session_key=11428')) {
        return new Response(JSON.stringify(makeResultRows()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('[]', { status: 404 });
    });

    const res = await syncOpenF1LiveRaces2026(DETAILED_RACE_RESULTS_2026);
    expect(res.success).toBe(true);
    expect(res.source).toBe('OpenF1 Direct Fallback');

    // First call tried Worker proxy; once 429 occurred, switched to direct CORS with credentials: 'omit'
    expect(calls[0]?.url).toContain('/api/openf1?endpoint=sessions');
    expect(calls[1]?.url).toBe('https://api.openf1.org/v1/sessions?year=2026');
    expect(calls[1]?.credentials).toBe('omit');
    expect(calls[2]?.url).toBe('https://api.openf1.org/v1/session_result?session_key=11428');
    expect(calls[2]?.credentials).toBe('omit');

    const synced = res.results.find((r) => r.round === nextCalendarRound.round);
    expect(synced?.status).toBe('completed');
    expect(synced?.entries[0]?.driverId).toBe('antonelli');
    expect(synced?.entries[0]?.points).toBe(25);
    // Unknown driver #99 must map to UNKNOWN_TEAM_ID, never 'mercedes'
    const unknownEntry = synced?.entries.find((e) => e.driverNumber === 99);
    expect(unknownEntry?.teamId).toBe(UNKNOWN_TEAM_ID);
    expect(unknownEntry?.status).toBe('+1 lap');
  });

  it('returns honest failure and preserves saved snapshot when both proxy and direct fail', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{"error":"unavailable"}', { status: 503 }),
    );
    const saved = DETAILED_RACE_RESULTS_2026;
    const res = await syncOpenF1LiveRaces2026(saved);
    expect(res.success).toBe(false);
    expect(res.results).toBe(saved);
    expect(res.source).toBe('Local saved snapshot');
  });
});
