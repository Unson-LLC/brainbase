import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMeetingMinutesUI } from '../../ui/meeting-minutes.js';
import { createTableDocument } from './minutes-table-dom.mjs';

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.disabled = false;
    this.focusCalls = [];
  }

  append(...children) {
    for (const child of children) {
      if (!child) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
  removeAttribute(name) { delete this.attributes[name]; }
  contains(node) {
    for (let current = node; current; current = current.parentNode) if (current === this) return true;
    return false;
  }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  removeEventListener(name) { this.listeners.delete(name); }
  focus(options) { this.focusCalls.push(options); }
}

class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName); }
}

// Native-like parenting/listener behavior for the opt-in composed controls.
class CompactElement extends FakeElement {
  constructor(tag, doc) {
    super(tag); this.ownerDocument = doc; this.style = { setProperty(key, value) { this[key] = value; } };
    this.classList = {
      add: name => { if (!this.className.split(' ').includes(name)) this.className += ` ${name}`; },
      remove: name => { this.className = this.className.split(' ').filter(value => value !== name).join(' '); },
      toggle: (name, force) => force ? this.classList.add(name) : this.classList.remove(name),
      contains: name => this.className.split(' ').includes(name),
    };
  }
  append(...children) {
    for (const child of children) if (child?.parentNode) child.parentNode.children = child.parentNode.children.filter(value => value !== child);
    super.append(...children);
  }
  setAttribute(name, value) { super.setAttribute(name, value); if (name === 'class') this.className = String(value); }
  addEventListener(name, callback) {
    const old = this.listeners.get(name);
    this.listeners.set(name, old ? event => { old(event); callback(event); } : callback);
  }
  prepend(...children) { this.replaceChildren(...children, ...this.children); }
  replaceWith(node) { this.parentNode.replaceChildren(...this.parentNode.children.map(child => child === this ? node : child)); }
  before(node) { this.parentNode.children.splice(this.parentNode.children.indexOf(this), 0, node); node.parentNode = this.parentNode; }
  querySelectorAll(selector) { return findAll(this, node => selector === '[data-key]' && node.getAttribute('data-key') !== null); }
  showModal() { this.open = true; }
  click() { this.listeners.get('click')?.({ target: this }); }
  querySelector(selector) {
    return findAll(this, node => selector === 'button' ? node.tagName === 'BUTTON' : selector.startsWith('.') ? node.className.split(' ').includes(selector.slice(1)) : ['INPUT', 'SELECT', 'BUTTON'].includes(node.tagName))[0] ?? null;
  }
}
class CompactDocument extends FakeDocument {
  createElementNS(namespace, tag) { return this.createElement(tag); }
  createElement(tag) { return new CompactElement(tag, this); }
}

function collectText(node) {
  return `${node?.textContent ?? ''}${(node?.children ?? []).map(collectText).join('')}`;
}

function findAll(node, predicate) {
  const found = [];
  if (predicate(node)) found.push(node);
  for (const child of node?.children ?? []) found.push(...findAll(child, predicate));
  return found;
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function meetingList() {
  return {
    absence_confirmed: true,
    meetings: [{
      meeting: {
        meeting_id: 'meeting-1',
        title: '週次定例',
        scheduled_at: '2026-10-06T00:00:00.000Z',
        participant_ids: [],
      },
      minutes: [{ minutes_id: 'minutes-1' }],
    }],
  };
}

function meetingDetail() {
  return {
    meeting: meetingList().meetings[0].meeting,
    minutes: [{ minutes_id: 'minutes-1', title: '議事録', current_version_id: 'version-1', revision: 1 }],
    versions: [{ version_id: 'version-1', minutes_id: 'minutes-1', body: '保存済み本文', created_at: '2026-10-06T00:00:00.000Z' }],
    snapshot_revision: 1,
  };
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred() {
  let resolve;
  const promise = new Promise((nextResolve) => { resolve = nextResolve; });
  return { promise, resolve };
}

function meetingRecord(meetingId, title) {
  return {
    meeting_id: meetingId,
    title,
    scheduled_at: '2026-10-06T00:00:00.000Z',
    participant_ids: [],
  };
}

function meetingListFor(...records) {
  return {
    absence_confirmed: true,
    meetings: records.map((meeting) => ({ meeting, minutes: [] })),
  };
}

function meetingDetailFor(meeting, body) {
  return {
    meeting,
    minutes: [{ minutes_id: `${meeting.meeting_id}-minutes`, title: '議事録', current_version_id: `${meeting.meeting_id}-version`, revision: 1 }],
    versions: [{ version_id: `${meeting.meeting_id}-version`, minutes_id: `${meeting.meeting_id}-minutes`, body, created_at: '2026-10-06T00:00:00.000Z' }],
    snapshot_revision: 1,
  };
}

describe('meeting minutes UI loading states', () => {
  it('keeps a failed list distinct from a confirmed empty list and offers retry', async () => {
    let attempts = 0;
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async () => {
        attempts += 1;
        return attempts === 1
          ? jsonResponse(503, { error: { code: 'storage_unavailable', message: '一時的に保存先を読めません' } })
          : jsonResponse(200, meetingList());
      },
    });
    await flush();
    expect(view.state.meetings).toEqual([]);
    const listPane = findAll(root, (node) => node.className === 'bb-minutes-list-pane')[0];
    expect(listPane.attributes.tabindex).toBe('-1');
    expect(listPane.focusCalls).toEqual([]);
    expect(collectText(root)).toContain('会議一覧を読み込めませんでした。理由: 一時的に保存先を読めません');
    expect(collectText(root)).toContain('再試行');
    expect(collectText(root)).not.toContain('保存された会議はありません');

    const retry = findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === '再試行')[0];
    retry.listeners.get('click')();
    await flush();
    expect(view.state.meetings).toHaveLength(1);
    expect(listPane.focusCalls).toEqual([{ preventScroll: true }]);
    expect(collectText(root)).toContain('週次定例');
    expect(collectText(root)).not.toContain('一時的に保存先を読めません');

    await view.refresh();
    expect(listPane.focusCalls).toEqual([{ preventScroll: true }]);
  });

  it('keeps a successful detail through transient failure, but clears it after access denial', async () => {
    let detailAttempts = 0;
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => {
        if (path === '/api/meeting-minutes?limit=50') return jsonResponse(200, meetingList());
        detailAttempts += 1;
        if (detailAttempts === 2) return jsonResponse(503, { error: { code: 'storage_unavailable', message: '一時的な詳細障害' } });
        if (detailAttempts === 4) return jsonResponse(403, { error: { code: 'authorization_denied', message: 'この会議を読む権限がありません' } });
        return jsonResponse(200, meetingDetail());
      },
    });
    await flush();
    await view.openMeeting('meeting-1');
    expect(collectText(root)).toContain('保存済み本文');

    await view.openMeeting('meeting-1');
    expect(collectText(root)).toContain('保存済み本文');
    expect(collectText(root)).toContain('会議詳細を読み込めませんでした。理由: 一時的な詳細障害');
    const retry = findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === '再試行')[0];
    retry.listeners.get('click')();
    await flush();
    expect(collectText(root)).toContain('保存済み本文');
    expect(collectText(root)).not.toContain('一時的な詳細障害');

    await view.openMeeting('meeting-1');
    expect(collectText(root)).toContain('会議詳細を読み込めませんでした。理由: この会議を読む権限がありません');
    expect(collectText(root)).not.toContain('保存済み本文');
  });

  it('clears protected detail when a refreshed list is denied', async () => {
    let listAttempts = 0;
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => {
        if (path === '/api/meeting-minutes?limit=50') {
          listAttempts += 1;
          return listAttempts === 1
            ? jsonResponse(200, meetingList())
            : jsonResponse(403, { error: { code: 'authorization_denied', message: '会議一覧を読む権限がありません' } });
        }
        return jsonResponse(200, meetingDetail());
      },
    });
    await flush();
    await view.openMeeting('meeting-1');
    expect(collectText(root)).toContain('保存済み本文');

    await view.refresh();
    expect(collectText(root)).toContain('会議一覧を読み込めませんでした。理由: 会議一覧を読む権限がありません');
    expect(collectText(root)).toContain('会議一覧へのアクセスを確認できません');
    expect(collectText(root)).not.toContain('保存済み本文');
  });

  it('clears selected detail when a confirmed list no longer includes it', async () => {
    let listAttempts = 0;
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => {
        if (path === '/api/meeting-minutes?limit=50') {
          listAttempts += 1;
          return listAttempts === 1
            ? jsonResponse(200, meetingList())
            : jsonResponse(200, { absence_confirmed: true, meetings: [] });
        }
        return jsonResponse(200, meetingDetail());
      },
    });
    await flush();
    await view.openMeeting('meeting-1');
    expect(collectText(root)).toContain('保存済み本文');

    await view.refresh();
    expect(view.state.meetingId).toBeNull();
    expect(view.state.detail).toBeNull();
    expect(collectText(root)).toContain('選択中の会議は現在の一覧に含まれません');
    expect(collectText(root)).toContain('再試行');
    expect(collectText(root)).not.toContain('保存済み本文');
  });
});

describe('meeting minutes UI host extensions', () => {
  describe.each(['mutate', 'createMeeting'])('create form via %s', (transport) => {
    it.each([
      ['empty', ''],
      ['whitespace-only', ' \t\n '],
    ])('omits minutes_title when the title is %s', async (_label, minutesTitle) => {
      const payload = await submitWithTitle(minutesTitle);
      expect(payload).not.toHaveProperty('minutes_title');
    });

    it('sends a non-empty minutes title unchanged', async () => {
      const minutesTitle = '  初回の議事録  ';
      const payload = await submitWithTitle(minutesTitle);
      expect(payload.minutes_title).toBe(minutesTitle);
    });

    async function submitWithTitle(minutesTitle) {
      const root = new FakeElement('div');
      const payloads = [];
      const view = createMeetingMinutesUI({
        root,
        document: new FakeDocument(),
        ...(transport === 'createMeeting' ? {
          createProjectOptions: () => [{ value: 'project-a', label: 'A' }],
          createProjectValue: () => 'project-a',
          createMeeting: async (payload) => { payloads.push(payload); return {}; },
        } : {}),
        fetcher: async (_path, init = {}) => {
          if (init.method === 'POST') {
            payloads.push(JSON.parse(init.body));
            return jsonResponse(200, {});
          }
          return jsonResponse(200, meetingList());
        },
      });
      await flush();
      findAll(root, node => node.tagName === 'BUTTON' && node.textContent === '会議を作成')[0].listeners.get('click')();
      const form = findAll(root, node => node.tagName === 'FORM' && node.className === 'bb-minutes-create-form')[0];
      findAll(form, node => node.getAttribute('name') === 'title')[0].value = '週次定例';
      findAll(form, node => node.getAttribute('name') === 'minutes_title')[0].value = minutesTitle;
      await form.listeners.get('submit')({ preventDefault() {} });
      expect(payloads).toHaveLength(1);
      expect(payloads[0].title).toBe('週次定例');
      view.destroy();
      return payloads[0];
    }
  });

  it('keeps create available when optional host extensions are omitted', async () => {
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async () => jsonResponse(200, meetingList()),
    });
    await flush();

    const create = findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === '会議を作成')[0];
    expect(create.disabled).toBe(false);
    create.listeners.get('click')();
    expect(findAll(root, (node) => node.tagName === 'FORM' && node.className === 'bb-minutes-create-form')).toHaveLength(1);
  });

  it('renders a host-provided meeting label as text in the list and detail', async () => {
    const root = new FakeElement('div');
    const unsafeLabel = '<img src=x onerror=alert(1)>';
    const labelledMeetings = [];
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => path === '/api/meeting-minutes?limit=50'
        ? jsonResponse(200, meetingList())
        : jsonResponse(200, meetingDetail()),
      meetingLabel: (meeting) => {
        labelledMeetings.push(meeting.meeting_id);
        return unsafeLabel;
      },
    });
    await flush();

    let labels = findAll(root, (node) => node.className === 'bb-minutes-meeting-label');
    expect(labels).toHaveLength(1);
    expect(labels[0].textContent).toBe(unsafeLabel);
    expect(labels[0].children).toHaveLength(0);

    await view.openMeeting('meeting-1');
    labels = findAll(root, (node) => node.className === 'bb-minutes-meeting-label');
    expect(labels).toHaveLength(2);
    expect(labels.every((node) => node.textContent === unsafeLabel)).toBe(true);
    expect(labelledMeetings).toContain('meeting-1');
  });

  it('disables create and blocks the form when the host denies creation', async () => {
    const root = new FakeElement('div');
    const methods = [];
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (_path, init = {}) => {
        methods.push(init.method ?? 'GET');
        return jsonResponse(200, meetingList());
      },
      canCreateMeeting: false,
    });
    await flush();

    expect(findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === '会議を作成')).toHaveLength(0);
    expect(collectText(root)).not.toContain('この画面では会議を作成できません。');
    expect(findAll(root, (node) => node.tagName === 'FORM' && node.className === 'bb-minutes-create-form')).toHaveLength(0);
    expect(methods).toEqual(['GET']);
    expect(view.state.meetings).toHaveLength(1);
  });

  it('rechecks a create callback before submit and allows it after a successful refresh', async () => {
    let allowed = false;
    const methods = [];
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (_path, init = {}) => {
        methods.push(init.method ?? 'GET');
        return jsonResponse(200, meetingList());
      },
      canCreateMeeting: () => allowed,
    });
    await flush();

    allowed = true;
    await view.refresh();
    const create = findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === '会議を作成')[0];
    expect(create.disabled).toBe(false);
    create.listeners.get('click')();
    const form = findAll(root, (node) => node.tagName === 'FORM' && node.className === 'bb-minutes-create-form')[0];
    expect(form).toBeTruthy();

    allowed = false;
    form.listeners.get('submit')({ preventDefault() {} });
    await flush();
    expect(methods).toEqual(['GET', 'GET']);
    expect(collectText(root)).not.toContain('この画面では会議を作成できません。');
    expect(findAll(root, (node) => node.tagName === 'FORM' && node.className === 'bb-minutes-create-form')).toHaveLength(0);
  });
});

describe('meeting minutes UI request generations', () => {
  it('keeps the newest list refresh when an older response resolves later', async () => {
    let listCalls = 0;
    const refreshes = [];
    const root = new FakeElement('div');
    const olderList = meetingListFor(meetingRecord('meeting-old', '古い一覧'));
    const newerList = meetingListFor(meetingRecord('meeting-new', '新しい一覧'));
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => {
        if (path !== '/api/meeting-minutes?limit=50') return jsonResponse(404, {});
        listCalls += 1;
        if (listCalls === 1) return jsonResponse(200, meetingList());
        const request = deferred();
        refreshes.push(request);
        return request.promise;
      },
    });
    await flush();

    const olderRefresh = view.refresh();
    const newerRefresh = view.refresh();
    expect(refreshes).toHaveLength(2);

    refreshes[1].resolve(jsonResponse(200, newerList));
    await newerRefresh;
    expect(view.state.meetings[0].meeting.title).toBe('新しい一覧');

    refreshes[0].resolve(jsonResponse(200, olderList));
    await olderRefresh;
    expect(view.state.meetings[0].meeting.title).toBe('新しい一覧');
    expect(collectText(root)).toContain('新しい一覧');
    expect(collectText(root)).not.toContain('古い一覧');
  });

  it('keeps the newest opened meeting when an older detail response resolves later', async () => {
    const meetingOne = meetingRecord('meeting-1', '一つ目の会議');
    const meetingTwo = meetingRecord('meeting-2', '二つ目の会議');
    const detailRequests = [];
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => {
        if (path === '/api/meeting-minutes?limit=50') return jsonResponse(200, meetingListFor(meetingOne, meetingTwo));
        const request = deferred();
        detailRequests.push({ path, request });
        return request.promise;
      },
    });
    await flush();

    const olderOpen = view.openMeeting('meeting-1');
    const newerOpen = view.openMeeting('meeting-2');
    expect(detailRequests).toHaveLength(2);

    detailRequests[1].request.resolve(jsonResponse(200, meetingDetailFor(meetingTwo, '二つ目の本文')));
    await newerOpen;
    expect(view.state.detail.meeting.meeting_id).toBe('meeting-2');

    detailRequests[0].request.resolve(jsonResponse(200, meetingDetailFor(meetingOne, '一つ目の本文')));
    await olderOpen;
    expect(view.state.detail.meeting.meeting_id).toBe('meeting-2');
    expect(collectText(root)).toContain('二つ目の本文');
    expect(collectText(root)).not.toContain('一つ目の本文');
  });

  it('does not resurrect a detail excluded by a newer list refresh', async () => {
    let listCalls = 0;
    let listRefresh;
    let detailRequest;
    const meeting = meetingRecord('meeting-1', '絞り込み対象の会議');
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => {
        if (path === '/api/meeting-minutes?limit=50') {
          listCalls += 1;
          if (listCalls === 1) return jsonResponse(200, meetingListFor(meeting));
          listRefresh = deferred();
          return listRefresh.promise;
        }
        detailRequest = deferred();
        return detailRequest.promise;
      },
    });
    await flush();

    const opening = view.openMeeting('meeting-1');
    const refreshing = view.refresh();
    expect(detailRequest).toBeTruthy();
    expect(listRefresh).toBeTruthy();

    listRefresh.resolve(jsonResponse(200, meetingListFor()));
    await refreshing;
    expect(view.state.meetingId).toBeNull();
    expect(view.state.detail).toBeNull();
    expect(collectText(root)).toContain('選択中の会議は現在の一覧に含まれません');

    detailRequest.resolve(jsonResponse(200, meetingDetailFor(meeting, '古い詳細本文')));
    await opening;
    expect(view.state.detail).toBeNull();
    expect(collectText(root)).not.toContain('古い詳細本文');
  });

  it('keeps an in-flight detail when a refreshed list still includes the meeting', async () => {
    let listCalls = 0;
    let listRefresh;
    let detailRequest;
    const meeting = meetingRecord('meeting-1', '一覧に残る会議');
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => {
        if (path === '/api/meeting-minutes?limit=50') {
          listCalls += 1;
          if (listCalls === 1) return jsonResponse(200, meetingListFor(meeting));
          listRefresh = deferred();
          return listRefresh.promise;
        }
        detailRequest = deferred();
        return detailRequest.promise;
      },
    });
    await flush();

    const opening = view.openMeeting('meeting-1');
    const refreshing = view.refresh();
    expect(detailRequest).toBeTruthy();
    expect(listRefresh).toBeTruthy();

    listRefresh.resolve(jsonResponse(200, meetingListFor(meeting)));
    await refreshing;
    detailRequest.resolve(jsonResponse(200, meetingDetailFor(meeting, '再読込後も表示する本文')));
    await opening;
    expect(view.state.detail?.meeting?.meeting_id).toBe('meeting-1');
    expect(collectText(root)).toContain('再読込後も表示する本文');
  });
});

describe('meeting minutes UI editing guard', () => {
  it('hides version and document edit forms when editing is denied', async () => {
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => path === '/api/meeting-minutes?limit=50'
        ? jsonResponse(200, meetingList())
        : jsonResponse(200, meetingDetail()),
      canEditMinutes: false,
    });
    await flush();
    await view.openMeeting('meeting-1');

    expect(findAll(root, (node) => node.tagName === 'FORM' && node.className === 'bb-minutes-save-form')).toHaveLength(0);
    expect(findAll(root, (node) => node.tagName === 'FORM' && node.className === 'bb-minutes-create-form')).toHaveLength(0);
    expect(findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === 'この版を確認済みにする')).toHaveLength(0);
    expect(collectText(root)).toContain('確認はプロジェクトの編集権限がある人が行います');
    expect(collectText(root)).not.toContain('この画面では議事録を編集できません。');
    expect(findAll(root, (node) => node.className === 'bb-minutes-edit-guard is-info')).toHaveLength(1);
  });

  it('rechecks editing permission before confirming a version', async () => {
    let allowed = true;
    const methods = [];
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path, init = {}) => {
        methods.push(init.method ?? 'GET');
        return path === '/api/meeting-minutes?limit=50'
          ? jsonResponse(200, meetingList())
          : jsonResponse(200, meetingDetail());
      },
      canEditMinutes: () => allowed,
    });
    await flush();
    await view.openMeeting('meeting-1');

    expect(findAll(root, (node) => node.tagName === 'FORM' && node.className === 'bb-minutes-save-form')).toHaveLength(0);
    expect(collectText(root)).not.toContain('訂正版を保存');
    expect(collectText(root)).not.toContain('新しい版を保存');
    expect(collectText(root)).not.toContain('議事録文書を追加');
    const confirm = findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === 'この版を確認済みにする')[0];
    expect(confirm).toBeTruthy();
    expect(confirm.disabled).toBe(false);

    allowed = false;
    confirm.listeners.get('click')();
    await flush();

    expect(methods).toEqual(['GET', 'GET']);
    expect(collectText(root)).toContain('確認はプロジェクトの編集権限がある人が行います');
    expect(collectText(root)).not.toContain('この画面では議事録を編集できません。');
  });
});

function at(year, month, day, hour = 0, minute = 0) {
  const pad = (part) => String(part).padStart(2, '0');
  return new Date(`${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00+09:00`).toISOString();
}

function entry({ id, title, scheduledAt, createdAt, minutes = 1, versionIds = 1, versions, calendarStart, latestVersionCreatedAt, participants = [], updatedAt }) {
  const documents = Array.from({ length: minutes }, (_, index) => ({
    minutes_id: `${id}-minutes-${index + 1}`,
    title: '議事録',
    current_version_id: `${id}-version-${versionIds}`,
    version_ids: Array.from({ length: versionIds }, (__, versionIndex) => `${id}-version-${versionIndex + 1}`),
    created_at: createdAt,
    ...(updatedAt ? { updated_at: updatedAt } : {}),
  }));
  return {
    meeting: {
      meeting_id: id,
      title,
      ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
      ...(calendarStart ? { calendar_start: calendarStart } : {}),
      ...(createdAt ? { created_at: createdAt } : {}),
      ...(latestVersionCreatedAt ? { latest_version_created_at: latestVersionCreatedAt } : {}),
      participant_ids: participants,
    },
    minutes: documents,
    ...(versions ? { versions } : {}),
  };
}

describe('meeting minutes page review', () => {
  const today = new Date('2026-10-14T12:00:00+09:00');

  function mount(meetings, { detailFor, canEditMinutes = true, now = () => today, canCreateMeeting, createUnavailableReason, hostFilters, toolbarPresentation = 'expanded', ...uiOptions } = {}) {
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: toolbarPresentation !== 'expanded' ? new CompactDocument() : new FakeDocument(),
      toolbarPresentation,
      ...uiOptions,
      now,
      canEditMinutes,
      ...(canCreateMeeting === undefined ? {} : { canCreateMeeting }),
      ...(createUnavailableReason === undefined ? {} : { createUnavailableReason }),
      ...(hostFilters === undefined ? {} : { hostFilters }),
      fetcher: async (path) => {
        if (path === '/api/meeting-minutes?limit=50') return jsonResponse(200, { absence_confirmed: true, meetings });
        const id = decodeURIComponent(path.split('/').pop());
        return jsonResponse(200, detailFor(id));
      },
    });
    return { root, view };
  }

  it('compact controls keep the original query/reset behavior and one trigger containing its caret', async () => {
    const { root } = mount(filterMeetings(), { toolbarPresentation: 'compact' }); await flush();
    const query = findAll(root, node => node.className.includes('bb-minutes-filter-keyword'))[0];
    const group = findAll(root, node => node.className.includes('bb-ws-toolbar-filter-group'))[0];
    const trigger = findAll(group, node => node.className.includes('bb-ws-toolbar-filter') && node.tagName === 'BUTTON')[0];
    const caret = findAll(trigger, node => node.className === 'bb-ws-toolbar-caret')[0];
    expect(caret.tagName).toBe('SPAN'); expect(caret.parentNode).toBe(trigger);
    query.value = '配備'; query.listeners.get('input')();
    expect(listTitles(root)).toEqual(['配備方針の相談']);
    expect(group.classList.contains('is-filtered')).toBe(true);
    const reset = findAll(group, node => node.className.includes('bb-ws-toolbar-clear') && node.tagName === 'BUTTON')[0];
    expect(reset.hidden).toBe(false); reset.click();
    expect(query.value).toBe(''); expect(listTitles(root)).toHaveLength(3);
    expect(group.classList.contains('is-filtered')).toBe(false); expect(reset.hidden).toBe(true);
    expect(trigger.focusCalls).toHaveLength(1);
  });

  it('compact updated sorting preserves each card and date heading while changing only order', async () => {
    const { root } = mount(filterMeetings(), { toolbarPresentation: 'compact' }); await flush();
    const cards = () => Object.fromEntries(findAll(root, node => node.className.includes('bb-minutes-meeting-item')).map(node => [node.children[0].textContent, collectText(node)]));
    const before = cards();
    const sort = findAll(root, node => node.className.includes('bb-ws-toolbar-sort') && node.className.includes('bb-ws-combobox'))[0];
    const trigger = findAll(sort, node => node.className.includes('bb-ws-combobox-trigger'))[0];
    trigger.click();
    findAll(sort, node => node.getAttribute?.('data-value') === 'updated-desc')[0].click();
    expect(listTitles(root)).toEqual(['配備方針の相談', '週次定例', '月次レビュー']);
    expect(cards()).toEqual(before);
    expect(findAll(root, node => node.className === 'bb-minutes-date-heading')).toHaveLength(3);
    expect(findAll(root, node => node.className.includes('bb-minutes-status'))[0].hidden).toBe(true);
  });

  it('compact updated sorting keeps an undated meeting in its true update position', async () => {
    const { root } = mount([...filterMeetings(), entry({ id: 'undated-update', title: '日時のない新しい更新', updatedAt: at(2026, 10, 15, 13, 0) })], { toolbarPresentation: 'compact' });
    await flush();
    const sort = findAll(root, node => node.className.includes('bb-ws-toolbar-sort') && node.className.includes('bb-ws-combobox'))[0];
    findAll(sort, node => node.className.includes('bb-ws-combobox-trigger'))[0].click();
    findAll(sort, node => node.getAttribute?.('data-value') === 'updated-desc')[0].click();
    expect(listTitles(root)[0]).toBe('日時のない新しい更新');
  });

  it('search band separates scope/query from filter reset and retains its open scope root across quiet refresh', async () => {
    const scope = { id: 'project', label: 'プロジェクト', placement: 'scope', multiple: true, values: ['a'],
      options: [{ value: '', label: 'すべてのプロジェクト' }, { value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
      onChange: values => { scope.values = values; }, matches: (entry, values) => !values.length || values.includes(entry.meeting.project_code) };
    const meetings = filterMeetings(); meetings.forEach((entry, index) => { entry.meeting.project_code = index === 0 ? 'a' : 'b'; });
    const { root, view } = mount(meetings, { toolbarPresentation: 'search-band', hostFilters: () => [scope] }); await flush();
    const slot = findAll(root, node => node.className.includes('bb-ws-toolbar-scope'))[0];
    const box = slot.children[0]; const trigger = findAll(box, node => node.className.includes('bb-ws-combobox-trigger'))[0];
    trigger.click(); expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const query = findAll(root, node => node.className.includes('bb-minutes-filter-keyword'))[0];
    query.value = '週次'; query.listeners.get('input')();
    const group = findAll(root, node => node.className.includes('bb-ws-toolbar-filter-group'))[0];
    expect(group.className).not.toContain('is-filtered');
    await view.refresh({ quiet: true }); expect(slot.children[0]).toBe(box); expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const reset = findAll(root, node => node.className.includes('bb-minutes-filter-reset'))[0]; reset.click();
    expect(query.value).toBe('週次'); expect(scope.values).toEqual(['a']);
    expect(findAll(root, node => node.className.includes('bb-minutes-status'))[0].hidden).toBe(true);
    view.destroy();
  });

  it('orders dated meetings newest first, keeps today first, and does not count a single minutes document', async () => {
    const meetings = [
      entry({ id: 'old-import', title: '古い取り込み', createdAt: at(2026, 10, 1, 9, 0) }),
      entry({ id: 'yesterday', title: '昨日の会議', scheduledAt: at(2026, 10, 13, 15, 0), minutes: 2, versionIds: 2 }),
      entry({
        id: 'fallback',
        title: '版の日時だけ',
        latestVersionCreatedAt: at(2026, 10, 12, 9, 30),
      }),
      entry({
        id: 'kimura',
        title: '木村さん定例 議事録（下書き）',
        scheduledAt: at(2026, 10, 14, 10, 0),
        versions: [{ version_id: 'kimura-version-1', minutes_id: 'kimura-minutes-1', created_at: at(2026, 10, 14, 10, 5) }],
      }),
      entry({ id: 'new-import', title: '新しい取り込み', createdAt: at(2026, 10, 14, 18, 0) }),
    ];
    const { root } = mount(meetings);
    await flush();
    const list = findAll(root, (node) => node.className === 'bb-minutes-meeting-list')[0];
    const sequence = list.children.map((child) => child.tagName === 'BUTTON'
      ? child.children[0].textContent
      : child.textContent);
    expect(sequence).toEqual([
      '今日 10/14（水）',
      '木村さん定例 議事録（下書き）',
      '10/13（火）',
      '昨日の会議',
      '10/12（月）',
      '版の日時だけ',
      '会議の日時が未登録（取り込んだ日の新しい順）',
      '新しい取り込み',
      '古い取り込み',
    ]);
    expect(sequence[0]).toBe('今日 10/14（水）');
    expect(collectText(list.children[5])).toContain('日時未登録・版の作成 10/12');
    expect(collectText(list.children[5])).not.toMatch(/\d{1,2}:\d{2}/);
    expect(collectText(list.children[5])).not.toContain('9:30');
    expect(collectText(list.children[5])).not.toContain('日時未登録・取り込み');
    expect(collectText(list.children[7])).toContain('日時未登録・取り込み 10/14');
    expect(collectText(list.children[8])).toContain('日時未登録・取り込み 10/1');
    const count = findAll(root, (node) => node.className === 'bb-minutes-sort-note')[0];
    expect(count.textContent).toBe('5件');
    expect(collectText(root)).not.toContain('1件の議事録');
    expect(collectText(root)).not.toContain('件の議事録');
    expect(collectText(list.children[3])).toContain('議事録 2件');
    expect(collectText(list.children[3])).toContain('第2版');
    expect(collectText(list.children[1])).toContain('確認待ち');
    expect(collectText(list.children[1])).not.toContain('第1版');
    expect(collectText(root)).not.toContain('未確認');
    expect(collectText(root)).not.toContain('この予定につなぐ');
    expect(collectText(root)).not.toContain('予定を選ぶ');
  });

  it('uses a calendar start before a newer version time and ignores an invalid scheduled_at', async () => {
    const meetings = [
      entry({
        id: 'calendar',
        title: '予定の開始だけ',
        calendarStart: at(2026, 10, 13, 8, 0),
        latestVersionCreatedAt: at(2026, 10, 14, 18, 0),
      }),
      entry({
        id: 'invalid',
        title: '壊れた日時',
        scheduledAt: 'not-a-date',
        latestVersionCreatedAt: at(2026, 10, 12, 11, 0),
      }),
      entry({ id: 'same-a', title: '同時刻A', scheduledAt: at(2026, 10, 14, 9, 0) }),
      entry({ id: 'same-b', title: '同時刻B', scheduledAt: at(2026, 10, 14, 9, 0) }),
    ];
    const { root } = mount(meetings);
    await flush();
    const list = findAll(root, (node) => node.className === 'bb-minutes-meeting-list')[0];
    const rows = list.children.filter((child) => child.tagName === 'BUTTON');
    expect(rows.map((child) => child.children[0].textContent)).toEqual(['同時刻A', '同時刻B', '予定の開始だけ', '壊れた日時']);
    expect(collectText(rows[2])).toContain('日時未登録・予定の開始 10/13');
    expect(collectText(rows[2])).not.toContain('18:00');
    expect(collectText(rows[2])).not.toContain('日時未登録・取り込み');
    expect(collectText(rows[3])).toContain('日時未登録・版の作成 10/12');
    expect(collectText(rows[3])).not.toContain('not-a-date');
    expect(collectText(root)).not.toContain('未確認');
  });

  it('shows 確認待ち, a confirmed person and time, an old-version banner, and markdown without raw marks', async () => {
    const markdown = '# 決まったこと\n- 来週までに確認する\n------\n## 宿題\n1. 資料を送る\n<script>alert(1)</script>';
    const versions = [
      { version_id: 'version-1', minutes_id: 'minutes-1', body: '古い本文', created_at: at(2026, 10, 13, 9, 0) },
      {
        version_id: 'version-2',
        minutes_id: 'minutes-1',
        body: markdown,
        created_at: at(2026, 10, 13, 18, 0),
        predecessor_version_id: 'version-1',
        confirmation: { version_id: 'version-2', actor_id: '佐藤圭吾', confirmed_at: at(2026, 10, 13, 18, 10) },
      },
    ];
    const { root, view } = mount([entry({ id: 'meeting-1', title: '確認する会議', scheduledAt: at(2026, 10, 14, 10, 0) })], {
      detailFor: () => ({
        meeting: { meeting_id: 'meeting-1', title: '確認する会議', scheduled_at: at(2026, 10, 14, 10, 0), participant_ids: [] },
        minutes: [{ minutes_id: 'minutes-1', title: '議事録', current_version_id: 'version-2', revision: 2 }],
        versions,
        snapshot_revision: 2,
      }),
    });
    await flush();
    await view.openMeeting('meeting-1');
    expect(collectText(root)).toContain('10/13 18:10 佐藤圭吾が確認');
    expect(collectText(root)).toContain('決まったこと');
    expect(collectText(root)).toContain('来週までに確認する');
    expect(collectText(root)).toContain('宿題');
    expect(collectText(root)).toContain('資料を送る');
    expect(collectText(root)).not.toContain('#');
    expect(collectText(root)).not.toContain('------');
    expect(findAll(root, (node) => node.tagName === 'SCRIPT')).toHaveLength(0);
    expect(findAll(root, (node) => node.tagName === 'H3' && node.textContent === '決まったこと')).toHaveLength(1);
    expect(findAll(root, (node) => node.tagName === 'LI' && node.textContent === '来週までに確認する')).toHaveLength(1);
    expect(collectText(root)).toContain('第1版を訂正');
    expect(collectText(root)).not.toContain('未確認');
    expect(collectText(root)).not.toContain('第2版の本文');

    const older = findAll(root, (node) => node.tagName === 'BUTTON' && collectText(node).startsWith('第1版'))[0];
    older.listeners.get('click')();
    expect(collectText(root)).toContain('古い版を表示しています。最新は第2版（確認済み）です。');
    expect(collectText(root)).toContain('確認されないまま第2版に置き換え');
    expect(collectText(root)).toContain('古い本文');
    const back = findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === '最新の版を見る')[0];
    back.listeners.get('click')();
    expect(collectText(root)).not.toContain('古い版を表示しています');
    expect(collectText(root)).toContain('決まったこと');
  });

  it('shows one gray notice and a source link, and hides confirm when editing is denied', async () => {
    const { root, view } = mount([entry({ id: 'meeting-1', title: '読めない会議', scheduledAt: at(2026, 10, 14, 10, 0) })], {
      canEditMinutes: false,
      detailFor: () => ({
        meeting: { meeting_id: 'meeting-1', title: '読めない会議', scheduled_at: at(2026, 10, 14, 10, 0), participant_ids: [] },
        minutes: [{ minutes_id: 'minutes-1', title: '議事録', current_version_id: 'version-1', revision: 1 }],
        versions: [{
          version_id: 'version-1',
          minutes_id: 'minutes-1',
          body: '本文',
          created_at: at(2026, 10, 14, 10, 0),
          source_ref: { provider: 'github', locator: 'https://github.com/example/minutes/1', revision: 'abc', digest: 'digest' },
        }],
        snapshot_revision: 1,
      }),
    });
    await flush();
    await view.openMeeting('meeting-1');
    const notices = findAll(root, (node) => node.className === 'bb-minutes-edit-guard is-info');
    expect(notices).toHaveLength(1);
    expect(collectText(notices[0])).toContain('確認はプロジェクトの編集権限がある人が行います');
    expect(collectText(notices[0])).not.toContain('この画面では議事録を編集できません');
    const link = findAll(notices[0], (node) => node.tagName === 'A')[0];
    expect(link.attributes.href).toBe('https://github.com/example/minutes/1');
    expect(link.textContent).toBe('元の記録を開く（github）');
    expect(findAll(root, (node) => node.textContent === 'この版を確認済みにする')).toHaveLength(0);
    expect(findAll(root, (node) => node.className.includes('error'))).toHaveLength(0);
    expect(collectText(root)).toContain('確認待ち');
    expect(collectText(root)).not.toContain('未確認');
  });

  it('omits the source link when the locator is not an http URL and names an unreadable confirmation', async () => {
    const { root, view } = mount([entry({ id: 'meeting-1', title: '記録のない会議', scheduledAt: at(2026, 10, 14, 10, 0) })], {
      canEditMinutes: false,
      detailFor: () => ({
        meeting: { meeting_id: 'meeting-1', title: '記録のない会議', participant_ids: [] },
        minutes: [{ minutes_id: 'minutes-1', title: '議事録', current_version_id: 'version-1', revision: 1 }],
        versions: [{
          version_id: 'version-1',
          minutes_id: 'minutes-1',
          body: '本文',
          created_at: at(2026, 10, 14, 10, 0),
          confirmation: 'unreadable',
          source_ref: { provider: 'github', locator: 'docs/minutes/1.md', revision: 'abc', digest: 'digest' },
        }],
        snapshot_revision: 1,
      }),
    });
    await flush();
    await view.openMeeting('meeting-1');
    expect(findAll(root, (node) => node.tagName === 'A')).toHaveLength(0);
    expect(collectText(root)).toContain('本文を直すときは、議事録を取り込んだ元で編集してください。');
    expect(collectText(root)).toContain('確認の状態を確かめられません');
    expect(collectText(root)).not.toContain('未確認');
    expect(collectText(root)).not.toContain('この版を確認済みにする');
  });

  it('shows creator, relative time, and confirmer on each version history row', async () => {
    const versions = [
      {
        version_id: 'version-1',
        minutes_id: 'minutes-1',
        body: '古い本文',
        created_at: at(2026, 10, 13, 11, 20),
        created_actor_id: 'Worker',
      },
      {
        version_id: 'version-2',
        minutes_id: 'minutes-1',
        body: '新しい本文',
        created_at: at(2026, 10, 13, 16, 5),
        created_actor_id: 'Worker',
        predecessor_version_id: 'version-1',
        confirmation: { version_id: 'version-2', actor_id: '佐藤圭吾', confirmed_at: at(2026, 10, 13, 18, 10) },
      },
    ];
    const { root, view } = mount([entry({ id: 'meeting-1', title: '履歴のある会議', scheduledAt: at(2026, 10, 14, 10, 0) })], {
      detailFor: () => ({
        meeting: { meeting_id: 'meeting-1', title: '履歴のある会議', scheduled_at: at(2026, 10, 14, 10, 0), participant_ids: [] },
        minutes: [{ minutes_id: 'minutes-1', title: '議事録', current_version_id: 'version-2', revision: 2 }],
        versions,
        snapshot_revision: 2,
      }),
    });
    await flush();
    await view.openMeeting('meeting-1');
    const history = findAll(root, (node) => node.className.includes('bb-minutes-version-history'))[0];
    const rows = history.children.map((child) => collectText(child));
    expect(rows[0]).toContain('第2版（最新）');
    expect(rows[0]).toContain('10/13 16:05 作成（昨日）');
    expect(rows[0]).toContain('作成 Worker・10/13 18:10 佐藤圭吾が確認・第1版を訂正');
    expect(rows[1]).toContain('10/13 11:20 作成（昨日）');
    expect(rows[1]).toContain('作成 Worker・確認されないまま第2版に置き換え');
    expect(history.children[0].children.map((child) => child.className)).toEqual([
      'bb-minutes-version-line',
      'bb-minutes-version-line is-secondary',
    ]);
    expect(collectText(history)).not.toContain('未確認');
  });

  it('says the creator is unrecorded when created_actor_id is missing', async () => {
    const { root, view } = mount([entry({ id: 'meeting-1', title: '作成者のない会議', scheduledAt: at(2026, 10, 14, 10, 0) })], {
      detailFor: () => ({
        meeting: { meeting_id: 'meeting-1', title: '作成者のない会議', scheduled_at: at(2026, 10, 14, 10, 0), participant_ids: [] },
        minutes: [{ minutes_id: 'minutes-1', title: '議事録', current_version_id: 'version-1', revision: 1 }],
        versions: [{
          version_id: 'version-1',
          minutes_id: 'minutes-1',
          body: '本文',
          created_at: at(2026, 10, 14, 9, 0),
        }],
        snapshot_revision: 1,
      }),
    });
    await flush();
    await view.openMeeting('meeting-1');
    // With one version there is no history list; the line below the body carries the same facts.
    expect(collectText(root)).toContain('第1版（最新）・10/14 09:00 作成（今日）・作成者は未記録');
    expect(collectText(root)).not.toContain('未確認');
  });

  it('keeps meeting rows on an 85px pitch so twelve fit in the 1920×1200 area', async () => {
    const meetings = Array.from({ length: 12 }, (_, index) => entry({
      id: `row-${index + 1}`,
      title: `行${index + 1}`,
      scheduledAt: at(2026, 10, 14, 10, index),
    }));
    const { root } = mount(meetings);
    await flush();
    const rows = findAll(root, (node) => node.className.includes('bb-minutes-meeting-item'));
    expect(rows).toHaveLength(12);
    for (const row of rows) {
      expect(row.children.map((child) => child.className)).toEqual(['bb-minutes-item-title', 'bb-minutes-item-line']);
    }
    const css = readFileSync(new URL('../../ui/meeting-minutes.css', import.meta.url), 'utf8');
    const source = readFileSync(new URL('../../ui/meeting-minutes/normalize.js', import.meta.url), 'utf8');
    const tokens = readFileSync(new URL('../../ui/brainbase-tokens.css', import.meta.url), 'utf8');
    expect(css).toContain('var(--bb-color-brand-indigo)');
    expect(css).toContain('minmax(340px, 380px)');
    expect(css).toContain('height: 85px');
    expect(css).toContain('height: 79px');
    expect(css).not.toContain('max-height: 52px');
    expect(css).not.toContain('box-shadow');
    expect(tokens).toContain('--bb-color-brand-indigo: #24324b;');
    const guard = css.slice(css.indexOf('.bb-minutes-edit-guard.is-info'), css.indexOf('.bb-minutes-source-link'));
    expect(guard).toContain('var(--bb-color-muted)');
    expect(guard).not.toContain('danger');
    // A participant's unresolved name must not be presented as a version history state.
    const history = source.slice(source.indexOf('function historyStamp'), source.indexOf('function listedVersionNumber'));
    expect(history.length).toBeGreaterThan(0);
    expect(history).not.toContain('未確認');
    expect(source).toContain('function historyStamp');
    expect(source).toContain('function historySecondLine');
    expect(source).toContain("const TOKYO = 'Asia/Tokyo'");
    expect(css).toContain('overflow-wrap: anywhere');
    expect(1200 - 160).toBeGreaterThanOrEqual(12 * 85);
  });

  it('shows guidance in the detail pane before a meeting is selected', async () => {
    const { root } = mount([entry({ id: 'meeting-1', title: '未選択', scheduledAt: at(2026, 10, 14, 10, 0) })]);
    await flush();
    const detail = findAll(root, (node) => node.className.includes('bb-minutes-detail-pane'))[0];
    expect(collectText(detail)).toContain('議事録を選ぶと、ここに本文が出ます。');
  });

  it('does not show the version editor or document add forms until editing starts', async () => {
    const { root, view } = mount([entry({ id: 'meeting-1', title: '読み取り', scheduledAt: at(2026, 10, 14, 10, 0) })], {
      detailFor: () => ({
        meeting: { meeting_id: 'meeting-1', title: '読み取り', scheduled_at: at(2026, 10, 14, 10, 0), participant_ids: [] },
        minutes: [{ minutes_id: 'minutes-1', title: '議事録', current_version_id: 'version-1', revision: 1 }],
        versions: [{ version_id: 'version-1', minutes_id: 'minutes-1', body: '本文', created_at: at(2026, 10, 14, 10, 0), created_actor_id: 'Worker' }],
        snapshot_revision: 1,
      }),
    });
    await flush();
    await view.openMeeting('meeting-1');
    expect(collectText(root)).not.toContain('訂正版を保存');
    expect(collectText(root)).not.toContain('新しい版を保存');
    expect(collectText(root)).not.toContain('議事録文書を追加');
    expect(findAll(root, (node) => node.tagName === 'FORM' && node.className === 'bb-minutes-save-form')).toHaveLength(0);
  });

  it('orders version history by created_at when the payload order is mixed', async () => {
    const versions = [
      { version_id: 'version-2', minutes_id: 'minutes-1', body: '中', created_at: at(2026, 10, 13, 11, 20), created_actor_id: 'Worker' },
      { version_id: 'version-3', minutes_id: 'minutes-1', body: '新', created_at: at(2026, 10, 13, 16, 5), created_actor_id: 'Worker', predecessor_version_id: 'version-2' },
      { version_id: 'version-1', minutes_id: 'minutes-1', body: '古', created_at: at(2026, 10, 12, 9, 0), created_actor_id: 'Worker' },
    ];
    const { root, view } = mount([entry({ id: 'meeting-1', title: '順不同', scheduledAt: at(2026, 10, 14, 10, 0) })], {
      detailFor: () => ({
        meeting: { meeting_id: 'meeting-1', title: '順不同', scheduled_at: at(2026, 10, 14, 10, 0), participant_ids: [] },
        minutes: [{ minutes_id: 'minutes-1', title: '議事録', current_version_id: 'version-3', revision: 3 }],
        versions,
        snapshot_revision: 3,
      }),
    });
    await flush();
    await view.openMeeting('meeting-1');
    const history = findAll(root, (node) => node.className.includes('bb-minutes-version-history'))[0];
    const rows = history.children.map((child) => collectText(child));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('第3版（最新）');
    expect(rows[0]).toContain('10/13 16:05');
    expect(rows[1]).toContain('第2版');
    expect(rows[2]).toContain('第1版');
    expect(rows[2]).toContain('10/12 09:00');
  });

  it('treats today as the Asia/Tokyo calendar date', async () => {
    const { root } = mount([
      entry({ id: 'line', title: '日付変更線の会議', scheduledAt: '2026-10-13T16:00:00.000Z' }),
    ], { now: () => new Date('2026-10-14T01:00:00.000Z') });
    await flush();
    const list = findAll(root, (node) => node.className === 'bb-minutes-meeting-list')[0];
    expect(collectText(list)).toContain('今日 10/14（水）');
    expect(collectText(list)).toContain('日付変更線の会議');
    expect(collectText(list)).not.toContain('10/13（火）');
  });

  it('hides creation without a reason and never explains it as a missing permission', async () => {
    const { root } = mount([
      entry({ id: 'meeting-1', title: '権限のない会議', scheduledAt: at(2026, 10, 14, 10, 0) }),
    ], { canCreateMeeting: false });
    await flush();
    expect(findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === '会議を作成')).toHaveLength(0);
    const pane = findAll(root, (node) => node.className.includes('bb-minutes-list-pane'))[0];
    expect(collectText(pane)).toContain('1件');
    expect(collectText(root)).not.toContain('権限がありません');
    expect(collectText(root)).not.toContain('編集権限がある人');
  });

  it('shows a create button that cannot be pressed with the host reason in one phrase', async () => {
    const { root } = mount([
      entry({ id: 'meeting-1', title: '週次定例', scheduledAt: at(2026, 10, 14, 10, 0) }),
    ], { canCreateMeeting: () => false, createUnavailableReason: () => 'プロジェクトを選ぶと作成できます' });
    await flush();
    const create = findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === '会議を作成');
    expect(create).toHaveLength(1);
    expect(create[0].disabled).toBe(true);
    const reason = findAll(root, (node) => node.className === 'bb-minutes-create-reason')[0];
    expect(reason.textContent).toBe('プロジェクトを選ぶと作成できます');
    expect(create[0].attributes['aria-describedby']).toBe(reason.attributes.id);
    expect(collectText(root)).not.toContain('権限がありません');
  });

  it('uses the empty-list sentence and keeps a failed list distinct from it', async () => {
    const root = new FakeElement('div');
    createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async () => jsonResponse(200, { absence_confirmed: true, meetings: [] }),
    });
    await flush();
    expect(collectText(root)).toContain('まだ議事録はありません。会議を取り込むと、ここに新しい順で並びます。');
    expect(collectText(root)).not.toContain('保存された会議はありません');
  });

  describe('optional transcript summary on creation', () => {
    const raw = '  発言 A\n発言 B  ';
    async function open(summarizeTranscript) {
      const payloads = [];
      const { root } = mount([], {
        ...(summarizeTranscript ? { summarizeTranscript } : {}),
        createProjectOptions: () => [{ value: 'a', label: 'A' }],
        createProjectValue: () => 'a',
        createMeeting: async payload => { payloads.push(payload); return {}; },
      });
      await flush();
      const button = label => findAll(root, node => node.tagName === 'BUTTON' && node.textContent === label)[0];
      const click = label => button(label).listeners.get('click')();
      click('会議を作成');
      const form = findAll(root, node => node.className === 'bb-minutes-create-form')[0];
      const field = name => findAll(form, node => node.getAttribute('name') === name)[0];
      field('title').value = '定例';
      return {
        form, payloads, click, button, body: field('initial_body'), transcript: field('transcript'),
        submit: () => form.listeners.get('submit')({ preventDefault() {} }),
      };
    }

    it('keeps the original controls and exact payload without a summarizer', async () => {
      const { form, body, submit, payloads } = await open();
      expect(form.children.map(node => node.tagName)).toEqual(['H2', 'DIV', 'P', 'LABEL', 'LABEL', 'LABEL', 'LABEL', 'LABEL', 'BUTTON']);
      expect(findAll(form, node => node.tagName === 'TEXTAREA')).toEqual([body]);
      expect(collectText(form)).not.toMatch(/文字起こし|要約を生成/);
      body.value = '本文';
      await submit();
      expect(payloads).toEqual([{ title: '定例', participant_ids: [], minutes_title: '議事録', initial_body: '本文' }]);
    });

    it('generates only on request and separately submits the edited summary and verbatim input', async () => {
      const calls = [];
      const { form, body, transcript, click, button, submit, payloads } = await open(async value => {
        calls.push(value);
        return '要約案';
      });
      expect(collectText(form)).toContain('文字起こしを貼る');
      expect(button('要約を生成').getAttribute('type')).toBe('button');
      transcript.value = raw;
      for (const event of ['paste', 'input']) transcript.listeners.get(event)?.({ target: transcript });
      expect(calls).toEqual([]);
      expect(body.value).toBe('');
      await click('要約を生成');
      expect(calls).toEqual([raw]);
      expect(body.value).toBe('要約案');
      expect(payloads).toEqual([]);
      body.value = '編集済み';
      await submit();
      expect(payloads).toEqual([{ title: '定例', participant_ids: [], minutes_title: '議事録', initial_body: '編集済み', transcript: raw }]);
    });

    it.each(['', '  \n'])('skips generation and omits a blank transcript %j', async value => {
      let calls = 0;
      const { transcript, click, submit, payloads } = await open(() => { calls++; });
      transcript.value = value;
      await click('要約を生成');
      await submit();
      expect(calls).toBe(0);
      expect(payloads[0]).not.toHaveProperty('transcript');
    });

    it('checks the latest body before overwriting and preserves both fields on cancel', async () => {
      const { form, body, transcript, click, submit, payloads } = await open(async () => '要約案');
      transcript.value = raw;
      const pending = click('要約を生成');
      body.value = ' 手入力 ';
      await pending;
      expect(body.value).toBe(' 手入力 ');
      await submit();
      expect(payloads).toEqual([]);
      click('キャンセル');
      expect(collectText(form)).toContain('上書きを取り消しました');
      expect([body.value, transcript.value]).toEqual([' 手入力 ', raw]);
      await click('要約を生成');
      expect(body.value).toBe(' 手入力 ');
      click('上書きする');
      expect([body.value, transcript.value]).toEqual(['要約案', raw]);
    });

    it.each([
      ['throw', () => { throw new Error('fixture'); }],
      ['reject', async () => { throw new Error('fixture'); }],
      ['empty', async () => '  '],
      ['missing', async () => undefined],
    ])('keeps both fields and reports %s', async (_, summarize) => {
      const { form, body, transcript, click, button, payloads } = await open(summarize);
      transcript.value = raw;
      body.value = ' 手入力 ';
      await click('要約を生成');
      expect([body.value, transcript.value]).toEqual([' 手入力 ', raw]);
      expect(collectText(form)).toContain('もう一度お試しください');
      expect(button('要約を生成').disabled).toBe(false);
      expect(payloads).toEqual([]);
    });

    it('ignores duplicate clicks and discards a result for changed input', async () => {
      let calls = 0;
      const { form, body, transcript, click } = await open(async () => { calls++; return '古い要約'; });
      transcript.value = raw;
      const pending = click('要約を生成');
      click('要約を生成');
      transcript.value = '変更後';
      await pending;
      expect(calls).toBe(1);
      expect([body.value, transcript.value]).toEqual(['', '変更後']);
      expect(collectText(form)).toContain('文字起こしが変わったため');
    });
  });

  it('uses host guidance for the create form body field and keeps the defaults when omitted', async () => {
    const bodyField = async (options) => {
      const { root } = mount([], { canCreateMeeting: () => true, ...options });
      await flush();
      findAll(root, node => node.tagName === 'BUTTON' && node.textContent === '会議を作成')[0].listeners.get('click')();
      const form = findAll(root, node => node.className === 'bb-minutes-create-form')[0];
      const input = findAll(form, node => node.getAttribute?.('name') === 'initial_body')[0];
      const label = findAll(input.parentNode, node => node.className === 'bb-minutes-label')[0];
      return { label: label.textContent, placeholder: input.getAttribute('placeholder') };
    };
    expect(await bodyField({})).toEqual({ label: '本文（任意）', placeholder: '会議の本文を入力' });
    expect(await bodyField({ createBodyLabel: '  ', createBodyPlaceholder: '' })).toEqual({ label: '本文（任意）', placeholder: '会議の本文を入力' });
    expect(await bodyField({
      createBodyLabel: '要約（決定・宿題・未決）',
      createBodyPlaceholder: 'ここには要約（決定・宿題・未決）を入れる',
    })).toEqual({ label: '要約（決定・宿題・未決）', placeholder: 'ここには要約（決定・宿題・未決）を入れる' });
  });

  it.each([
    [{ createBodyLabel: '要約' }, '要約'],
    [{}, '本文'],
    [{ createBodyLabel: '  ' }, '本文'],
  ])('uses the expected table create form body label for %j', async (options, expected) => {
    const document = createTableDocument();
    const { root } = mount([], { document, pagePresentation: 'table', canCreateMeeting: () => true, ...options });
    await flush();
    findAll(root, node => node.tagName === 'BUTTON' && node.textContent === '会議を作成')[0].click();
    const input = findAll(document.body, node => node.getAttribute?.('name') === 'initial_body')[0];
    expect(input.parentNode.querySelector('.bb-ws-form-label').textContent).toBe(expected);
  });

  function listTitles(root) {
    const list = findAll(root, (node) => node.className === 'bb-minutes-meeting-list')[0];
    return list ? list.children.filter((child) => child.tagName === 'BUTTON').map((child) => child.children[0].textContent) : [];
  }

  function fieldOf(root, label) {
    return findAll(root, (node) => node.className.startsWith('bb-minutes-filter-field')
      && node.children[0]?.textContent === label)[0];
  }

  function pick(root, label, value) {
    const field = fieldOf(root, label);
    const trigger = findAll(field, (node) => node.className === 'bb-ws-combobox-trigger')[0];
    trigger.listeners.get('click')();
    const option = findAll(field, (node) => node.attributes?.['data-value'] === value)[0];
    option.listeners.get('click')();
  }

  function filterMeetings() {
    return [
      entry({ id: 'weekly', title: '週次定例', scheduledAt: at(2026, 10, 14, 10, 0), participants: ['佐藤', '山本'], updatedAt: at(2026, 10, 14, 12, 0) }),
      entry({ id: 'deploy', title: '配備方針の相談', scheduledAt: at(2026, 10, 13, 15, 0), participants: ['田中'], updatedAt: at(2026, 10, 14, 13, 0) }),
      entry({ id: 'review', title: '月次レビュー', scheduledAt: at(2026, 9, 24, 16, 0), participants: ['佐藤'], updatedAt: at(2026, 9, 25, 9, 0) }),
    ];
  }

  it('narrows the loaded list by keyword without reloading and counts what is shown', async () => {
    let calls = 0;
    const root = new FakeElement('div');
    createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      now: () => today,
      fetcher: async () => { calls += 1; return jsonResponse(200, { absence_confirmed: true, meetings: filterMeetings() }); },
    });
    await flush();
    const keyword = findAll(root, (node) => node.className.includes('bb-minutes-filter-keyword'))[0];
    // Half-width katakana still finds the full-width title.
    keyword.value = 'ﾚﾋﾞｭｰ';
    keyword.listeners.get('input')();
    expect(listTitles(root)).toEqual(['月次レビュー']);
    expect(findAll(root, (node) => node.className === 'bb-minutes-sort-note')[0].textContent).toBe('3件中1件');
    expect(calls).toBe(1);
  });

  it('narrows by a period of meeting dates in Asia/Tokyo', async () => {
    const { root } = mount(filterMeetings());
    await flush();
    const [from, to] = findAll(fieldOf(root, '期間'), (node) => node.tagName === 'INPUT');
    from.value = '2026-10-13';
    from.listeners.get('change')();
    expect(listTitles(root)).toEqual(['週次定例', '配備方針の相談']);
    to.value = '2026-10-13';
    to.listeners.get('change')();
    expect(listTitles(root)).toEqual(['配備方針の相談']);
  });

  it('offers participants only when the records carry them and narrows by one', async () => {
    const plain = mount([entry({ id: 'plain', title: '参加者なし', scheduledAt: at(2026, 10, 14, 10, 0) })]);
    await flush();
    expect(fieldOf(plain.root, '参加者').hidden).toBe(true);

    const { root } = mount(filterMeetings());
    await flush();
    expect(fieldOf(root, '参加者').hidden).toBe(false);
    pick(root, '参加者', '佐藤');
    expect(listTitles(root)).toEqual(['週次定例', '月次レビュー']);
  });

  it('offers the confirmation state only when a row can show it', async () => {
    const { root } = mount([
      entry({ id: 'pending', title: '確認待ちの会議', scheduledAt: at(2026, 10, 14, 10, 0), versions: [{ version_id: 'pending-version-1', minutes_id: 'pending-minutes-1', created_at: at(2026, 10, 14, 10, 5) }] }),
      entry({ id: 'confirmed', title: '確認済みの会議', scheduledAt: at(2026, 10, 13, 10, 0), versions: [{ version_id: 'confirmed-version-1', minutes_id: 'confirmed-minutes-1', created_at: at(2026, 10, 13, 10, 5), confirmation: { version_id: 'confirmed-version-1', actor_id: '佐藤', confirmed_at: at(2026, 10, 13, 11, 0) } }] }),
      entry({ id: 'unknown', title: '状態の無い会議', scheduledAt: at(2026, 10, 12, 10, 0) }),
    ]);
    await flush();
    expect(fieldOf(root, '確認の状態').hidden).toBe(false);
    pick(root, '確認の状態', 'pending');
    expect(listTitles(root)).toEqual(['確認待ちの会議']);
    pick(root, '確認の状態', 'confirmed');
    expect(listTitles(root)).toEqual(['確認済みの会議']);

    const plain = mount(filterMeetings());
    await flush();
    expect(fieldOf(plain.root, '確認の状態').hidden).toBe(true);
  });

  it('sorts by oldest meeting first, or by the latest minutes update without date headings', async () => {
    const { root } = mount(filterMeetings());
    await flush();
    pick(root, '並べ替え', 'scheduled-asc');
    expect(listTitles(root)).toEqual(['月次レビュー', '配備方針の相談', '週次定例']);
    const list = () => findAll(root, (node) => node.className === 'bb-minutes-meeting-list')[0];
    expect(list().children[0].textContent).toBe('9/24（木）');

    pick(root, '並べ替え', 'updated-desc');
    expect(listTitles(root)).toEqual(['配備方針の相談', '週次定例', '月次レビュー']);
    expect(list().children.every((child) => child.tagName === 'BUTTON')).toBe(true);
    expect(collectText(list().children[0])).toContain('10/13 15:00');
    expect(collectText(list().children[0])).toContain('更新 10/14 13:00');
  });

  it('says no meeting matches, keeps that distinct from an empty list, and clears the conditions', async () => {
    const { root } = mount(filterMeetings());
    await flush();
    const keyword = findAll(root, (node) => node.className.includes('bb-minutes-filter-keyword'))[0];
    keyword.value = '存在しない会議';
    keyword.listeners.get('input')();
    const pane = findAll(root, (node) => node.className.includes('bb-minutes-list-pane'))[0];
    expect(collectText(pane)).toContain('条件に合う会議はありません。');
    expect(collectText(pane)).not.toContain('まだ議事録はありません');
    const clearButton = findAll(pane, (node) => node.tagName === 'BUTTON' && node.textContent === '条件を外す')[0];
    clearButton.listeners.get('click')();
    expect(listTitles(root)).toHaveLength(3);
    expect(keyword.value).toBe('');
  });

  it('draws host filters with the shared dropdown and leaves the value to the host', async () => {
    const changes = [];
    let project = '';
    const hostFilters = () => [{
      id: 'project',
      label: 'プロジェクト',
      value: project,
      options: [
        { value: '', label: 'すべてのプロジェクト' },
        { value: 'alpha', label: 'アルファ', hint: 'alpha' },
      ],
      onChange: (value) => { changes.push(value); project = value; },
    }];
    const { root, view } = mount(filterMeetings(), { hostFilters });
    await flush();
    const field = fieldOf(root, 'プロジェクト');
    expect(field).toBeTruthy();
    pick(root, 'プロジェクト', 'alpha');
    expect(changes).toEqual(['alpha']);
    await view.refresh();
    const trigger = findAll(fieldOf(root, 'プロジェクト'), (node) => node.className === 'bb-ws-combobox-trigger')[0];
    expect(trigger.attributes['aria-label']).toBe('プロジェクト: アルファ');
    const reset = findAll(root, (node) => node.className.includes('bb-minutes-filter-reset'))[0];
    expect(reset.hidden).toBe(false);
    reset.listeners.get('click')();
    expect(changes).toEqual(['alpha', '']);
  });
});

// story-meeting-minutes-edit-and-withdraw-ui-v1
describe('editing and withdrawing minutes', () => {
  const OWNER = 'per_owner';

  function detailWith({ title = '週次定例', body = '保存済み本文', document = {}, versions } = {}) {
    return {
      meeting: { meeting_id: 'meeting-1', title, scheduled_at: '2026-10-06T00:00:00.000Z', participant_ids: [] },
      minutes: [{ minutes_id: 'minutes-1', title: '議事録', current_version_id: 'version-1', revision: 1, created_actor_id: OWNER, ...document }],
      versions: versions ?? [{ version_id: 'version-1', minutes_id: 'minutes-1', body, created_at: '2026-10-06T00:00:00.000Z', created_actor_id: OWNER }],
      snapshot_revision: 1,
    };
  }

  async function open(detail, options = {}) {
    const calls = [];
    const root = new FakeElement('div');
    let current = detail;
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      canEditMinutes: true,
      ...options,
      fetcher: async (path, init = {}) => {
        calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined });
        if (path === '/api/meeting-minutes?limit=50') return jsonResponse(200, meetingList());
        if (init.method === 'POST') {
          current = options.afterPost ? options.afterPost(current, path) : current;
          return jsonResponse(200, current);
        }
        return jsonResponse(200, current);
      },
    });
    await flush();
    await view.openMeeting('meeting-1');
    return { root, view, calls };
  }

  const buttonNamed = (root, label) => findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === label);

  it('passes the target meeting and document to a per-document edit decision', async () => {
    const detail = detailWith();
    detail.minutes.push({ ...detail.minutes[0], minutes_id: 'minutes-2', current_version_id: 'version-2' });
    detail.versions.push({ ...detail.versions[0], minutes_id: 'minutes-2', version_id: 'version-2' });
    const seen = [];
    const { root } = await open(detail, { canEditMinutes: (target) => {
      seen.push(target);
      return { allowed: target.document.minutes_id === 'minutes-1', reason: 'permission_denied' };
    } });
    expect(buttonNamed(root, 'この版を確認済みにする')).toHaveLength(1);
    expect(buttonNamed(root, '編集')).toHaveLength(1);
    expect(seen.every(target => target.meeting.meeting_id === 'meeting-1')).toBe(true);
    expect(new Set(seen.map(target => target.document.minutes_id))).toEqual(new Set(['minutes-1', 'minutes-2']));
    expect(collectText(root)).toContain('編集権限');
  });

  it.each([false, true])('shows distinct edit notices with reversed document order: %s', async (reverse) => {
    const detail = detailWith();
    const source = { provider: 'github', locator: 'https://github.com/example/minutes/1' };
    const otherSource = { ...source, locator: 'https://github.com/example/minutes/2' };
    const sources = { 2: source, 5: { ...source, provider: 'GitHub' }, 6: otherSource };
    const decisions = {
      'minutes-1': { allowed: false, reason: 'permission_denied' },
      'minutes-2': { allowed: true },
      'minutes-3': { allowed: false, reason: 'project_selection_required' },
      'minutes-4': { allowed: false, reason: 'unrecognized_reason' },
      'minutes-5': { allowed: true },
      'minutes-6': { allowed: true },
    };
    for (const number of [2, 3, 4, 5, 6]) {
      detail.minutes.push({
        ...detail.minutes[0], minutes_id: `minutes-${number}`, current_version_id: `version-${number}`,
      });
      detail.versions.push({
        ...detail.versions[0], minutes_id: `minutes-${number}`, version_id: `version-${number}`,
        source_ref: sources[number],
      });
    }
    if (reverse) detail.minutes.reverse();

    const { root } = await open(detail, { canEditMinutes: ({ document }) => decisions[document.minutes_id] });
    const notices = findAll(root, (node) => node.className === 'bb-minutes-edit-guard is-info');
    expect(notices).toHaveLength(4);
    const paragraphs = notices.flatMap((notice) => findAll(notice, (node) => node.tagName === 'P'));
    for (const message of ['確認はプロジェクトの編集権限', '本文を直すのも', 'プロジェクトを1つ選んでください']) {
      expect(paragraphs.filter((paragraph) => collectText(paragraph).includes(message))).toHaveLength(1);
    }
    expect(paragraphs.filter((paragraph) => collectText(paragraph).includes('元の記録で編集'))).toHaveLength(2);
    const links = notices.flatMap((notice) => findAll(notice, (node) => node.tagName === 'A'));
    expect(links.map((link) => link.attributes.href).sort()).toEqual([source.locator, otherSource.locator]);
    expect(buttonNamed(root, 'この版を確認済みにする')).toHaveLength(3);
  });

  it('treats an unknown edit-decision reason as missing permission', async () => {
    const { root } = await open(detailWith(), {
      canEditMinutes: () => ({ allowed: false, reason: 'unrecognized_reason' }),
    });
    expect(buttonNamed(root, 'この版を確認済みにする')).toHaveLength(0);
    expect(collectText(root)).toContain('確認はプロジェクトの編集権限がある人が行います');
    expect(collectText(root)).not.toContain('プロジェクトを1つ選んでください');
  });

  it('explains project selection instead of claiming a permission failure', async () => {
    const { root } = await open(detailWith(), {
      canEditMinutes: () => ({ allowed: false, reason: 'project_selection_required' }),
    });
    expect(buttonNamed(root, 'この版を確認済みにする')).toHaveLength(0);
    expect(collectText(root)).toContain('プロジェクトを1つ選んでください');
    expect(collectText(root)).not.toContain('編集権限');
  });

  it('rechecks a structured decision before confirming without sending a denied mutation', async () => {
    let allowed = true;
    const { root, calls } = await open(detailWith(), { canEditMinutes: () => ({ allowed, reason: 'permission_denied' }) });
    const confirm = buttonNamed(root, 'この版を確認済みにする')[0];
    expect(confirm).toBeTruthy();
    allowed = false;
    await confirm.listeners.get('click')();
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(0);
    expect(buttonNamed(root, 'この版を確認済みにする')).toHaveLength(0);
  });

  it('turns the body into an editor and saves the edit as a new version', async () => {
    const { root, calls } = await open(detailWith(), {
      afterPost: (current) => ({
        ...current,
        minutes: [{ ...current.minutes[0], current_version_id: 'version-2', revision: 2 }],
        versions: [...current.versions, { version_id: 'version-2', minutes_id: 'minutes-1', body: '直した本文', created_at: '2026-10-06T01:00:00.000Z', created_actor_id: OWNER, predecessor_version_id: 'version-1' }],
      }),
    });
    const [edit] = buttonNamed(root, '編集');
    expect(edit).toBeTruthy();
    edit.listeners.get('click')();
    const [textarea] = findAll(root, (node) => node.tagName === 'TEXTAREA');
    expect(textarea.value).toBe('保存済み本文');
    expect(collectText(root)).toContain('保存すると第2版になります。前の版は残ります。');
    expect(collectText(root)).toContain('公開したときにGitへ書き出した分とSlackの知らせは、前の版のまま変わりません。');
    textarea.value = '直した本文';
    const [form] = findAll(root, (node) => node.tagName === 'FORM' && node.className === 'bb-minutes-edit-form');
    await form.listeners.get('submit')({ preventDefault() {} });
    await flush();
    const post = calls.find((call) => call.method === 'POST');
    expect(post.path).toBe('/api/meeting-minutes/meeting-1/minutes/minutes-1');
    expect(post.body).toEqual({ body: '直した本文', expected_revision: 1 });
    expect(findAll(root, (node) => node.tagName === 'TEXTAREA')).toHaveLength(0);
    expect(collectText(root)).toContain('直した本文');
    expect(collectText(root)).toContain('第2版（最新）');
    expect(collectText(root)).toContain('確認待ち');
  });

  it.each(['confirmed', 'rejected', 'unknown', 'stale', 'detached'])('projects a pending save until the host reports %s', async outcome => {
    const write = deferred();
    const initial = detailWith();
    let captured;
    const { root, view } = await open(initial, {
      runMinutesWrite: (intent, context) => {
        captured = { intent, ...context };
        return write.promise;
      },
    });
    buttonNamed(root, '編集')[0].listeners.get('click')();
    const [textarea] = findAll(root, node => node.tagName === 'TEXTAREA');
    textarea.value = '送信した本文';
    const [form] = findAll(root, node => node.className === 'bb-minutes-edit-form');
    const submitting = form.listeners.get('submit')({ preventDefault() {} });
    expect(captured.intent).toEqual({
      kind: 'saveVersion', meetingId: 'meeting-1', minutesId: 'minutes-1',
      body: { body: '送信した本文', expected_revision: 1 },
    });
    expect(collectText(root)).toContain('保存しています。');
    expect(collectText(root)).toContain('送信した本文');
    expect(view.state.detail).toEqual(initial);
    const detail = {
      ...initial,
      minutes: [{ ...initial.minutes[0], current_version_id: 'version-2', revision: 2 }],
      versions: [...initial.versions, {
        ...initial.versions[0], version_id: 'version-2', body: '正本から読んだ本文',
        created_at: '2026-10-06T01:00:00.000Z',
      }],
    };
    if (outcome === 'detached') {
      await view.openMeeting('meeting-1');
      expect(captured.signal.aborted).toBe(true);
    }
    const reconcile = outcome === 'unknown' ? async () => ({ outcome: 'confirmed', detail }) : undefined;
    write.resolve({
      outcome: ['detached', 'stale'].includes(outcome) ? 'confirmed' : outcome,
      detail: outcome === 'stale' ? initial : detail,
      message: '保存が拒否されました。',
      reconcile,
    });
    await submitting;
    if (outcome === 'confirmed') {
      expect(collectText(root)).toContain('正本から読んだ本文');
      expect(collectText(root)).not.toContain('送信した本文');
      expect(findAll(root, node => node.tagName === 'TEXTAREA')).toHaveLength(0);
      expect(view.state.detail).toEqual(detail);
    } else {
      expect(view.state.detail).toEqual(initial);
      if (outcome === 'rejected') {
        expect(collectText(root)).toContain('保存が拒否されました。');
        expect(findAll(root, node => node.tagName === 'TEXTAREA')[0].value).toBe('送信した本文');
      } else if (outcome === 'unknown') {
        expect(collectText(root)).toContain('保存結果を確認できませんでした。');
        buttonNamed(root, '保存結果を確認')[0].listeners.get('click')();
        await flush();
        expect(view.state.detail).toEqual(detail);
        expect(collectText(root)).toContain('正本から読んだ本文');
      } else if (outcome === 'stale') {
        expect(collectText(root)).toContain('保存結果を確認できませんでした。');
        expect(collectText(root)).not.toContain('新しい版を保存しました。');
      } else {
        expect(collectText(root)).not.toContain('送信した本文');
        expect(collectText(root)).not.toContain('正本から読んだ本文');
      }
    }
    view.destroy();
  });

  it('cancels an edit without saving', async () => {
    const { root, calls } = await open(detailWith());
    buttonNamed(root, '編集')[0].listeners.get('click')();
    buttonNamed(root, 'やめる')[0].listeners.get('click')();
    expect(findAll(root, (node) => node.tagName === 'TEXTAREA')).toHaveLength(0);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('does not offer editing for an external body, an old version, or a person who cannot edit', async () => {
    const external = await open(detailWith({
      versions: [{ version_id: 'version-1', minutes_id: 'minutes-1', created_at: '2026-10-06T00:00:00.000Z', created_actor_id: OWNER,
        source_ref: { provider: 'github', locator: 'https://github.com/example/minutes/1', revision: 'abc', digest: 'd' } }],
    }));
    expect(buttonNamed(external.root, '編集')).toHaveLength(0);
    expect(collectText(external.root)).toContain('元の記録を開く（github）');

    const denied = await open(detailWith(), { canEditMinutes: false });
    expect(buttonNamed(denied.root, '編集')).toHaveLength(0);
    expect(buttonNamed(denied.root, '取り下げる')).toHaveLength(0);

    const old = await open(detailWith({
      document: { current_version_id: 'version-2', revision: 2 },
      versions: [
        { version_id: 'version-1', minutes_id: 'minutes-1', body: '古い本文', created_at: '2026-10-06T00:00:00.000Z', created_actor_id: OWNER },
        { version_id: 'version-2', minutes_id: 'minutes-1', body: '新しい本文', created_at: '2026-10-06T01:00:00.000Z', created_actor_id: OWNER },
      ],
    }));
    const history = findAll(old.root, (node) => node.className.includes('bb-minutes-version-history'))[0];
    history.children[1].listeners.get('click')();
    expect(collectText(old.root)).toContain('古い版を表示しています。');
    expect(buttonNamed(old.root, '編集')).toHaveLength(0);
  });

  it('offers withdrawal only to the person who made the document', async () => {
    const mine = await open(detailWith(), { currentPrincipalId: () => OWNER });
    expect(buttonNamed(mine.root, '取り下げる')).toHaveLength(1);
    const theirs = await open(detailWith(), { currentPrincipalId: 'per_someone_else' });
    expect(buttonNamed(theirs.root, '取り下げる')).toHaveLength(0);
    expect(collectText(theirs.root)).toContain('取り下げられるのは、この議事録を作った人だけです。');
    const unknownViewer = await open(detailWith());
    expect(buttonNamed(unknownViewer.root, '取り下げる')).toHaveLength(1);
  });

  it('says what stays and what cannot be undone before withdrawing, then withdraws', async () => {
    const { root, calls } = await open(detailWith(), {
      currentPrincipalId: OWNER,
      afterPost: (current) => ({
        ...current,
        minutes: [{ ...current.minutes[0], revision: 2, withdrawal: { actor_id: OWNER, withdrawn_at: '2026-10-16T01:00:00.000Z' } }],
      }),
    });
    buttonNamed(root, '取り下げる')[0].listeners.get('click')();
    const panel = findAll(root, (node) => node.className === 'bb-minutes-withdraw-confirm')[0];
    expect(collectText(panel)).toContain('プロジェクトの議事録の一覧から外れます。');
    expect(collectText(panel)).toContain('版と本文は消えず、取り下げた人と日時が残ります。');
    expect(collectText(panel)).toContain('Gitへ書き出した分と、Slackで送った知らせは取り消せません。');
    expect(collectText(panel)).toContain('取り下げは元に戻せません。');
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
    const confirm = findAll(panel, (node) => node.tagName === 'BUTTON' && node.textContent === '取り下げる')[0];
    await confirm.listeners.get('click')();
    await flush();
    const post = calls.find((call) => call.method === 'POST');
    expect(post.path).toBe('/api/meeting-minutes/meeting-1/minutes/minutes-1/withdraw');
    expect(post.body).toEqual({ expected_revision: 1 });
    expect(calls.filter((call) => call.path === '/api/meeting-minutes?limit=50').length).toBeGreaterThanOrEqual(2);
    expect(collectText(root)).toContain('取り下げ済み');
  });

  it('shows a withdrawn document as withdrawn, with who and when, and no actions', async () => {
    const { root } = await open(detailWith({
      document: { withdrawal: { actor_id: OWNER, withdrawn_at: '2026-10-16T01:00:00.000Z' } },
    }), { currentPrincipalId: OWNER });
    const notice = findAll(root, (node) => node.className === 'bb-minutes-withdrawn')[0];
    expect(collectText(notice)).toContain('取り下げ済み');
    expect(collectText(notice)).toContain('不明な人');
    expect(collectText(notice)).not.toContain(OWNER);
    expect(collectText(notice)).toContain('10/16 10:00');
    expect(buttonNamed(root, '編集')).toHaveLength(0);
    expect(buttonNamed(root, '取り下げる')).toHaveLength(0);
    expect(buttonNamed(root, 'この版を確認済みにする')).toHaveLength(0);
  });

  it('uses withdraw readback directly without an extra detail GET even when the refreshed list omits the meeting', async () => {
    let withdrawn = false;
    const calls = [];
    const root = new FakeElement('div');
    let current = detailWith();
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      canEditMinutes: true,
      currentPrincipalId: OWNER,
      fetcher: async (path, init = {}) => {
        calls.push({ path, method: init.method ?? 'GET' });
        if (path === '/api/meeting-minutes?limit=50') {
          return jsonResponse(200, { absence_confirmed: true, meetings: withdrawn ? [] : meetingList().meetings });
        }
        if (init.method === 'POST') {
          withdrawn = true;
          current = {
            ...current,
            actor_names: { [OWNER]: '田中 太郎' },
            minutes: [{ ...current.minutes[0], revision: 2, withdrawal: { actor_id: OWNER, withdrawn_at: '2026-10-16T01:00:00.000Z' } }],
          };
          return jsonResponse(200, current);
        }
        return jsonResponse(200, current);
      },
    });
    await flush();
    await view.openMeeting('meeting-1');
    const detailGetsBefore = calls.filter((c) => c.method === 'GET' && c.path === '/api/meeting-minutes/meeting-1').length;
    buttonNamed(root, '取り下げる')[0].listeners.get('click')();
    const panel = findAll(root, (node) => node.className === 'bb-minutes-withdraw-confirm')[0];
    const confirm = findAll(panel, (node) => node.tagName === 'BUTTON' && node.textContent === '取り下げる')[0];
    await confirm.listeners.get('click')();
    await flush();
    const detailGetsAfter = calls.filter((c) => c.method === 'GET' && c.path === '/api/meeting-minutes/meeting-1').length;
    expect(detailGetsAfter).toBe(detailGetsBefore);
    expect(collectText(root)).toContain('取り下げ済み（田中 太郎・10/16 10:00）');
    expect(collectText(root)).not.toContain('選択中の会議は現在の一覧に含まれません');
    expect(view.state.meetings).toHaveLength(0);
    view.destroy();
  });

  it('puts version facts below the body and shows the history button only with two or more versions', async () => {
    const { root } = await open(detailWith());
    const section = findAll(root, (node) => node.className === 'bb-minutes-document')[0];
    const classes = section.children.map((child) => child.className);
    expect(classes.indexOf('bb-minutes-version-meta')).toBeGreaterThan(classes.indexOf('bb-minutes-version-content'));
    expect(classes).not.toContain('bb-minutes-version-band');
    expect(collectText(section.children[classes.indexOf('bb-minutes-version-meta')])).toContain('第1版（最新）');
    expect(findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent.startsWith('版の履歴'))).toHaveLength(0);
  });

  it('does not repeat the meeting title when the body starts with the same heading', async () => {
    const { root } = await open(detailWith({ title: '木村さん定例 議事録(下書き)', body: '# 木村さん定例 議事録（下書き）\n\n話し合った内容\n\n## 決めたこと' }));
    const content = findAll(root, (node) => node.className === 'bb-minutes-version-content')[0];
    expect(collectText(content)).not.toContain('木村さん定例');
    expect(collectText(content)).toContain('話し合った内容');
    expect(collectText(content)).toContain('決めたこと');
  });
});

describe('meeting minutes connections', () => {
  function connectionRows(root) {
    const section = findAll(root, (node) => node.className === 'bb-minutes-connections')[0];
    if (!section) return null;
    return Object.fromEntries(findAll(section, (node) => node.className === 'bb-minutes-connection-row')
      .map((row) => [row.attributes['data-connection'], row]));
  }

  function links(node) {
    return findAll(node, (child) => child.tagName === 'A');
  }

  function mountWith(meetingConnections, options = {}) {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const view = createMeetingMinutesUI({
      root,
      rail,
      document: new FakeDocument(),
      fetcher: options.fetcher ?? (async (path) => path === '/api/meeting-minutes?limit=50'
        ? jsonResponse(200, meetingList())
        : jsonResponse(200, meetingDetail())),
      meetingConnections,
      meetingLabel: options.meetingLabel,
    });
    return { root, rail, view };
  }

  it('shows project, tasks, decisions, storage and sharing with links to each record', async () => {
    const calls = [];
    const { root, rail, view } = mountWith((input) => {
      calls.push(input);
      return {
        project: { status: 'recorded', items: [{ label: 'Brainbase', href: '/?screen=projects&project=brainbase' }] },
        tasks: { status: 'recorded', items: [{ label: '資料を直す', href: '/?screen=tasks&task=t1', detail: '未着手' }] },
        decisions: { status: 'recorded', items: [{ label: '公開は月曜', href: '/?screen=value-proofs&decision=d1' }] },
        stored: { status: 'recorded', items: [{ label: 'Unson-LLC/brainbase-project/meetings/2026-10-06.md', href: 'https://github.com/Unson-LLC/brainbase-project/blob/abc/meetings/2026-10-06.md' }] },
        shared: { status: 'recorded', items: [{ label: '#brainbase', href: 'https://unson.slack.com/archives/C1/p1' }] },
      };
    });
    await flush();
    await view.openMeeting('meeting-1');
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0].meeting.meeting_id).toBe('meeting-1');
    expect(calls[0].minutes[0].minutes_id).toBe('minutes-1');
    const rows = connectionRows(root);
    expect(Object.keys(rows)).toEqual(['project', 'tasks', 'decisions', 'stored', 'shared']);
    expect(collectText(rows.project)).toContain('プロジェクト');
    expect(collectText(rows.tasks)).toContain('資料を直す');
    expect(collectText(rows.tasks)).toContain('未着手');
    expect(links(rows.project)[0].attributes.href).toBe('/?screen=projects&project=brainbase');
    expect(links(rows.project)[0].attributes.target).toBeUndefined();
    expect(links(rows.decisions)[0].attributes.href).toBe('/?screen=value-proofs&decision=d1');
    const github = links(rows.stored)[0];
    expect(github.attributes.href).toBe('https://github.com/Unson-LLC/brainbase-project/blob/abc/meetings/2026-10-06.md');
    expect(github.attributes.target).toBe('_blank');
    expect(github.attributes.rel).toBe('noopener noreferrer');
    expect(links(rows.shared)[0].textContent).toBe('#brainbase');
    const railProject = links(rail).find((link) => link.textContent === 'Brainbase');
    expect(railProject.attributes.href).toBe('/?screen=projects&project=brainbase');
  });

  it('says 記録なし for missing, unrecorded and malformed rows and なし only when absence is confirmed', async () => {
    const { root, view } = mountWith(async () => ({
      tasks: { status: 'none' },
      decisions: { status: 'unrecorded', reason: '議事録との結び付きを記録していません' },
      stored: { status: 'recorded', items: [{ label: '  ' }, 'oops'] },
      shared: { status: 'unavailable', reason: '共有先を読めませんでした' },
      project: 'not-a-row',
    }));
    await flush();
    await view.openMeeting('meeting-1');
    await flush();

    const rows = connectionRows(root);
    expect(collectText(rows.project)).toContain('記録なし');
    expect(collectText(rows.tasks)).toContain('なし');
    expect(collectText(rows.tasks)).not.toContain('記録なし');
    expect(collectText(rows.tasks)).not.toMatch(/0件/u);
    expect(collectText(rows.decisions)).toContain('記録なし');
    expect(collectText(rows.decisions)).toContain('議事録との結び付きを記録していません');
    expect(collectText(rows.stored)).toContain('記録なし');
    expect(collectText(rows.shared)).toContain('読み込めません');
    expect(collectText(rows.shared)).toContain('共有先を読めませんでした');
    expect(collectText(rows.shared)).not.toContain('記録なし');
  });

  it('renders labels as text and links only safe http(s) URLs or same-site paths', async () => {
    const unsafe = '<img src=x onerror=alert(1)>';
    const { root, view } = mountWith(() => ({
      tasks: { status: 'recorded', items: [
        { label: unsafe, href: 'javascript:alert(1)' },
        { label: 'protocol-relative', href: '//evil.example/x' },
        { label: 'relative', href: 'tasks/1' },
      ] },
    }));
    await flush();
    await view.openMeeting('meeting-1');
    await flush();

    const rows = connectionRows(root);
    expect(links(rows.tasks)).toHaveLength(0);
    const label = findAll(rows.tasks, (node) => node.textContent === unsafe)[0];
    expect(label.children).toHaveLength(0);
  });

  it('shows 読み込めません on every row when the loader throws or rejects, without breaking the detail', async () => {
    for (const loader of [
      () => { throw new Error('boom'); },
      async () => { throw new Error('boom'); },
      () => null,
    ]) {
      const { root, view } = mountWith(loader);
      await flush();
      await view.openMeeting('meeting-1');
      await flush();
      const rows = connectionRows(root);
      expect(Object.values(rows).every((row) => collectText(row).includes('読み込めません'))).toBe(true);
      expect(collectText(root)).toContain('保存済み本文');
    }
  });

  it('shows a loading line until the host answers and ignores an answer for a meeting no longer open', async () => {
    const first = deferred();
    const second = deferred();
    const pending = [first, second];
    const meetings = meetingListFor(meetingRecord('meeting-a', 'A会議'), meetingRecord('meeting-b', 'B会議'));
    const { root, view } = mountWith(() => pending.shift().promise, {
      fetcher: async (path) => {
        if (path === '/api/meeting-minutes?limit=50') return jsonResponse(200, meetings);
        const id = decodeURIComponent(path.split('/').pop());
        const meeting = meetings.meetings.find((entry) => entry.meeting.meeting_id === id).meeting;
        return jsonResponse(200, meetingDetailFor(meeting, `${id}の本文`));
      },
    });
    await flush();
    await view.openMeeting('meeting-a');
    expect(collectText(connectionRows(root).tasks)).toContain('読み込んでいます');
    await view.openMeeting('meeting-b');
    second.resolve({ tasks: { status: 'recorded', items: [{ label: 'Bのタスク' }] } });
    await flush();
    first.resolve({ tasks: { status: 'recorded', items: [{ label: 'Aのタスク' }] } });
    await flush();

    const text = collectText(connectionRows(root).tasks);
    expect(text).toContain('Bのタスク');
    expect(text).not.toContain('Aのタスク');
  });

  it('reuses the loaded connections when switching versions instead of calling the host again', async () => {
    let calls = 0;
    const detail = meetingDetail();
    detail.versions.push({ version_id: 'version-0', minutes_id: 'minutes-1', body: '古い本文', created_at: '2026-10-05T00:00:00.000Z' });
    const { root, view } = mountWith(() => {
      calls += 1;
      return { tasks: { status: 'recorded', items: [{ label: '資料を直す' }] } };
    }, {
      fetcher: async (path) => path === '/api/meeting-minutes?limit=50'
        ? jsonResponse(200, meetingList())
        : jsonResponse(200, detail),
    });
    await flush();
    await view.openMeeting('meeting-1');
    await flush();
    const oldVersion = findAll(root, (node) => node.tagName === 'BUTTON' && node.className.startsWith('bb-minutes-version')
      && collectText(node).includes('第1版'))[0];
    oldVersion.listeners.get('click')();
    await flush();

    expect(calls).toBe(1);
    expect(collectText(connectionRows(root).tasks)).toContain('資料を直す');
  });

  it('omits the section and keeps the plain rail project when the host gives no loader', async () => {
    const { root, rail, view } = mountWith(undefined, { meetingLabel: () => 'Brainbase' });
    await flush();
    await view.openMeeting('meeting-1');
    await flush();

    expect(connectionRows(root)).toBeNull();
    expect(links(rail).filter((link) => link.textContent === 'Brainbase')).toHaveLength(0);
    expect(collectText(rail)).toContain('Brainbase');
  });
});

describe('explicit creation project', () => {
  it.each(['confirmed-off-page', 'rejected', 'detached', 'unknown', 'wrong-id', 'wrong-key', 'canceled', 'canceled-no-key', 'canceled-wrong-key'])(
    'keeps creation confirmed-only when the host reports %s', async outcome => {
      const root = new FakeElement('div');
      const write = deferred();
      const detail = meetingDetail();
      let key;
      const scope = {
        pending: () => key !== undefined,
        begin: operationKey => {
          if (key !== undefined) return false;
          key = operationKey;
          return true;
        },
        finish: operationKey => { if (key === operationKey) key = undefined; },
      };
      const attempts = [];
      const config = {
        createWriteScope: scope,
        document: new FakeDocument(),
        runMinutesWrite: (intent, context) => {
          attempts.push({ intent, context });
          return write.promise;
        },
        fetcher: async () => jsonResponse(200, { absence_confirmed: true, meetings: [], next_cursor: 'page-2' }),
      };
      const createButton = target => findAll(target, node => node.tagName === 'BUTTON' && node.textContent === '会議を作成')[0];
      const createForm = target => findAll(target, node => node.className === 'bb-minutes-create-form')[0];
      const view = createMeetingMinutesUI({ root, ...config });
      await flush();
      createButton(root).listeners.get('click')();
      const form = createForm(root);
      findAll(form, node => node.getAttribute?.('name') === 'title')[0].value = '入力した会議';
      findAll(form, node => node.getAttribute?.('name') === 'initial_body')[0].value = '入力した本文';
      const submit = () => form.listeners.get('submit')({ preventDefault() {} });
      const submitting = submit();
      const { intent, context } = attempts[0];
      expect(intent).toMatchObject({
        kind: 'createMeeting', operationKey: expect.any(String),
        body: { title: '入力した会議', initial_body: '入力した本文' },
      });
      expect(createForm(root)).toBe(form);
      expect(collectText(root)).toContain('保存しています。');
      expect(view.state.meetings).toHaveLength(0);
      if (outcome === 'detached') {
        view.destroy();
        expect(context.signal.aborted).toBe(true);
      }
      const created = { ...detail, meeting: { ...detail.meeting, title: '正本の会議名' } };
      write.resolve({
        outcome: ['rejected', 'unknown'].includes(outcome) ? outcome : outcome.startsWith('canceled') ? 'canceled' : 'confirmed',
        operationKey: ['wrong-key', 'canceled-wrong-key'].includes(outcome) ? 'some-other-operation'
          : outcome === 'canceled-no-key' ? undefined : intent.operationKey,
        meetingId: outcome === 'wrong-id' ? 'some-other-meeting' : created.meeting.meeting_id,
        detail: created,
        message: '会議を作成できませんでした。',
      });
      await submitting;
      if (outcome === 'confirmed-off-page') {
        expect(view.state.meetings).toHaveLength(0);
        expect(view.state.meetingId).toBe(created.meeting.meeting_id);
        expect(collectText(root)).toContain('正本の会議名');
      } else {
        expect(view.state.meetingId).toBeNull();
        expect(collectText(root)).not.toContain('正本の会議名');
        if (outcome === 'rejected') {
          expect(collectText(root)).toContain('会議を作成できませんでした。');
          expect(createForm(root)).toBe(form);
        }
      }
      view.destroy();

      const nextRoot = new FakeElement('div');
      const reopened = createMeetingMinutesUI({ root: nextRoot, ...config });
      await flush();
      createButton(nextRoot).listeners.get('click')();
      if (['unknown', 'wrong-id', 'wrong-key', 'canceled-wrong-key'].includes(outcome)) {
        expect(createForm(nextRoot)).toBeUndefined();
        expect(collectText(nextRoot)).toContain('前の作成結果を確認できるまで');
        await submit();
        expect(attempts).toHaveLength(1);
      } else {
        expect(createForm(nextRoot)).toBeTruthy();
      }
      reopened.destroy();
    },
  );

  it('validates the form scope and can keep an out-of-list creation from making a wrongly scoped detail request', async () => {
    const doc = new CompactDocument(); const root = doc.createElement('div');
    const requests = []; const creations = [];
    const scope = { id: 'project', label: 'プロジェクト', placement: 'scope', multiple: true, values: ['project-a'], options: [{ value: '', label: 'すべて' }, { value: 'project-a', label: 'A' }, { value: 'project-b', label: 'B' }] };
    const view = createMeetingMinutesUI({ root, document: doc, toolbarPresentation: 'search-band',
      hostFilters: () => [scope], canCreateMeeting: () => true,
      createProjectOptions: () => [{ value: 'project-a', label: 'A' }, { value: 'project-b', label: 'B' }], createProjectValue: () => '',
      createMeeting: async (payload, projectCode) => { creations.push({ payload, projectCode }); return { meeting: { meeting_id: 'created-b' } }; },
      shouldOpenCreatedMeeting: (_, projectCode) => scope.values.includes(projectCode),
      fetcher: async path => { requests.push(path); return jsonResponse(200, { absence_confirmed: true, meetings: [] }); },
    });
    await flush(); findAll(root, node => node.tagName === 'BUTTON' && node.textContent === '会議を作成')[0].click();
    const form = findAll(root, node => node.tagName === 'FORM')[0];
    await form.listeners.get('submit')({ preventDefault() {} });
    expect(creations).toHaveLength(0); expect(collectText(form)).toContain('プロジェクトを選択してください。');
    const projectBox = findAll(form, node => node.className.split(' ').includes('bb-ws-combobox'))[0];
    findAll(projectBox, node => node.className.includes('bb-ws-combobox-trigger'))[0].click();
    findAll(projectBox, node => node.getAttribute?.('data-value') === 'project-b')[0].click();
    findAll(form, node => node.getAttribute?.('name') === 'title')[0].value = '会議B';
    await form.listeners.get('submit')({ preventDefault() {} });
    expect(creations).toEqual([{ payload: expect.objectContaining({ title: '会議B' }), projectCode: 'project-b' }]);
    expect(requests).toEqual(['/api/meeting-minutes?limit=50', '/api/meeting-minutes?limit=50']);
    expect(scope.values).toEqual(['project-a']);
    expect(findAll(root, node => node.className.includes('bb-minutes-status'))[0].textContent).toBe('会議を保存しました。');
    view.destroy();
  });
});

describe('meeting minutes UI pagination', () => {
  const buttonNamed = (root, label) => findAll(root, node => node.tagName === 'BUTTON' && node.textContent === label);
  it('renders the first page immediately and reads each next page only on demand (UNS-333)', async () => {
    const pages = {
      '?limit=50': {
        absence_confirmed: true,
        next_cursor: 'meeting-2',
        meetings: [{ meeting: meetingRecord('meeting-1', '第1回'), minutes: [] }],
      },
      '?limit=50&cursor=meeting-2': {
        absence_confirmed: true,
        next_cursor: 'meeting-3',
        meetings: [{ meeting: meetingRecord('meeting-2', '第2回'), minutes: [] }],
      },
      '?limit=50&cursor=meeting-3': {
        absence_confirmed: true,
        meetings: [{ meeting: meetingRecord('meeting-3', '第3回'), minutes: [] }],
      },
    };
    const requests = [];
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => {
        const query = path.startsWith('/api/meeting-minutes') ? path.slice('/api/meeting-minutes'.length) : path;
        requests.push(query);
        const page = pages[query];
        if (!page) throw new Error(`unexpected list request: ${path}`);
        return jsonResponse(200, page);
      },
    });
    await flush();
    expect(requests).toEqual(['?limit=50']);
    expect(view.state.meetings).toHaveLength(1);
    expect(view.state.loading).toBe(false);
    expect(collectText(root)).toContain('続きあり');
    await buttonNamed(root, 'もっと見る')[0].listeners.get('click')();
    expect(requests).toEqual(['?limit=50', '?limit=50&cursor=meeting-2']);
    expect(view.state.meetings).toHaveLength(2);
    await buttonNamed(root, 'もっと見る')[0].listeners.get('click')();
    expect(requests).toEqual(['?limit=50', '?limit=50&cursor=meeting-2', '?limit=50&cursor=meeting-3']);
    expect(buttonNamed(root, 'もっと見る')).toHaveLength(0);
    expect(view.state.meetings.map((entry) => entry.meeting.meeting_id)).toEqual(['meeting-1', 'meeting-2', 'meeting-3']);
    expect(collectText(root)).toContain('3件の会議を読み込みました。');
    view.destroy();
  });

  it('keeps loaded rows and detail on a failed continuation and retries the same opaque cursor', async () => {
    const root = new FakeElement('div');
    const requests = [];
    let fail = true;
    const view = createMeetingMinutesUI({ root, document: new FakeDocument(), fetcher: async path => {
      requests.push(path);
      if (path === '/api/meeting-minutes/meeting-1') return jsonResponse(200, meetingDetail());
      if (path === '/api/meeting-minutes?limit=50') return jsonResponse(200, { ...meetingList(), next_cursor: 'opaque +/=' });
      if (fail) return jsonResponse(503, { error: { message: '続きが一時的に利用できません' } });
      return jsonResponse(200, { absence_confirmed: true, meetings: [meetingList().meetings[0], { meeting: meetingRecord('meeting-2', '古い会議'), minutes: [] }] });
    } });
    await flush();
    await view.openMeeting('meeting-1');
    await buttonNamed(root, 'もっと見る')[0].listeners.get('click')();
    expect(view.state.meetings).toHaveLength(1);
    expect(view.state.detail.meeting.meeting_id).toBe('meeting-1');
    expect(collectText(root)).toContain('続きが一時的に利用できません');
    fail = false;
    await buttonNamed(root, 'もっと見る')[0].listeners.get('click')();
    expect(requests.slice(-2)).toEqual(Array(2).fill('/api/meeting-minutes?limit=50&cursor=opaque%20%2B%2F%3D'));
    expect(view.state.meetings).toHaveLength(2);
    expect(view.state.moreError).toBeNull();
    expect(view.state.detail.meeting.meeting_id).toBe('meeting-1');
    view.destroy();
  });

  it('ignores duplicate continuation clicks and a stale response after refresh', async () => {
    const root = new FakeElement('div');
    const requests = [];
    let resolveMore;
    const view = createMeetingMinutesUI({ root, document: new FakeDocument(), fetcher: async path => {
      requests.push(path);
      if (path.includes('&cursor=')) return new Promise(resolve => { resolveMore = resolve; });
      return jsonResponse(200, { ...meetingList(), next_cursor: 'older' });
    } });
    await flush();
    const click = buttonNamed(root, 'もっと見る')[0].listeners.get('click');
    const pending = click();
    await click();
    expect(requests).toHaveLength(2);
    expect(buttonNamed(root, '読み込んでいます。')[0].disabled).toBe(true);
    await view.refresh();
    resolveMore(jsonResponse(200, { absence_confirmed: true, meetings: [{ meeting: meetingRecord('stale', '古い応答'), minutes: [] }] }));
    await pending;
    expect(view.state.meetings.map(entry => entry.meeting.meeting_id)).toEqual(['meeting-1']);
    expect(view.state.nextCursor).toBe('older');
    expect(view.state.loading).toBe(false);
    view.destroy();
  });

  it('retains continuation when the loaded page has no filter matches', async () => {
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({ root, document: new FakeDocument(), fetcher: async () => jsonResponse(200, { ...meetingList(), next_cursor: 'older' }) });
    await flush();
    const query = findAll(root, node => node.className.includes('bb-minutes-filter-keyword'))[0];
    query.value = 'まだ読み込んでいない会議'; query.listeners.get('input')();
    expect(collectText(root)).toContain('読み込んだ会議に条件に合うものはありません。');
    expect(buttonNamed(root, 'もっと見る')).toHaveLength(1);
    view.destroy();
  });

  it('rejects repeated cursors without treating the archive as complete', async () => {
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({ root, document: new FakeDocument(), fetcher: async () => jsonResponse(200, { ...meetingList(), next_cursor: 'same' }) });
    await flush();
    await buttonNamed(root, 'もっと見る')[0].listeners.get('click')();
    expect(view.state.meetings).toHaveLength(1);
    expect(view.state.nextCursor).toBe('same');
    expect(collectText(root)).toContain('会議一覧の続きが進みません。');
    expect(buttonNamed(root, '一覧を再読み込み')).toHaveLength(1);
    await buttonNamed(root, '一覧を再読み込み')[0].listeners.get('click')();
    expect(view.state.moreError).toBeNull();
    expect(view.state.meetings).toHaveLength(1);
    view.destroy();
  });

  it('rejects entries without IDs and can restart after an invalid continuation cursor', async () => {
    const root = new FakeElement('div');
    const requests = [];
    let invalid = false;
    const view = createMeetingMinutesUI({ root, document: new FakeDocument(), fetcher: async path => {
      requests.push(path);
      if (!path.includes('&cursor=')) return jsonResponse(200, { ...meetingList(), next_cursor: 'removed-boundary' });
      return invalid ? jsonResponse(422, { error: { code: 'invalid_input', message: 'cursor is invalid' } })
        : jsonResponse(200, { absence_confirmed: true, meetings: [{ meeting: { title: 'Missing ID' }, minutes: [] }] });
    } });
    await flush();
    await buttonNamed(root, 'もっと見る')[0].listeners.get('click')();
    expect(collectText(root)).toContain('会議一覧の形式を確認できません。');
    expect(view.state.meetings).toHaveLength(1);
    invalid = true;
    await buttonNamed(root, 'もっと見る')[0].listeners.get('click')();
    expect(collectText(root)).toContain('入力内容を確認してから、もう一度お試しください。');
    expect(collectText(root)).not.toContain('cursor is invalid');
    await buttonNamed(root, '一覧を再読み込み')[0].listeners.get('click')();
    expect(requests.at(-1)).toBe('/api/meeting-minutes?limit=50');
    expect(view.state.moreError).toBeNull();
    view.destroy();
  });

  it('clears loaded data when access is denied on continuation', async () => {
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({ root, document: new FakeDocument(), fetcher: async path => path.includes('&cursor=')
      ? jsonResponse(403, { error: { message: '権限がありません' } })
      : jsonResponse(200, { ...meetingList(), next_cursor: 'older' }) });
    await flush();
    await buttonNamed(root, 'もっと見る')[0].listeners.get('click')();
    expect(view.state.meetings).toHaveLength(0);
    expect(view.state.nextCursor).toBeNull();
    expect(collectText(root)).toContain('権限がありません');
    view.destroy();
  });

  it('stops after one page when the host returns no next_cursor', async () => {
    const requests = [];
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      fetcher: async (path) => {
        requests.push(path);
        return jsonResponse(200, meetingListFor(meetingRecord('meeting-1', '第1回')));
      },
    });
    await flush();
    expect(requests).toEqual(['/api/meeting-minutes?limit=50']);
    expect(view.state.meetings).toHaveLength(1);
    view.destroy();
  });
});

describe('meeting participant names', () => {
  it('hides the participant linking row when the host returns none for a meeting with recorded names', async () => {
    const doc = new CompactDocument();
    const root = doc.createElement('div');
    const detail = meetingDetail();
    detail.meeting.participant_ids = ['per_available', 'per_missing'];
    const view = createMeetingMinutesUI({
      root, document: doc,
      loadParticipantNames: async () => new Map([['per_available', '木村 はるか']]),
      meetingParticipants: { read: async () => ({ status: 'none' }) },
      fetcher: async path => jsonResponse(200, path.includes('?')
        ? { absence_confirmed: true, meetings: [detail] }
        : detail),
    });
    try {
      await flush();
      await view.openMeeting('meeting-1');
      await flush();
      const section = root.querySelector('.bb-minutes-participants');
      expect(section.hidden).toBe(true);
      expect(collectText(section)).toBe('');
      expect(collectText(root.querySelector('.bb-minutes-detail-head'))).toContain('木村 はるか、名前未確認（per_missing）');
    } finally {
      view.destroy();
    }
  });

  it('shows the participant read error alongside recorded names when links are unavailable', async () => {
    const doc = new CompactDocument();
    const root = doc.createElement('div');
    const detail = meetingDetail();
    detail.meeting.participant_ids = ['per_available', 'per_missing'];
    const view = createMeetingMinutesUI({
      root, document: doc,
      loadParticipantNames: async () => new Map([['per_available', '木村 はるか']]),
      meetingParticipants: { read: async () => ({ status: 'unavailable' }) },
      fetcher: async path => jsonResponse(200, path.includes('?')
        ? { absence_confirmed: true, meetings: [detail] }
        : detail),
    });
    try {
      await flush();
      await view.openMeeting('meeting-1');
      await flush();
      const row = root.querySelector('.bb-minutes-participants-row');
      expect(collectText(row)).toContain('木村 はるか、名前未確認（per_missing）');
      expect(collectText(row)).toContain('参加者を読み込めませんでした');
    } finally {
      view.destroy();
    }
  });

  it('updates the list and open detail from one directory read', async () => {
    const doc = new FakeDocument();
    const root = doc.createElement('div');
    const directory = deferred();
    const detail = meetingDetail();
    detail.meeting.participant_ids = ['per_available', 'per_missing', '入力した名前'];
    let reads = 0;
    const view = createMeetingMinutesUI({
      root, document: doc,
      loadParticipantNames: () => { reads += 1; return directory.promise; },
      fetcher: async path => jsonResponse(200, path.includes('?')
        ? { absence_confirmed: true, meetings: [detail] }
        : detail),
    });
    try {
      await flush();
      await view.openMeeting('meeting-1');
      expect(collectText(root)).toContain('名前未確認（per_available）');
      directory.resolve(new Map([['per_available', '木村 はるか']]));
      await flush();
      const list = findAll(root, node => node.className === 'bb-minutes-list-pane')[0];
      const panel = findAll(root, node => node.className === 'bb-minutes-detail-pane')[0];
      for (const section of [list, panel]) {
        expect(collectText(section)).toContain('木村 はるか、名前未確認（per_missing）、入力した名前');
        expect(collectText(section)).not.toContain('per_available');
      }
      expect(reads).toBe(1);
    } finally {
      view.destroy();
    }
  });
});

describe('meeting minutes UI opt-in server search (UNS-23980)', () => {
  const LIST = '/api/meeting-minutes';
  const buttonNamed = (root, label) => findAll(root, node => node.tagName === 'BUTTON' && node.textContent === label);
  const keywordOf = root => findAll(root, node => node.className.includes('bb-minutes-filter-keyword'))[0];
  const titlesOf = root => findAll(root, node => node.className.includes('bb-minutes-meeting-item'))
    .map(item => findAll(item, node => node.tagName === 'STRONG' || node.className.includes('title'))[0]?.textContent ?? collectText(item));
  const type = (input, value, event = {}) => { input.value = value; input.listeners.get('input')(event); };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  afterEach(() => { vi.useRealTimers(); });

  function mountSearch(respond, options = {}) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const requests = [];
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({
      root,
      document: new FakeDocument(),
      serverSearch: true,
      fetcher: async (path) => {
        const query = path.slice(LIST.length);
        requests.push(query);
        return respond(query);
      },
      ...options,
    });
    return { root, view, requests };
  }

  it('sends the keyword as query after a 300ms debounce and only once an IME composition ends', async () => {
    const { root, view, requests } = mountSearch(query => jsonResponse(200, query === '?limit=50'
      ? meetingList()
      : { absence_confirmed: false, meetings: [{ meeting: meetingRecord('meeting-9', '古い会議'), minutes: [] }] }));
    await settle();
    expect(requests).toEqual(['?limit=50']);
    const keyword = keywordOf(root);
    expect(keyword.getAttribute('placeholder')).toBe('会議名・参加者・本文');

    type(keyword, '予');
    type(keyword, '予算');
    await vi.advanceTimersByTimeAsync(299);
    expect(requests).toEqual(['?limit=50']);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toEqual(['?limit=50', `?limit=50&query=${encodeURIComponent('予算')}`]);

    keyword.listeners.get('compositionstart')();
    type(keyword, '予算 か', { isComposing: true });
    type(keyword, '予算 会議', { isComposing: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(requests).toHaveLength(2);
    keyword.value = '予算 会議';
    keyword.listeners.get('compositionend')();
    await vi.advanceTimersByTimeAsync(300);
    expect(requests.at(-1)).toBe(`?limit=50&query=${encodeURIComponent('予算 会議')}`);
    expect(view.state.searchQuery).toBe('予算 会議');

    // Clearing the keyword reloads the plain list without query.
    type(keyword, '');
    await vi.advanceTimersByTimeAsync(300);
    expect(requests.at(-1)).toBe('?limit=50');
    expect(view.state.searchQuery).toBe('');
    view.destroy();
  });

  it('accepts absence_confirmed: false with next_cursor and keeps query on もっと見る', async () => {
    const { root, view, requests } = mountSearch((query) => {
      if (query === '?limit=50') return jsonResponse(200, meetingList());
      if (query === '?limit=50&query=%E5%AE%9A%E4%BE%8B') {
        return jsonResponse(200, { absence_confirmed: false, next_cursor: 'hit 2', meetings: [{ meeting: meetingRecord('hit-1', '定例A'), minutes: [] }] });
      }
      if (query === '?limit=50&query=%E5%AE%9A%E4%BE%8B&cursor=hit%202') {
        return jsonResponse(200, { absence_confirmed: false, meetings: [{ meeting: meetingRecord('hit-2', '定例B'), minutes: [] }] });
      }
      throw new Error(`unexpected list request: ${query}`);
    });
    await settle();
    type(keywordOf(root), '定例');
    await vi.advanceTimersByTimeAsync(300);
    expect(view.state.listError).toBeNull();
    expect(view.state.meetings.map(entry => entry.meeting.meeting_id)).toEqual(['hit-1']);
    expect(view.state.nextCursor).toBe('hit 2');
    expect(findAll(root, node => node.className === 'bb-minutes-sort-note')[0].textContent)
      .toBe('1件（一致した会議の続きあり・タブや期間などの絞り込みは読込済みの会議が対象）');
    await buttonNamed(root, 'もっと見る')[0].listeners.get('click')();
    expect(requests.at(-1)).toBe('?limit=50&query=%E5%AE%9A%E4%BE%8B&cursor=hit%202');
    expect(view.state.meetings.map(entry => entry.meeting.meeting_id).sort()).toEqual(['hit-1', 'hit-2']);
    expect(view.state.nextCursor).toBeNull();
    expect(findAll(root, node => node.className === 'bb-minutes-sort-note')[0].textContent).toBe('2件');
    view.destroy();
  });

  it('still rejects a search answer whose absence_confirmed is not a boolean', async () => {
    const { root, view } = mountSearch(query => jsonResponse(200, query === '?limit=50'
      ? meetingList()
      : { absence_confirmed: 'no', meetings: [] }));
    await settle();
    type(keywordOf(root), '定例');
    await vi.advanceTimersByTimeAsync(300);
    expect(view.state.listError).toContain('会議一覧の形式を確認できません。');
    view.destroy();
  });

  it('shows server hits whose title does not contain the keyword and still applies the other filters', async () => {
    const bodyHit = { meeting: { ...meetingRecord('body-hit', '週次の打ち合わせ'), participant_ids: ['per_a'] }, minutes: [] };
    const participantHit = { meeting: { ...meetingRecord('participant-hit', '月次の振り返り'), participant_ids: ['per_b'] }, minutes: [] };
    const { root, view } = mountSearch(query => jsonResponse(200, query === '?limit=50'
      ? meetingList()
      : { absence_confirmed: false, meetings: [bodyHit, participantHit] }));
    await settle();
    type(keywordOf(root), '予算');
    await vi.advanceTimersByTimeAsync(300);
    expect(view.state.meetings).toHaveLength(2);
    const text = collectText(root);
    expect(text).toContain('週次の打ち合わせ');
    expect(text).toContain('月次の振り返り');
    expect(text).not.toContain('条件に合う会議はありません。');
    expect(findAll(root, node => node.className === 'bb-minutes-sort-note')[0].textContent).toBe('2件');

    // A host filter (e.g. a tab) is still applied on the matched page.
    view.destroy();
    const filtered = mountSearch(query => jsonResponse(200, query === '?limit=50'
      ? meetingList()
      : { absence_confirmed: false, meetings: [bodyHit, participantHit] }), {
      hostFilters: [{ id: 'mine', label: '自分が出た会議', options: [{ value: '', label: 'すべて' }], value: 'on', matches: entry => entry.meeting.participant_ids.includes('per_a') }],
    });
    await settle();
    type(keywordOf(filtered.root), '予算');
    await vi.advanceTimersByTimeAsync(300);
    const narrowed = collectText(filtered.root);
    expect(narrowed).toContain('週次の打ち合わせ');
    expect(narrowed).not.toContain('月次の振り返り');
    filtered.view.destroy();
  });

  it('keeps the newest search result when an older answer arrives later', async () => {
    const pending = new Map();
    const { root, view, requests } = mountSearch((query) => {
      if (query === '?limit=50') return jsonResponse(200, meetingList());
      return new Promise(resolve => pending.set(query, resolve));
    });
    await settle();
    const keyword = keywordOf(root);
    type(keyword, '古い');
    await vi.advanceTimersByTimeAsync(300);
    type(keyword, '新しい');
    await vi.advanceTimersByTimeAsync(300);
    const olderQuery = `?limit=50&query=${encodeURIComponent('古い')}`;
    const newerQuery = `?limit=50&query=${encodeURIComponent('新しい')}`;
    expect(requests).toEqual(['?limit=50', olderQuery, newerQuery]);
    pending.get(newerQuery)(jsonResponse(200, { absence_confirmed: false, meetings: [{ meeting: meetingRecord('newer', '新しい結果'), minutes: [] }] }));
    await settle();
    pending.get(olderQuery)(jsonResponse(200, { absence_confirmed: false, meetings: [{ meeting: meetingRecord('older', '古い結果'), minutes: [] }] }));
    await settle();
    expect(view.state.meetings.map(entry => entry.meeting.meeting_id)).toEqual(['newer']);
    expect(view.state.searchQuery).toBe('新しい');
    expect(view.state.loading).toBe(false);
    view.destroy();
  });

  it('keeps the client-only keyword filter and absence_confirmed: true by default', async () => {
    const requests = [];
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({ root, document: new FakeDocument(), fetcher: async (path) => {
      requests.push(path);
      return jsonResponse(200, { ...meetingList(), next_cursor: 'older' });
    } });
    await flush();
    const keyword = keywordOf(root);
    expect(keyword.getAttribute('placeholder')).toBe('会議名・議事録名');
    expect(keyword.listeners.has('compositionstart')).toBe(false);
    type(keyword, '本文にだけある語');
    await new Promise(resolve => setTimeout(resolve, 350));
    expect(requests).toEqual(['/api/meeting-minutes?limit=50']);
    expect(collectText(root)).toContain('読み込んだ会議に条件に合うものはありません。');
    expect(findAll(root, node => node.className === 'bb-minutes-sort-note')[0].textContent).toBe('1件中0件（続きあり・絞り込みは読込済みの会議が対象）');
    view.destroy();

    const strictRoot = new FakeElement('div');
    const strict = createMeetingMinutesUI({ root: strictRoot, document: new FakeDocument(), fetcher: async () => jsonResponse(200, { absence_confirmed: false, meetings: [] }) });
    await flush();
    expect(strict.state.listError).toContain('会議一覧の形式を確認できません。');
    strict.destroy();
  });

  it('keeps body hits and the search count note on the table page', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const requests = [];
    const doc = createTableDocument();
    const root = doc.createElement('div');
    doc.body.append(root);
    const view = createMeetingMinutesUI({
      root, document: doc, pagePresentation: 'table', serverSearch: true, initialView: 'all',
      fetcher: async (path) => {
        const query = path.slice(LIST.length);
        requests.push(query);
        if (query === '?limit=50') return jsonResponse(200, meetingList());
        return jsonResponse(200, { absence_confirmed: false, next_cursor: 'more hits', meetings: [{ meeting: meetingRecord('body-hit', '週次の打ち合わせ'), minutes: [] }] });
      },
    });
    await settle();
    const keyword = doc.querySelector('.bb-minutes-filter-keyword');
    keyword.value = '予算';
    keyword.dispatchEvent({ type: 'input', bubbles: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(requests.at(-1)).toBe(`?limit=50&query=${encodeURIComponent('予算')}`);
    expect(doc.querySelector('.mp-count').textContent).toBe('1件（一致した会議の続きあり・タブや期間などの絞り込みは読込済みの会議が対象）');
    expect(root.textContent).toContain('週次の打ち合わせ');
    view.destroy();
  });

  it('cancels a pending search when the view is destroyed', async () => {
    const { root, view, requests } = mountSearch(() => jsonResponse(200, meetingList()));
    await settle();
    type(keywordOf(root), '定例');
    view.destroy();
    await vi.advanceTimersByTimeAsync(1000);
    expect(requests).toEqual(['?limit=50']);
  });
});

describe('meeting minutes list total_count (BB-260)', () => {
  const LIST_PATH = '/api/meeting-minutes';
  const page = (prefix, count, extra = {}) => ({
    absence_confirmed: true,
    meetings: Array.from({ length: count }, (_, i) => ({ meeting: meetingRecord(`${prefix}-${i}`, `${prefix} ${i}`), minutes: [] })),
    ...extra,
  });
  const mountTable = (respond, options = {}) => {
    const requests = [];
    const doc = createTableDocument();
    const root = doc.createElement('div');
    doc.body.append(root);
    const view = createMeetingMinutesUI({
      root, document: doc, pagePresentation: 'table', initialView: 'all', ...options,
      fetcher: async (path) => { const query = path.slice(LIST_PATH.length); requests.push(query); return respond(query, requests.length); },
    });
    const badges = () => doc.querySelectorAll('.bb-ws-tab-count').map(badge => [badge.textContent, badge.getAttribute('aria-label')]);
    const count = () => doc.querySelector('.mp-count').textContent;
    const more = () => doc.querySelectorAll('button').find(button => button.textContent === 'もっと見る');
    return { doc, root, view, requests, badges, count, more };
  };

  it('shows the total on the すべて tab and the count line from the first page', async () => {
    const t = mountTable(() => jsonResponse(200, page('m', 50, { next_cursor: 'older', total_count: 141 })));
    await flush();
    expect(t.view.state.totalCount).toBe(141);
    const badges = t.badges();
    expect(badges.at(-1)).toEqual(['141', '141件']);
    // The other tabs stay lower bounds: N+ for a positive count, an empty place for a partial 0.
    // The badge text of a partial 0 is only its visually hidden reading; no number is drawn.
    for (const badge of badges.slice(0, 3)) expect(badge[0]).toMatch(/^(\d+\+|読み込んだ分には 0 件、続きあり)$/u);
    expect(badges[1]).toEqual(['読み込んだ分には 0 件、続きあり', '読み込んだ分には 0 件、続きあり']);
    expect(t.doc.querySelectorAll('.bb-ws-tab-count.is-partial-zero .bb-ws-visually-hidden').length).toBeGreaterThan(0);
    expect(t.count()).toBe('全141件（50件を表示中）');
    expect(t.count()).not.toContain('141件中');
    t.view.destroy();
  });

  it('keeps 50+ and the continuation note for an old server or an untrusted total', async () => {
    for (const total_count of [undefined, null, -1, 1.5, '141', Number.NaN, 10]) {
      const t = mountTable(() => jsonResponse(200, page('m', 50, { next_cursor: 'older', total_count })));
      await flush();
      expect(t.badges().at(-1)).toEqual(['50+', '50件以上']);
      expect(t.count()).toBe('50件（続きあり・絞り込みは読込済みの会議が対象）');
      t.view.destroy();
    }
  });

  it('updates, keeps, or drops the total on もっと見る and settles on the last page', async () => {
    const pages = {
      '?limit=50': page('p1', 50, { next_cursor: 'c2', total_count: 141 }),
      '?limit=50&cursor=c2': page('p2', 50, { next_cursor: 'c3' }),
      '?limit=50&cursor=c3': page('p3', 30, { next_cursor: 'c4', total_count: 135 }),
      '?limit=50&cursor=c4': page('p4', 2, { next_cursor: 'c5', total_count: null }),
      '?limit=50&cursor=c5': page('p5', 3, { total_count: 135 }),
    };
    const t = mountTable(query => jsonResponse(200, pages[query]));
    await flush();
    await t.more().click(); await flush();
    expect(t.view.state.totalCount).toBe(141);
    expect(t.badges().at(-1)).toEqual(['141', '141件']);
    expect(t.count()).toBe('全141件（100件を表示中）');
    await t.more().click(); await flush();
    expect(t.view.state.totalCount).toBe(135);
    expect(t.count()).toBe('全135件（130件を表示中）');
    await t.more().click(); await flush();
    expect(t.view.state.totalCount).toBeNull();
    expect(t.badges().at(-1)).toEqual(['132+', '132件以上']);
    await t.more().click(); await flush();
    expect(t.more()).toBeUndefined();
    expect(t.badges().at(-1)).toEqual(['135', '135件']);
    for (const [text] of t.badges()) expect(text).not.toContain('+');
    expect(t.count()).toBe('135件');
    t.view.destroy();
  });

  it('shows the matching total for a server search and drops it when the search is cleared', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const t = mountTable(query => jsonResponse(200, query === '?limit=50'
        ? page('m', 50, { next_cursor: 'older' })
        : { ...page('hit', 50, { next_cursor: 'more hits', total_count: 77 }), absence_confirmed: false }), { serverSearch: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(t.view.state.totalCount).toBeNull();
      const keyword = t.doc.querySelector('.bb-minutes-filter-keyword');
      keyword.value = '予算';
      keyword.dispatchEvent({ type: 'input', bubbles: true });
      await vi.advanceTimersByTimeAsync(300);
      expect(t.view.state.totalCount).toBe(77);
      expect(t.count()).toBe('一致した全77件（50件を表示中）');
      keyword.value = '';
      keyword.dispatchEvent({ type: 'input', bubbles: true });
      await vi.advanceTimersByTimeAsync(300);
      expect(t.requests.at(-1)).toBe('?limit=50');
      expect(t.view.state.totalCount).toBeNull();
      expect(t.badges().at(-1)).toEqual(['50+', '50件以上']);
      t.view.destroy();
    } finally { vi.useRealTimers(); }
  });

  it('forgets the total after an access error and keeps it after a retryable failure', async () => {
    for (const [status, kept] of [[401, null], [403, null], [404, null], [503, 141]]) {
      let failing = false;
      const t = mountTable(() => failing
        ? jsonResponse(status, { error: { code: status === 503 ? 'unavailable' : 'not_found', message: 'x' } })
        : jsonResponse(200, page('m', 50, { next_cursor: 'older', total_count: 141 })));
      await flush();
      failing = true;
      await t.view.refresh();
      expect(t.view.state.totalCount).toBe(kept);
      t.view.destroy();
    }
  });

  it('writes the total into the list sort note in all four patterns', async () => {
    const note = root => findAll(root, node => node.className === 'bb-minutes-sort-note')[0].textContent;
    const root = new FakeElement('div');
    const view = createMeetingMinutesUI({ root, document: new FakeDocument(),
      fetcher: async () => jsonResponse(200, { ...meetingListFor(meetingRecord('a', '週次定例'), meetingRecord('b', '月次')), next_cursor: 'older', total_count: 141 }) });
    await flush();
    expect(note(root)).toBe('全141件（2件を表示中・絞り込みは読込済みの会議が対象）');
    const keyword = findAll(root, node => node.className.includes('bb-minutes-filter-keyword'))[0];
    keyword.value = '週次';
    keyword.listeners.get('input')();
    expect(note(root)).toBe('2件中1件（全141件のうち2件を読込済み・絞り込みは読込済みの会議が対象）');
    view.destroy();
  });

  it('treats hostFilters narrowing as narrowed in the list sort note', async () => {
    const note = root => findAll(root, node => node.className === 'bb-minutes-sort-note')[0].textContent;
    const twoMeetings = () => ({
      ...meetingListFor(meetingRecord('a', '週次定例'), meetingRecord('b', '月次')),
      next_cursor: 'older',
      total_count: 141,
    });

    // Non-scope hostFilter narrowing 2 loaded rows down to 1 must show 2件中1件, never 2件を表示中.
    const root1 = new FakeElement('div');
    const view1 = createMeetingMinutesUI({
      root: root1,
      document: new FakeDocument(),
      hostFilters: [{ id: 'tag', label: '区分', value: 'weekly', options: [{ value: '', label: 'すべて' }, { value: 'weekly', label: '週次' }], matches: entry => entry.meeting.meeting_id === 'a' }],
      fetcher: async () => jsonResponse(200, twoMeetings()),
    });
    await flush();
    expect(note(root1)).toBe('2件中1件（全141件のうち2件を読込済み・絞り込みは読込済みの会議が対象）');
    expect(note(root1)).not.toContain('2件を表示中');
    view1.destroy();

    // Non-scope hostFilter with an active value is treated as narrowed even when all loaded rows match.
    const root2 = new FakeElement('div');
    const view2 = createMeetingMinutesUI({
      root: root2,
      document: new FakeDocument(),
      hostFilters: [{ id: 'tag', label: '区分', value: 'all-hit', options: [{ value: '', label: 'すべて' }, { value: 'all-hit', label: '一致' }], matches: () => true }],
      fetcher: async () => jsonResponse(200, twoMeetings()),
    });
    await flush();
    expect(note(root2)).toBe('2件中2件（全141件のうち2件を読込済み・絞り込みは読込済みの会議が対象）');
    view2.destroy();

    // Scope hostFilter keeps un-narrowed wording when all loaded rows remain visible,
    // but switches to narrowed wording when its matches predicate excludes rows.
    const root3 = new FakeElement('div');
    let scopeFilterOnlyA = false;
    const view3 = createMeetingMinutesUI({
      root: root3,
      document: new FakeDocument(),
      hostFilters: () => [{ id: 'project', label: 'プロジェクト', placement: 'scope', multiple: true, values: ['alpha'], options: [{ value: '', label: 'すべて' }, { value: 'alpha', label: 'A' }], matches: entry => !scopeFilterOnlyA || entry.meeting.meeting_id === 'a' }],
      fetcher: async () => jsonResponse(200, twoMeetings()),
    });
    await flush();
    expect(note(root3)).toBe('全141件（2件を表示中・絞り込みは読込済みの会議が対象）');
    scopeFilterOnlyA = true;
    await view3.refresh();
    expect(note(root3)).toBe('2件中1件（全141件のうち2件を読込済み・絞り込みは読込済みの会議が対象）');
    view3.destroy();

    // With serverSearch active, hostFilter narrowing uses the search-scoped narrowed wording.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const root4 = new FakeElement('div');
      const view4 = createMeetingMinutesUI({
        root: root4,
        document: new FakeDocument(),
        serverSearch: true,
        hostFilters: [{ id: 'tag', label: '区分', value: 'weekly', options: [{ value: '', label: 'すべて' }, { value: 'weekly', label: '週次' }], matches: entry => entry.meeting.meeting_id === 'a' }],
        fetcher: async path => jsonResponse(200, path.includes('query=')
          ? { ...twoMeetings(), absence_confirmed: false }
          : twoMeetings()),
      });
      await vi.advanceTimersByTimeAsync(0);
      const keyword = findAll(root4, node => node.className.includes('bb-minutes-filter-keyword'))[0];
      keyword.value = '定例';
      keyword.listeners.get('input')();
      await vi.advanceTimersByTimeAsync(300);
      expect(note(root4)).toBe('2件中1件（一致した全141件のうち2件を読込済み・タブや期間などの絞り込みは読込済みの会議が対象）');
      view4.destroy();
    } finally { vi.useRealTimers(); }
  });

  it('subtracts a meeting whose minutes were all withdrawn from the total', async () => {
    const withdrawn = { ...meetingDetail(), minutes: [{ ...meetingDetail().minutes[0], withdrawal: { actor_id: 'owner', withdrawn_at: '2026-10-16T01:00:00.000Z' } }] };
    const t = mountTable(query => query === '/meeting-1' ? jsonResponse(200, withdrawn)
      : jsonResponse(200, { ...meetingList(), meetings: [...meetingList().meetings, ...page('m', 49).meetings], next_cursor: 'older', total_count: 141 }));
    await flush();
    await t.view.openMeeting('meeting-1');
    expect(t.view.state.meetings).toHaveLength(49);
    expect(t.view.state.totalCount).toBe(140);
    expect(t.badges().at(-1)).toEqual(['140', '140件']);
    t.view.destroy();
  });

  it('subtracts from total_count when withdrawing via the button in table view even if list reload returns 503', async () => {
    const owner = 'per_owner';
    const baseDetail = {
      ...meetingDetail(),
      minutes: [{ ...meetingDetail().minutes[0], created_actor_id: owner }],
      versions: [{ ...meetingDetail().versions[0], created_actor_id: owner }],
    };
    const withdrawnDetail = {
      ...baseDetail,
      minutes: [{ ...baseDetail.minutes[0], revision: 2, withdrawal: { actor_id: owner, withdrawn_at: '2026-10-16T01:00:00.000Z' } }],
    };
    for (const [initialTotal, expectedTotal, expectedBadge, expectedCount] of [
      [141, 140, ['140', '140件'], '全140件（49件を表示中）'],
      [null, null, ['49+', '49件以上'], '49件（続きあり・絞り込みは読込済みの会議が対象）'],
    ]) {
      let withdrawn = false;
      const t = mountTable(query => {
        if (query === '/meeting-1') return jsonResponse(200, withdrawn ? withdrawnDetail : baseDetail);
        if (query === '/meeting-1/minutes/minutes-1/withdraw') {
          withdrawn = true;
          return jsonResponse(200, withdrawnDetail);
        }
        if (withdrawn) return jsonResponse(503, { error: { code: 'unavailable', message: 'reload failed' } });
        return jsonResponse(200, {
          ...meetingList(),
          meetings: [...meetingList().meetings, ...page('m', 49).meetings],
          next_cursor: 'older',
          ...(initialTotal !== null ? { total_count: initialTotal } : {}),
        });
      }, { canEditMinutes: true, currentPrincipalId: owner });
      await flush();
      await t.view.openMeeting('meeting-1');
      await flush();
      t.doc.querySelectorAll('dialog button').find(b => b.textContent === '取り下げる').click();
      t.doc.querySelector('.bb-minutes-withdraw-confirm').querySelectorAll('button').find(b => b.textContent === '取り下げる').click();
      await flush();
      expect(t.view.state.meetings).toHaveLength(49);
      expect(t.view.state.totalCount).toBe(expectedTotal);
      expect(t.badges().at(-1)).toEqual(expectedBadge);
      expect(t.count()).toBe(expectedCount);
      t.view.destroy();
    }
  });

  it('subtracts from total_count once when withdrawing via the button in list view even if list reload returns 503', async () => {
    const owner = 'per_owner';
    const baseDetail = {
      ...meetingDetail(),
      minutes: [{ ...meetingDetail().minutes[0], created_actor_id: owner }],
      versions: [{ ...meetingDetail().versions[0], created_actor_id: owner }],
    };
    const withdrawnDetail = {
      ...baseDetail,
      minutes: [{ ...baseDetail.minutes[0], revision: 2, withdrawal: { actor_id: owner, withdrawn_at: '2026-10-16T01:00:00.000Z' } }],
    };
    const note = root => findAll(root, node => node.className === 'bb-minutes-sort-note')[0].textContent;
    for (const [initialTotal, extraCount, expectedTotal, expectedNote] of [
      [141, 1, 140, '全140件（1件を表示中・絞り込みは読込済みの会議が対象）'],
      [0, 0, 0, '全0件（0件を表示中・絞り込みは読込済みの会議が対象）'],
      [null, 1, null, '1件（続きあり・絞り込みは読込済みの会議が対象）'],
    ]) {
      let withdrawn = false;
      const root = new FakeElement('div');
      const view = createMeetingMinutesUI({
        root,
        document: new FakeDocument(),
        canEditMinutes: true,
        currentPrincipalId: owner,
        fetcher: async (path, init = {}) => {
          if (path === '/api/meeting-minutes/meeting-1') return jsonResponse(200, withdrawn ? withdrawnDetail : baseDetail);
          if (init.method === 'POST' && path === '/api/meeting-minutes/meeting-1/minutes/minutes-1/withdraw') {
            withdrawn = true;
            return jsonResponse(200, withdrawnDetail);
          }
          if (withdrawn) return jsonResponse(503, { error: { code: 'unavailable', message: 'reload failed' } });
          return jsonResponse(200, {
            ...meetingList(),
            meetings: [...meetingList().meetings, ...page('m', extraCount).meetings],
            next_cursor: 'older',
            ...(initialTotal !== null ? { total_count: initialTotal } : {}),
          });
        },
      });
      await flush();
      await view.openMeeting('meeting-1');
      await flush();
      const openWithdraw = findAll(root, node => node.tagName === 'BUTTON' && node.textContent === '取り下げる')[0];
      openWithdraw.listeners.get('click')();
      const panel = findAll(root, node => node.className === 'bb-minutes-withdraw-confirm')[0];
      const confirm = findAll(panel, node => node.tagName === 'BUTTON' && node.textContent === '取り下げる')[0];
      await confirm.listeners.get('click')();
      await flush();
      expect(view.state.meetings).toHaveLength(extraCount);
      expect(view.state.totalCount).toBe(expectedTotal);
      expect(note(root)).toBe(expectedNote);
      view.destroy();
    }
  });
});
