import { describe, expect, it, vi } from 'vitest';
import {
  createProjectKnowledgeWorkspace,
  normalizeProjectContext,
  renderProjectContext,
  projectKnowledgeEdges,
  projectKnowledgeEntities,
  projectKnowledgeUnknowns,
  projectKnowledgeRecordDirectory,
} from '../../ui/project-workspace.js';
import { buttonsNamed, collectText, control, findAll, section, FakeDocument } from './graph-ui-harness.mjs';

const project = {
  id: 'project-atlas',
  type: 'project',
  name: 'Atlas導入',
  aliases: [],
  summary: '導入を進める',
  tags: [],
  active: true,
  digest: 'sha256:project',
  goal: '導入を完了する',
  status: '進行中',
  validFrom: null,
  validTo: null,
};

const edge = (overrides = {}) => ({
  id: 'edge-person-atlas',
  relation: 'participates_in',
  meaning: '人物がプロジェクトに参加している',
  direction: 'incoming',
  fromId: 'person-a',
  toId: 'project-atlas',
  role: '進行管理',
  context: '週次の進行確認',
  active: true,
  provenance: { sourceKind: 'import', reference: { status: 'unresolved', sourceId: 'slack-1' } },
  counterpart: { id: 'person-a', type: 'person', name: '佐藤 花子', active: true, digest: 'sha256:person' },
  digest: 'sha256:edge',
  ...overrides,
});

describe('tabbed record explorer', () => {
  const recordDetail = () => detail({ overview: {
    directMaterials: { state: 'partial', total: 3, note: '本文は一部未取得です。', items: [{ id: 'doc-a', title: '導入資料', bodyState: 'unretrieved', contentAsOf: '2026-09-27T00:00:00Z', relation: '直接', relatedTaskId: 'task-a' }] },
    relatedMaterials: { state: 'unknown', items: [{ id: 'doc-a', title: '導入資料', bodyState: 'unknown' }] },
  } });
  const recordContext = () => normalizeProjectContext(project.id, { state: 'partial', sections: [
    { id: 'tasks', title: 'タスク', state: 'ok', items: [{ id: 'task-a', title: '一覧へ移さない仕事', kind: 'task' }] },
    { id: 'knowledge', title: '知識', state: 'partial', total: 4, message: '一部だけ取得しました。', source: '合成の出典', asOf: '2026-09-28T00:00:00Z', items: [{ id: 'record-a', title: '引き継ぎ手順', kind: 'policy', body: '既存の本文', relatedTaskId: 'task-a', relatedTaskIds: ['task-b'], provenance: { sourceKind: 'import' } }] },
    { id: 'glossary', title: '用語集', state: 'failed', message: '用語集を取得できません。', items: [] },
  ] });

  it('keeps supplied directory records distinct from Graph membership and retains read evidence', () => {
    const directory = projectKnowledgeRecordDirectory(recordDetail(), recordContext());
    expect(directory.map(record => record.id)).toEqual(['person-a', 'service-a', 'doc-a', 'record-a']);
    expect(directory.find(record => record.id === 'doc-a').directorySources).toHaveLength(2);
    expect(directory.find(record => record.id === 'doc-a').directorySources[0].item).toMatchObject({ bodyState: 'unretrieved', contentAsOf: '2026-09-27T00:00:00Z', relatedTaskId: 'task-a' });
    expect(directory.find(record => record.id === 'record-a')).toMatchObject({ category: 'knowledge', body: '既存の本文', relatedTaskIds: ['task-b'], provenance: { sourceKind: 'import' } });
    expect(projectKnowledgeEntities(recordDetail()).map(record => record.id)).toEqual(['project-atlas', 'person-a', 'service-a']);
  });

  it('uses five counted type controls and a common record row, preserving failures and partial totals', async () => {
    const mount = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn(), setFilter: vi.fn() }));
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), context: recordContext(), detailPresentation: 'tabs', mountGraph: mount, readEntity: async () => ({ state: 'failed' }) });
    view.setTab('graph'); await tick();
    expect(mount.mock.calls[0][1].nodes.map(node => node.id)).toEqual(['project-atlas', 'person-a', 'service-a']);
    const filters = findAll(view.element, node => node.attributes.role === 'group' && node.attributes['aria-label'] === '種類で絞り込む')[0];
    expect(filters.children.map(node => collectText(node))).toEqual(['すべて4', '人物1', '資料1', '判断', '知識1']);
    const rows = () => findAll(view.element, node => String(node.className).includes('bb-pkw-record-row'));
    expect(rows()).toHaveLength(4);
    expect(collectText(section(view.element, '情報を探す'))).not.toContain('一覧へ移さない仕事');
    const states = section(view.element, '情報を探す');
    expect(collectText(states)).toContain('一部取得');
    expect(collectText(states)).toContain('用語集を取得できません。');
    expect(collectText(states)).toContain('合成の出典');
    filters.children[2].dispatch('click');
    expect(rows()).toHaveLength(1); expect(collectText(rows()[0])).toContain('導入資料');
    expect(rows()[0].attributes['aria-label']).toBe('導入資料の詳細を取得して図に加える');
    const search = findAll(view.element, node => node.attributes.name === 'project-record-search')[0];
    search.value = '存在しない合成語'; search.dispatch('input');
    expect(rows()).toHaveLength(0); expect(collectText(section(view.element, '情報を探す'))).toContain('条件に一致する記録はありません。');
    view.destroy();
  });

  it('adds a directory-only ID only after a matching entity read succeeds and offers retry on failure', async () => {
    let fail = true;
    const readEntity = vi.fn(async () => fail ? { state: 'failed', message: '合成の読込失敗' } : { state: 'ok', payload: { entity: { id: 'doc-a', type: 'document', name: '導入資料', digest: 'synthetic-digest' }, incoming: [], outgoing: [] } });
    const mounts = [];
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), context: recordContext(), detailPresentation: 'tabs', mountGraph: (_canvas, options) => { mounts.push(options); return { destroy: vi.fn(), select: vi.fn() }; }, readEntity });
    view.setTab('graph'); await tick(); view.select('doc-a'); await tick(); await tick();
    expect(mounts.at(-1).nodes.some(node => node.id === 'doc-a')).toBe(false);
    expect(collectText(section(view.element, '選択した記録'))).toContain('合成の読込失敗');
    fail = false; buttonsNamed(section(view.element, '選択した記録'), '再試行')[0].dispatch('click'); await tick(); await tick();
    expect(mounts.at(-1).nodes.some(node => node.id === 'doc-a')).toBe(true);
    expect(mounts.at(-1).edges).toHaveLength(projectKnowledgeEdges(recordDetail()).length);
    expect(readEntity).toHaveBeenCalledTimes(2);
    expect(findAll(section(view.element, '選択した記録'), node => node.tagName === 'DETAILS')[0].open).toBe(true);
    view.destroy();
  });

  it('rejects a reader returning a different entity and leaves the graph unchanged', async () => {
    const mount = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn() }));
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), detailPresentation: 'tabs', mountGraph: mount, readEntity: async () => ({ state: 'ok', payload: { entity: { id: 'other-record', type: 'document', name: '別の資料' }, incoming: [], outgoing: [] } }) });
    view.setTab('graph'); await tick(); view.select('doc-a'); await tick(); await tick();
    expect(collectText(section(view.element, '選択した記録'))).toContain('表示しようとしたデータが、選択中のものと一致しません。');
    expect(mount.mock.calls.at(-1)[1].nodes.some(node => ['doc-a', 'other-record'].includes(node.id))).toBe(false);
    view.destroy();
  });

  it('refreshes directory items on context progress without remounting Sigma and keeps a root fallback', async () => {
    const doc = new FakeDocument(), mount = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn() }));
    const view = createProjectKnowledgeWorkspace({ document: doc, detail: detail(), context: { state: 'loading', sections: [] }, detailPresentation: 'tabs', mountGraph: mount });
    view.setTab('graph'); await tick();
    const canvas = findAll(view.element, node => String(node.className).includes('bb-pkw-find-canvas'))[0];
    view.setContext(recordContext());
    expect(mount).toHaveBeenCalledTimes(1);
    expect(findAll(view.element, node => String(node.className).includes('bb-pkw-find-canvas'))[0]).toBe(canvas);
    expect(collectText(section(view.element, '情報を探す'))).toContain('引き継ぎ手順');
    view.destroy();
    const fallback = createProjectKnowledgeWorkspace({ document: doc, detail: detail(), detailPresentation: 'tabs' });
    fallback.setTab('graph'); fallback.select('person-a');
    buttonsNamed(fallback.element, project.name)[0].dispatch('click');
    expect(collectText(section(fallback.element, '選択した記録'))).toContain(project.name);
    fallback.destroy();
  });

  it('keeps source body and explicit work references in the open record details without pretending a Graph read succeeded', () => {
    const onOpenTask = vi.fn();
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), context: recordContext(), detailPresentation: 'tabs', recordNavigation: { onOpenTask } });
    view.setTab('graph'); view.select('record-a');
    const selected = section(view.element, '選択した記録');
    expect(collectText(selected)).toContain('既存の本文');
    expect(collectText(selected)).toContain('このホストでは記録の詳細取得先が接続されていません。');
    expect(collectText(selected)).toContain('仕事ID task-b は未確認です。');
    const open = findAll(selected, node => node.tagName === 'DETAILS' && node.open);
    expect(open).toHaveLength(1);
    expect(collectText(open[0])).toContain('出典と状態');
    buttonsNamed(selected, '一覧へ移さない仕事')[0].dispatch('click');
    expect(onOpenTask).toHaveBeenCalledWith('task-a', project.id);
    view.destroy();
  });

  it('does not replace an active host tab when an earlier Graph read completes late', async () => {
    let resolve;
    const renderWork = vi.fn(({ document }) => document.createElement('div'));
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail(), detailPresentation: 'tabs', hostTabs: [{ id: 'work', label: '仕事と予定', render: renderWork }], readEntity: () => new Promise(done => { resolve = done; }) });
    view.setTab('graph'); view.select('person-a'); view.setTab('work');
    const calls = renderWork.mock.calls.length;
    resolve({ state: 'ok', payload: { entity: { id: 'person-a', type: 'person', name: '佐藤 花子', summary: '遅れて取得した要約' }, incoming: [], outgoing: [] } });
    await tick();
    expect(renderWork).toHaveBeenCalledTimes(calls);
    expect(findAll(view.element, node => node.attributes.role === 'tab' && node.attributes['aria-selected'] === 'true').map(node => node.textContent)).toEqual(['仕事と予定']);
    view.setTab('graph'); expect(view.getViewState().selectedId).toBe(project.id);
    view.select('person-a'); expect(collectText(section(view.element, '選択した記録'))).toContain('遅れて取得した要約');
    view.destroy();
  });

  it('keeps an existing canonical Graph task node while excluding work from the record directory', async () => {
    const task = { id: 'canonical-task', type: 'task', name: '正本Graphの仕事', digest: 'synthetic' };
    const mount = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn() }));
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail({ knowledge: { entities: [task], edges: [] } }), detailPresentation: 'tabs', mountGraph: mount });
    view.setTab('graph'); await tick();
    expect(mount.mock.calls[0][1].nodes.map(node => node.id)).toContain(task.id);
    expect(findAll(view.element, node => String(node.className).includes('bb-pkw-record-row')).map(node => collectText(node)).join('')).not.toContain(task.name);
    view.destroy();
  });

  it('shows only canonical project-incident relationships learned by a selected record read', async () => {
    const readEntity = async () => ({ state: 'ok', payload: {
      entity: { id: 'doc-a', type: 'document', name: '導入資料' }, outgoing: [
        { id: 'real-project-edge', relation: 'supports', direction: 'outgoing', counterpart: project, meaning: '正本に記録された直接の関係' },
        { id: 'other-project-edge', relation: 'supports', direction: 'outgoing', counterpart: { id: 'another-project', type: 'project', name: '別プロジェクト' }, meaning: '別プロジェクトだけの関係' },
      ], incoming: [],
    } });
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), detailPresentation: 'tabs', readEntity });
    view.setTab('graph'); view.select('doc-a'); await tick();
    const evidence = findAll(section(view.element, '選択した記録'), node => node.className === 'bb-pkw-evidence-list')[0];
    expect(collectText(evidence)).toContain('正本に記録された直接の関係');
    expect(collectText(evidence)).not.toContain('別プロジェクトだけの関係');
    view.destroy();
  });

  it('does not let a renderer clear a directory-only selection before its read completes', async () => {
    let resolve;
    const mountGraph = (_canvas, options) => ({ destroy: vi.fn(), select: id => options.onSelect(options.nodes.some(node => node.id === id) ? id : null) });
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), detailPresentation: 'tabs', mountGraph, readEntity: () => new Promise(done => { resolve = done; }) });
    view.setTab('graph'); await tick(); view.select('doc-a');
    expect(view.getViewState().selectedId).toBe('doc-a');
    resolve({ state: 'ok', payload: { entity: { id: 'doc-a', type: 'document', name: '導入資料' }, incoming: [], outgoing: [] } });
    await tick(); await tick();
    expect(view.getViewState().selectedId).toBe('doc-a');
    view.destroy();
  });

  it('restores a known context-only record and a keyboard root option without adding the project to the directory', () => {
    const first = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail(), context: recordContext(), detailPresentation: 'tabs' });
    first.setTab('graph'); first.select('record-a');
    const restored = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail(), context: recordContext(), detailPresentation: 'tabs', initialViewState: first.getViewState() });
    expect(restored.getViewState().selectedId).toBe('record-a');
    expect(collectText(section(restored.element, '選択した記録'))).toContain('既存の本文');
    const rootButton = findAll(restored.element, node => String(node.className).includes('bb-pkw-record-root-access'))[0];
    expect(rootButton.attributes['aria-hidden']).toBeUndefined(); rootButton.dispatch('click');
    expect(restored.getViewState().selectedId).toBe(project.id);
    expect(findAll(restored.element, node => String(node.className).includes('bb-pkw-record-row')).map(node => node.attributes['data-key'])).not.toContain(project.id);
    first.destroy(); restored.destroy();
  });

  it('keeps the Graph exit unavailable until the host confirms its canonical target', () => {
    let known = false;
    const onOpenGraph = vi.fn();
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail(), detailPresentation: 'tabs', recordNavigation: { onOpenGraph, canOpenGraph: () => known } });
    view.setTab('graph');
    const exit = () => buttonsNamed(view.element, '会社の正本で見る')[0];
    expect(exit().disabled).toBe(true);
    exit().dispatch('click'); expect(onOpenGraph).not.toHaveBeenCalled();
    known = true; view.setTab('overview'); view.setTab('graph');
    expect(exit().disabled).toBe(false);
    exit().dispatch('click'); expect(onOpenGraph).toHaveBeenCalledWith(project.id);
    view.destroy();
  });

  it('names the Graph exit 会社の正本で見る and gates only that exit, each calling its own host callback', () => {
    const onOpenKnowledge = vi.fn();
    const onOpenGraph = vi.fn();
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail(), detailPresentation: 'tabs', recordNavigation: { onOpenKnowledge, onOpenGraph, canOpenGraph: () => false } });
    view.setTab('graph');
    const exits = findAll(view.element, node => node.className === 'bb-pkw-record-exits')[0];
    const [knowledge, graph] = findAll(exits, node => node.tagName === 'BUTTON');
    expect([knowledge, graph].map(node => node.textContent)).toEqual(['知識で見る', '会社の正本で見る']);
    expect(graph.className).toBe(knowledge.className);
    expect(graph.className).toContain('bb-project-overview-link');
    expect([Boolean(knowledge.disabled), graph.disabled]).toEqual([false, true]);
    expect(graph.attributes['aria-disabled']).toBe('true');
    knowledge.dispatch('click'); graph.dispatch('click');
    expect(onOpenKnowledge.mock.calls).toEqual([[project.id]]);
    expect(onOpenGraph).not.toHaveBeenCalled();
    view.destroy();

    // A host without canOpenGraph gets an exit that always opens.
    const open = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail(), detailPresentation: 'tabs', recordNavigation: { onOpenGraph } });
    open.setTab('graph');
    buttonsNamed(open.element, '会社の正本で見る')[0].dispatch('click');
    expect(onOpenGraph.mock.calls).toEqual([[project.id]]);
    open.destroy();
  });

  it('keeps root relations compact while retaining edge evidence at the selected counterpart', () => {
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail(), detailPresentation: 'tabs' });
    view.setTab('graph');
    const selected = () => section(view.element, '選択した記録');
    expect(collectText(selected())).toContain('佐藤 花子');
    expect(collectText(selected())).not.toContain('週次の進行確認');
    view.select('person-a');
    expect(collectText(selected())).toContain('週次の進行確認');
    expect(collectText(selected())).toContain('進行管理');
    view.destroy();
  });

  it('preserves the camera and marks only newly read canonical nodes for reveal', async () => {
    const camera = { x: 0.7, y: 0.4, angle: 0.1, ratio: 0.6 };
    const mountGraph = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn(), getCameraState: () => camera }));
    const readEntity = async () => ({ state: 'ok', payload: { entity: { id: 'doc-a', type: 'document', name: '導入資料' }, incoming: [], outgoing: [] } });
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), detailPresentation: 'tabs', mountGraph, readEntity });
    view.setTab('graph'); await tick();
    expect(mountGraph.mock.calls[0][1]).toMatchObject({ freshNodeIds: ['person-a', 'service-a'], revealDelay: 80, revealStagger: 28, cameraState: null });
    view.select('doc-a'); await tick(); await tick();
    expect(mountGraph.mock.calls.at(-1)[1]).toMatchObject({ cameraState: camera, freshNodeIds: ['doc-a'] });
    view.setTab('overview'); view.setTab('graph'); await tick();
    expect(mountGraph.mock.calls.at(-1)[1]).toMatchObject({ freshNodeIds: ['person-a', 'service-a', 'doc-a'], cameraState: null, revealDelay: 80, revealStagger: 28 });
    expect(view.getViewState()).toMatchObject({ selectedId: project.id, graphSearch: '', graphType: '' });
    view.destroy();
  });

  it('renders object-shaped provenance as readable text in the 出典と状態 panel, never [object Object]', () => {
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), context: recordContext(), detailPresentation: 'tabs' });
    view.setTab('graph'); view.select('record-a');
    const open = findAll(section(view.element, '選択した記録'), node => node.tagName === 'DETAILS' && node.open);
    const text = collectText(open[0]);
    expect(text).toContain('出典と状態');
    expect(text).not.toContain('[object Object]');
    expect(text).toContain('import');
    view.destroy();
  });

  it('preserves materials without record IDs as selectable evidence without Graph reads or invented IDs', async () => {
    const materials = [{ title: 'IDなし資料', body: '残す本文A', source: '合成の出典A', bodyState: 'retrieved' }, { title: 'IDなし資料', body: '残す本文B', source: '合成の出典B' }];
    const anonymousDetail = items => detail({ overview: { directMaterials: { state: 'partial', total: 2, items } } });
    const readEntity = vi.fn();
    const mountGraph = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn() }));
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: anonymousDetail(materials), detailPresentation: 'tabs', readEntity, mountGraph });
    view.setTab('graph'); await tick();
    const entries = projectKnowledgeRecordDirectory(anonymousDetail(materials), null).filter(item => !item.id);
    expect(entries).toHaveLength(2); expect(entries[0].key).not.toBe(entries[1].key);
    expect(entries[0].type).toBe('document');
    const row = findAll(view.element, node => node.attributes['data-key'] === entries[0].key)[0]; row.dispatch('click');
    expect(collectText(section(view.element, '選択した記録'))).toContain('残す本文A');
    expect(collectText(section(view.element, '選択した記録'))).toContain('合成の出典A');
    expect(collectText(section(view.element, '選択した記録'))).toContain('対象のデータを確認できませんでした（ID不明）。');
    expect(readEntity).not.toHaveBeenCalled();
    expect(mountGraph.mock.calls[0][1].nodes.map(node => node.id)).toEqual(['project-atlas', 'person-a', 'service-a']);
    const state = { ...view.getViewState(), selectedId: 'person-a' };
    const restored = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: anonymousDetail([...materials].reverse()), detailPresentation: 'tabs', initialViewState: state, readEntity });
    expect(collectText(section(restored.element, '選択した記録'))).toContain('残す本文A');
    const replaced = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: anonymousDetail([{ ...materials[0], body: '別の本文' }]), detailPresentation: 'tabs', initialViewState: state, readEntity });
    expect(replaced.getViewState().selectedAnonymous).toBeNull();
    expect(replaced.getViewState().selectedId).toBe(project.id);
    expect(collectText(section(replaced.element, '選択した記録'))).not.toContain('別の本文');
    expect(readEntity).not.toHaveBeenCalled();
    view.destroy(); restored.destroy(); replaced.destroy();
  });

  it('shows retrieved positive counts without claiming complete totals and keeps unknown zero absent', () => {
    const completedDetail = detail({ project: { ...project, participantCount: 1 }, participantStatus: 'available', participantFreshness: 'fresh', overview: {
      directMaterials: { state: 'ok', total: 1, items: [{ id: 'doc-a', title: '資料' }] }, relatedMaterials: { state: 'ok', total: 0, items: [] },
    } });
    const context = state => normalizeProjectContext(project.id, { state: 'ok', sections: [
      { id: 'knowledge', title: '知識', state: 'ok', total: 1, items: [{ id: 'record-a', title: '既知の知識', kind: 'knowledge' }] },
      { id: 'glossary', title: '用語', state: 'ok', total: 0, items: [] },
      { id: 'decisions', title: '判断', state, total: 0, items: [] },
    ] });
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: completedDetail, context: context('loading'), detailPresentation: 'tabs' });
    view.setTab('graph');
    const labels = () => findAll(view.element, node => node.attributes.role === 'group' && node.attributes['aria-label'] === '種類で絞り込む')[0].children.map(node => collectText(node));
    expect(labels()).toEqual(['すべて4', '人物1', '資料1', '判断', '知識1']);
    expect(collectText(section(view.element, '情報を探す'))).toContain('総数未確認');
    view.setContext(context('ok'));
    expect(labels()).toEqual(['すべて4', '人物1', '資料1', '判断0', '知識1']);
    expect(collectText(section(view.element, '情報を探す'))).toContain('5件の記録・図に3件');
    for (const state of ['unknown', 'failed', 'partial', 'unavailable']) {
      view.setContext(context(state));
      expect(labels()[0]).toBe('すべて4'); expect(labels()[3]).toBe('判断');
      expect(collectText(section(view.element, '情報を探す'))).toContain('5件取得済み・総数未確認');
    }
    const stale = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: { ...completedDetail, participantFreshness: 'stale' }, context: context('ok'), detailPresentation: 'tabs' });
    stale.setTab('graph');
    expect(findAll(stale.element, node => node.attributes.role === 'group' && node.attributes['aria-label'] === '種類で絞り込む')[0].children.map(node => collectText(node))[1]).toBe('人物1');
    view.destroy(); stale.destroy();
  });

  it('keeps a partial envelope message and ignores an unavailable hidden type filter', () => {
    const context = normalizeProjectContext(project.id, { state: 'partial', message: '取得元の一部のみ読めました。', sections: [{ id: 'knowledge', title: '知識', state: 'ok', total: 0, items: [] }] });
    expect(context.message).toBe('取得元の一部のみ読めました。');
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail(), context, detailPresentation: 'tabs', initialViewState: { projectId: project.id, activeTab: 'graph', graphType: 'other' } });
    expect(view.getViewState().graphType).toBe('');
    expect(collectText(section(view.element, '情報を探す'))).toContain('取得元の一部のみ読めました。');
    view.destroy();
  });

  it('reads the previous canonical record again after an anonymous material selection and restoration', async () => {
    const payload = detail({ overview: { directMaterials: { state: 'ok', total: 1, items: [{ title: '匿名の資料', body: '既存資料本文' }] } } });
    const readEntity = vi.fn(async id => ({ state: 'ok', payload: { entity: { id, type: 'person', name: '佐藤 花子', summary: '正本から読み直した本文', digest: 'synthetic-current' }, incoming: [], outgoing: [] } }));
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: payload, detailPresentation: 'tabs', readEntity });
    view.setTab('graph'); view.select('person-a'); await tick();
    const anonymous = projectKnowledgeRecordDirectory(payload, null).find(record => !record.id);
    findAll(view.element, node => node.attributes['data-key'] === anonymous.key)[0].dispatch('click');
    const state = view.getViewState();
    view.select('person-a'); await tick();
    expect(readEntity).toHaveBeenCalledTimes(2);
    expect(collectText(section(view.element, '選択した記録'))).toContain('正本から読み直した本文');
    const restored = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: payload, detailPresentation: 'tabs', readEntity, initialViewState: state });
    expect(readEntity).toHaveBeenCalledTimes(2);
    restored.select('person-a'); await tick();
    expect(readEntity).toHaveBeenCalledTimes(3);
    expect(collectText(section(restored.element, '選択した記録'))).toContain('正本から読み直した本文');
    view.destroy(); restored.destroy();
  });

  it('returns to the root on type or search changes, cancelling an unfinished selection read', async () => {
    let resolve;
    const mountGraph = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn(), setFilter: vi.fn() }));
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), detailPresentation: 'tabs', mountGraph, readEntity: () => new Promise(done => { resolve = done; }) });
    view.setTab('graph'); await tick(); view.select('doc-a');
    const filters = findAll(view.element, node => node.attributes.role === 'group' && node.attributes['aria-label'] === '種類で絞り込む')[0];
    filters.children[1].dispatch('click');
    expect(view.getViewState().selectedId).toBe(project.id);
    resolve({ state: 'ok', payload: { entity: { id: 'doc-a', name: '導入資料', type: 'document' }, incoming: [], outgoing: [] } }); await tick();
    expect(mountGraph).toHaveBeenCalledTimes(1);
    view.select('person-a');
    const search = control(view.element, 'project-record-search'); search.value = '一致しない語'; search.dispatch('input');
    expect(view.getViewState()).toMatchObject({ selectedId: project.id, graphSearch: '一致しない語', graphType: 'person' });
    expect(collectText(section(view.element, '選択した記録'))).toContain(project.name);
    view.destroy();
  });

  it('resets an overview person jump while preserving camera and reveal phase through its readback', async () => {
    let resolve;
    const camera = { x: .7, y: .4, angle: 0, ratio: .8 };
    const phase = { nodes: [{ id: 'person-a', elapsed: 150, delay: 80 }], edges: [] };
    const mountGraph = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn(), getCameraState: () => camera, getRevealState: () => phase }));
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), detailPresentation: 'tabs', mountGraph, readEntity: () => new Promise(done => { resolve = done; }), initialViewState: { projectId: project.id, activeTab: 'graph', selectedId: project.id, graphSearch: '前の検索', graphType: 'material', graphCameraState: camera } });
    await tick();
    view.setContext(recordContext());
    expect(view.getViewState()).toMatchObject({ graphSearch: '前の検索', graphType: 'material', graphCameraState: camera });
    view.setTab('overview');
    findAll(view.element, node => node.attributes['aria-label'] === '佐藤 花子を「情報を探す」で開く')[0].dispatch('click');
    await tick();
    expect(view.getViewState()).toMatchObject({ selectedId: 'person-a', graphSearch: '', graphType: '' });
    expect(mountGraph.mock.calls.at(-1)[1]).toMatchObject({ cameraState: null, revealState: null, revealDelay: 80, revealStagger: 28 });
    resolve({ state: 'ok', payload: { entity: { id: 'person-a', type: 'person', name: '佐藤 花子' }, incoming: [], outgoing: [] } });
    await tick(); await tick();
    expect(mountGraph.mock.calls.at(-1)[1]).toMatchObject({ cameraState: camera, revealState: phase, revealDelay: 0, revealStagger: 0 });
    view.destroy();
  });

  it('projects only a host-confirmed canonical root identity while retaining raw audit evidence', async () => {
    const canonicalRoot = 'canonical-project-atlas';
    const response = { state: 'ok', payload: { entity: { id: 'doc-a', type: 'document', name: '導入資料' }, incoming: [], outgoing: [{ id: 'actual-doc-root-edge', relation: 'informs', fromId: 'doc-a', toId: canonicalRoot, direction: 'outgoing', digest: 'synthetic-edge-digest', provenance: { sourceKind: 'synthetic' }, counterpart: { id: canonicalRoot, type: 'project', name: project.name, digest: 'canonical-root-digest' } }] } };
    const original = JSON.stringify(response);
    for (const [presentation, resolved, expectedNodes, target] of [['tabs', canonicalRoot, 4, project.id], ['tabs', null, 5, canonicalRoot], ['tabs', 'another-canonical-project', 5, canonicalRoot], [undefined, canonicalRoot, 5, canonicalRoot]]) {
      const mountGraph = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn() }));
      const readEntity = vi.fn(async () => response);
      const resolver = vi.fn(() => resolved);
      const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: recordDetail(), detailPresentation: presentation, recordNavigation: { resolveProjectRecordId: resolver }, readEntity, mountGraph });
      view.setTab('graph'); await tick();
      const initialIds = mountGraph.mock.calls.at(-1)[1].nodes.map(node => node.id);
      view.select('doc-a'); await tick(); await tick();
      const options = mountGraph.mock.calls.at(-1)[1];
      expect(initialIds).toEqual(['project-atlas', 'person-a', 'service-a']);
      expect(options.nodes).toHaveLength(expectedNodes);
      expect(options.edges.find(edge => edge.id === 'actual-doc-root-edge')).toMatchObject({ source: 'doc-a', target, fromId: 'doc-a', toId: canonicalRoot, digest: 'synthetic-edge-digest', counterpart: { id: canonicalRoot } });
      if (presentation === 'tabs' && resolved === canonicalRoot) {
        expect(collectText(section(view.element, '選択した記録'))).toContain(canonicalRoot);
        view.select(canonicalRoot); expect(view.getViewState().selectedId).toBe(project.id);
        expect(readEntity).toHaveBeenCalledTimes(1);
        expect(resolver).toHaveBeenCalledWith(project.id);
      }
      expect(JSON.stringify(response)).toBe(original);
      view.destroy();
    }
  });
});

const detail = (overrides = {}) => ({
  project,
  participants: [edge()],
  relations: [edge({
    id: 'edge-service-atlas',
    relation: 'uses_custom_service',
    meaning: 'プロジェクトが独自サービスを利用する',
    direction: 'outgoing',
    fromId: 'project-atlas',
    toId: 'service-a',
    counterpart: { id: 'service-a', type: 'service', name: '決済基盤', active: true, digest: 'sha256:service' },
  })],
  asOf: '2026-09-28T00:00:00.000Z',
  source: { authority: 'local_graph' },
  ...overrides,
});

describe('project knowledge projection', () => {
  it('shows task context as compact rows while keeping other records detailed', () => {
    const context = normalizeProjectContext('project-atlas', { sections: [
      { id: 'tasks', title: 'タスク', state: 'ok', items: [{
        id: 'task-1', title: '導入確認', kind: 'task', status: '確認待ち', statusKind: 'wait',
        owner: '佐藤 花子', dueAt: '2026-09-30T00:00:00.000Z', summary: '一覧には長い説明を出さない',
        updatedAt: '2026-09-29', source: 'Slack',
      }] },
      { id: 'knowledge', title: '知識', state: 'ok', items: [{ id: 'record-1', title: '手順書', summary: '詳細を表示する' }] },
    ] });
    const onTaskOpen = vi.fn();
    const root = renderProjectContext(new FakeDocument(), context, { onTaskOpen });
    const task = section(root, 'タスク');
    const row = findAll(task, (node) => node.className === 'bb-pkw-context-task-row')[0];
    expect(row).toBeDefined();
    expect(collectText(row)).toContain('導入確認');
    expect(collectText(row)).toContain('佐藤 花子');
    expect(collectText(row)).toContain('9/30');
    expect(collectText(row)).toContain('確認待ち');
    expect(collectText(row)).not.toContain('一覧には長い説明を出さない');
    expect(collectText(row)).not.toContain('Slack');
    expect(findAll(row, (node) => node.className.includes('bb-pkw-context-task-wait'))).toHaveLength(2);
    buttonsNamed(row, '導入確認')[0].dispatch('click');
    expect(onTaskOpen).toHaveBeenCalledWith('task-1');
    expect(collectText(section(root, '知識'))).toContain('詳細を表示する');
  });

  it('keeps arbitrary entity and relation types in the accessible projection', () => {
    const result = projectKnowledgeEntities(detail({ knowledge: {
      entities: [{ id: 'doc-a', type: 'evidence_document', name: '導入計画', summary: '計画書' }],
      edges: [{ id: 'edge-doc', source: 'doc-a', target: 'project-atlas', relation: 'supports', label: '根拠' }],
    } }));
    expect(result.map((item) => [item.id, item.type])).toEqual([
      ['project-atlas', 'project'],
      ['person-a', 'person'],
      ['service-a', 'service'],
      ['doc-a', 'evidence_document'],
    ]);

    const edges = projectKnowledgeEdges(detail({ knowledge: {
      edges: [{ id: 'edge-doc', source: 'doc-a', target: 'project-atlas', relation: 'supports', label: '根拠' }],
    } }));
    expect(edges.map((item) => [item.id, item.source, item.target, item.label])).toContainEqual(['edge-doc', 'doc-a', 'project-atlas', '根拠']);
    expect(edges.find((item) => item.id === 'edge-service-atlas')).toMatchObject({
      source: 'project-atlas', target: 'service-a', label: 'uses_custom_service',
    });
  });

  it('does not turn missing decision records into a pending decision', () => {
    const unknowns = projectKnowledgeUnknowns(detail({ project: { ...project, goal: null, status: null } }));
    expect(unknowns).toContain('目的');
    expect(unknowns).toContain('状態');
    expect(unknowns.join('')).not.toContain('未決');
    expect(unknowns.join('')).not.toContain('判断待ち');
  });

  it('keeps supplementary sections explicit about unavailable and failed reads', () => {
    expect(normalizeProjectContext('project-atlas', null)).toMatchObject({ state: 'unavailable' });
    expect(normalizeProjectContext('project-atlas', { sections: [{ id: 'tasks', title: 'タスク', state: 'failed', message: '上流が停止中' }] })).toEqual({
      projectId: 'project-atlas',
      state: 'ok',
      sections: [{ id: 'tasks', title: 'タスク', state: 'failed', message: '上流が停止中', items: [] }],
    });
  });

  it('preserves a pending section in a bare progress snapshot', () => {
    expect(normalizeProjectContext('project-atlas', {
      sections: [
        { id: 'tasks', title: 'タスク', state: 'ok', items: [{ id: 'task-1', title: '確認' }] },
        { id: 'knowledge', title: '知識', state: 'loading', items: [] },
      ],
    })).toMatchObject({ projectId: 'project-atlas', state: 'loading' });
  });

  it('preserves detail identifiers and unknown state without inventing a zero', () => {
    const result = normalizeProjectContext('project-atlas', {
      state: 'ok',
      sections: [{
        id: 'tasks',
        title: '仕事',
        state: 'unknown',
        total: 38,
        items: [{
          id: 'task-1',
          title: '導入確認',
          body: '関係者に確認する',
          sourceRecordId: 'record-1',
          unknowns: ['期限'],
        }],
      }],
    });

    expect(result.sections[0]).toMatchObject({ state: 'unknown', total: 38 });
    expect(result.sections[0].items[0]).toMatchObject({
      id: 'task-1',
      body: '関係者に確認する',
      sourceRecordId: 'record-1',
      unknowns: ['期限'],
    });
  });
});

const fullEntity = (overrides = {}) => ({
  id: 'person-a',
  type: 'person',
  name: '佐藤 花子',
  aliases: [],
  summary: '一覧に表示する要約',
  digest: 'sha256:person-a',
  active: true,
  ...overrides,
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('project knowledge workspace lifecycle', () => {
  it('binds the loaded workspace to its project for first-data metrics', () => {
    const workspace = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail() });

    expect(workspace.element.attributes['data-project-id']).toBe('project-atlas');
    workspace.destroy();
  });

  it('uses an optional host overview projection before the existing context directory', () => {
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail({
        overview: {
          about: { definition: '正本の定義', owner: '責任者', finalApprover: '最終決裁', goal: '確認する' },
          checks: [{ id: 'check-1', title: '正本を確認', recordId: 'record-1' }],
          directMaterials: { state: 'ok', total: 1, items: [{ id: 'doc-1', title: '直接資料', bodyState: 'retrieved' }] },
          relatedMaterials: { state: 'ok', total: 0, items: [] },
        },
      }),
      context: { projectId: 'project-atlas', state: 'ok', sections: [{ id: 'tasks', title: '仕事', state: 'ok', items: [] }] },
    });
    const overview = findAll(workspace.element, (node) => String(node.className).split(' ').includes('bb-pkw-overview'))[0];
    const sections = findAll(overview, (node) => node.tagName === 'SECTION').map((node) => node.attributes['aria-label']);
    expect(sections.slice(0, 5)).toEqual([
      'このプロジェクトについて',
      '次に確認すること',
      'Atlas導入に直接紐づく資料',
      '関連資料',
      '項目別の一覧',
    ]);
    expect(findAll(overview, (node) => node.tagName === 'SECTION' && node.attributes['aria-label'] === '目的と現在地')).toHaveLength(0);
    workspace.destroy();
  });

  it('loads an overview-only material through Graph detail without inventing an edge', async () => {
    const mounts = [];
    const readEntity = vi.fn(async (id) => ({
      state: 'ok',
      payload: {
        entity: fullEntity({ id, type: 'evidence_document', name: '戦略資料', summary: '戦略資料の詳細' }),
        incoming: [],
        outgoing: [],
        asOf: '2026-10-01T00:00:00.000Z',
      },
    }));
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail({
        participants: [],
        relations: [],
        overview: {
          directMaterials: { state: 'ok', total: 1, items: [{ id: 'doc-strategy', title: '戦略資料', bodyState: 'retrieved' }] },
          relatedMaterials: { state: 'ok', total: 0, items: [] },
        },
      }),
      mountGraph: (_container, options) => {
        mounts.push(options);
        return { destroy: vi.fn(), select: vi.fn() };
      },
      readEntity,
    });

    buttonsNamed(workspace.element, '戦略資料')[0].dispatch('click');
    await tick();
    await tick();
    await tick();

    expect(readEntity).toHaveBeenCalledWith('doc-strategy');
    expect(collectText(section(workspace.element, '選択した記録'))).toContain('戦略資料の詳細');
    expect(mounts.at(-1)?.edges).toEqual([]);
    workspace.destroy();
  });

  it('does not mount Sigma while the overview is visible and destroys a late async mount', async () => {
    const mounts = [];
    let resolveMount;
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail(),
      mountGraph: (container, options) => {
        mounts.push({ container, options });
        return new Promise((resolve) => { resolveMount = resolve; });
      },
    });

    expect(mounts).toHaveLength(0);
    workspace.setTab('graph');
    await tick();
    expect(mounts).toHaveLength(1);

    workspace.setTab('overview');
    const lateHandle = { destroy: vi.fn() };
    resolveMount(lateHandle);
    await tick();
    expect(lateHandle.destroy).toHaveBeenCalledTimes(1);
    workspace.destroy();
  });

  it('updates a partial context without resetting the active graph surface', async () => {
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail(),
      mountGraph: (_container) => ({ destroy: vi.fn(), select: vi.fn() }),
    });
    workspace.setTab('graph');
    await tick();
    const canvas = findAll(workspace.element, (node) => String(node.className).includes('bb-pkw-graph-canvas'))[0];
    const graphTab = findAll(workspace.element, (node) => node.tagName === 'BUTTON' && node.textContent === '情報を探す')[0];
    expect(graphTab.attributes['aria-selected']).toBe('true');

    workspace.setContext({
      projectId: 'project-atlas',
      state: 'ok',
      sections: [{ id: 'tasks', title: 'タスク', state: 'ok', items: [{ id: 'task-1', title: '導入確認' }] }],
    });

    expect(findAll(workspace.element, (node) => String(node.className).includes('bb-pkw-graph-canvas'))[0]).toBe(canvas);
    expect(findAll(workspace.element, (node) => node.tagName === 'BUTTON' && node.textContent === '情報を探す')[0].attributes['aria-selected']).toBe('true');
    workspace.setTab('overview');
    const overview = findAll(workspace.element, (node) => String(node.className).split(' ').includes('bb-pkw-overview'))[0];
    expect(collectText(section(overview, '項目別の一覧'))).toContain('1件取得済み');
    expect(collectText(overview)).not.toContain('導入確認');
    workspace.destroy();
  });

  it('shows category counts without expanding every record on the overview', () => {
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail(),
      context: {
        projectId: 'project-atlas',
        state: 'ok',
        sections: [{
          id: 'tasks',
          title: 'タスク',
          state: 'ok',
          items: [{ id: 'task-1', title: '導入確認', summary: '最初に確認する作業' }],
        }],
      },
    });

    const overview = findAll(workspace.element, (node) => String(node.className).split(' ').includes('bb-pkw-overview'))[0];
    const directory = section(overview, '項目別の一覧');
    expect(directory).toBeDefined();
    expect(collectText(directory)).toContain('タスク1件取得済み');
    expect(collectText(directory)).toContain('総数未確認');
    expect(collectText(directory)).toContain('判断件数未確認未接続');
    expect(collectText(overview)).not.toContain('最初に確認する作業');
    workspace.destroy();
  });

  it('routes from the dense overview to work and record details by canonical IDs', () => {
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail(),
      context: {
        projectId: 'project-atlas',
        state: 'ok',
        sections: [
          {
            id: 'tasks',
            title: '仕事',
            state: 'ok',
            total: 38,
            items: [{
              id: 'task-1',
              title: '導入確認',
              status: '進行中',
              owner: '佐藤 花子',
              sourceRecordId: 'record-1',
              summary: '最初に確認する作業',
            }],
          },
          {
            id: 'records',
            title: '記録',
            state: 'ok',
            items: [{
              id: 'record-1',
              title: '導入会議メモ',
              kind: 'record',
              summary: '決まったこと',
              updatedAt: '2026-09-28T01:00:00.000Z',
            }],
          },
        ],
      },
    });

    buttonsNamed(workspace.element, 'すべて見る')[0].dispatch('click');
    expect(section(workspace.element, '仕事一覧')).toBeDefined();
    expect(collectText(section(workspace.element, '仕事一覧'))).toContain('導入確認');

    buttonsNamed(workspace.element, '導入確認')[0].dispatch('click');
    const workDetail = section(workspace.element, '仕事詳細');
    expect(workDetail).toBeDefined();
    expect(collectText(workDetail)).toContain('関連記録');
    expect(collectText(workDetail)).toContain('record-1');

    buttonsNamed(workDetail, 'record-1')[0].dispatch('click');
    const recordDetail = section(workspace.element, '記録詳細');
    expect(recordDetail).toBeDefined();
    expect(collectText(recordDetail)).toContain('導入会議メモ');
    expect(collectText(recordDetail)).toContain('関連する仕事');

    buttonsNamed(recordDetail, '導入確認')[0].dispatch('click');
    expect(section(workspace.element, '仕事詳細')).toBeDefined();
    workspace.destroy();
  });

  it('opens separate category lists, pages through records, and returns from a detail', () => {
    const records = Array.from({ length: 21 }, (_, index) => ({
      id: `decision-${index + 1}`,
      title: `判断 ${index + 1}`,
      status: index === 20 ? '確定' : '検討中',
      summary: `判断の要点 ${index + 1}`,
    }));
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail(),
      context: { projectId: 'project-atlas', state: 'ok', sections: [
        { id: 'tasks', title: 'タスク', state: 'ok', total: 0, items: [] },
        { id: 'decisions', title: '判断', state: 'ok', total: 30, items: records },
        { id: 'knowledge', title: '知識', state: 'ok', items: [{ id: 'knowledge-1', title: '手順書' }] },
        { id: 'glossary', title: '用語集', state: 'failed', message: '読取失敗', items: [] },
      ] },
    });
    const overview = findAll(workspace.element, (node) => String(node.className).split(' ').includes('bb-pkw-overview'))[0];
    expect(collectText(section(overview, '項目別の一覧'))).toContain('30件 · 21件取得済み · 続き未取得');
    expect(collectText(section(overview, '項目別の一覧'))).toContain('タスク0件 · 0件取得済み該当項目なし');
    expect(collectText(section(overview, '項目別の一覧'))).toContain('用語集件数未確認読み取り失敗');
    expect(collectText(overview)).not.toContain('判断 21');
    buttonsNamed(overview, '一覧を見る')[1].dispatch('click');
    const list = section(workspace.element, '判断一覧');
    const rows = () => findAll(list, (node) => node.tagName === 'LI' && String(node.className).includes('bb-pkw-dense-item'));
    expect(rows()).toHaveLength(16);
    expect(collectText(list)).toContain('表示 1–16件');
    expect(collectText(list)).toContain('総数 30件（続き未取得）');
    expect(collectText(rows()[0])).not.toContain('判断の要点 1');
    buttonsNamed(list, '次へ')[0].dispatch('click');
    expect(rows()).toHaveLength(5);
    expect(collectText(list)).toContain('表示 17–21件');
    buttonsNamed(list, '判断 21')[0].dispatch('click');
    const detailPanel = section(workspace.element, '記録詳細');
    expect(collectText(detailPanel)).toContain('判断の要点 21');
    buttonsNamed(detailPanel, '← 判断一覧')[0].dispatch('click');
    const returnedList = section(workspace.element, '判断一覧');
    expect(returnedList).toBeDefined();
    expect(collectText(returnedList)).toContain('表示 17–21件');
    expect(findAll(returnedList, (node) => node.tagName === 'LI' && String(node.className).includes('bb-pkw-dense-item'))).toHaveLength(5);
    workspace.destroy();
  });

  it('filters dense work rows by owner and due state, then caps the first page', () => {
    const items = Array.from({ length: 18 }, (_, index) => ({
      id: `task-${index + 1}`,
      title: `導入確認 ${index + 1}`,
      owner: index === 17 ? '鈴木 次郎' : '佐藤 花子',
      dueAt: index % 2 === 0 ? '2026-09-30T00:00:00.000Z' : null,
    }));
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail(),
      context: {
        projectId: 'project-atlas',
        state: 'ok',
        sections: [{ id: 'tasks', title: '仕事', state: 'ok', total: 18, items }],
      },
    });
    buttonsNamed(workspace.element, 'すべて見る')[0].dispatch('click');
    const rows = () => findAll(workspace.element, (node) => node.tagName === 'DIV' && node.attributes.role === 'listitem' && String(node.className).includes('bb-pkw-work-row'));
    expect(rows()).toHaveLength(16);
    expect(collectText(workspace.element)).toContain('表示 1–16件');
    buttonsNamed(workspace.element, '次へ')[0].dispatch('click');
    expect(rows()).toHaveLength(2);
    expect(collectText(workspace.element)).toContain('表示 17–18件');
    expect(collectText(rows()[1])).toContain('導入確認 18');

    const owner = control(workspace.element, 'work-owner');
    owner.value = '鈴木 次郎';
    owner.dispatch('change');
    expect(rows()).toHaveLength(1);

    const due = control(workspace.element, 'work-due');
    due.value = 'missing';
    due.dispatch('change');
    expect(rows()).toHaveLength(1);
    expect(collectText(rows()[0])).toContain('導入確認 18');
    workspace.destroy();
  });

  it('keeps the search focused when more context arrives', () => {
    class FocusDocument extends FakeDocument {
      createElement(tagName) {
        const element = super.createElement(tagName);
        element.getAttribute = (name) => element.attributes[name] ?? null;
        element.contains = (target) => findAll(element, (node) => node === target).length > 0;
        element.closest = (selector) => {
          for (let node = element; node; node = node.parentNode) {
            if (selector === '.bb-pkw-work-controls' && String(node.className).split(' ').includes('bb-pkw-work-controls')) return node;
          }
          return null;
        };
        element.querySelector = (selector) => {
          const name = /^\[name="([^"]+)"\]$/.exec(selector)?.[1];
          return name ? findAll(element, (node) => node.attributes.name === name)[0] : null;
        };
        element.focus = () => { this.activeElement = element; };
        element.setSelectionRange = (start, end) => { element.selectionStart = start; element.selectionEnd = end; };
        return element;
      }
    }
    const document = new FocusDocument();
    const context = { projectId: 'project-atlas', state: 'ok', sections: [{
      id: 'tasks', title: 'タスク', state: 'ok', items: [{ id: 'task-1', title: '導入確認' }],
    }] };
    const workspace = createProjectKnowledgeWorkspace({ document, detail: detail(), context });
    buttonsNamed(workspace.element, 'すべて見る')[0].dispatch('click');
    const search = control(workspace.element, 'work-search');
    search.value = '導入';
    search.dispatch('input');
    search.focus();
    search.setSelectionRange(2, 2);

    workspace.setContext({ ...context, sections: [{ ...context.sections[0], items: [
      ...context.sections[0].items,
      { id: 'task-2', title: '導入準備' },
    ] }] });

    const nextSearch = control(workspace.element, 'work-search');
    expect(nextSearch).not.toBe(search);
    expect(nextSearch.value).toBe('導入');
    expect(document.activeElement).toBe(nextSearch);
    expect([nextSearch.selectionStart, nextSearch.selectionEnd]).toEqual([2, 2]);
    expect(collectText(section(workspace.element, '仕事一覧'))).toContain('条件一致 2件');
    workspace.destroy();
  });

  it('shows an unknown context state on the dense overview without treating it as zero', () => {
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail(),
      context: {
        projectId: 'project-atlas',
        state: 'unknown',
        message: '補足データの取得時点を確認できません。',
        sections: [],
      },
    });

    const overview = findAll(workspace.element, (node) => String(node.className).split(' ').includes('bb-pkw-overview'))[0];
    const text = collectText(overview);
    expect(text).toContain('未確認');
    expect(text).toContain('補足データの取得時点を確認できません。');
    expect(text).not.toContain('仕事0件');
    workspace.destroy();
  });

  it('distinguishes a missing task section from a confirmed empty task section in today actions', () => {
    const document = new FakeDocument();
    const context = { projectId: 'project-atlas', state: 'ok', sections: [] };
    const workspace = createProjectKnowledgeWorkspace({ document, detail: detail(), context });

    let today = collectText(section(workspace.element, '今日判断・対応すること'));
    expect(today).toContain('未確認');
    expect(today).not.toContain('表示できる仕事はありません。');

    workspace.setContext({ ...context, sections: [{
      id: 'tasks', title: 'タスク', state: 'ok', items: [],
    }] });
    today = collectText(section(workspace.element, '今日判断・対応すること'));
    expect(today).toContain('表示できる仕事はありません。');
    expect(today).not.toContain('タスクを読み取れませんでした。');
    workspace.destroy();
  });

  it('limits today actions to due or confirmation work', () => {
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail(),
      context: { projectId: 'project-atlas', state: 'ok', sections: [{
        id: 'tasks', title: '仕事', state: 'ok', items: [
          { id: 'due', title: '期限超過の仕事', status: '進行中', dueAt: '2020-01-01' },
          { id: 'waiting', title: '確認待ちの仕事', status: '確認待ち' },
          { id: 'future', title: '将来の仕事', status: '未着手', dueAt: '2099-01-01' },
          { id: 'cancelled', title: '取消済みの仕事', status: '取消済み', dueAt: '2020-01-01' },
        ],
      }] },
    });
    const today = section(workspace.element, '今日判断・対応すること');
    const text = collectText(today);
    expect(text).toContain('期限超過の仕事');
    expect(text).toContain('確認待ちの仕事');
    expect(text).not.toContain('将来の仕事');
    expect(text).not.toContain('取消済みの仕事');
    expect(collectText(workspace.element)).toContain('4件表示');
    expect(collectText(workspace.element)).toContain('総数は未確認');
    workspace.destroy();
  });

  it('uses canonical people from the same project detail when participant edges are absent', () => {
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail({
        project: {
          ...project,
          participantCount: 2,
          accountableCount: 1,
          people: [
            { id: 'person-a', name: '佐藤 花子', accountable: true },
            { id: 'person-b', name: '鈴木 次郎', accountable: false },
          ],
        },
        participants: [],
      }),
    });

    const people = section(workspace.element, '関係者');
    const text = collectText(people);
    expect(text).toContain('2人を表示');
    expect(text).toContain('確認済みの件数: 関係者2人、責任者1人');
    expect(text).toContain('佐藤 花子');
    expect(text).toContain('鈴木 次郎');
    expect(text).toContain('責任者');
    expect(text).not.toContain('現在の関係者の詳細を未確認');
    workspace.destroy();
  });

  it('keeps an explicit unavailable participant status even when canonical people are present', () => {
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail({
        project: {
          ...project,
          participantCount: 2,
          accountableCount: 1,
          people: [{ id: 'person-a', name: '佐藤 花子', accountable: true }],
        },
        participants: [],
        participantStatus: 'unavailable',
        participantUnavailableReason: 'Graphの関係者読み取りが失敗しました。',
      }),
    });

    const people = section(workspace.element, '関係者');
    const text = collectText(people);
    expect(text).toContain('未確認');
    expect(text).toContain('Graphの関係者読み取りが失敗しました');
    expect(text).not.toContain('佐藤 花子');
    expect(text).not.toContain('1人を表示');
    workspace.destroy();
  });

  it('keeps loading and failed reads renderable, then shows the fetched entity summary and metadata', async () => {
    let resolveRead;
    const readEntity = vi.fn(() => new Promise((resolve) => { resolveRead = resolve; }));
    const workspace = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail(), readEntity });
    workspace.setTab('graph');
    workspace.select('person-a');

    expect(collectText(section(workspace.element, '選択した記録'))).toContain('読み込み中');
    resolveRead({
      state: 'ok',
      payload: {
        entity: fullEntity({ summary: '詳細取得で更新された要約', metadata: { team: '導入チーム', active: true } }),
        incoming: [],
        outgoing: [],
        asOf: '2026-09-28T01:00:00.000Z',
      },
    });
    await tick();
    const selected = section(workspace.element, '選択した記録');
    expect(collectText(selected)).toContain('詳細取得で更新された要約');
    expect(collectText(selected)).toContain('導入チーム');
    expect(readEntity).toHaveBeenCalledWith('person-a');
    workspace.destroy();
  });

  it('lets overview records enter the graph and traverses fetched counterpart edges', async () => {
    const fetched = new Map([
      ['person-a', {
        state: 'ok',
        payload: {
          entity: fullEntity({ summary: '人物の詳細' }),
          incoming: [{
            id: 'edge-person-b', relation: 'member_of', direction: 'incoming', digest: 'sha256:edge-b',
            counterpart: { id: 'person-b', type: 'person', name: '鈴木 次郎', aliases: [], digest: 'sha256:person-b' },
            provenance: { sourceKind: 'import', reference: { status: 'resolved', sourceId: 'people.json' } },
          }],
          outgoing: [],
          asOf: '2026-09-28T01:00:00.000Z',
        },
      }],
      ['person-b', { state: 'failed', message: '詳細の読み取り失敗' }],
    ]);
    const mounts = [];
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail(),
      mountGraph: (_container, options) => {
        mounts.push(options);
        return { destroy: vi.fn(), select: vi.fn() };
      },
      readEntity: async (id) => fetched.get(id),
    });

    const overviewPerson = findAll(workspace.element, (node) => node.tagName === 'BUTTON' && node.textContent === '佐藤 花子')[0];
    expect(overviewPerson).toBeDefined();
    expect(collectText(section(workspace.element, '関係者'))).toContain('役割: 進行管理');
    expect(collectText(section(workspace.element, '関係者'))).toContain('文脈: 週次の進行確認');
    overviewPerson.dispatch('click');
    await tick();
    await tick();
    expect(collectText(section(workspace.element, '選択した記録'))).toContain('人物の詳細');
    expect(mounts.at(-1).edges).toContainEqual(expect.objectContaining({ id: 'edge-person-b', source: 'person-b', target: 'person-a' }));

    const counterpart = findAll(workspace.element, (node) => node.tagName === 'BUTTON' && node.textContent === '鈴木 次郎')[0];
    expect(counterpart).toBeDefined();
    counterpart.dispatch('click');
    await tick();
    await tick();
    expect(collectText(section(workspace.element, '選択した記録'))).toContain('詳細の読み取り失敗');
    workspace.destroy();
  });

  it('keeps fetched neighboring decisions out of the project overview', async () => {
    const projectDetail = detail({
      knowledge: {
        entities: [{
          id: 'decision-atlas',
          type: 'decision',
          name: 'Atlasの判断',
          summary: 'このプロジェクトに結びついた判断',
          digest: 'sha256:decision-atlas',
        }],
        edges: [{
          id: 'edge-decision-atlas',
          source: 'decision-atlas',
          target: 'project-atlas',
          relation: 'decides',
          label: '方針を決める',
        }],
      },
    });
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: projectDetail,
      readEntity: async (id) => {
        if (id !== 'person-a') return { state: 'failed', message: '詳細の読み取り失敗' };
        return {
          state: 'ok',
          payload: {
            entity: fullEntity({ summary: '人物の詳細' }),
            incoming: [{
              id: 'edge-unrelated-decision',
              relation: 'owned_by',
              direction: 'incoming',
              digest: 'sha256:edge-unrelated-decision',
              counterpart: {
                id: 'decision-ncom',
                type: 'decision',
                name: 'NCOMの判断',
                summary: '別プロジェクトの判断',
                digest: 'sha256:decision-ncom',
              },
            }],
            outgoing: [],
            asOf: '2026-09-28T01:00:00.000Z',
          },
        };
      },
    });

    workspace.setTab('graph');
    workspace.select('person-a');
    await tick();
    await tick();

    workspace.setTab('overview');
    const overview = findAll(workspace.element, (node) => String(node.className).split(' ').includes('bb-pkw-overview'))[0];
    expect(overview).toBeDefined();
    expect(collectText(overview)).not.toContain('NCOMの判断');
    expect(findAll(overview, (node) => String(node.className).includes('bb-pkw-dense-record-list'))[0].children).toHaveLength(2);
    workspace.destroy();
  });

  it('filters the graph record list by text and preserves custom entity types', () => {
    const workspace = createProjectKnowledgeWorkspace({
      document: new FakeDocument(),
      detail: detail({ knowledge: {
        entities: [{ id: 'doc-a', type: 'evidence_document', name: '導入計画書', summary: '移行の根拠' }],
      } }),
    });
    workspace.setTab('graph');
    const items = () => findAll(workspace.element, (node) => node.tagName === 'BUTTON' && String(node.className).includes('bb-pkw-graph-item'));
    expect(items().map((item) => collectText(item))).toEqual(expect.arrayContaining(['Atlas導入プロジェクト', '導入計画書evidence_document']));

    const search = findAll(workspace.element, (node) => node.tagName === 'INPUT' && node.attributes.type === 'search')[0];
    search.value = '計画';
    search.dispatch('input');
    expect(items().map((item) => collectText(item))).toEqual(['導入計画書evidence_document']);

    const type = findAll(workspace.element, (node) => node.tagName === 'SELECT')[0];
    expect(type.children.map((option) => option.attributes.value)).toContain('evidence_document');
    type.value = 'evidence_document';
    type.dispatch('change');
    expect(items().map((item) => collectText(item))).toEqual(['導入計画書evidence_document']);
    workspace.destroy();
  });
});

describe('opt-in tabbed project detail', () => {
  it('keeps personal defaults and ignores unsupported tab IDs', () => {
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detail: detail() });
    expect(findAll(view.element, node => node.attributes.role === 'tab').map(node => node.textContent)).toEqual(['概要', '情報を探す']);
    expect(view.element.children.some(node => node.attributes.role === 'tablist')).toBe(true);
    view.setTab('work');
    expect(findAll(view.element, node => node.attributes.role === 'tab' && node.attributes['aria-selected'] === 'true').map(node => node.textContent)).toEqual(['概要']);
    expect(collectText(view.element)).toContain('プロジェクトの記録');
    view.destroy();
  });

  it('inserts a host tab before the graph and refreshes it without losing selection', () => {
    const doc = new FakeDocument();
    const render = vi.fn(({ document, context }) => {
      const node = document.createElement('p'); node.textContent = context?.message ?? 'work'; return node;
    });
    const renderTools = vi.fn(({ document, activeTab }) => {
      const node = document.createElement('button'); node.textContent = activeTab === 'graph' ? '星' : '設定と星'; return node;
    });
    const view = createProjectKnowledgeWorkspace({ document: doc, detail: detail(), detailPresentation: 'tabs', hostTabs: [
      { id: 'work', label: '仕事と予定', render },
      { id: 'graph', label: 'duplicate', render },
      { id: 'bad id', label: 'invalid', render },
    ], renderTabTools: renderTools });
    expect(findAll(view.element, node => node.attributes.role === 'tab').map(node => node.textContent)).toEqual(['概要', '仕事と予定', '情報を探す']);
    expect(render).not.toHaveBeenCalled();
    view.setTab('work');
    expect(render).toHaveBeenCalledTimes(1);
    view.setContext({ state: 'ok', message: 'updated', sections: [] });
    expect(render).toHaveBeenCalledTimes(2);
    expect(findAll(view.element, node => node.attributes.role === 'tab' && node.attributes['aria-selected'] === 'true').map(node => node.textContent)).toEqual(['仕事と予定']);
    expect(section(view.element, '仕事と予定').hidden).toBe(false);
    expect(collectText(section(view.element, '仕事と予定'))).toBe('updated');
    view.setTab('graph');
    const graphPanel = section(view.element, '情報を探す');
    view.setContext({ state: 'ok', message: 'later', sections: [] });
    expect(section(view.element, '情報を探す')).toBe(graphPanel);
    expect(render).toHaveBeenCalledTimes(2);
    expect(renderTools.mock.calls.at(-1)[0].activeTab).toBe('graph');
    view.destroy();
  });

  it('keeps checks on overview and moves service definitions and material evidence into the selected record', () => {
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detailPresentation: 'tabs', detail: detail({ overview: {
      about: { definition: 'Synthetic service definition', owner: 'Sample Owner', goal: 'Current goal' },
      checks: [], directMaterials: { state: 'partial', total: 3, items: [{ id: 'document-1', title: 'Evidence', bodyState: 'unretrieved' }] },
    } }) });
    const overview = findAll(view.element, node => node.attributes.role === 'tabpanel' && node.attributes['aria-label'] === '概要')[0];
    expect(collectText(overview)).toContain(project.goal);
    expect(collectText(overview)).not.toContain('Synthetic service definition');
    expect(collectText(overview)).toContain('確認事項は未確認です。');
    expect(collectText(overview)).not.toContain('Evidence');
    view.setTab('graph');
    expect(collectText(section(view.element, '選択した記録'))).toContain('Synthetic service definition');
    view.select('document-1');
    expect(collectText(section(view.element, '選択した記録'))).toContain('本文未取得');
    expect(collectText(section(view.element, '情報を探す'))).toContain('一部取得');
    expect(collectText(section(view.element, '選択した記録'))).toContain('このホストでは記録の詳細取得先が接続されていません。');
    expect(findAll(view.element, node => node.className === 'bb-pkw-kicker')).toHaveLength(0);
    view.destroy();
  });
});


it('releases host tab controllers on replacement, leaving and destruction', () => {
  const doc = new FakeDocument();
  const release = vi.fn();
  const render = vi.fn(() => ({ root: doc.createElement('div'), destroy: release }));
  const view = createProjectKnowledgeWorkspace({ document: doc, detail: detail(), detailPresentation: 'tabs', hostTabs: [{ id: 'work', label: '仕事と予定', render }] });
  view.setTab('work');
  expect(release).not.toHaveBeenCalled();
  view.setContext({ state: 'ok', sections: [] });
  expect(release).toHaveBeenCalledTimes(1);
  view.setTab('overview');
  expect(release).toHaveBeenCalledTimes(2);
  view.setTab('work');
  view.destroy();
  expect(release).toHaveBeenCalledTimes(3);
});


it('restores only same-project state and keeps graph selection through host refreshes', async () => {
  const doc = new FakeDocument();
  const mountGraph = vi.fn(() => ({ destroy: vi.fn(), select: vi.fn() }));
  const view = createProjectKnowledgeWorkspace({ document: doc, detail: detail(), detailPresentation: 'tabs', mountGraph });
  view.setTab('graph'); view.select('person-a');
  await new Promise(resolve => setTimeout(resolve, 0));
  const state = view.getViewState();
  const graph = section(view.element, '情報を探す');
  const mounts = mountGraph.mock.calls.length;
  view.refreshHost({ context: { state: 'ok', sections: [] } });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(view.getViewState()).toMatchObject({ activeTab: 'graph', selectedId: 'person-a' });
  expect(section(view.element, '情報を探す')).toBe(graph);
  expect(mountGraph).toHaveBeenCalledTimes(mounts);
  const restored = createProjectKnowledgeWorkspace({ document: doc, detail: detail(), detailPresentation: 'tabs', initialViewState: state });
  expect(restored.getViewState()).toMatchObject({ activeTab: 'graph', selectedId: 'person-a' });
  const other = createProjectKnowledgeWorkspace({ document: doc, detail: detail({ project: { ...project, id: 'project-other' } }), detailPresentation: 'tabs', initialViewState: state });
  expect(other.getViewState()).toMatchObject({ activeTab: 'overview', selectedId: 'project-other' });
  view.destroy(); restored.destroy(); other.destroy();
});


it('shows a participant heading count only for a complete matching snapshot', () => {
  const render = (participantStatus, participantCount, participantFreshness = 'fresh') => {
    const view = createProjectKnowledgeWorkspace({ document: new FakeDocument(), detailPresentation: 'tabs', detail: detail({
      project: { ...project, participantCount, accountableCount: 0 }, participantStatus, participantFreshness,
    }) });
    const people = section(view.element, '関係者');
    const heading = findAll(people, node => node.className === 'bb-project-overview-heading')[0];
    const count = findAll(heading, node => node.tagName === 'SMALL').map(node => node.textContent);
    view.destroy(); return count;
  };
  expect(render('available', 1)).toEqual(['1人']);
  expect(render('partial', 1)).toEqual([]);
  expect(render('available', 2)).toEqual([]);
  expect(render('unknown', 0)).toEqual([]);
  expect(render('available', 1, 'stale')).toEqual([]);
});
