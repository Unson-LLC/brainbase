/*
 * Read-only projection of the meeting-minutes storage policy.
 *
 * The host supplies the already-authorized controller result.  This module
 * never chooses a provider, fetches a source, or turns an unavailable source
 * into an empty/successful body.
 *
 * The version extension reads through `ui/surface-cache.js` (one cache per minutes
 * version, kept by `createMeetingMinutesStorageSurface`): a version opened again shows
 * its last placement and capabilities at once while they are checked again.  An
 * external body is permission-bound, so it is drawn only from a read that has just
 * answered, never from the cache.  A placement change runs through
 * `ui/optimistic-action.js` as confirmed_only.
 */

import { createSurfaceCache, surfaceScopeKey } from './surface-cache.js';
import { createOptimisticAction } from './optimistic-action.js';

export const MEETING_MINUTES_STORAGE_UI_CONTRACT_VERSION = 'brainbase.meeting-minutes-storage-ui.v1';

/** The scope a local single-owner host reads under when it names none. */
export const MEETING_MINUTES_STORAGE_LOCAL_SCOPE = Object.freeze({ orgId: null, personId: 'owner', sessionEpoch: 'local' });
/** How many minutes versions keep their last storage read for a revisit. */
const VERSION_CACHE_LIMIT = 20;
const READING_STATES = Object.freeze(['loading_initial', 'revalidating', 'partial_streaming']);
const STORAGE_INVALIDATED_TEXT = Object.freeze({
  'session-invalidated': 'ログインの状態が変わったため、表示していた保存先の情報を消しました。もう一度開いてください。',
  'scope-invalidated': '別の画面で表示の範囲が変わったため、表示していた保存先の情報を消しました。もう一度開いてください。',
});

const PLACEMENT_LABELS = Object.freeze({
  native: 'Brainbase内蔵',
  external: '会社指定の外部保存先',
  unknown: '未確認',
});

const STATUS_LABELS = Object.freeze({
  native: 'Brainbase内蔵の本文',
  available: '外部本文を取得済み',
  denied: '外部本文の権限を確認できません',
  unavailable: '外部保存先を取得できません',
  historical_unavailable: '保存時点の外部版を取得できません',
  unconfirmed: '保存先の状態は未確認です',
});

const STATUS_NOTICE = Object.freeze({
  denied: '現在の組織権限では本文を読めません。権限があるように表示せず、管理者の設定を確認してください。',
  unavailable: '外部ファイルが見つからないか、接続を確認できません。本文を代用して表示していません。',
  historical_unavailable: '外部保存先に履歴機能がないため、保存時点の版を現在版で代用していません。',
  unconfirmed: '保存先と権限の状態を確認できる応答がありません。',
});

const CAPABILITY_LABELS = Object.freeze({
  read: '読み取り',
  read_only: '読み取り専用',
  save: '外部保存先への保存',
  history: '履歴取得',
  retention_delete: '保持・削除',
  current_acl: '現在の権限',
});

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function placement(value) {
  return value === 'native' || value === 'external' ? value : 'unknown';
}

function status(value) {
  return Object.hasOwn(STATUS_LABELS, value) ? value : 'unconfirmed';
}

function sourceRef(value) {
  if (!isObject(value)) return null;
  const provider = text(value.provider);
  const locator = text(value.locator);
  const revision = text(value.revision);
  const digest = text(value.digest);
  if (!provider || !locator || !revision || !digest) return null;
  return { provider, locator, revision, digest };
}

function capabilities(value) {
  if (!isObject(value)) return null;
  return {
    read: value.read === true,
    read_only: value.read_only === true,
    save: value.save === true,
    history: value.history === true,
    retention_delete: value.retention_delete === true,
    current_acl: text(value.current_acl) ?? '未確認',
  };
}

/** Normalize the controller result without inventing a source or body. */
export function normalizeMeetingMinutesStoragePanel(value) {
  const source = sourceRef(value?.source_ref ?? value?.sourceRef) ?? sourceRef(value?.version?.source_ref ?? value?.version?.sourceRef);
  const normalizedPlacement = placement(value?.placement ?? (source ? 'external' : undefined));
  const normalizedStatus = status(value?.source_status ?? value?.sourceStatus ?? (normalizedPlacement === 'native' ? 'native' : undefined));
  const sourceResult = isObject(value?.source_result) ? value.source_result : null;
  return Object.freeze({
    contractVersion: MEETING_MINUTES_STORAGE_UI_CONTRACT_VERSION,
    placement: normalizedPlacement,
    placementLabel: PLACEMENT_LABELS[normalizedPlacement],
    sourceStatus: normalizedStatus,
    sourceStatusLabel: STATUS_LABELS[normalizedStatus],
    sourceNotice: text(value?.reason ?? value?.sourceNotice) ?? STATUS_NOTICE[normalizedStatus] ?? null,
    source,
    capabilities: capabilities(value?.capabilities ?? sourceResult?.capabilities),
    placementOptions: Array.isArray(value?.placement_options ?? value?.placementOptions)
      ? (value.placement_options ?? value.placementOptions).filter((item) => item === 'native' || item === 'external')
      : ['native', 'external'],
    versionId: text(value?.version?.version_id),
  });
}

function getDocument(explicit) {
  const candidate = explicit ?? (typeof document === 'undefined' ? undefined : document);
  if (!candidate || typeof candidate.createElement !== 'function') throw new Error('document_unavailable');
  return candidate;
}

function makeElement(doc, tag, { className, text: value, attrs = {}, hidden, disabled } = {}) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined && value !== null) element.textContent = String(value);
  for (const [name, attrValue] of Object.entries(attrs)) {
    if (attrValue === undefined || attrValue === null || attrValue === false) continue;
    element.setAttribute(name, attrValue === true ? '' : String(attrValue));
  }
  if (hidden !== undefined) element.hidden = Boolean(hidden);
  if (disabled !== undefined) element.disabled = Boolean(disabled);
  return element;
}

function append(parent, ...children) {
  parent.append(...children.filter((child) => child !== null && child !== undefined));
  return parent;
}

function capabilityRows(doc, model) {
  const values = model.capabilities;
  if (!values) return [makeElement(doc, 'li', { className: 'bb-mms-capability is-unconfirmed', text: '機能: 未確認' })];
  const rows = [
    ['read', values.read ? '利用可能' : '利用不可'],
    ['read_only', values.read_only ? '有効' : '無効'],
    ['save', values.save ? '利用可能' : '外部管理'],
    ['history', values.history ? '利用可能' : '未対応'],
    ['retention_delete', values.retention_delete ? '利用可能' : '外部管理'],
    ['current_acl', values.current_acl],
  ];
  return rows.map(([key, value]) => makeElement(doc, 'li', {
    className: `bb-mms-capability bb-mms-capability-${key}`,
    text: `${CAPABILITY_LABELS[key]}: ${value}`,
  }));
}

function render(model, { document: explicitDocument, onRetry, onPlacementChange } = {}) {
  const doc = getDocument(explicitDocument);
  const section = makeElement(doc, 'section', {
    className: `bb-mms bb-mms-status-${model.sourceStatus}`,
    attrs: {
      'data-contract-version': MEETING_MINUTES_STORAGE_UI_CONTRACT_VERSION,
      'aria-label': '議事録の保存先',
    },
  });
  const heading = makeElement(doc, 'h2', { className: 'bb-mms-title', text: '議事録の保存先' });
  const status = makeElement(doc, 'p', {
    className: 'bb-mms-status',
    attrs: { 'data-source-status': model.sourceStatus },
    text: model.sourceStatusLabel,
  });
  const header = makeElement(doc, 'header', { className: 'bb-mms-header' });
  append(header, makeElement(doc, 'div', { className: 'bb-mms-header-copy' }), status);
  header.children[0].append(heading);

  const placementLabel = makeElement(doc, 'dt', { text: '本文の正本' });
  const placementValue = makeElement(doc, 'dd', { text: model.placementLabel });
  const placementList = makeElement(doc, 'dl', { className: 'bb-mms-facts' });
  append(placementList, placementLabel, placementValue);

  if (model.source) {
    const sourceLabel = makeElement(doc, 'dt', { text: '入力元' });
    const sourceValue = makeElement(doc, 'dd', { className: 'bb-mms-source' });
    append(
      sourceValue,
      makeElement(doc, 'span', { className: 'bb-mms-source-provider', text: model.source.provider }),
      makeElement(doc, 'code', { className: 'bb-mms-source-locator', text: model.source.locator }),
      makeElement(doc, 'small', { className: 'bb-mms-source-revision', text: `revision: ${model.source.revision}` }),
      makeElement(doc, 'small', { className: 'bb-mms-source-digest', text: `digest: ${model.source.digest}` }),
    );
    append(placementList, sourceLabel, sourceValue);
  }

  const capabilitySection = makeElement(doc, 'section', {
    className: 'bb-mms-capabilities',
    attrs: { 'aria-label': '保存先の機能' },
  });
  append(capabilitySection,
    makeElement(doc, 'h3', { text: '保存先の機能' }),
    makeElement(doc, 'ul', { className: 'bb-mms-capability-list' }),
  );
  capabilitySection.children[1].append(...capabilityRows(doc, model));

  const body = makeElement(doc, 'div', { className: 'bb-mms-body' });
  append(body, placementList, capabilitySection);

  if (model.sourceNotice && model.sourceStatus !== 'native' && model.sourceStatus !== 'available') {
    append(body, makeElement(doc, 'p', {
      className: 'bb-mms-notice',
      attrs: { role: 'status', 'data-source-notice': model.sourceStatus },
      text: model.sourceNotice,
    }));
  }

  if (model.placementOptions.length > 1) {
    const settings = makeElement(doc, 'div', { className: 'bb-mms-placement-settings' });
    const label = makeElement(doc, 'label', { text: '正本の保存形態' });
    const select = makeElement(doc, 'select', { attrs: { name: 'canonical-placement' }, disabled: typeof onPlacementChange !== 'function' });
    for (const option of model.placementOptions) {
      const element = makeElement(doc, 'option', {
        text: PLACEMENT_LABELS[option],
        attrs: { value: option },
      });
      if (option === model.placement) element.selected = true;
      select.append(element);
    }
    if (typeof onPlacementChange === 'function') {
      select.addEventListener('change', () => onPlacementChange(select.value));
    }
    label.append(select);
    settings.append(label);
    body.append(settings);
  }

  if (typeof onRetry === 'function' && model.sourceStatus !== 'native' && model.sourceStatus !== 'available') {
    const retry = makeElement(doc, 'button', {
      className: 'bb-mms-retry',
      attrs: { type: 'button' },
      text: 'もう一度確認',
    });
    retry.addEventListener('click', () => onRetry());
    body.append(retry);
  }

  append(section, header, body);
  return section;
}

/** Create a browser view backed by a host-owned controller result. */
export function createMeetingMinutesStorageUI({
  root,
  view,
  document: explicitDocument,
  onRetry,
  onPlacementChange,
  autoRender = true,
} = {}) {
  if (!root || typeof root.replaceChildren !== 'function') throw new TypeError('root is required');
  let current = normalizeMeetingMinutesStoragePanel(view ?? {});
  const update = (next) => {
    current = normalizeMeetingMinutesStoragePanel(next ?? {});
    root.replaceChildren(render(current, { document: explicitDocument, onRetry, onPlacementChange }));
    return current;
  };
  if (autoRender) update(current);
  return Object.freeze({
    update,
    get state() { return current; },
    destroy() { root.replaceChildren(); },
  });
}

function sourceFromVersion(version) {
  const source = version?.source_ref;
  if (!isObject(source)) return null;
  const provider = text(source.provider);
  const locator = text(source.locator);
  return provider && locator ? { provider, locator } : null;
}

function storagePath(basePath, detail, documentRecord, version) {
  return `/${encodeURIComponent(detail.meeting.meeting_id)}/minutes/${encodeURIComponent(documentRecord.minutes_id)}/versions/${encodeURIComponent(version.version_id)}`;
}

function rebindPath(detail, documentRecord) {
  return `/${encodeURIComponent(detail.meeting.meeting_id)}/minutes/${encodeURIComponent(documentRecord.minutes_id)}`;
}

function failureStatus(error) {
  const code = text(error?.code);
  if (code === 'source_denied' || error?.status === 403) return 'denied';
  if (code === 'source_changed' || code === 'historical_unavailable') return 'historical_unavailable';
  return 'unavailable';
}

function clearExternalBody(bodyRoot) {
  bodyRoot?.replaceChildren?.();
}

function renderExternalBody(bodyRoot, doc, value) {
  clearExternalBody(bodyRoot);
  if (!bodyRoot || !doc || value?.source_status !== 'available' || typeof value?.body !== 'string') return;
  bodyRoot.append?.(makeElement(doc, 'pre', {
    className: 'bb-minutes-body bb-minutes-external-body',
    text: value.body,
    attrs: { 'data-source-status': 'available' },
  }));
}

/** One cache key per minutes version. */
export function meetingMinutesStorageVersionKey(detail, documentRecord, version) {
  return JSON.stringify([text(detail?.meeting?.meeting_id), text(documentRecord?.minutes_id), text(version?.version_id)]);
}

/**
 * The storage read caches of one scope, one per minutes version.  A host keeps this across
 * mounts (or passes the one it keeps for the scope) and disposes it when the organization or
 * the session changes.  One invalidation (here, or in another tab on
 * `brainbase:surface-cache:invalidate`) clears every version.
 */
export function createMeetingMinutesStorageSurface(scope = MEETING_MINUTES_STORAGE_LOCAL_SCOPE, { window: host } = {}) {
  const scopeKey = surfaceScopeKey(scope);
  const caches = new Map();
  const listeners = new Set();
  let disposed = false;
  let dropping = false;

  function drop() {
    dropping = true;
    try {
      const all = [...caches.values()];
      caches.clear();
      for (const cache of all) cache.dispose();
    } finally {
      dropping = false;
    }
  }

  function version(key) {
    if (disposed) throw new Error('Surface is disposed');
    let cache = caches.get(key);
    if (cache) {
      caches.delete(key);
    } else {
      cache = createSurfaceCache(scope, { window: host });
      cache.onInvalidate((event) => {
        if (dropping || disposed) return;
        drop();
        for (const listener of [...listeners]) {
          try {
            listener(event);
          } catch (error) {
            if (typeof globalThis.reportError === 'function') globalThis.reportError(error);
            else console.error(error);
          }
        }
      });
    }
    caches.set(key, cache);
    while (caches.size > VERSION_CACHE_LIMIT) {
      const [oldest, dropped] = caches.entries().next().value;
      caches.delete(oldest);
      dropping = true;
      try {
        dropped.dispose();
      } finally {
        dropping = false;
      }
    }
    return cache;
  }

  return Object.freeze({
    scopeKey,
    version,
    get disposed() { return disposed; },
    onInvalidate(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Clears every version of the scope, in this tab and the others. */
    invalidate({ type = 'scope-invalidated' } = {}) {
      if (disposed) return;
      (caches.values().next().value ?? version('__invalidate__')).invalidate({ type });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      drop();
    },
  });
}

/**
 * A failure that ends the session for the scope (INV-1).  A 403 that names the external
 * source (`source_denied`) is that source's own ACL answer, shown as such, not a sign-out.
 */
function endsSession(error) {
  if (error?.status === 401) return true;
  return error?.status === 403 && text(error?.code) !== 'source_denied';
}

/** The external source's own answer (denied, changed): a complete read, not a failed one. */
function sourceAnswered(error) {
  return ['source_denied', 'source_changed', 'historical_unavailable'].includes(text(error?.code));
}

/**
 * Adds the host-owned storage projection to a selected minutes version.
 * The browser supplies only a placement choice; root and authorization stay
 * in the LocalWebHost configuration.
 *
 * A host that keeps a storage surface for its scope passes it as `surface`, or `getSurface()`
 * when it changes with the session; the extension then makes none.  Otherwise it keeps one
 * for its own lifetime under `scope`.
 */
export function createMeetingMinutesStorageExtension({
  basePath = '/api/meeting-minutes',
  defaultExternal = null,
  scope = MEETING_MINUTES_STORAGE_LOCAL_SCOPE,
  surface: hostSurface,
  getSurface,
  surfaceWindow,
} = {}) {
  const normalizedBase = String(basePath).replace(/\/+$/u, '');
  const configuredExternal = isObject(defaultExternal)
    && text(defaultExternal.provider) && text(defaultExternal.locator)
    ? { provider: text(defaultExternal.provider), locator: text(defaultExternal.locator) }
    : null;
  let ownSurface = null;
  const surfaceFor = (doc) => {
    const hosted = typeof getSurface === 'function' ? getSurface() : hostSurface;
    if (hosted) return hosted;
    if (!ownSurface || ownSurface.disposed) {
      const view = doc?.defaultView;
      const host = surfaceWindow ?? (typeof view?.addEventListener === 'function' ? view : undefined);
      ownSurface = createMeetingMinutesStorageSurface(scope, { window: host });
    }
    return ownSurface;
  };
  return Object.freeze({
    id: 'meeting-minutes-storage',
    /** The surface this extension made for itself (null while a host supplies one). */
    get surface() { return ownSurface; },
    mount({ root, bodyRoot, document: explicitDocument, detail, documentRecord, version, request, refresh, setStatus }) {
      const source = sourceFromVersion(version);
      const external = source ?? configuredExternal;
      const initial = {
        placement: source ? 'external' : 'native',
        source_status: source ? 'unconfirmed' : 'native',
        source_ref: version?.source_ref,
        placement_options: external ? ['native', 'external'] : ['native'],
        version: { version_id: version?.version_id, source_ref: version?.source_ref },
      };
      const cache = surfaceFor(explicitDocument).version(meetingMinutesStorageVersionKey(detail, documentRecord, version));
      let panel;
      let cleared = null;
      /** The placement change being saved: one at a time for this version (INV-8). */
      let writing = false;
      const panelUpdate = (value) => {
        if (!cleared) panel?.update(value);
      };
      /** The last complete read without its body: the body is drawn only from a read that just answered. */
      const confirmedPanel = () => {
        const snapshot = cache.read();
        if (!snapshot.isComplete) return initial;
        const { body: _body, ...rest } = isObject(snapshot.data) ? snapshot.data : {};
        return rest;
      };
      const call = typeof request === 'function' ? request : null;
      const path = storagePath(normalizedBase, detail, documentRecord, version);

      // Sign-out, 401/403 or an organization switch (here or in another tab) clears the panel and the body (INV-1).
      cache.onInvalidate((event) => {
        cleared = STORAGE_INVALIDATED_TEXT[event?.type] ?? STORAGE_INVALIDATED_TEXT['scope-invalidated'];
        clearExternalBody(bodyRoot);
        const doc = getDocument(explicitDocument);
        root.replaceChildren(makeElement(doc, 'p', {
          className: 'bb-mms-notice',
          attrs: { role: 'status', 'data-source-notice': 'cleared' },
          text: cleared,
        }));
        setStatus?.(cleared, 'error');
      });

      const reload = async () => {
        if (!call || cleared) return;
        // A newer read supersedes this one: its answer is dropped (INV-4).
        const requestGen = cache.begin();
        clearExternalBody(bodyRoot);
        setStatus?.('保存先を確認しています。');
        let value;
        try {
          value = await call(path, { headers: { Accept: 'application/json' } });
        } catch (error) {
          if (cleared || cache.read().requestGen !== requestGen) return;
          if (endsSession(error)) {
            cache.invalidate({ type: 'session-invalidated' });
            return;
          }
          const reason = error instanceof Error ? error.message : '保存先を確認できません。';
          const failure = { ...initial, source_status: failureStatus(error), reason };
          // The source's own refusal replaces what was kept; any other failure keeps the last read
          // apart as stale_error.  Either way the panel says it could not be read, never ready (INV-2).
          if (sourceAnswered(error)) cache.accept(requestGen, { data: failure, isComplete: true });
          else cache.fail(requestGen, { reason, failure });
          clearExternalBody(bodyRoot);
          panelUpdate(failure);
          setStatus?.(reason, 'error');
          return;
        }
        if (cleared || !cache.accept(requestGen, { data: value, isComplete: true })) return;
        panelUpdate(value);
        renderExternalBody(bodyRoot, explicitDocument, value);
        setStatus?.('保存先を確認しました。', 'success');
      };

      const changePlacement = async (kind) => {
        if (!call || cleared || (kind !== 'native' && kind !== 'external')) return;
        if (writing) {
          setStatus?.('保存先の変更を保存しています。終わってからもう一度お試しください。', 'error');
          return;
        }
        // A read that left before this write may carry the placement before it: drop it (INV-8).
        if (READING_STATES.includes(cache.read().state)) cache.supersede();
        clearExternalBody(bodyRoot);
        const selectedExternal = source ?? configuredExternal;
        if (kind === 'external' && !selectedExternal) {
          const message = '会社指定の外部保存先がホストに設定されていません。';
          panelUpdate({ ...initial, source_status: 'unavailable', reason: message });
          setStatus?.(message, 'error');
          return;
        }
        const placement = kind === 'native'
          ? { kind: 'native' }
          : { kind: 'external', ...selectedExternal };
        const body = { expected_revision: documentRecord.revision, placement };
        const idempotency = `meeting-minutes-storage-${version.version_id}-${kind}`;
        setStatus?.(kind === 'native' ? 'Brainbase内蔵へ切り替えています。' : '外部保存先へ切り替えています。');
        writing = true;
        let thrown = null;
        let settled;
        try {
          // The canonical placement decides which source is the record's authority: confirmed_only (INV-5).
          settled = await createOptimisticAction({
            mode: 'confirmed_only',
            irreversible: true,
            idempotencyKey: idempotency,
            async submit({ signal }) {
              try {
                await call(rebindPath(detail, documentRecord), {
                  method: 'POST',
                  headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Idempotency-Key': idempotency },
                  body: JSON.stringify(body),
                  signal,
                });
                return { status: 200 };
              } catch (error) {
                thrown = error;
                if (Number.isInteger(error?.status)) return { status: error.status };
                throw error;
              }
            },
          }).run();
        } finally {
          writing = false;
        }
        if (cleared) return;
        const status = settled.response?.status;
        if (status === 401 || (status === 403 && endsSession(thrown))) {
          cache.invalidate({ type: 'session-invalidated' });
          return;
        }
        if (settled.state === 'confirmed') {
          setStatus?.('保存先を変更しました。', 'success');
          await refresh?.();
          return;
        }
        const message = thrown instanceof Error ? thrown.message : '保存先を変更できません。';
        if (settled.state === 'rolled_back' && status !== 409) {
          // Refused: nothing was shown as changed, so the confirmed placement is drawn again (INV-7).
          panelUpdate(confirmedPanel());
          setStatus?.(message, 'error');
          return;
        }
        // A conflict, or an answer that leaves it unknown whether it was saved: read the host's
        // current placement again (INV-7, INV-8).
        setStatus?.(settled.state === 'rolled_back'
          ? `${message} 最新の保存先を読み直しています。`
          : `${message} 保存先を変更できたか確定していません。最新の保存先を読み直しています。`, 'error');
        panelUpdate(confirmedPanel());
        await reload();
        if (settled.state !== 'rolled_back') await refresh?.();
      };
      panel = createMeetingMinutesStorageUI({
        root,
        document: explicitDocument,
        // A revisit shows the last placement and capabilities at once (not the body) while they are checked again.
        view: confirmedPanel(),
        onRetry: () => void reload(),
        onPlacementChange: (kind) => void changePlacement(kind),
      });
      void reload();
      return panel;
    },
  });
}
