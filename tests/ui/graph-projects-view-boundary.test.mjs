import { expect, it } from 'vitest';
import { createGraphProjectsView } from '../../ui/graph-projects-view.js';
import { collectText, FakeDocument, FakeElement, findAll, jsonResponse, section, waitFor } from './graph-ui-harness.mjs';

const AS_OF = '2026-10-10T00:00:00Z';

function project(id, name, goal) {
  return {
    id, name, goal, type: 'project', aliases: [], summary: null, tags: [],
    validFrom: null, validTo: null, active: true, digest: `sha256:${id}`,
    status: '進行中', participantCount: 0, accountableCount: 0,
  };
}

it.each([
  ['異なる名前', '西地区の整備'],
  ['同じ名前', '地区の整備'],
])('%sの2件を切り替えると、選択行・通知・概要がプロジェクトIDに従う', async (_, secondName) => {
  const east = project('project-east', '地区の整備', '東口を広げる');
  const west = project('project-west', secondName, '西口に屋根を設ける');
  const projects = [east, west];
  const detailPaths = [];
  const base = { status: 'ok', asOf: AS_OF, source: { dataDir: '/fixture', graphFormat: 2, authority: 'local_preview' } };
  const fetcher = async (path) => {
    if (path === '/api/graph/projects') return jsonResponse(200, { ...base, projects, absenceConfirmed: false });
    const item = projects.find(({ id }) => path === `/api/graph/projects/${id}`);
    if (!item) throw new Error(`Unexpected request: ${path}`);
    detailPaths.push(path);
    return jsonResponse(200, { ...base, project: item, participants: [] });
  };
  const root = new FakeElement('div');
  const rail = new FakeElement('div');
  const selected = [];
  const view = createGraphProjectsView({
    root, rail, document: new FakeDocument(), fetcher, autoLoad: false,
    now: () => new Date(AS_OF), onSelect: (id) => selected.push(id),
  });
  const rows = () => findAll(root, (node) => node.tagName === 'BUTTON' && node.className.includes('bb-ws-ledger-row'));
  const pressed = () => rows().map(({ attributes }) => [attributes['data-key'], attributes['aria-pressed']]);
  const railHead = () => findAll(rail, (node) => node.className.includes('bb-ws-rail-head'))[0];

  await view.load();
  expect(pressed()).toEqual([[east.id, 'true'], [west.id, 'false']]);
  expect(selected).toEqual([east.id]);
  expect(view.state.selectedId).toBe(east.id);
  expect(view.state.detail).toMatchObject({ id: east.id, state: 'ok' });
  expect(detailPaths).toEqual([`/api/graph/projects/${east.id}`]);
  expect(collectText(section(rail, '概要'))).toContain(east.goal);
  expect(collectText(section(rail, '概要'))).not.toContain(west.goal);

  rows()[1].dispatch('click');
  await waitFor(() => view.state.detail?.id === west.id && view.state.detail.state === 'ok');
  expect(pressed()).toEqual([[east.id, 'false'], [west.id, 'true']]);
  expect(selected).toEqual([east.id, west.id]);
  expect(view.state.selectedId).toBe(west.id);
  expect(detailPaths).toEqual([`/api/graph/projects/${east.id}`, `/api/graph/projects/${west.id}`]);
  expect(collectText(railHead())).toContain(secondName);
  expect(collectText(railHead())).toContain(west.id);
  const westSummary = collectText(section(rail, '概要'));
  expect(westSummary).toContain(west.goal);
  expect(westSummary).not.toContain(east.goal);

  rows()[0].dispatch('click');
  await waitFor(() => view.state.detail?.id === east.id && view.state.detail.state === 'ok');
  expect(pressed()).toEqual([[east.id, 'true'], [west.id, 'false']]);
  expect(selected).toEqual([east.id, west.id, east.id]);
  const eastSummary = collectText(section(rail, '概要'));
  expect(eastSummary).toContain(east.goal);
  expect(eastSummary).not.toContain(west.goal);
});
