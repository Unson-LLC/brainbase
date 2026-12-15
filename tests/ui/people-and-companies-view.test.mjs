import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalEdgeId } from '../../src/canonical-graph.js';
import {
  COMPANY_LEDGER_COLUMNS,
  createPeopleAndCompaniesSurface,
  createPeopleAndCompaniesView,
  NO_DELETE_NOTE,
  PEOPLE_AND_COMPANIES_LOCAL_SCOPE,
  groupPeople,
  normalizePeopleAndCompanies,
  PEOPLE_LEDGER_COLUMNS,
} from '../../ui/people-and-companies-view.js';
import { EDGES, ENTITIES, writeGraphV2 } from '../graph-web-fixture.js';
import { buildCorrectionRequest, dayToRfc3339 } from '../../ui/graph-view-shared.js';
import { createSurfaceCache, SURFACE_INVALIDATION_CHANNEL } from '../../ui/surface-cache.js';
import {
  buttonsNamed,
  control,
  FakeDocument,
  FakeElement,
  findAll,
  jsonResponse,
  section,
  startGraphApi,
  submit,
  TOKEN,
  type,
  visibleText,
  waitFor,
} from './graph-ui-harness.mjs';

let directory;
let dataDir;
let api;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'brainbase-people-companies-ui-'));
  dataDir = join(directory, 'personal-os');
  api = null;
});

afterEach(async () => {
  await api?.close();
  await rm(directory, { recursive: true, force: true });
});

const PAGE = { crumbs: ['あなたのBrainbase', '人と会社'], source: '手元のGraph' };
const link = (fromId, relation, toId) => ({ id: canonicalEdgeId({ fromId, relation, toId }), fromId, relation, toId });
const GLOBEX = { id: 'org-globex', type: 'org', name: 'Globex' };

async function mountView({ fetcher, ...options } = {}) {
  if (!fetcher) api = await startGraphApi(dataDir);
  const root = new FakeElement('div');
  const rail = new FakeElement('div');
  const view = createPeopleAndCompaniesView({ root, rail, page: PAGE, document: new FakeDocument(), fetcher: fetcher ?? api.fetcher, autoLoad: false, now: () => new Date(2026, 8, 26, 12), ...options });
  await view.load();
  return { root, rail, view };
}

// Minimal native-dialog/focus behavior for the opt-in drawer composition.
class DirectoryDocument extends FakeDocument {
  constructor() { super(); this.defaultView = { matchMedia: () => ({ matches: true }) }; this.body = this.createElement('body'); this.activeElement = this.body; }
  createElement(tag) {
    const node = super.createElement(tag);
    node.ownerDocument = this;
    node.classList = {
      add: name => { node.className = [...new Set([...node.className.split(' ').filter(Boolean), name])].join(' '); },
      remove: name => { node.className = node.className.split(' ').filter(value => value !== name).join(' '); },
      contains: name => node.className.split(' ').includes(name),
    };
    node.style = { setProperty() {}, removeProperty() {} };
    node.contains = target => node === target || node.children.some(child => child.contains?.(target));
    node.remove = () => {
      if (node.contains(this.activeElement)) this.activeElement = this.body;
      if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(child => child !== node);
      node.parentNode = null;
    };
    node.append = (...children) => { for (const child of children.filter(Boolean)) { child.remove?.(); child.parentNode = node; node.children.push(child); } };
    node.replaceChildren = (...children) => { for (const child of [...node.children]) child.remove(); node.append(...children); };
    node.focus = () => { this.activeElement = node; };
    node.setSelectionRange = (start, end) => { node.selectionStart = start; node.selectionEnd = end; };
    node.showModal = () => { node.open = true; };
    node.close = () => { node.open = false; node.dispatch('close'); };
    node.removeEventListener = (name, callback) => { if (node.listeners.get(name) === callback) node.listeners.delete(name); };
    return node;
  }
}

const ledgerNames = (node) => findAll(node, (item) => item.tagName === 'BUTTON' && String(item.className).includes('bb-ws-ledger-row'))
  // The name is the row's first strong; a person or company mark sits before it.
  .map((row) => findAll(row.children[0], (node) => node.tagName === 'STRONG')[0].textContent);
const ledgerByLabel = (root, label) => findAll(root, (node) => node.attributes?.['aria-label'] === label && node.attributes?.role === 'table')[0];

describe('人と会社', () => {
  it('keeps fallback directory search focus and waits for IME composition to finish', async () => {
    await writeGraphV2(dataDir);
    const doc = new DirectoryDocument();
    const { root, view } = await mountView({ presentation: 'directory', document: doc });
    expect(view.root).toBe(root);
    const search = findAll(root, node => node.tagName === 'INPUT' && node.attributes.type === 'search')[0];
    search.focus(); search.selectionStart = 2; search.selectionEnd = 2;
    search.dispatch('compositionstart'); search.value = 'Acme'; search.dispatch('input', { isComposing: true });
    expect(findAll(root, node => node.className.includes('bb-pc-directory-row'))).toHaveLength(3);
    search.dispatch('compositionend');
    expect(findAll(root, node => node.className.includes('bb-pc-directory-row'))).toHaveLength(1);
    expect(doc.activeElement).toBe(search);
    expect(search.selectionStart).toBe(2);
    search.value = ''; search.dispatch('input');
    expect(findAll(root, node => node.className.includes('bb-pc-directory-row'))).toHaveLength(3);
    expect(doc.activeElement).toBe(search);
    view.destroy();
  });

  it('keeps membership corrections and inline facts inside the directory drawer without a host rail', async () => {
    await writeGraphV2(dataDir);
    const doc = new DirectoryDocument();
    const { view } = await mountView({ presentation: 'directory', rail: undefined, document: doc, canCorrect: true, token: TOKEN });
    await view.openEntity('person-tanaka');
    const drawer = findAll(doc.body, node => node.tagName === 'DIALOG' && node.open)[0];
    expect(drawer).toBeDefined();
    expect(buttonsNamed(drawer, '所属を付ける')).toHaveLength(1);
    expect(buttonsNamed(drawer, '「Acme」の所属を終える')).toHaveLength(1);
    expect(visibleText(section(drawer, '詳細'))).toContain('IDperson-tanaka');
    buttonsNamed(drawer, '「Acme」の所属を終える')[0].dispatch('click');
    expect(view.correction.form.kind).toBe('update_edge');
    expect(view.correction.form.fields).toEqual(['validTo']);
    expect(section(drawer, '所属を終える')).toBeDefined();
    expect(visibleText(drawer)).toContain('記録は消さずに残り');
    expect(api.requests.every(request => request.method === 'GET')).toBe(true);
    view.destroy();
  });

  it('offers the explicit directory tabs while retaining membership-derived groups and company search', async () => {
    await writeGraphV2(dataDir, {
      entities: [...Object.values(ENTITIES), GLOBEX],
      edges: [...Object.values(EDGES), link('self', 'member_of', 'org-globex'), link('person-sato', 'member_of', 'org-globex'), link('person-tanaka', 'member_of', 'org-globex')],
    });
    let search;
    const { root } = await mountView({ presentation: 'directory', sourceNotice: { text: 'Synthetic source boundary' }, onSearchControl: input => { search = input; } });
    expect(findAll(root, node => node.attributes.role === 'tab').map(node => visibleText(node))).toEqual(['人3', '会社2']);
    const rows = () => findAll(root, node => node.className.includes('bb-pc-directory-row'));
    expect(rows()).toHaveLength(3);
    expect(findAll(root, node => node.tagName === 'H2').map(visibleText)).not.toContain('所属が未確認0人');
    const source = findAll(root, node => node.tagName === 'DETAILS' && node.className === 'bb-pc-directory-source')[0];
    expect(source).toBeDefined();
    expect(visibleText(root)).not.toContain('Synthetic source boundary');
    expect(visibleText(source.children[1])).toContain('Synthetic source boundary');
    // The same person keeps both real company memberships in one row.
    expect(visibleText(rows().find(node => visibleText(node).includes('田中 太郎')))).toContain('Acme');
    expect(visibleText(rows().find(node => visibleText(node).includes('田中 太郎')))).toContain('Globex');
    search.value = 'Acme'; search.dispatch('input');
    expect(rows()).toHaveLength(1);
    expect(visibleText(rows()[0])).toContain('田中 太郎');
    expect(findAll(root, node => node.attributes.role === 'tab')[0].attributes['aria-selected']).toBe('true');
  });

  it('keeps people under unknown standing when own company is not known and offers company rows separately', async () => {
    await writeGraphV2(dataDir);
    const { root } = await mountView({ presentation: 'directory' });
    expect(visibleText(root)).toContain('自社が未設定');
    const unknown = findAll(root, node => node.attributes.role === 'radio' && visibleText(node).startsWith('所属が未確認'))[0];
    unknown.dispatch('click');
    expect(findAll(root, node => node.className.includes('bb-pc-directory-row'))).toHaveLength(3);
    findAll(root, node => node.attributes.role === 'tab')[1].dispatch('click');
    expect(findAll(root, node => node.className.includes('bb-pc-directory-row'))).toHaveLength(1);
    expect(visibleText(root)).toContain('Acme');
    expect(findAll(root, node => node.attributes.role === 'tab')[1].attributes['aria-selected']).toBe('true');
  });

  it('splits people into internal, external by company and not yet known from memberships and the own company', async () => {
    await writeGraphV2(dataDir, {
      entities: [...Object.values(ENTITIES), GLOBEX],
      edges: [...Object.values(EDGES), link('self', 'member_of', 'org-globex'), link('person-sato', 'member_of', 'org-globex')],
    });
    const { root } = await mountView();
    const people = section(root, '人');
    expect(visibleText(people)).toContain('社内（Globex）');
    expect(ledgerNames(ledgerByLabel(root, '社内の人'))).toEqual(['Owner（あなた）', '佐藤 花子']);
    expect(ledgerNames(ledgerByLabel(root, 'Acmeの人'))).toEqual(['田中 太郎']);
    expect(ledgerNames(ledgerByLabel(root, '所属未確認の人'))).toEqual([]);
    expect(visibleText(people)).not.toContain('自社が未設定');
    // Companies: the own company first; the ended person is only counted.
    expect(ledgerNames(ledgerByLabel(root, '会社の一覧'))).toEqual(['Globex（自社）', 'Acme']);
    expect(visibleText(root)).toContain('終わった記録（人 1件、会社 0件）');
    expect(findAll(root, (node) => node.attributes?.role === 'columnheader').map((node) => node.textContent))
      .toEqual(expect.arrayContaining([...PEOPLE_LEDGER_COLUMNS, ...COMPANY_LEDGER_COLUMNS]));
  });

  it('says the own company is unset and puts everyone under not yet known instead of guessing', async () => {
    await writeGraphV2(dataDir);
    const { root } = await mountView();
    const people = section(root, '人');
    expect(visibleText(people)).toContain('自社が未設定');
    expect(visibleText(people)).toContain('あなた（本人）の所属する会社がGraphにありません。');
    expect(ledgerByLabel(root, '社内の人')).toBeUndefined();
    expect(ledgerNames(ledgerByLabel(root, '所属未確認の人'))).toEqual(['Owner（あなた）', '佐藤 花子', '田中 太郎']);
    // Tanaka still shows his company; only the internal / external split is withheld.
    expect(visibleText(ledgerByLabel(root, '所属未確認の人'))).toContain('Acme');
  });

  it('opens a person on its own page with memberships, projects, validity and provenance, and points to 情報と関係 for fixes', async () => {
    await writeGraphV2(dataDir);
    const { root, rail, view } = await mountView();
    await view.openEntity('person-tanaka');
    await waitFor(() => view.state.detail?.state === 'ok');
    // The page replaces the ledgers: the record's head, then its memberships and projects.
    expect(ledgerByLabel(root, '所属未確認の人')).toBeUndefined();
    expect(findAll(root, (node) => node.tagName === 'H2' && node.textContent === '田中 太郎')).toHaveLength(1);
    expect(visibleText(root)).toContain('人 · 所属未確認（自社が未設定）');
    expect(visibleText(section(root, '所属'))).toContain('Acme');
    expect(visibleText(section(root, '関わるプロジェクト'))).toContain('Atlas導入');
    expect(visibleText(section(root, '関わるプロジェクト'))).toContain('出典: オンボーディング');
    // The facts sit in the host's rail.
    expect(visibleText(section(rail, '詳細'))).toContain('区分所属未確認（自社が未設定）');
    expect(visibleText(section(rail, '詳細'))).toContain('IDperson-tanaka');
    const fix = findAll(root, (node) => node.tagName === 'A' && node.textContent.includes('情報と関係'))[0];
    expect(fix.attributes.href).toBe('#graph?entity_id=person-tanaka');
    // Read only unless the host says it can write: the actions show, disabled, with why.
    expect(findAll(root, (node) => ['INPUT', 'TEXTAREA', 'SELECT', 'FORM'].includes(node.tagName))).toEqual([]);
    const add = buttonsNamed(root, '所属を付ける');
    expect(add).toHaveLength(1);
    expect(add[0].attributes.disabled).toBe('');
    expect(visibleText(root)).toContain('この画面では見るだけです。');
    expect(buttonsNamed(root, '「Acme」の所属を終える')[0].attributes.disabled).toBe('');
    expect(api.requests.every((request) => request.method === 'GET')).toBe(true);
    // Even a form opened from code is refused before anything is sent.
    view.correction.openCreateEntity({ types: ['org'] });
    type(root, 'name', 'Globex');
    type(root, 'reason', '作る。');
    await submit(root);
    expect(visibleText(root)).toContain('このホストでは保存できません。');
    expect(api.requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('opens a company with its members and owned projects', async () => {
    await writeGraphV2(dataDir, { entities: Object.values(ENTITIES), edges: [...Object.values(EDGES), link('project-atlas', 'owned_by', 'org-acme')] });
    const { root, rail, view } = await mountView();
    await view.openEntity('org-acme');
    await waitFor(() => view.state.detail?.state === 'ok');
    expect(visibleText(section(root, '所属する人'))).toContain('田中 太郎');
    expect(visibleText(section(root, 'この会社のプロジェクト'))).toContain('Atlas導入');
    expect(visibleText(section(root, '顧客・協業先として関わるプロジェクト'))).toContain('記録はありません');
    // No kind, stage or deal is recorded for Acme, so none is shown.
    expect(visibleText(rail)).not.toContain('種類');
    expect(section(root, '提案中の案件')).toBeUndefined();
  });

  it('lists companies with the kind from records and opens related projects with the role and the deals', async () => {
    await writeGraphV2(dataDir, {
      entities: [
        ...Object.values(ENTITIES),
        { ...GLOBEX, metadata: { orgType: 'customer' } },
        { id: 'org-initech', type: 'org', name: 'Initech', metadata: { lifecycle_stage: 'opportunity', deals: [{ name: 'PoCの提案', stage: '提案中' }] } },
        { id: 'org-plain', type: 'org', name: 'Plain社' },
      ],
      edges: [
        ...Object.values(EDGES),
        link('self', 'member_of', 'org-acme'),
        { ...link('org-globex', 'related_to', 'project-atlas'), role: 'customer', provenance: { sourceKind: 'user_approved' } },
      ],
    });
    const { root, rail, view } = await mountView();
    const companies = ledgerByLabel(root, '会社の一覧');
    expect(ledgerNames(companies)).toEqual(['Acme（自社）', 'Globex', 'Initech', 'Plain社']);
    const kindCells = findAll(companies, (node) => node.attributes?.role === 'row' && node.tagName === 'BUTTON').map((row) => visibleText(row.children[1]).trim());
    expect(kindCells).toEqual(['', '顧客', '提案中', '']);
    // Kinds are badges with one class per recorded kind.
    expect(findAll(companies, (node) => String(node.className).includes('bb-pc-kind-customer')).map((node) => node.textContent)).toEqual(['顧客']);
    expect(visibleText(companies)).toContain('0件（関わる 1件）');

    await view.openEntity('org-globex');
    await waitFor(() => view.state.detail?.state === 'ok');
    expect(visibleText(rail)).toContain('顧客（会社の属性・プロジェクトとの関係の役割から）');
    const related = visibleText(section(root, '顧客・協業先として関わるプロジェクト'));
    expect(related).toContain('Atlas導入');
    expect(related).toContain('役割: 顧客');
    expect(visibleText(section(root, 'この会社のプロジェクト'))).toContain('記録はありません');

    await view.openEntity('org-initech');
    await waitFor(() => view.state.detail?.state === 'ok');
    expect(visibleText(rail)).toContain('記録上の段階');
    expect(visibleText(rail)).toContain('opportunity');
    expect(visibleText(section(root, '提案中の案件'))).toContain('PoCの提案');
    expect(visibleText(section(root, '提案中の案件'))).toContain('段階: 提案中');
  });

  it('never shows a failed or malformed read as zero people', async () => {
    const failing = async () => jsonResponse(503, { error: { code: 'graph_unavailable', message: 'graph.json が読めません' } });
    const { root } = await mountView({ fetcher: failing });
    expect(visibleText(root)).toContain('読み取れませんでした');
    expect(visibleText(root)).toContain('0件ではありません');
    expect(section(root, '人')).toBeUndefined();

    expect(normalizePeopleAndCompanies({ state: 'ok', payload: { ownCompany: null, people: [], companies: [] } })).toMatchObject({ state: 'invalid' });
    // A company without the related projects, deals or kinds is malformed, not a company without them.
    const company = { id: 'org-a', type: 'org', name: 'A', aliases: [], summary: null, tags: [], validFrom: null, validTo: null, active: true, digest: 'd', memberIds: [], projectIds: [] };
    const own = { id: null, reason: 'owner_not_found', candidateIds: [] };
    expect(normalizePeopleAndCompanies({ state: 'ok', payload: { ownCompany: own, people: [], companies: [company] } })).toMatchObject({ state: 'invalid' });
    expect(normalizePeopleAndCompanies({ state: 'ok', payload: { ownCompany: own, people: [], companies: [{ ...company, relatedProjects: [], orgType: null, lifecycleStage: null, deals: [], kinds: [] }] } }))
      .toMatchObject({ state: 'ok' });
    expect(normalizePeopleAndCompanies({ state: 'ok', payload: { ownCompany: { id: null, reason: 'owner_not_found', candidateIds: [] }, people: [], companies: [] } }))
      .toEqual({ state: 'unknown' });
  });

  it('groups by the first known company and leaves people without a company as not yet known', () => {
    const person = (id, companyIds) => ({ id, name: id, active: true, companyIds });
    const groups = groupPeople({
      ownCompany: { id: 'org-own' },
      companies: [{ id: 'org-own', name: '自社' }, { id: 'org-b', name: 'B' }, { id: 'org-a', name: 'A' }],
      people: [person('p1', ['org-own']), person('p2', ['org-b']), person('p3', ['org-a', 'org-b']), person('p4', []), { ...person('p5', ['org-own']), active: false }],
    });
    expect(groups.internal.map((item) => item.id)).toEqual(['p1']);
    expect(groups.external.map((group) => [group.company.id, group.people.map((item) => item.id)])).toEqual([['org-a', ['p3']], ['org-b', ['p2']]]);
    expect(groups.unknown.map((item) => item.id)).toEqual(['p4']);
  });
});

describe('人と会社: writing (情報契約S3)', () => {
  const writable = { canCorrect: true, token: TOKEN };
  const company = (root, name) => findAll(ledgerByLabel(root, '会社の一覧'), (node) => node.tagName === 'BUTTON'
    && findAll(node, (item) => item.tagName === 'STRONG')[0]?.textContent.startsWith(name))[0];

  it('creates a company from the screen, reads it back and opens it, with the reason sent to the host', async () => {
    await writeGraphV2(dataDir);
    const { root, view } = await mountView(writable);
    expect(buttonsNamed(root, '人を加える')).toHaveLength(1);
    buttonsNamed(root, '会社を加える')[0].dispatch('click');
    // The form opens on the ledgers, right under the buttons.
    expect(visibleText(section(root, '会社を加える'))).toContain('Graphに会社の記録を作ります。');
    // Only the kind the button names is offered.
    expect(control(root, 'type')).toBeUndefined();
    type(root, 'name', 'Globex');
    type(root, 'aliases', 'グローベックス');
    type(root, 'reason', '新しい取引先として記録する。');
    await submit(root);
    const post = api.posts()[0];
    expect(post.body).toEqual({ kind: 'create_entity', reason: '新しい取引先として記録する。', entity: { type: 'org', name: 'Globex', aliases: ['グローベックス'] } });
    expect(post.headers['X-Brainbase-Review-Token']).toBe(TOKEN);
    await waitFor(() => view.state.list.payload.companies.some((item) => item.name === 'Globex')
      && view.state.detail?.state === 'ok' && view.state.detail.payload.entity.name === 'Globex');
    // The new company's page opens with what was read back.
    const saved = visibleText(section(root, '会社を加える'));
    expect(saved).toContain('保存しました。保存後に読み直し');
    expect(saved).toContain('種類会社');
    expect(saved).toContain('名前Globex');
    expect(visibleText(section(root, '所属する人'))).toContain('所属する人の記録はありません。');
    view.showList();
    expect(company(root, 'Globex')).toBeDefined();
  });

  it('refuses a second company with the same name and shows the existing record', async () => {
    await writeGraphV2(dataDir);
    const { root } = await mountView(writable);
    buttonsNamed(root, '会社を加える')[0].dispatch('click');
    type(root, 'name', 'acme');
    type(root, 'reason', '作る。');
    await submit(root);
    const text = visibleText(section(root, '会社を加える'));
    expect(text).toContain('同じ名前の記録がすでにあるため、作りませんでした。');
    expect(text).toContain('Acme');
    expect(text).not.toContain('保存しました');
  });

  it('adds a membership to a person, then ends it with an end date instead of deleting it', async () => {
    await writeGraphV2(dataDir);
    const { root, view } = await mountView(writable);
    await view.openEntity('person-sato');
    await waitFor(() => view.state.detail?.state === 'ok');
    buttonsNamed(root, '所属を付ける')[0].dispatch('click');
    await waitFor(() => findAll(control(root, 'counterpartId'), (node) => node.tagName === 'OPTION').some((node) => node.textContent === 'Acme'));
    expect(findAll(control(root, 'relation'), (node) => node.tagName === 'OPTION').map((node) => node.attributes.value)).toEqual(['member_of']);
    expect(api.requests.some((request) => request.path === '/api/graph/search?type=org&limit=100')).toBe(true);
    type(root, 'counterpartId', 'org-acme');
    type(root, 'reason', 'Acmeの社員だと確かめた。');
    await submit(root);
    expect(api.posts()[0].body).toEqual({ kind: 'create_edge', reason: 'Acmeの社員だと確かめた。', edge: { fromId: 'person-sato', relation: 'member_of', toId: 'org-acme' } });
    // Read back from the host: the ledger and the page show the new membership.
    await waitFor(() => visibleText(section(root, '所属')).includes('Acme')
      && view.state.list.payload.people.find((person) => person.id === 'person-sato').companyIds.includes('org-acme'));
    expect(visibleText(root)).toContain('保存しました。保存後に読み直し');

    // Ending sits with the other actions under the head, named by the company; it is not a delete.
    expect(visibleText(root)).toContain('消す操作はありません。所属は終了日を入れて「終える」と一覧から外れ、記録は履歴に残ります。');
    const end = buttonsNamed(root, '「Acme」の所属を終える');
    expect(end).toHaveLength(1);
    end[0].dispatch('click');
    expect(control(root, 'validTo').value).toBe('2026-09-26');
    type(root, 'validTo', '2026-09-01');
    type(root, 'reason', '9月に退職した。');
    await submit(root);
    const ended = api.posts()[1].body;
    expect(ended).toMatchObject({ kind: 'update_edge', reason: '9月に退職した。', changes: { validTo: dayToRfc3339('2026-09-01') } });
    await waitFor(() => visibleText(section(root, '所属')).includes('2026-09-01 に終了')
      && !view.state.list.payload.people.find((person) => person.id === 'person-sato').companyIds.includes('org-acme'));
    // An ended membership offers no button, and nothing deletes a record.
    expect(buttonsNamed(section(root, '所属'), '所属を終える').filter((node) => visibleText(node.parentNode?.parentNode).includes('Acme'))).toHaveLength(0);
    expect(findAll(root, (node) => node.tagName === 'BUTTON' && /削除|消す/u.test(node.textContent))).toEqual([]);
    expect(findAll(root, (node) => node.tagName === 'BUTTON' && /削除|消す/u.test(node.textContent))).toEqual([]);
    expect(api.posts().every((request) => !/delete/u.test(request.body.kind))).toBe(true);
  });

  it('adds a person to a company from the company page', async () => {
    await writeGraphV2(dataDir);
    const { root, view } = await mountView(writable);
    await view.openEntity('org-acme');
    await waitFor(() => view.state.detail?.state === 'ok');
    expect(buttonsNamed(section(root, '所属する人'), '所属を終える')).toHaveLength(1);
    buttonsNamed(root, '所属する人を加える')[0].dispatch('click');
    await waitFor(() => findAll(control(root, 'counterpartId'), (node) => node.tagName === 'OPTION').some((node) => node.textContent === '佐藤 花子'));
    type(root, 'counterpartId', 'person-sato');
    type(root, 'reason', 'Acmeに入った。');
    await submit(root);
    expect(api.posts()[0].body.edge).toEqual({ fromId: 'person-sato', relation: 'member_of', toId: 'org-acme' });
    await waitFor(() => visibleText(section(root, '所属する人')).includes('佐藤 花子'));
  });

  it('withholds what the host scope does not allow, without any role name in the part', async () => {
    await writeGraphV2(dataDir);
    const { root, view } = await mountView({ ...writable, correctionScope: { createEntities: false, edges: false } });
    expect(buttonsNamed(root, '人を加える')).toEqual([]);
    expect(buttonsNamed(root, '会社を加える')).toEqual([]);
    await view.openEntity('person-tanaka');
    await waitFor(() => view.state.detail?.state === 'ok');
    expect(buttonsNamed(root, '所属を付ける')).toHaveLength(1);
    // Withheld by the host's scope, not disabled: no reason to read.
    expect(findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent.includes('所属を終える'))).toEqual([]);
    expect(visibleText(root)).not.toContain('この画面では見るだけです。');
    expect(view.correction.openCreateEntity({ types: ['org'] })).toBeNull();
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(new URL('../../ui/people-and-companies-view.js', import.meta.url), 'utf8');
    expect(source).not.toMatch(/\b(gm|ceo|admin|owner_role|member_role)\b/u);
  });

  it('does not say saved when the host could not read the record back', async () => {
    await writeGraphV2(dataDir);
    api = await startGraphApi(dataDir);
    const fetcher = async (path, init = {}) => (init.method === 'POST'
      ? jsonResponse(500, { error: { code: 'readback_mismatch', message: 'The saved record does not match' } })
      : api.fetcher(path, init));
    const { root } = await mountView({ ...writable, fetcher });
    buttonsNamed(root, '人を加える')[0].dispatch('click');
    type(root, 'name', '山田 次郎');
    type(root, 'reason', '新しく関わる人。');
    await submit(root);
    const text = visibleText(section(root, '人を加える'));
    expect(text).toContain('保存後に読み直した内容が一致しませんでした');
    expect(text).not.toContain('保存しました');
  });

  it('asks which project a new person joins when the host lists projects, and sends the chosen one', async () => {
    await writeGraphV2(dataDir);
    api = await startGraphApi(dataDir);
    const posts = [];
    const fetcher = async (path, init = {}) => {
      if (init.method === 'POST') {
        posts.push(JSON.parse(init.body));
        return jsonResponse(500, { error: { code: 'readback_mismatch', message: 'not saved in this test' } });
      }
      const response = await api.fetcher(path, init);
      if (!String(path).includes('/people-and-companies')) return response;
      const body = await response.json();
      return jsonResponse(response.status, { ...body, personProjects: [{ code: 'proj-a', name: 'プロジェクトA' }, { code: 'proj-b', name: null }] });
    };
    const { root } = await mountView({ ...writable, fetcher });
    buttonsNamed(root, '人を加える')[0].dispatch('click');
    expect(control(root, 'projectCode').children.map((option) => option.textContent))
      .toEqual(['プロジェクトを選んでください', 'プロジェクトA', 'proj-b']);
    type(root, 'name', '山田 次郎');
    type(root, 'reason', '新しく関わる人。');
    // A person is placed in a project as one of its people; without a choice nothing is sent.
    await submit(root);
    expect(posts).toEqual([]);
    expect(visibleText(section(root, '人を加える'))).toContain('人を加えるプロジェクトを選んでください。');
    type(root, 'projectCode', 'proj-a');
    await submit(root);
    expect(posts).toEqual([{ kind: 'create_entity', reason: '新しく関わる人。', entity: { type: 'person', name: '山田 次郎', projectCode: 'proj-a' } }]);

    // A company is not placed by this choice.
    buttonsNamed(root, '会社を加える')[0].dispatch('click');
    expect(control(root, 'projectCode')).toBeUndefined();
  });

  it('offers no project choice and sends no project when the host lists none', async () => {
    await writeGraphV2(dataDir);
    const { root } = await mountView(writable);
    buttonsNamed(root, '人を加える')[0].dispatch('click');
    expect(control(root, 'projectCode')).toBeUndefined();
  });

  it('treats a malformed project list as a failed read instead of guessing', () => {
    const payload = { ownCompany: { id: null, reason: 'owner_not_found', candidateIds: [] }, people: [], companies: [], absenceConfirmed: true };
    expect(normalizePeopleAndCompanies({ state: 'ok', payload: { ...payload, personProjects: [{ code: '' }] } }).state).toBe('invalid');
    expect(normalizePeopleAndCompanies({ state: 'ok', payload: { ...payload, personProjects: [{ code: 'proj-a', name: 'A' }] } }).state).toBe('ok');
  });

  it('normalizes optional companyHomeOptions safely and defaults missing or non-array values to an empty array', () => {
    const base = { ownCompany: { id: null, reason: 'owner_has_several_companies', candidateIds: ['org-a', 'org-b'] }, people: [], companies: [], absenceConfirmed: true };
    const omitted = normalizePeopleAndCompanies({ state: 'ok', payload: base });
    expect(omitted.state).toBe('ok');
    expect(omitted.payload.companyHomeOptions).toEqual([]);

    for (const invalidValue of [null, 'org-a', 42, { id: 'org-a', name: 'A' }]) {
      const normalized = normalizePeopleAndCompanies({ state: 'ok', payload: { ...base, companyHomeOptions: invalidValue } });
      expect(normalized.state).toBe('ok');
      expect(normalized.payload.companyHomeOptions).toEqual([]);
    }

    const withOptions = normalizePeopleAndCompanies({
      state: 'ok',
      payload: {
        ...base,
        companyHomeOptions: [
          { id: ' org-a ', name: ' Alpha株式会社 ', projectCode: ' proj-a ', isTenantGraphOrg: true },
          { id: 'org-a', name: 'Duplicate Alpha' },
          { id: 'org-b', name: 'Beta合同会社', isTenantGraphOrg: false },
          { id: 'org-c', name: '' },
          { id: '   ', name: 'Blank Id' },
          null,
        ],
      },
    });
    expect(withOptions.state).toBe('ok');
    expect(withOptions.payload.companyHomeOptions).toEqual([
      { id: 'org-a', name: 'Alpha株式会社', projectCode: 'proj-a', isTenantGraphOrg: true },
      { id: 'org-b', name: 'Beta合同会社', isTenantGraphOrg: false },
      { id: 'org-c', name: 'org-c' },
    ]);
  });

  it('requires an explicit home company choice without auto-selection when ownCompany is unsettled and companyHomeOptions are returned', async () => {
    await writeGraphV2(dataDir);
    api = await startGraphApi(dataDir);
    const posts = [];
    const fetcher = async (path, init = {}) => {
      if (init.method === 'POST') {
        const body = JSON.parse(init.body);
        posts.push(body);
        return jsonResponse(200, {
          status: 'saved',
          digest: 'digest-created-org',
          record: {
            id: 'org-new-partner',
            type: 'org',
            name: body.entity.name,
            aliases: [],
            summary: null,
            validFrom: null,
            validTo: null,
          },
          correction: { id: 'corr-1' },
          readback: { verified: true, historyRecorded: true },
        });
      }
      if (String(path).includes('/entities/org-new-partner')) {
        return jsonResponse(200, {
          status: 'ok',
          entity: {
            id: 'org-new-partner',
            type: 'org',
            name: 'Gamma株式会社',
            aliases: [],
            summary: null,
            tags: [],
            validFrom: null,
            validTo: null,
            active: true,
            digest: 'digest-created-org',
          },
          outgoing: [],
          incoming: [],
        });
      }
      const response = await api.fetcher(path, init);
      if (!String(path).includes('/people-and-companies')) return response;
      const body = await response.json();
      return jsonResponse(response.status, {
        ...body,
        ownCompany: { id: null, reason: 'owner_has_several_companies', candidateIds: ['org-home-a', 'org-home-b'] },
        personProjects: [{ code: 'proj-a', name: 'プロジェクトA' }],
        companyHomeOptions: [
          { id: 'org-home-a', name: 'Alpha株式会社', projectCode: 'proj-a', isTenantGraphOrg: true },
          { id: 'org-home-b', name: 'Beta合同会社', isTenantGraphOrg: false },
        ],
      });
    };

    const { root, view } = await mountView({ ...writable, fetcher });
    buttonsNamed(root, '会社を加える')[0].dispatch('click');

    const select = control(root, 'homeCompanyId');
    expect(select).toBeDefined();
    expect(select.attributes.required).toBe('');
    expect(select.attributes['aria-required']).toBe('true');
    // Never auto-selects even when isTenantGraphOrg is true; shows reference label only.
    expect(select.value).toBe('');
    expect(select.children.map((option) => [option.attributes.value, option.textContent, option.selected])).toEqual([
      ['', '選択してください', true],
      ['org-home-a', 'Alpha株式会社（組織設定の基準組織）', false],
      ['org-home-b', 'Beta合同会社', false],
    ]);

    type(root, 'name', 'Gamma株式会社');
    type(root, 'reason', '新しい取引先を追加する。');
    // Unselected submission is blocked on the client before any POST is sent.
    await submit(root);
    expect(posts).toEqual([]);
    expect(visibleText(section(root, '会社を加える'))).toContain('保存先の基準組織を選んでください。');

    // Selecting explicitly sends entity.homeCompanyId in the correction payload.
    type(root, 'homeCompanyId', 'org-home-b');
    await submit(root);
    expect(posts).toEqual([
      {
        kind: 'create_entity',
        reason: '新しい取引先を追加する。',
        entity: { type: 'org', name: 'Gamma株式会社', homeCompanyId: 'org-home-b' },
      },
    ]);
    await waitFor(() => view.state.detail?.state === 'ok' && view.state.detail.payload.entity.id === 'org-new-partner');
    expect(visibleText(section(root, '会社を加える'))).toContain('保存先の基準組織Beta合同会社');

    // Person creation keeps existing personProjects behavior and never asks for homeCompanyId.
    view.showList();
    buttonsNamed(root, '人を加える')[0].dispatch('click');
    expect(control(root, 'homeCompanyId')).toBeUndefined();
    expect(control(root, 'projectCode')).toBeDefined();
  });

  it('omits homeCompanyId selection and payload field when companyHomeOptions are absent or ownCompany is already settled', async () => {
    await writeGraphV2(dataDir, {
      entities: [...Object.values(ENTITIES), GLOBEX],
      edges: [...Object.values(EDGES), link('self', 'member_of', 'org-acme')],
    });
    api = await startGraphApi(dataDir);
    const posts = [];
    const fetcher = async (path, init = {}) => {
      if (init.method === 'POST') {
        posts.push(JSON.parse(init.body));
        return jsonResponse(500, { error: { code: 'readback_mismatch', message: 'not saved in this test' } });
      }
      const response = await api.fetcher(path, init);
      if (!String(path).includes('/people-and-companies')) return response;
      const body = await response.json();
      return jsonResponse(response.status, {
        ...body,
        companyHomeOptions: [{ id: 'org-acme', name: 'Acme', isTenantGraphOrg: true }],
      });
    };

    // Settled ownCompany.id suppresses the home company picker even if companyHomeOptions are present.
    const { root } = await mountView({ ...writable, fetcher });
    buttonsNamed(root, '会社を加える')[0].dispatch('click');
    expect(control(root, 'homeCompanyId')).toBeUndefined();
    type(root, 'name', 'Delta株式会社');
    type(root, 'reason', '新しい会社を追加する。');
    await submit(root);
    expect(posts).toEqual([{ kind: 'create_entity', reason: '新しい会社を追加する。', entity: { type: 'org', name: 'Delta株式会社' } }]);
    expect(Object.hasOwn(posts[0].entity, 'homeCompanyId')).toBe(false);

    // Direct buildCorrectionRequest compatibility checks (absent vs required vs selected vs person).
    const baseForm = {
      kind: 'create_entity',
      reason: '新しい会社を記録する。',
      entityTypes: ['org'],
      projects: [],
      draft: { type: 'org', name: 'Epsilon株式会社', aliases: '', summary: '', validFrom: '', projectCode: '', homeCompanyId: '' },
    };
    const withoutOptions = buildCorrectionRequest(baseForm);
    expect(withoutOptions).toEqual({
      ok: true,
      body: { kind: 'create_entity', reason: '新しい会社を記録する。', entity: { type: 'org', name: 'Epsilon株式会社' } },
    });
    expect(Object.hasOwn(withoutOptions.body.entity, 'homeCompanyId')).toBe(false);

    const options = [{ id: 'org-home-a', name: 'Alpha株式会社', isTenantGraphOrg: true }];
    expect(buildCorrectionRequest({ ...baseForm, companyHomeOptions: options }).ok).toBe(false);
    expect(buildCorrectionRequest({ ...baseForm, companyHomeOptions: options, draft: { ...baseForm.draft, homeCompanyId: 'unknown-org' } }).ok).toBe(false);
    expect(buildCorrectionRequest({ ...baseForm, companyHomeOptions: options, draft: { ...baseForm.draft, homeCompanyId: 'org-home-a' } })).toEqual({
      ok: true,
      body: { kind: 'create_entity', reason: '新しい会社を記録する。', entity: { type: 'org', name: 'Epsilon株式会社', homeCompanyId: 'org-home-a' } },
    });
    expect(buildCorrectionRequest({
      ...baseForm,
      entityTypes: ['person', 'org'],
      companyHomeOptions: options,
      draft: { ...baseForm.draft, type: 'person', name: '鈴木 一郎' },
    })).toEqual({
      ok: true,
      body: { kind: 'create_entity', reason: '新しい会社を記録する。', entity: { type: 'person', name: '鈴木 一郎' } },
    });
  });

  it('shows the company text on a person whose company is not known as a note, not as a membership', async () => {
    await writeGraphV2(dataDir, {
      entities: [
        ...Object.values(ENTITIES).map((entity) => entity.id === 'person-sato' ? { ...entity, metadata: { org: '雲孫 / BAAO' } }
          : entity.id === 'person-tanaka' ? { ...entity, metadata: { organization: 'Acme株式会社' } } : entity),
      ],
      edges: [...Object.values(EDGES), link('self', 'member_of', 'org-acme')],
    });
    const { root, rail, view } = await mountView();
    const unknown = visibleText(ledgerByLabel(root, '所属未確認の人'));
    expect(unknown).toContain('所属の記録なし');
    expect(unknown).toContain('記録上のメモ: 雲孫 / BAAO（所属ではありません）');
    // Tanaka is internal through his membership; his text is not shown.
    expect(visibleText(ledgerByLabel(root, '社内の人'))).not.toContain('記録上のメモ');
    expect(view.state.list.payload.people.find((person) => person.id === 'person-sato').companyIds).toEqual([]);
    await view.openEntity('person-sato');
    await waitFor(() => view.state.detail?.state === 'ok');
    expect(visibleText(rail)).toContain('記録上のメモ雲孫 / BAAO（人物の記録に文字で残っている会社名です。所属の記録ではありません）');
    expect(visibleText(section(root, '所属'))).toContain('会社への所属の記録はありません。');
  });
});

describe('人と会社: the record page (story-people-and-companies-detail-page-v1)', () => {
  const pageTitle = (root) => findAll(root, (node) => node.tagName === 'H2' && node.attributes?.tabindex === '-1')[0]?.textContent;

  it('turns the ledgers into the record page with its place, steps to the next record and goes back to the ledgers', async () => {
    await writeGraphV2(dataDir);
    const { root, view } = await mountView();
    // Not yet known (own company unset): Owner, 佐藤 花子, 田中 太郎, in the ledger order.
    findAll(ledgerByLabel(root, '所属未確認の人'), (node) => node.tagName === 'BUTTON' && node.attributes['data-key'] === 'person-sato')[0].dispatch('click');
    await waitFor(() => view.state.detail?.state === 'ok');
    expect(pageTitle(root)).toBe('佐藤 花子');
    expect(visibleText(root)).toContain('人2 / 3');
    expect(section(root, '人')).toBeUndefined();
    buttonsNamed(root, '›')[0].dispatch('click');
    await waitFor(() => view.state.detail?.state === 'ok' && view.state.detail.id === 'person-tanaka');
    expect(pageTitle(root)).toBe('田中 太郎');
    expect(visibleText(root)).toContain('人3 / 3');
    // The last record has no next one.
    expect(buttonsNamed(root, '›')[0].attributes.disabled).toBe('');
    buttonsNamed(root, '← 人と会社の一覧へ')[0].dispatch('click');
    expect(view.state.detail).toBeNull();
    expect(ledgerNames(ledgerByLabel(root, '所属未確認の人'))).toEqual(['Owner（あなた）', '佐藤 花子', '田中 太郎']);
  });

  it('shows the add buttons disabled with the host reason to a viewer who cannot write, and the host note instead of the fix link', async () => {
    await writeGraphV2(dataDir);
    const { root, view } = await mountView({
      readOnlyNote: (subject) => (subject ? `${subject.name}を直せるのは管理する人だけです。` : '加えられるのは管理する人だけです。'),
      recordFixNote: 'この組織では、人と会社の名前はまだ直せません。',
    });
    for (const label of ['人を加える', '会社を加える']) expect(buttonsNamed(root, label)[0].attributes.disabled).toBe('');
    expect(visibleText(root)).toContain('加えられるのは管理する人だけです。');
    await view.openEntity('person-tanaka');
    await waitFor(() => view.state.detail?.state === 'ok');
    expect(visibleText(root)).toContain('田中 太郎を直せるのは管理する人だけです。');
    expect(visibleText(root)).toContain('この組織では、人と会社の名前はまだ直せません。');
    expect(findAll(root, (node) => node.tagName === 'A' && node.textContent.includes('情報と関係'))).toEqual([]);
  });

  it('keeps the facts on the page when the host has no rail', async () => {
    await writeGraphV2(dataDir);
    api = await startGraphApi(dataDir);
    const root = new FakeElement('div');
    const view = createPeopleAndCompaniesView({ root, page: PAGE, document: new FakeDocument(), fetcher: api.fetcher, autoLoad: false, now: () => new Date(2026, 8, 26, 12) });
    await view.load();
    await view.openEntity('org-acme');
    await waitFor(() => view.state.detail?.state === 'ok');
    expect(visibleText(section(root, '詳細'))).toContain('IDorg-acme');
  });
});

// ---------------------------------------------------------------------------
// pstack promotion gate (W2-0B-3): this screen on ui/surface-cache.js and ui/optimistic-action.js.
// Each test name starts with the invariant it proves (INV-1 … INV-8 of the Shape C gate).

describe('人と会社: surface-cache / optimistic-action contract (INV-1〜8)', () => {
  const writable = { canCorrect: true, token: TOKEN };
  const SCOPE = Object.freeze({ orgId: 'org-a', personId: 'person-1', sessionEpoch: 'epoch-1' });
  const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  };
  const isLedgerRead = (path, init) => (init?.method ?? 'GET') === 'GET' && String(path).includes('/people-and-companies');
  const isEntityRead = (path, init) => (init?.method ?? 'GET') === 'GET' && String(path).includes('/entities/');

  /** The real host, with chosen requests held until the test lets them answer. */
  async function gatedApi() {
    await writeGraphV2(dataDir);
    api = await startGraphApi(dataDir);
    const holds = [];
    const fetcher = async (path, init = {}) => {
      const hold = holds.find((item) => !item.taken && item.match(path, init));
      if (!hold) return api.fetcher(path, init);
      hold.taken = true;
      hold.request = { path, init };
      hold.arrived.resolve();
      const answer = await hold.gate.promise;
      return typeof answer === 'function' ? answer(path, init) : answer ?? api.fetcher(path, init);
    };
    const holdNext = (match) => {
      const hold = { match, taken: false, arrived: deferred(), gate: deferred() };
      holds.push(hold);
      return {
        arrived: hold.arrived.promise,
        get request() { return hold.request; },
        release: (answer) => hold.gate.resolve(answer),
      };
    };
    return { fetcher, holdNext };
  }

  /** A same-document host with the storage fallback, whose storage events the test sends. */
  function fakeWindow() {
    const listeners = new Set();
    return {
      addEventListener: (name, listener) => { if (name === 'storage') listeners.add(listener); },
      removeEventListener: (name, listener) => { if (name === 'storage') listeners.delete(listener); },
      localStorage: { setItem() {}, removeItem() {} },
      /** What another tab's invalidation looks like here. */
      otherTab: (message) => { for (const listener of [...listeners]) listener({ key: SURFACE_INVALIDATION_CHANNEL, newValue: JSON.stringify(message) }); },
    };
  }

  const companyNames = (view) => view.state.list.payload.companies.map((item) => item.name);

  it('INV-1 reads under the org:person:sessionEpoch scope, and the local host under its personal scope', async () => {
    const { fetcher } = await gatedApi();
    const surfaceA = createPeopleAndCompaniesSurface(SCOPE);
    const surfaceB = createPeopleAndCompaniesSurface({ ...SCOPE, orgId: 'org-b' });
    const { view } = await mountView({ fetcher, surface: surfaceA });
    expect(view.surface.scopeKey).toBe('org-a:person-1:epoch-1');
    expect(surfaceA.list.read()).toMatchObject({ state: 'ready', isComplete: true });
    // Another organization's caches hold nothing of this one.
    expect(surfaceB.list.read()).toMatchObject({ state: 'empty', data: undefined });
    const local = await mountView({ fetcher });
    expect(local.view.surface.scopeKey).toBe('personal:owner:local');
    expect(PEOPLE_AND_COMPANIES_LOCAL_SCOPE).toEqual({ orgId: null, personId: 'owner', sessionEpoch: 'local' });
    // A scope component that could collide with another scope is refused.
    expect(() => createPeopleAndCompaniesSurface({ ...SCOPE, personId: 'a:b' })).toThrow(TypeError);
    view.destroy(); local.view.destroy();
    surfaceA.dispose(); surfaceB.dispose();
  });

  it('INV-1 an invalidation from another tab clears the ledgers, the open record and the form at once', async () => {
    const { fetcher } = await gatedApi();
    const host = fakeWindow();
    const { root, view } = await mountView({ fetcher, scope: SCOPE, surfaceWindow: host, ...writable });
    await view.openEntity('person-tanaka');
    expect(view.state.detail?.state).toBe('ok');
    // A message for another scope changes nothing.
    host.otherTab({ type: 'session-invalidated', scopeKey: 'org-b:person-1:epoch-1' });
    expect(view.state.detail?.id).toBe('person-tanaka');
    host.otherTab({ type: 'session-invalidated', scopeKey: 'org-a:person-1:epoch-1' });
    expect(view.state.detail).toBeNull();
    expect(view.state.list).toMatchObject({ state: 'error', code: 'session_invalidated' });
    expect(view.surface.list.read()).toMatchObject({ state: 'empty', data: undefined });
    const text = visibleText(root);
    expect(text).toContain('ログインの状態が変わったため');
    expect(text).not.toContain('田中 太郎');
    // A second, untyped message (an organization switch) is heard as well: the watch is renewed.
    await view.load();
    expect(view.state.list.state).toBe('ok');
    host.otherTab({ scopeKey: 'org-a:person-1:epoch-1' });
    expect(view.state.list).toMatchObject({ state: 'error', code: 'scope_invalidated' });
    view.destroy();
  });

  it('INV-1 a 401 or 403 read ends the session: every cache of the scope is cleared, and nothing old is shown', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE });
    const detailRead = holdNext(isEntityRead);
    const opening = view.openEntity('person-tanaka');
    await detailRead.arrived;
    detailRead.release(jsonResponse(401, { error: { code: 'unauthorized', message: 'Sign in again' } }));
    await opening;
    expect(view.state.list).toMatchObject({ state: 'error', code: 'session_invalidated' });
    expect(view.state.detail).toBeNull();
    expect(view.surface.list.read().data).toBeUndefined();
    expect(visibleText(root)).not.toContain('田中 太郎');

    await view.load();
    const ledgerRead = holdNext(isLedgerRead);
    const reading = view.load();
    await ledgerRead.arrived;
    ledgerRead.release(jsonResponse(403, { error: { code: 'forbidden', message: 'No access' } }));
    await reading;
    expect(view.state.list).toMatchObject({ state: 'error', code: 'session_invalidated' });
    view.destroy();
  });

  it('INV-2 a failed re-read keeps the shown records but says they are not the latest, never ready', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE });
    const shown = view.state.list;
    const ledgerRead = holdNext(isLedgerRead);
    const reading = view.load();
    await ledgerRead.arrived;
    // While reading again, the last complete read stays on screen (SWR), not the skeleton.
    expect(view.surface.list.read().state).toBe('revalidating');
    expect(view.state.list).toBe(shown);
    ledgerRead.release(jsonResponse(503, { error: { code: 'graph_unavailable', message: 'graph.json が読めません' } }));
    await reading;
    expect(view.surface.list.read()).toMatchObject({ state: 'stale_error', isComplete: true });
    expect(view.state.list).toBe(shown);
    const warning = findAll(root, (node) => node.attributes?.['data-surface-state'] === 'stale_error')[0];
    expect(visibleText(warning)).toContain('最新ではありません');
    expect(visibleText(warning)).toContain('graph.json が読めません');
    // Reading again successfully is what makes it the latest again.
    await view.load();
    expect(view.surface.list.read().state).toBe('ready');
    expect(findAll(root, (node) => node.attributes?.['data-surface-state'] === 'stale_error')).toHaveLength(0);
    view.destroy();
  });

  it('INV-2 a retry from stale_error superseded by leaving the screen stays stale_error (W2-0A carry-over)', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE });
    const failing = holdNext(isLedgerRead);
    const failed = view.load();
    await failing.arrived;
    failing.release(jsonResponse(503, { error: { code: 'graph_unavailable', message: 'down' } }));
    await failed;
    expect(view.surface.list.read().state).toBe('stale_error');
    // stale_error → begin() (the retry) → supersede() (detach) must not turn into ready.
    const retry = holdNext(isLedgerRead);
    const retrying = view.load();
    await retry.arrived;
    expect(view.surface.list.read().state).toBe('revalidating');
    view.detach();
    expect(view.surface.list.read()).toMatchObject({ state: 'stale_error', isComplete: true });
    // The superseded retry's late answer is dropped, so it cannot claim the latest either.
    retry.release();
    await retrying;
    expect(view.surface.list.read().state).toBe('stale_error');
    // Coming back shows the records with the warning, then reads again behind them.
    const again = holdNext(isLedgerRead);
    view.attach();
    await again.arrived;
    // The warning stays while reading again; only a successful read removes it.
    expect(findAll(root, (node) => node.attributes?.['data-surface-state'] === 'stale_error')).toHaveLength(1);
    again.release();
    await waitFor(() => view.surface.list.read().state === 'ready');
    expect(findAll(root, (node) => node.attributes?.['data-surface-state'] === 'stale_error')).toHaveLength(0);
    view.destroy();
  });

  it('INV-2 a failed re-read of an opened record keeps the record with the warning', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE });
    await view.openEntity('person-tanaka');
    const reread = holdNext(isEntityRead);
    const reading = view.openEntity('person-tanaka');
    await reread.arrived;
    // Read again behind the shown record, not replaced by the skeleton.
    expect(view.state.detail).toMatchObject({ id: 'person-tanaka', state: 'ok' });
    reread.release(jsonResponse(503, { error: { code: 'graph_unavailable', message: 'down' } }));
    await reading;
    expect(view.state.detail).toMatchObject({ id: 'person-tanaka', state: 'ok' });
    expect(view.surface.detail('person-tanaka').read().state).toBe('stale_error');
    expect(findAll(root, (node) => node.tagName === 'H2' && node.textContent === '田中 太郎')).toHaveLength(1);
    expect(visibleText(findAll(root, (node) => node.attributes?.['data-surface-state'] === 'stale_error')[0])).toContain('最新ではありません');
    view.destroy();
  });

  it('INV-2 surface-cache itself keeps stale_error through begin() then supersede() until a re-read succeeds', () => {
    const cache = createSurfaceCache(SCOPE, { window: undefined });
    cache.accept(cache.begin(), { data: { version: 1 }, isComplete: true });
    const error = new Error('offline');
    cache.fail(cache.begin(), error);
    for (let round = 0; round < 3; round += 1) {
      cache.begin();
      cache.supersede();
      expect(cache.read()).toMatchObject({ state: 'stale_error', data: { version: 1 }, error });
    }
    // A partial answer of a retry is not a success either.
    const partial = cache.begin();
    cache.accept(partial, { data: { version: 2 }, isComplete: false });
    cache.supersede();
    expect(cache.read()).toMatchObject({ state: 'stale_error', data: { version: 1 } });
    cache.accept(cache.begin(), { data: { version: 2 }, isComplete: true });
    cache.supersede();
    expect(cache.read()).toMatchObject({ state: 'ready', data: { version: 2 }, error: null });
    cache.dispose();
  });

  it('INV-3 該当操作なし: the ledgers arrive as one complete answer, and a partial snapshot is never drawn as the ledgers', async () => {
    const { fetcher } = await gatedApi();
    const surface = createPeopleAndCompaniesSurface(SCOPE);
    const accepted = [];
    const accept = surface.list.accept;
    surface.list.accept = (requestGen, snapshot) => { accepted.push(snapshot.isComplete); return accept(requestGen, snapshot); };
    const { view } = await mountView({ fetcher, surface });
    await view.openEntity('person-tanaka');
    // This screen reads no pages: every read it settles is complete.
    expect(accepted).toEqual([true]);
    view.destroy();
    // Even if a host fed the cache a partial read, the page shows the skeleton, not a short ledger.
    const partialSurface = createPeopleAndCompaniesSurface({ ...SCOPE, sessionEpoch: 'epoch-2' });
    const known = view.state.list;
    partialSurface.list.accept(partialSurface.list.begin(), { data: known, isComplete: false });
    expect(partialSurface.list.read()).toMatchObject({ state: 'partial_streaming', isComplete: false });
    const root = new FakeElement('div');
    const partialView = createPeopleAndCompaniesView({ root, rail: new FakeElement('div'), page: PAGE, document: new FakeDocument(), fetcher, autoLoad: false, surface: partialSurface });
    expect(partialView.state.list).toEqual({ state: 'loading' });
    expect(findAll(root, (node) => String(node.className).includes('bb-ws-skeleton'))).not.toHaveLength(0);
    expect(visibleText(root)).not.toContain('田中 太郎');
    partialView.destroy();
    surface.dispose(); partialSurface.dispose();
  });

  it('INV-4 an older ledgers read that answers last is dropped', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { view } = await mountView({ fetcher, scope: SCOPE });
    const older = holdNext(isLedgerRead);
    const first = view.load();
    await older.arrived;
    await view.load();
    const latest = view.surface.list.read();
    older.release(async (path, init) => {
      const response = await api.fetcher(path, init);
      const body = await response.json();
      return jsonResponse(200, { ...body, companies: body.companies.map((item) => ({ ...item, name: `古い${item.name}` })) });
    });
    await first;
    expect(view.surface.list.read().requestGen).toBe(latest.requestGen);
    expect(companyNames(view).some((name) => name.startsWith('古い'))).toBe(false);
    view.destroy();
  });

  it('INV-4 a closed record does not open again when its read answers late', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE });
    const detailRead = holdNext(isEntityRead);
    const opening = view.openEntity('person-tanaka');
    await detailRead.arrived;
    // The skeleton stands in for the record while it is read.
    expect(findAll(root, (node) => node.attributes?.['aria-label'] === '記録を読み込み中')).toHaveLength(1);
    view.showList();
    detailRead.release();
    await opening;
    expect(view.state.detail).toBeNull();
    expect(ledgerByLabel(root, '所属未確認の人')).toBeDefined();
    // Moving to another record drops the first one's late answer too.
    const slow = holdNext(isEntityRead);
    const first = view.openEntity('person-tanaka');
    await slow.arrived;
    await view.openEntity('org-acme');
    slow.release();
    await first;
    expect(view.state.detail).toMatchObject({ id: 'org-acme', state: 'ok' });
    view.destroy();
  });

  it('INV-4 detach and attach are apart from destroy: a read in flight cannot redraw a left screen, a revisit shows the cache at once', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const surface = createPeopleAndCompaniesSurface(SCOPE);
    const { root, view } = await mountView({ fetcher, surface });
    const ledgerRead = holdNext(isLedgerRead);
    const reading = view.load();
    await ledgerRead.arrived;
    view.detach();
    expect(view.attached).toBe(false);
    expect(root.children).toHaveLength(0);
    ledgerRead.release();
    await reading;
    expect(root.children).toHaveLength(0);
    // The last complete read is kept for the revisit: drawn at once, read again behind it.
    const revisit = holdNext(isLedgerRead);
    view.attach();
    expect(ledgerByLabel(root, '所属未確認の人')).toBeDefined();
    await revisit.arrived;
    expect(view.surface.list.read().state).toBe('revalidating');
    revisit.release();
    await waitFor(() => view.surface.list.read().state === 'ready');
    // A host that keeps the surface across destroy() also gets the records at once in a new view.
    view.destroy();
    expect(surface.disposed).toBe(false);
    const nextRoot = new FakeElement('div');
    const next = createPeopleAndCompaniesView({ root: nextRoot, rail: new FakeElement('div'), page: PAGE, document: new FakeDocument(), fetcher, autoLoad: false, surface });
    expect(ledgerByLabel(nextRoot, '所属未確認の人')).toBeDefined();
    expect(findAll(nextRoot, (node) => String(node.className).includes('bb-ws-skeleton'))).toHaveLength(0);
    next.destroy();
    surface.dispose();
  });

  it('INV-4 the first read shows the common workspace skeleton, not a page-specific one', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const first = holdNext(isLedgerRead);
    const root = new FakeElement('div');
    const view = createPeopleAndCompaniesView({ root, rail: new FakeElement('div'), page: PAGE, document: new FakeDocument(), fetcher, scope: SCOPE });
    await first.arrived;
    const skeleton = findAll(root, (node) => String(node.className).includes('bb-ws-skeleton '))[0];
    expect(skeleton.attributes).toMatchObject({ role: 'group', 'aria-busy': 'true', 'aria-label': '人と会社を読み込み中' });
    expect(root.attributes['aria-busy']).toBe('true');
    first.release();
    await waitFor(() => view.state.list.state === 'ok');
    expect(root.attributes['aria-busy']).toBe('false');
    view.destroy();
  });

  it('INV-5 every write is confirmed_only: nothing shows as saved before the host answers, and nothing is deleted', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE, ...writable });
    const post = holdNext((path, init) => init?.method === 'POST');
    buttonsNamed(root, '会社を加える')[0].dispatch('click');
    type(root, 'name', 'Globex');
    type(root, 'reason', '新しい取引先として記録する。');
    const saving = submit(root);
    await post.arrived;
    expect(view.lastWrite).toMatchObject({ state: 'pending', mode: 'confirmed_only', pendingOverlay: undefined });
    expect(companyNames(view)).not.toContain('Globex');
    expect(visibleText(root)).not.toContain('保存しました');
    // The one write carries an Idempotency-Key, so a resend cannot save twice.
    expect(post.request.init.headers['Idempotency-Key']).toBe(view.lastWrite.idempotencyKey);
    post.release();
    await saving;
    await waitFor(() => companyNames(view).includes('Globex') && view.state.detail?.state === 'ok');
    expect(view.lastWrite).toMatchObject({ state: 'confirmed', mode: 'confirmed_only' });
    // There is no delete at all: the page says so and never sends one.
    expect(visibleText(root)).toContain(NO_DELETE_NOTE);
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    view.destroy();
  });

  it('INV-6 a write never rewrites the canonical records: what is shown after it is the host read-back', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE, ...writable });
    const before = view.surface.list.read().data;
    const post = holdNext((path, init) => init?.method === 'POST');
    buttonsNamed(root, '会社を加える')[0].dispatch('click');
    type(root, 'name', 'Globex');
    type(root, 'reason', '記録する。');
    const saving = submit(root);
    await post.arrived;
    // While pending, the cached canonical snapshot is the same object: no overlay was merged into it.
    expect(view.surface.list.read().data).toBe(before);
    expect(view.lastWrite.pendingOverlay).toBeUndefined();
    post.release();
    await saving;
    await waitFor(() => companyNames(view).includes('Globex'));
    const shown = view.state.list.payload.companies.find((item) => item.name === 'Globex');
    const host = await (await api.fetcher('/api/graph/people-and-companies')).json();
    expect(shown.digest).toBe(host.companies.find((item) => item.name === 'Globex').digest);
    expect(shown.digest).toEqual(expect.any(String));
    view.destroy();
  });

  it('INV-7 a refusal or a conflict leaves the last confirmed records, with nothing to roll back', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE, ...writable });
    const before = view.surface.list.read().data;
    for (const [status, code] of [[400, 'correction_invalid'], [409, 'stale_digest']]) {
      const post = holdNext((path, init) => init?.method === 'POST');
      if (!control(root, 'name')) buttonsNamed(root, '会社を加える')[0].dispatch('click');
      type(root, 'name', 'Globex');
      type(root, 'reason', '記録する。');
      const saving = submit(root);
      await post.arrived;
      post.release(jsonResponse(status, { error: { code, message: 'refused' } }));
      await saving;
      expect(view.lastWrite).toMatchObject({ state: 'rolled_back', mode: 'confirmed_only', pendingOverlay: undefined });
      expect(view.surface.list.read()).toMatchObject({ state: 'ready', data: before });
      expect(companyNames(view)).not.toContain('Globex');
      expect(visibleText(root)).not.toContain('保存しました');
    }
    view.destroy();
  });

  it('INV-8 a read that left before a write is dropped, and the records are read again after it', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE, ...writable });
    const older = holdNext(isLedgerRead);
    const reading = view.load();
    await older.arrived;
    buttonsNamed(root, '会社を加える')[0].dispatch('click');
    type(root, 'name', 'Globex');
    type(root, 'reason', '記録する。');
    await submit(root);
    await waitFor(() => companyNames(view).includes('Globex'));
    // The read from before the write answers last with what it saw then: it is not applied.
    older.release(async (path, init) => {
      const response = await api.fetcher(path, init);
      const body = await response.json();
      return jsonResponse(200, { ...body, companies: body.companies.filter((item) => item.name !== 'Globex') });
    });
    await reading;
    expect(companyNames(view)).toContain('Globex');
    view.destroy();
  });

  it('INV-8 an answer that may or may not have saved goes to reconciling_unknown and reads the host again instead of rolling back', async () => {
    const { fetcher, holdNext } = await gatedApi();
    const { root, view } = await mountView({ fetcher, scope: SCOPE, ...writable });
    const reads = () => api.requests.filter((request) => request.method === 'GET' && request.path.includes('/people-and-companies')).length;
    const readsBefore = reads();
    const post = holdNext((path, init) => init?.method === 'POST');
    buttonsNamed(root, '会社を加える')[0].dispatch('click');
    type(root, 'name', 'Globex');
    type(root, 'reason', '記録する。');
    const saving = submit(root);
    await post.arrived;
    // The request reached the host and was saved, but the answer was lost on the way back.
    post.release(async (path, init) => {
      await api.fetcher(path, init);
      throw new TypeError('Failed to fetch');
    });
    await saving;
    expect(view.lastWrite).toMatchObject({ state: 'reconciling_unknown', mode: 'confirmed_only' });
    expect(visibleText(section(root, '会社を加える'))).toContain('保存されたかはまだ確定していません');
    expect(visibleText(root)).not.toContain('保存しました');
    // The truth comes from reading the host again, not from guessing it failed.
    await waitFor(() => reads() > readsBefore && companyNames(view).includes('Globex'));
    view.destroy();
  });
});
