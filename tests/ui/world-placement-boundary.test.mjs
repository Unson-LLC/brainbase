import { describe, it, expect } from 'vitest';
import {
  WORLD_PLACEMENT_CONTRACT_VERSION,
  UNPLACED_REASON_TEXT,
  placeJudgment,
  groupJudgmentPlaces,
  districtLots,
  cityMeasures,
  skyAt,
  changesSince,
} from '../../ui/world/world-placement.js';

const before = '2026-01-30T23:59:59.999Z';
const at = '2026-01-31T00:00:00.000Z';
const after = '2026-01-31T00:00:00.001Z';

function judgment(recorded_at) {
  return { item: { proof: { recorded_at } } };
}

describe('judgment placement', () => {
  it('publishes distinct explanations for missing and unregistered workspaces', () => {
    expect(WORLD_PLACEMENT_CONTRACT_VERSION).toBe('brainbase.world-placement.v0');
    expect(UNPLACED_REASON_TEXT.workspace_unrecorded).toBe('作業した場所の記録が無い');
    expect(UNPLACED_REASON_TEXT.workspace_unregistered).toBe('作業した場所が、どの事業にも登録されていない');
  });

  it.each([undefined, null, 42, '', '  '])('treats %j as unrecorded', (workspace) => {
    expect(placeJudgment(workspace, [])).toEqual({ business: null, reason: 'workspace_unrecorded' });
  });

  it('prefers a registered repository over an earlier code match after trimming', () => {
    const owner = { code: 'studio', repositories: ['editor'] };
    expect(placeJudgment(' editor ', [{ code: 'editor' }, owner])).toEqual({
      business: owner, basis: 'repository',
    });
  });

  it('groups repository and code matches together and keeps each unplaced reason', () => {
    const places = [
      { workspace: 'editor' }, { workspace: 'unknown' }, { workspace: ' studio ' }, { id: 4 },
    ];
    expect(groupJudgmentPlaces(places, [{ code: 'studio', repositories: ['editor'] }])).toEqual({
      byBusiness: new Map([['studio', [
        { workspace: 'editor', basis: 'repository' },
        { workspace: ' studio ', basis: 'code' },
      ]]]),
      unplaced: [
        { workspace: 'unknown', reason: 'workspace_unregistered' },
        { id: 4, reason: 'workspace_unrecorded' },
      ],
    });
  });

  it('returns no groups or unplaced entries for an empty collection', () => {
    expect(groupJudgmentPlaces([], [])).toEqual({ byBusiness: new Map(), unplaced: [] });
  });
});

describe('district lots and city measures', () => {
  it('leaves the entire minimum grid to the landmark when there are no districts', () => {
    expect(districtLots(0)).toEqual({ cols: 2, cells: [] });
  });

  it.each([[1, 3, 8], [8, 3, 8], [9, 4, 12], [13, 5, 24]])(
    'fits %i districts outside the landmark in a grid of width %i',
    (count, width, capacity) => {
      const { cols, cells } = districtLots(count);
      expect(cols).toBe(width);
      expect(cells).toHaveLength(capacity);
      expect(new Set(cells.map(([x, z]) => [x, z].join(','))).size).toBe(capacity);
      for (const [x, z] of cells) expect(Math.max(Math.abs(x), Math.abs(z))).toBeGreaterThanOrEqual(2.2);
    },
  );

  it('allows lots exactly on the landmark boundary', () => {
    expect(districtLots(1, 4.4)).toEqual({
      cols: 2, cells: [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]],
    });
  });

  it('starts an empty city at its unlit base height', () => {
    expect(cityMeasures({}, { now: Date.parse(at) })).toEqual({
      open: 0, finished: 0, decisions: 0, judgments: 0, recent: 0, towerHeight: 3.2, lit: false,
    });
  });

  it('includes both ends of the default 30-day window and separates finished engagements', () => {
    const city = cityMeasures({
      engagements: [{ status: 'open' }, { status: 'done' }],
      activity: { decisions: 1 },
    }, {
      now: Date.parse(at),
      isFinished: (status) => status === 'done',
      judgments: [
        judgment('2025-12-31T23:59:59.999Z'), judgment('2026-01-01T00:00:00.000Z'),
        judgment(at), judgment(after), judgment('invalid'), {},
      ],
    });
    expect(city).toMatchObject({ open: 1, finished: 1, decisions: 1, judgments: 2, recent: 3, lit: true });
    expect(city.towerHeight).toBeCloseTo(6.4);
  });
});

describe('skyAt', () => {
  it.each([
    [4.99, 'night'], [5, 'dawn'], [6.99, 'dawn'], [7, 'day'],
    [16.99, 'day'], [17, 'dusk'], [18.99, 'dusk'], [19, 'night'],
  ])('selects the automatic phase at hour %s', (hour, phase) => {
    expect(skyAt(hour).phase).toBe(phase);
  });

  it.each(['day', 'dusk', 'night'])('respects fixed %s mode at dawn', (mode) => {
    expect(skyAt(5, mode).phase).toBe(mode);
  });
});

describe('changesSince', () => {
  it.each([null, undefined, 'invalid'])('returns null without a valid last visit (%j)', (visit) => {
    expect(changesSince(visit, [], new Map(), [])).toBeNull();
  });

  it('distinguishes a return visit with no changes from a first visit', () => {
    expect(changesSince('2026-01-31T09:00:00+09:00', [], new Map(), [])).toEqual({
      since: at, cities: [], plaza: [],
    });
  });

  it.each([
    [before, false], [at, false], [after, true], ['invalid', false],
  ])('reports only decisions, judgments and plaza records strictly after the visit (%s)', (time, changed) => {
    const businesses = [
      { code: 'decision', activity: { latest_decision_at: time } },
      { code: 'judgment' },
    ];
    const judgments = new Map([['judgment', [judgment(before), judgment(time)]]]);
    const rows = [{ key: 'hall', latest_recorded_at: time }];
    expect(changesSince(at, businesses, judgments, rows)).toEqual({
      since: at,
      cities: changed ? ['decision', 'judgment'] : [],
      plaza: changed ? ['hall'] : [],
    });
  });
});
