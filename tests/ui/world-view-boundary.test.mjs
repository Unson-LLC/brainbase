import { afterEach, expect, it, vi } from 'vitest';
import { projectWorldFromGraph, projectWorldWork } from '../../src/world-extension.js';
import { createWorldView } from '../../ui/world/world-view.js';
import { FakeDocument, jsonResponse } from './world-canvas-harness.mjs';

vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
vi.mock('../../workspace-kit.js?capability=workspace-skeleton-v1', () => import('../../ui/workspace-kit.js'));
vi.mock('../../surface-cache.js', () => import('../../ui/surface-cache.js'));

const now = new Date('2026-10-09T06:00:00Z');
const graph = projectWorldFromGraph({
  entities: ['alpha', 'beta'].map((code) => ({ id: code, type: 'project', name: code, metadata: { code } })),
  edges: [],
}, now);
const empty = { state: 'complete', items: [] };
const work = Object.fromEntries(graph.businesses.map((business) => [business.code, projectWorldWork({
  business,
  tasks: { state: 'complete', read_at: now.toISOString(), items: [{
    id: 'task-' + business.code, title: 'Work in ' + business.code, status: 'pending', project_codes: [business.code],
  }] },
  persons: empty, decisions: empty, relations: empty,
}, { now })]));

async function fetcher(path) {
  if (path.endsWith('/businesses')) return jsonResponse(200, { ...graph, status: 'ok', source: { authority: 'local_graph' } });
  if (path.endsWith('/work-summary')) return jsonResponse(200, {
    status: 'ok', as_of: now.toISOString(),
    businesses: Object.fromEntries(Object.entries(work).map(([code, result]) => [code, result.summary])),
  });
  if (path.endsWith('/organization-judgments')) return jsonResponse(200, { status: 'unavailable', reason: 'judgment_journal_not_connected' });
  const code = path.match(/\/businesses\/(alpha|beta)\/work$/u)?.[1];
  return code ? jsonResponse(200, work[code]) : jsonResponse(404, {});
}

afterEach(() => vi.useRealTimers());

it.each([
  ['task details', '.bb-world-canvas-reset'],
  ['city selector', '.bb-world-canvas-city'],
])('clears the previous site, handles focus in %s and allows reselection across districts', async (source, target) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  const doc = new FakeDocument();
  const root = doc.createElement('main');
  const rail = doc.createElement('aside');
  doc.body.append(root, rail);
  const writes = [];
  const view = createWorldView({
    root, rail, document: doc, presentation: 'canvas', fetcher,
    selection: { read: () => ({ business: 'alpha', site: 'task-alpha' }), write: (value) => writes.push(value) },
  });
  try {
    root.querySelector('.bb-world-stage').setRect({ width: 900, height: 600 });
    const bubble = root.querySelector('.bb-world-canvas-task');
    const city = root.querySelector('.bb-world-canvas-city');
    await vi.waitFor(() => expect(bubble.textContent).toContain('Work in alpha'));
    expect(bubble.hidden).toBe(false);
    expect(writes.at(-1)).toEqual({ business: 'alpha', site: 'task-alpha' });

    // With WebGL unavailable the reset button is the canvas focus fallback.
    const origin = source === 'task details' ? bubble.querySelector('button') : city;
    origin.focus();
    expect(doc.activeElement).toBe(origin);
    city.value = 'beta';
    city.dispatch('change');
    expect(bubble.hidden).toBe(true);
    expect(doc.activeElement).toBe(root.querySelector(target));
    expect(writes.at(-1)).toEqual({ business: 'beta', site: null });

    const directory = () => root.querySelector('.bb-world-task-directory');
    await vi.waitFor(() => expect(directory()?.textContent).toContain('Work in beta'));
    expect(directory().textContent).not.toContain('Work in alpha');
    expect(doc.activeElement).toBe(root.querySelector(target));
    root.querySelector('.bb-world-canvas-edge').dispatch('click');
    const task = directory().querySelector('button');
    task.focus();
    task.dispatch('click');
    expect(writes.at(-1)).toEqual({ business: 'beta', site: 'task-beta' });
    expect(bubble.hidden).toBe(false);
    expect(bubble.textContent).toContain('Work in beta');
    expect(bubble.textContent).not.toContain('Work in alpha');
    expect(bubble.contains(doc.activeElement)).toBe(true);
  } finally {
    view.dispose();
  }
});
