import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import * as view from '../../ui/people-and-companies-view.js';
import * as detailPage from '../../ui/people-and-companies/detail-page.js';
import * as model from '../../ui/people-and-companies/model.js';
import { FakeDocument } from './graph-ui-harness.mjs';

// The exports of ui/people-and-companies-view.js before the record's page was moved out.
const VIEW_EXPORTS = [
  'COMPANY_KIND_LABELS',
  'COMPANY_LEDGER_COLUMNS',
  'NO_DELETE_NOTE',
  'PEOPLE_AND_COMPANIES_LOCAL_SCOPE',
  'PEOPLE_AND_COMPANIES_VIEW_CONTRACT_VERSION',
  'PEOPLE_LEDGER_COLUMNS',
  'PERSON_COMPANIES_TITLE',
  'PERSON_PROJECTS_TITLE',
  'PROJECT_ROLES_MESSAGES',
  'PROJECT_ROLE_KIND_LABELS',
  'VIEWER_RELATION_MESSAGES',
  'VIEWER_RELATION_STATES',
  'VIEWER_RELATION_TITLE',
  'companyKindLabel',
  'createPeopleAndCompaniesSurface',
  'createPeopleAndCompaniesView',
  'groupPeople',
  'normalizeEntityDetail',
  'normalizePeopleAndCompanies',
  'normalizeProjectRoles',
  'normalizeViewerRelation',
  'personOrgNote',
  'personStanding',
  'projectRoleText',
  'relatedRoleLabel',
  'roleListText',
  'splitPersonMemberships',
];

describe('人と会社: 記録のページの分離', () => {
  it('keeps every export of the view, with the same values', () => {
    expect(Object.keys(view).sort()).toEqual([...VIEW_EXPORTS].sort());
    expect(VIEW_EXPORTS).toHaveLength(27);
    expect(view.NO_DELETE_NOTE).toBe(detailPage.NO_DELETE_NOTE);
    expect(view.NO_DELETE_NOTE).toBe('消す操作はありません。所属は終了日を入れて「終える」と一覧から外れ、記録は履歴に残ります。');
    for (const name of VIEW_EXPORTS.filter((key) => Object.hasOwn(model, key))) expect(view[name], name).toBe(model[name]);
  });

  it('exports only the page factory and the note, and never imports the view back', async () => {
    expect(Object.keys(detailPage).sort()).toEqual(['NO_DELETE_NOTE', 'createPeopleAndCompaniesDetailPage']);
    const source = await readFile(new URL('../../ui/people-and-companies/detail-page.js', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from '[^']*people-and-companies-view\.js'/u);
    expect(source).not.toMatch(/\b(gm|ceo|admin|owner_role|member_role)\b/u);
  });

  it('draws the page from the state it is handed and reports its head', () => {
    const doc = new FakeDocument();
    const state = { list: { state: 'loading' }, detail: { id: 'person-x', state: 'loading' } };
    const part = detailPage.createPeopleAndCompaniesDetailPage({
      doc,
      state,
      layout: { inline: true },
      can: { addMembership: false, endMembership: false },
      writable: false,
      correction: { render: () => null },
      correctionHref: (id) => `#graph?entity_id=${id}`,
      asOf: () => '2025-06-01T00:00:00.000Z',
      actionButton: () => null,
      actionGroup: () => null,
      staleNotice: () => null,
      openEntity: async () => {},
      backToList: () => {},
    });
    const nodes = part.detailPage();
    expect(nodes).toHaveLength(2);
    expect(part.top).toBe(nodes[0]);
    // A loading record has no heading to move to yet.
    expect(part.head).toBeNull();
  });
});
