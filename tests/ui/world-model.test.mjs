import { describe, expect, it, vi } from 'vitest';

// Resolve the host's workspace kit import used by world-exits, without mounting the view.
vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
import {
  PLAZA_RADIUS, focusIdsFor, judgmentText, layoutCities, liveSites, memoryLines,
  proofIndex, rowLabel, sameWorldSources, waitingLines, waitingQueueLines,
} from '../../ui/world/world-model.js';

describe('city layout', () => {
  const layout = (businesses) => layoutCities(businesses, [{ key: 'b' }, { key: 'a' }], (status) => status === 'shipped');

  it('leaves just the plaza when there are no businesses', () => {
    expect(layout([])).toEqual({ cities: [], sectors: [], extent: PLAZA_RADIUS });
  });

  it('uses host order and active sizes, alternates rings and centres each sector', () => {
    const business = (kind, ...statuses) => ({ kind, engagements: statuses.map((status) => ({ status })) });
    const a = business('a', 'open', 'open');
    const b = business('b', 'shipped', 'open');
    const other = business('b');
    const input = Object.freeze([a, b, other]);
    const { cities, sectors, extent } = layout(input);
    expect(cities.map((city) => city.business)).toEqual([b, other, a]);
    const [first, second, third] = cities;
    expect(first.size).toBe(second.size);
    expect(third.size).toBeGreaterThan(first.size);
    const radius = (city) => Math.hypot(city.x, city.z);
    expect(radius(second)).toBeGreaterThan(radius(first));
    expect(radius(second)).toBeGreaterThan(radius(third));
    expect(extent).toBeGreaterThan(radius(second));
    expect(sectors).toEqual([
      { kind: 'b', angle: (first.angle + second.angle) / 2 },
      { kind: 'a', angle: third.angle },
    ]);
  });
});

describe('judgment history', () => {
  const attempt = (id, day, extra = {}) => ({
    section: 'needs_human',
    proof: { decision_attempt_id: id, recorded_at: `2026-10-0${day}`, decision: { summary: id } },
    ...extra,
  });

  it('indexes only identified attempts and lists the newest three still waiting plus the remainder', () => {
    const latest = attempt('d', 4);
    latest.proof.interruption = { question_display_text: '続けますか？' };
    const proofs = proofIndex({ sections: {
      pending: [attempt('a', 1), latest, attempt('b', 2), attempt('c', 3), null, { proof: {} }],
      history: [attempt('e', 5, { answer: 'yes' }), attempt('f', 6, { conversation_moved_on_at: 'later' }),
        attempt('g', 7, { section: 'done' })],
      metadata: {},
    } });
    expect(proofs.size).toBe(7);
    expect(proofs.get('d')).toBe(latest);
    expect(waitingLines(proofs, (id) => '/history/' + id)).toMatchObject([
      { text: '続けますか？', link: { href: '/history/d' } },
      { text: 'c', link: { href: '/history/c' } },
      { text: 'b', link: { href: '/history/b' } },
      { summary: 'ほか1件の待っている判断', link: null },
    ]);
    expect(judgmentText(latest)).toBe('続けますか？（あなたを待っています）');
    expect(judgmentText(proofs.get('e'))).toBe('e（回答済み）');
    expect(judgmentText(proofs.get('f'))).toBe('f（会話で先に進んだ）');
  });

  it('preserves unknown reason codes and distinguishes unrecorded labels', () => {
    expect(rowLabel({ source: 'reason_code', label: 'new_code' })).toBe('new_code');
    expect(rowLabel({ source: 'unrecorded' })).toBe('種類の記録なし');
  });
});

describe('world notes', () => {
  it('distinguishes unreadable memory counts from a confirmed zero and a positive count', () => {
    const memory = (count) => memoryLines({
      status: 'partial', night: { status: 'not_applicable' }, candidates: { count }, review_href: '/review',
    });
    expect(memory(undefined)).toMatchObject([
      { tone: 'info', summary: '昨夜の記憶の整理：この組織では対象外' },
      { tone: 'warning', summary: '記憶の候補：読めない' },
    ]);
    expect(memory(0)[1]).toMatchObject({ tone: 'info', summary: null });
    expect(memory(2)[1]).toMatchObject({ tone: 'attention', link: { href: '/review' } });
    expect(memoryLines({ status: 'not_connected' })).toMatchObject([{ tier: 'constraint' }]);
  });

  it('omits empty queues, warns on invalid counts and only links supported destinations', () => {
    expect(waitingQueueLines({ status: 'available', queues: [
      { label: '空', count: 0 },
      { label: '未確認', count: -1 },
      { label: '確認', count: 1, href: 'file:///local' },
      { label: ' 承認 ', count: 2, href: '/review' },
    ] })).toMatchObject([
      { tone: 'warning', summary: '未確認：読めない', link: null },
      { summary: '確認 1件', link: null },
      { summary: '承認 2件', link: { href: '/review', label: '承認を開く' } },
    ]);
  });
});

describe('work selection', () => {
  const site = (task_id, status, open, purpose_label) => ({ task_id, work: { status, open }, purpose_label });
  const work = {
    status: 'ok', reads: { tasks: { state: 'complete' } }, summary: { gaps: { owner: ['a'] } },
    sites: [site('a', 'waiting', true, ' Ship '), site('b', 'done', false, 'Ship'),
      site('c', 'cancelled', false, 'Ship'), site('d', 'waiting', true, ' ')],
  };

  it('includes completed work on a street, excludes cancellations and keeps unlabelled work separate', () => {
    expect(focusIdsFor(work, { purpose: 'Ship' })).toEqual(['a', 'b']);
    expect(focusIdsFor(work, { purpose: null })).toEqual(['d']);
    expect(focusIdsFor(work, { status: 'waiting' })).toEqual(['a', 'd']);
    expect(focusIdsFor(work, { status: 'done' })).toEqual([]);
    expect(focusIdsFor(work, { kind: 'owner' })).toEqual(['a']);
    expect(focusIdsFor(work, { kind: 'missing' })).toEqual([]);
    expect(focusIdsFor(work, null)).toBeNull();
  });

  it('only exposes complete task reads and detects changes across snapshots', () => {
    const partial = { ...work, reads: { tasks: { state: 'partial' } } };
    expect(liveSites(work)).toBe(work.sites);
    expect(liveSites(partial)).toBeNull();
    expect(sameWorldSources(work, structuredClone(work))).toBe(true);
    expect(sameWorldSources(work, partial)).toBe(false);
  });
});
