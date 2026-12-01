import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASELINE_CUTOFF_BY_SEASON } from '../data/championship/baselineCutoff';
import { DRIVER_STANDINGS_2026, CONSTRUCTOR_STANDINGS_2026 } from '../data/championship/standings';
import { DetailedRaceResult } from '../types';
import { normalizeDriverId, syncF1SeasonData } from './f1DataService';
import { recalculateStandingsFromRaces } from './standingsEngine';

const nextRoundAfterCutoff = BASELINE_CUTOFF_BY_SEASON[2026].completedRounds + 1;

describe('Jolpica driver ID normalization', () => {
  afterEach(() => vi.restoreAllMocks());

  it('bounds HTTP 503 retries and keeps the saved snapshot without claiming success', async () => {
    const saved: DetailedRaceResult[] = [{
      id: 'saved-round', season: 2026, round: 1, grandPrix: 'Saved race',
      officialName: 'Saved race', circuit: 'Saved circuit', date: '2026-03-01',
      status: 'completed', lapsTotal: 57, entries: [],
    }];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status: 503, headers: { 'Retry-After': '0' } }),
    );
    const result = await syncF1SeasonData(2026, saved);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.success).toBe(false);
    expect(result.results).toBe(saved);
    expect(result.source).toBe('Local saved snapshot');
  });
  it.each([
    ['kimi_antonelli', 'antonelli'],
    ['isack_hadjar', 'hadjar'],
    ['max_verstappen', 'verstappen'],
    ['arvid_lindblad', 'lindblad'],
    ['ryo_hirakawa', 'hirakawa'],
  ])('normalizes %s to the championship ID %s', (providerId, expectedId) => {
    expect(normalizeDriverId(providerId)).toBe(expectedId);
  });

  it('credits new race points to the existing driver and constructor standings', () => {
    const antonelliBase = DRIVER_STANDINGS_2026.find((d) => d.driverId === 'antonelli')!.points;
    const mercedesBase = CONSTRUCTOR_STANDINGS_2026.find((t) => t.teamId === 'mercedes')!.points;
    const race: DetailedRaceResult = {
      id: `race-2026-r${nextRoundAfterCutoff}-next-grand-prix`,
      season: 2026,
      round: nextRoundAfterCutoff,
      grandPrix: 'Next Grand Prix',
      officialName: 'Next Grand Prix 2026',
      circuit: 'Next Circuit',
      date: '29 Nov 2026',
      status: 'completed',
      lapsTotal: 57,
      entries: [
        {
          position: 1,
          driverId: normalizeDriverId('kimi_antonelli'),
          driverName: 'Andrea Kimi Antonelli',
          driverCode: 'ANT',
          teamId: 'mercedes',
          teamName: 'Mercedes',
          laps: 57,
          status: 'Finished',
          timeOrGap: '1:40:00.000',
          points: 25,
        },
      ],
    };

    const standings = recalculateStandingsFromRaces(
      2026,
      [race],
      DRIVER_STANDINGS_2026,
      CONSTRUCTOR_STANDINGS_2026,
    );

    expect(standings.drivers.find((driver) => driver.driverId === 'antonelli')?.points).toBe(
      antonelliBase + 25,
    );
    expect(standings.drivers.filter((driver) => driver.driverId === 'kimi_antonelli')).toHaveLength(
      0,
    );
    expect(standings.constructors.find((team) => team.teamId === 'mercedes')?.points).toBe(
      mercedesBase + 25,
    );
  });

  it('credits sprint-only results without counting them as Grand Prix wins or podiums', () => {
    const antonelliBase = DRIVER_STANDINGS_2026.find((d) => d.driverId === 'antonelli')!;
    const russellBase = DRIVER_STANDINGS_2026.find((d) => d.driverId === 'russell')!;
    const mercedesBase = CONSTRUCTOR_STANDINGS_2026.find((t) => t.teamId === 'mercedes')!;
    const sprintWeekend: DetailedRaceResult = {
      id: `race-2026-r${nextRoundAfterCutoff + 1}-abu-dhabi`,
      season: 2026,
      round: nextRoundAfterCutoff + 1,
      grandPrix: 'Abu Dhabi Grand Prix',
      officialName: 'Abu Dhabi Grand Prix 2026',
      circuit: 'Yas Marina Circuit',
      date: '06 Dec 2026',
      status: 'scheduled',
      lapsTotal: 58,
      entries: [],
      sprintEntries: [
        {
          position: 1,
          driverId: 'antonelli',
          driverName: 'Andrea Kimi Antonelli',
          driverCode: 'ANT',
          teamId: 'mercedes',
          teamName: 'Mercedes',
          laps: 19,
          status: 'Finished',
          timeOrGap: '30:00.000',
          points: 8,
        },
        {
          position: 2,
          driverId: 'russell',
          driverName: 'George Russell',
          driverCode: 'RUS',
          teamId: 'mercedes',
          teamName: 'Mercedes',
          laps: 19,
          status: 'Finished',
          timeOrGap: '+1.000s',
          points: 7,
        },
      ],
    };

    const standings = recalculateStandingsFromRaces(
      2026,
      [sprintWeekend],
      DRIVER_STANDINGS_2026,
      CONSTRUCTOR_STANDINGS_2026,
    );

    const antonelli = standings.drivers.find((driver) => driver.driverId === 'antonelli');
    const russell = standings.drivers.find((driver) => driver.driverId === 'russell');
    const mercedes = standings.constructors.find((team) => team.teamId === 'mercedes');

    expect(antonelli?.points).toBe(antonelliBase.points + 8);
    expect(antonelli?.wins).toBe(antonelliBase.wins);
    expect(antonelli?.podiums).toBe(antonelliBase.podiums);
    expect(russell?.points).toBe(russellBase.points + 7);
    expect(mercedes?.points).toBe(mercedesBase.points + 15);
    expect(mercedes?.wins).toBe(mercedesBase.wins);
    expect(mercedes?.podiums).toBe(mercedesBase.podiums);
  });

  it('paginates full 24-round x 22-driver (528-entry) Jolpica seasons beyond 500 entries', async () => {
    const totalEntries = 528;
    const allRaces = Array.from({ length: 24 }, (_, idx) => ({
      round: String(idx + 1),
      raceName: `Round ${idx + 1} Grand Prix`,
      date: '2026-12-06',
      Circuit: { circuitName: `Circuit ${idx + 1}`, Location: { locality: 'City', country: 'Country' } },
      Results: [
        {
          position: '1',
          points: '25',
          laps: '58',
          status: 'Finished',
          Time: { time: '1:30:00.000' },
          Driver: { driverId: 'kimi_antonelli', givenName: 'Andrea Kimi', familyName: 'Antonelli', code: 'ANT', permanentNumber: '12' },
          Constructor: { constructorId: 'mercedes', name: 'Mercedes' },
        },
      ],
    }));

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('sprint.json')) {
        return new Response(
          JSON.stringify({ MRData: { total: '0', RaceTable: { Races: [] } } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const offsetMatch = url.match(/offset=(\d+)/);
      const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
      const pageIndex = Math.floor(offset / 100);
      const slice = allRaces.slice(pageIndex * 4, (pageIndex + 1) * 4);
      return new Response(
        JSON.stringify({
          MRData: {
            total: String(totalEntries),
            limit: '100',
            offset: String(offset),
            RaceTable: { Races: slice },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const result = await syncF1SeasonData(2026, []);
    expect(result.success).toBe(true);
    expect(result.results).toHaveLength(24);
    expect(result.results[23]?.round).toBe(24);
    // 6 pages for results (offsets 0..500) + 1 page for sprint
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });
});
