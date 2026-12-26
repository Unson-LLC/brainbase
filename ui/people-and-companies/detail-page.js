/*
 * The record's page of 「人と会社」: a way back to the ledgers with the record's
 * place and previous / next, the head with what can be done to this record,
 * then its memberships, projects and (for a person) the relation to the viewer.
 * The record's facts (`detailFacts`) are also what the host's rail shows.
 *
 * Drawn from `people-and-companies-view.js`, which owns the state, the reads,
 * the writes and the layout; it hands this part what it needs to draw and to
 * act (open a record, go back to the ledgers, open a correction form).  This
 * module keeps no global state: everything lives in the one page made by
 * `createPeopleAndCompaniesDetailPage()`.
 */

import {
  badge,
  button,
  graphStateNotice,
  makeElement,
  provenanceSummary,
  relationLabel,
  textOrNull,
  validityLabel,
} from '../graph-view-shared.js';
import {
  workspaceButton,
  workspaceDefinition,
  workspaceNotice,
} from '../workspace-kit.js';
import { workspaceSkeleton } from '../workspace-kit.js?capability=workspace-skeleton-v1';
import {
  COMPANY_KIND_LABELS,
  COMPANY_KIND_SOURCE_LABELS,
  PROJECT_ROLE_KIND_LABELS,
  PERSON_PROJECTS_TITLE,
  VIEWER_RELATION_TITLE,
  PERSON_COMPANIES_TITLE,
  VIEWER_RELATION_MESSAGES,
  PROJECT_ROLES_MESSAGES,
  normalizeProjectRoles,
  normalizeViewerRelation,
  projectRoleText,
  roleListText,
  projectTitle,
  splitPersonMemberships,
  companyKindLabel,
  relatedRoleLabel,
  ownKey,
  nameInitial,
  markTone,
  groupPeople,
  personStanding,
  personOrgNote,
  roleLine,
  reasonText,
  sourceLine,
  hasEntityProvenance,
  entityProvenanceText,
  projectRoleSource,
  sameProjectRoleTarget,
} from './model.js';

/** What the page says next to the actions: nothing is deleted, a membership is ended. */
export const NO_DELETE_NOTE = '消す操作はありません。所属は終了日を入れて「終える」と一覧から外れ、記録は履歴に残ります。';

/**
 * The record's page for one view.
 *
 * @param {object} options
 * @param {Document} options.doc
 * @param {{ list: object, detail: object | null }} options.state The view's state, read on every draw.
 * @param {{ inline: boolean }} options.layout Whether the facts stay on the page (no rail of the host's).
 * @param {{ addMembership: boolean, endMembership: boolean }} options.can What the viewer may do.
 * @param {boolean} options.writable Whether the host lets this viewer write.
 * @param {object} options.correction The view's correction (`render`, `openCreate`, `openEdge`).
 * @param {string} [options.recordFixNote]
 * @param {(id: string) => string} options.correctionHref
 * @param {() => string} options.asOf
 * @param {Function} options.actionButton The view's action button.
 * @param {Function} options.actionGroup The view's action group.
 * @param {(stale: object | null, onRetry: () => void) => object | null} options.staleNotice
 * @param {(id: string, options?: { keepCorrection?: boolean }) => Promise<void>} options.openEntity
 * @param {() => void} options.backToList
 */
export function createPeopleAndCompaniesDetailPage({
  doc,
  state,
  layout,
  can,
  writable,
  correction,
  recordFixNote,
  correctionHref,
  asOf,
  actionButton,
  actionGroup,
  staleNotice,
  openEntity,
  backToList,
}) {
  // The last drawn page and its heading: where the view moves after opening a record.
  let detailTop = null;
  let detailHead = null;

  /** The listed records of the opened record's kind, in the order the ledgers show them. */
  function listedIds(type) {
    if (state.list.state !== 'ok') return [];
    const payload = state.list.payload;
    if (type === 'org') return payload.companies.filter((company) => company.active).map((company) => company.id);
    const groups = groupPeople(payload);
    return [...groups.internal, ...groups.external.flatMap((group) => group.people), ...groups.unknown].map((person) => person.id);
  }

  function detailNav(entity) {
    const nav = makeElement(doc, 'nav', { className: 'bb-pc-detail-nav', attrs: { 'aria-label': '人と会社の一覧の中の位置' } });
    nav.append(button(doc, '← 人と会社の一覧へ', backToList, { className: 'bb-ws-button is-quiet bb-pc-back' }));
    const type = entity?.type === 'org' ? 'org' : 'person';
    const ids = listedIds(type);
    const index = entity ? ids.indexOf(entity.id) : -1;
    if (index >= 0) {
      const place = makeElement(doc, 'span', { className: 'bb-pc-detail-place' });
      place.append(
        makeElement(doc, 'span', { text: type === 'org' ? '会社' : '人' }),
        makeElement(doc, 'span', { className: 'bb-pc-count', text: `${index + 1} / ${ids.length}` }),
      );
      const step = (offset, text, label) => workspaceButton(doc, {
        text,
        variant: 'quiet',
        disabled: !ids[index + offset],
        attrs: { 'aria-label': label },
        onClick: () => { if (ids[index + offset]) void openEntity(ids[index + offset]); },
      });
      nav.append(place, step(-1, '‹', '前へ'), step(1, '›', '次へ'));
    }
    return nav;
  }

  function detailHeadOf(entity, standing, company) {
    const head = makeElement(doc, 'header', { className: 'bb-pc-detail-head' });
    const mark = makeElement(doc, 'span', {
      className: `bb-pc-mark ${entity.type === 'org' ? 'bb-pc-company-mark' : 'bb-pc-person-mark'} bb-pc-tone-${markTone(entity.id)} bb-pc-detail-mark`,
      text: nameInitial(entity.name),
      attrs: { 'aria-hidden': 'true' },
    });
    const copy = makeElement(doc, 'div', { className: 'bb-pc-detail-copy' });
    const listed = state.list.state === 'ok' ? state.list.payload.people.find((person) => person.id === entity.id) : null;
    // The heading takes the focus when the page opens, so a keyboard or screen reader lands here.
    const title = makeElement(doc, 'h2', { text: listed?.isOwner ? `${entity.name}（あなた）` : entity.name, attrs: { tabindex: '-1' } });
    detailHead = title;
    const sub = [
      entity.type === 'org' ? '会社' : '人',
      entity.type === 'person' ? textOrNull(entity.title) : null,
      standing,
      entity.type === 'org' && company ? `所属する人 ${company.memberIds.length}人` : null,
    ].filter(Boolean).join(' · ');
    copy.append(title, makeElement(doc, 'p', { className: 'bb-pc-detail-sub', text: sub }));
    const summary = textOrNull(entity.summary);
    if (summary) copy.append(makeElement(doc, 'p', { className: 'bb-pc-detail-lead', text: summary }));
    head.append(mark, copy);
    return head;
  }

  /** What can be done to this record, gathered under its head. */
  function detailActions(entity, memberships) {
    const subject = { id: entity.id, type: entity.type, name: entity.name };
    const reasonId = 'bb-pc-detail-reason';
    const buttons = entity.type === 'org'
      ? [actionButton('所属する人を加える', can.addMembership, () => openMembership(entity), { variant: 'primary', reasonId, adds: true })]
      : [
        actionButton('所属を付ける', can.addMembership, () => openMembership(entity), { variant: 'primary', reasonId, adds: true }),
        // Only a membership of a company is ended here; a project membership or an unresolved one never is.
        ...memberships.filter((edge) => edge.active && edge.counterpart?.type === 'org').map((edge) => actionButton(
          `「${edge.counterpart.name}」の所属を終える`,
          can.endMembership,
          () => openEndMembership(edge, entity),
          { reasonId },
        )),
      ];
    const fix = recordFixNote
      ? makeElement(doc, 'p', { className: 'bb-pc-action-note', text: recordFixNote })
      : (() => {
        const line = makeElement(doc, 'p', { className: 'bb-pc-action-note' });
        line.append(
          makeElement(doc, 'span', { text: '名前・別名・要約の間違いは、' }),
          makeElement(doc, 'a', { text: '情報と関係でこの記録を開いて直します', attrs: { href: correctionHref(entity.id) } }),
          makeElement(doc, 'span', { text: '。' }),
        );
        return line;
      })();
    const endNote = entity.type === 'org' && (can.endMembership || !writable)
      ? `${NO_DELETE_NOTE}所属する人の所属は、下の「所属する人」の各行で終えます。`
      : NO_DELETE_NOTE;
    return actionGroup({ label: entity.type === 'org' ? 'この会社への操作' : 'この人への操作', className: 'bb-pc-detail-actions', buttons, notes: [endNote, fix], subject, reasonId });
  }

  function detailFacts(entity, listed, company, ownId) {
    return workspaceDefinition(doc, [
      ...(entity.type === 'person' && listed ? [['区分', personStanding(listed, ownId)]] : []),
      ...(entity.type === 'person' && Object.hasOwn(entity, 'title') ? [['肩書', textOrNull(entity.title) ?? '未登録']] : []),
      ...(entity.type === 'person' && listed && personOrgNote(listed, ownId)
        ? [['記録上のメモ', `${personOrgNote(listed, ownId)}（人物の記録に文字で残っている会社名です。所属の記録ではありません）`]]
        : []),
      ...(entity.type === 'person' && Object.hasOwn(entity, 'reason') ? [['理由', textOrNull(entity.reason) ?? '未登録']] : []),
      ...(entity.type === 'person' && hasEntityProvenance(entity) ? [['出典', entityProvenanceText(entity.provenance)]] : []),
      ...(entity.type === 'org' && entity.id === ownId ? [['区分', '自社']] : []),
      ...(company && company.kinds.length > 0 ? [['種類', company.kinds.map((item) => {
        const sources = item.sources.map((source) => ownKey(COMPANY_KIND_SOURCE_LABELS, source) ?? source).join('・');
        return `${ownKey(COMPANY_KIND_LABELS, item.kind) ?? item.kind}（${sources}から）`;
      }).join('、')]] : []),
      ...(company?.lifecycleStage ? [['記録上の段階', company.lifecycleStage]] : []),
      ['有効期間', validityLabel(entity, asOf())],
      ['ID', entity.id],
    ]);
  }

  function detailBlock(title, content) {
    const block = makeElement(doc, 'section', { className: 'bb-pc-detail-block', attrs: { 'aria-label': title } });
    block.append(makeElement(doc, 'h3', { text: title }));
    for (const item of [content].flat()) if (item) block.append(item);
    return block;
  }

  function detailPage() {
    const detail = state.detail;
    detailTop = null;
    detailHead = null;
    const notice = detail.state === 'loading'
      ? workspaceSkeleton(doc, { variant: 'drawer', count: 1, ariaLabel: '記録を読み込み中' })
      : graphStateNotice(doc, detail, { onRetry: () => void openEntity(detail.id) });
    if (notice) {
      const nav = detailNav(null);
      detailTop = nav;
      return [nav, notice];
    }
    const { entity, outgoing, incoming } = detail.payload;
    const listed = state.list.state === 'ok' ? state.list.payload.people.find((person) => person.id === entity.id) : null;
    const ownId = state.list.state === 'ok' ? state.list.payload.ownCompany.id : null;
    const company = state.list.state === 'ok' && entity.type === 'org'
      ? state.list.payload.companies.find((item) => item.id === entity.id)
      : null;
    const standing = entity.type === 'person' && listed
      ? personStanding(listed, ownId)
      : entity.type === 'org' && entity.id === ownId ? '自社' : companyKindLabel(company) || null;
    const personMemberships = entity.type === 'org' ? null : splitPersonMemberships(outgoing);
    const memberships = entity.type === 'org'
      ? incoming.filter((edge) => edge.relation === 'member_of')
      : personMemberships.companies;
    const page = makeElement(doc, 'article', { className: 'bb-pc-detail', attrs: { 'aria-label': `${entity.type === 'org' ? '会社' : '人'}「${entity.name}」` } });
    detailTop = page;
    page.append(detailNav(entity), detailHeadOf(entity, standing, company));
    const stale = staleNotice(detail.stale, () => void openEntity(entity.id, { keepCorrection: true }));
    if (stale) page.append(stale);
    const actions = detailActions(entity, memberships);
    if (actions) page.append(actions);
    // A membership form opens right under the actions that open it.
    const panel = correction.render(doc);
    if (panel) page.append(panel);
    // Without a rail of the host's, the facts stay on the page.
    if (layout.inline) page.append(detailBlock('詳細', detailFacts(entity, listed, company, ownId)));
    if (entity.type === 'org') {
      page.append(
        detailBlock('所属する人', edgeList(memberships, '所属する人の記録はありません。', { actions: (edge) => membershipActions(edge, entity) })),
        detailBlock('この会社のプロジェクト', edgeList(incoming.filter((edge) => edge.relation === 'owned_by'), 'この会社のプロジェクトの記録はありません。')),
        detailBlock('顧客・協業先として関わるプロジェクト', edgeList(outgoing.filter((edge) => edge.relation === 'related_to'), '顧客・協業先として関わるプロジェクトの記録はありません。', { roleLabel: relatedRoleLabel })),
      );
      if (company && company.deals.length > 0) page.append(detailBlock('提案中の案件', dealList(company.deals)));
    } else {
      page.append(
        // A person's company memberships are ended from the actions under the head.
        detailBlock(PERSON_COMPANIES_TITLE, edgeList([...memberships, ...personMemberships.unresolved], '会社への所属の記録はありません。', {
          note: (edge) => (edge.counterpart?.type === 'org' ? null : '相手が会社か確認できない記録です'),
        })),
        guardedBlock(PERSON_PROJECTS_TITLE, PROJECT_ROLES_MESSAGES.invalid, () => projectsBlock(detail.payload, outgoing, personMemberships.projects)),
      );
      const relation = guardedBlock(VIEWER_RELATION_TITLE, VIEWER_RELATION_MESSAGES.invalid, () => viewerRelationBlock(detail.payload, entity, listed));
      if (relation) page.append(relation);
    }
    return [page];
  }

  function edgeList(edges, empty, { roleLabel = textOrNull, actions, note } = {}) {
    if (edges.length === 0) return makeElement(doc, 'p', { className: 'bb-pc-empty', text: empty });
    const list = makeElement(doc, 'ul', { className: 'bb-pc-relation-list' });
    for (const edge of edges) {
      const item = makeElement(doc, 'li', { className: `bb-pc-relation${edge.active ? '' : ' is-ended'}` });
      const head = makeElement(doc, 'div', { className: 'bb-pc-relation-head' });
      head.append(makeElement(doc, 'strong', { text: edge.counterpart.name }), badge(doc, relationLabel(edge.relation), 'muted'));
      const source = provenanceSummary(edge.provenance);
      item.append(
        head,
        makeElement(doc, 'span', { className: 'bb-pc-relation-meta', text: [
          validityLabel(edge, asOf()),
          note?.(edge) ?? null,
          roleLine(edge, roleLabel),
          reasonText(edge),
          sourceLine(source),
        ].filter(Boolean).join('　') }),
      );
      const controls = actions?.(edge) ?? [];
      if (controls.length > 0) {
        const row = makeElement(doc, 'div', { className: 'bb-pc-relation-actions' });
        row.append(...controls);
        item.append(row);
      }
      list.append(item);
    }
    return list;
  }

  /**
   * A person's projects.  With the host's `projectRoles`, the roles it read for
   * the viewer (RACI, project membership, participation), with what is not
   * recorded said as such and a partial read never shown as none.  An older
   * host without them keeps the relations, now with project memberships.
   */
  function projectsBlock(payload, outgoing, projectMemberships) {
    const roles = normalizeProjectRoles(payload);
    if (roles.state === 'absent') {
      const edges = [
        ...projectMemberships,
        ...outgoing.filter((edge) => edge.relation === 'participates_in' || edge.relation === 'accountable_for'),
      ];
      return detailBlock('関わるプロジェクト', edgeList(edges, '関わるプロジェクトの記録はありません。'));
    }
    if (roles.state === 'invalid') {
      return detailBlock(PERSON_PROJECTS_TITLE, workspaceNotice(doc, { label: '読み取れません', tone: 'danger', text: PROJECT_ROLES_MESSAGES.invalid }));
    }
    const content = [];
    if (roles.state !== 'complete') content.push(workspaceNotice(doc, { label: '一部を読み取れません', tone: 'warning', text: PROJECT_ROLES_MESSAGES[roles.state] }));
    if (roles.items.length > 0) content.push(projectRoleList(roles.items, roles.state));
    else if (roles.state === 'complete') content.push(makeElement(doc, 'p', { className: 'bb-pc-empty', text: PROJECT_ROLES_MESSAGES.empty }));
    return detailBlock(PERSON_PROJECTS_TITLE, content);
  }

  /** A block built from a host's optional answer; if it cannot be drawn, only that block says so and the page stays. */
  function guardedBlock(title, message, build) {
    try {
      return build();
    } catch {
      return detailBlock(title, workspaceNotice(doc, { label: '読み取れません', tone: 'danger', text: message }));
    }
  }

  function projectRoleList(items, rolesStatus) {
    // 「RACI役割: 未割当」は読み取りが complete のときだけ言える。partial/unknown では未読の割当があり得る。
    const rolesComplete = rolesStatus === 'complete';
    const activeRaciItems = items.filter((item) => item.kind === 'raci_assignment' && item.active !== false);
    const list = makeElement(doc, 'ul', { className: 'bb-pc-relation-list' });
    for (const item of items) {
      const ended = item.active === false;
      const row = makeElement(doc, 'li', { className: `bb-pc-relation${ended ? ' is-ended' : ''}` });
      const head = makeElement(doc, 'div', { className: 'bb-pc-relation-head' });
      head.append(makeElement(doc, 'strong', { text: projectTitle(item) }), badge(doc, ownKey(PROJECT_ROLE_KIND_LABELS, item.kind), 'muted'));
      if (ended) head.append(badge(doc, '終了', 'muted'));
      const meta = item.kind === 'project_membership'
        ? [
          validityLabel({ validFrom: item.validFrom ?? null, validTo: item.validTo ?? null, active: !ended }, asOf()),
          // Canonical roles live on raci_assignment; note unassigned RACI only on active memberships without one.
          rolesComplete && !ended && !activeRaciItems.some((raci) => sameProjectRoleTarget(item, raci)) ? 'RACI役割: 未割当' : null,
          `理由: ${textOrNull(item.reason) ?? '未登録'}`,
          sourceLine(provenanceSummary(projectRoleSource(item.provenance))),
        ]
        : [
          validityLabel({ validFrom: item.validFrom ?? null, validTo: item.validTo ?? null, active: !ended }, asOf()),
          `役割: ${projectRoleText(item) ?? '未登録'}`,
          `責任範囲: ${textOrNull(item.authorityScope) ?? '未登録'}`,
          `理由: ${textOrNull(item.reason) ?? '未登録'}`,
          sourceLine(provenanceSummary(projectRoleSource(item.provenance))),
        ];
      row.append(
        head,
        makeElement(doc, 'span', { className: 'bb-pc-relation-meta', text: meta.filter(Boolean).join('　') }),
      );
      list.append(row);
    }
    return list;
  }

  /**
   * あなたとの関係: only the projects the viewer can read that both share, and
   * each one's roles there.  A person-to-person relation is never shown.  On
   * the viewer's own page (`self`) and for an older host there is no block.
   */
  function viewerRelationBlock(payload, entity, listed) {
    const relation = normalizeViewerRelation(payload);
    if (relation.state === 'absent' || relation.state === 'self' || listed?.isOwner) return null;
    if (relation.state === 'shared_projects') {
      const list = makeElement(doc, 'ul', { className: 'bb-pc-relation-list' });
      for (const project of relation.sharedProjects) {
        const row = makeElement(doc, 'li', { className: 'bb-pc-relation' });
        const head = makeElement(doc, 'div', { className: 'bb-pc-relation-head' });
        head.append(makeElement(doc, 'strong', { text: projectTitle(project) }), badge(doc, '共通のプロジェクト', 'muted'));
        row.append(
          head,
          makeElement(doc, 'span', { className: 'bb-pc-relation-meta', text: `あなた: ${roleListText(project.viewerRoles)}　${entity.name}: ${roleListText(project.targetRoles)}` }),
        );
        list.append(row);
      }
      return detailBlock(VIEWER_RELATION_TITLE, [
        list,
        makeElement(doc, 'p', { className: 'bb-pc-empty', text: 'あなたが閲覧できる同じプロジェクトと、そこでの両名の役割だけを示します。人と人の直接関係は対象外です。' }),
      ]);
    }
    if (relation.state === 'no_shared_projects') {
      return detailBlock(VIEWER_RELATION_TITLE, makeElement(doc, 'p', { className: 'bb-pc-empty', text: VIEWER_RELATION_MESSAGES.no_shared_projects }));
    }
    const tone = relation.state === 'invalid' ? 'danger' : relation.state === 'viewer_unlinked' ? 'info' : 'warning';
    const label = relation.state === 'viewer_unlinked' ? '本人の記録が未紐付け' : '確認できません';
    return detailBlock(VIEWER_RELATION_TITLE, workspaceNotice(doc, { label, tone, text: VIEWER_RELATION_MESSAGES[relation.state], role: 'status' }));
  }

  function dealList(deals) {
    const list = makeElement(doc, 'ul', { className: 'bb-pc-relation-list' });
    for (const deal of deals) {
      const item = makeElement(doc, 'li', { className: 'bb-pc-relation' });
      item.append(makeElement(doc, 'strong', { text: deal.name ?? '名前の記録が無い案件' }));
      if (deal.stage) item.append(makeElement(doc, 'span', { className: 'bb-pc-relation-meta', text: `段階: ${deal.stage}` }));
      list.append(item);
    }
    return list;
  }

  function openEndMembership(edge, entity) {
    const person = entity.type === 'org' ? edge.counterpart.name : entity.name;
    const company = entity.type === 'org' ? entity.name : edge.counterpart.name;
    correction.openEdge(edge, {
      mode: 'end',
      title: '所属を終える',
      subject: `${person}の「${company}」への所属に終了日を入れます。記録は消さずに残り、終了日から先は一覧に出ません。`,
    });
  }

  /** On a company's page, each member's row ends that membership (a person's page has it under the head). */
  function membershipActions(edge, entity) {
    if (!can.endMembership || !edge.active) return [];
    return [button(doc, '所属を終える', () => openEndMembership(edge, entity))];
  }

  function openMembership(entity) {
    const label = entity.type === 'org' ? '所属する人を加える' : '所属を付ける';
    correction.openCreate(
      { id: entity.id, type: entity.type, name: entity.name },
      {
        relations: ['member_of'],
        relationNames: { member_of: '所属' },
        relationLabel: '関わり方',
        title: label,
        subject: entity.type === 'org' ? `「${entity.name}」に所属する人を選びます。` : `${entity.name}が所属する会社を選びます。`,
      },
    );
  }

  return Object.freeze({
    detailPage,
    detailFacts,
    /** The top of the last drawn page (or its way back while it loads or fails), or null. */
    get top() {
      return detailTop;
    },
    /** The heading of the last drawn record, or null while it loads or fails. */
    get head() {
      return detailHead;
    },
  });
}
