/*
 * Create-meeting form of the shared meeting-minutes screen.
 *
 * Moved out of meeting-minutes.js without changing behaviour. The screen still owns
 * its state, list, drawer and write path; it hands them in through `ctx`. Values the
 * screen reassigns (the page, generations, the create comboboxes) are read and
 * written through `ctx` at the moment they are used, exactly as the closure did.
 */

import { text, participantsOf, formatActionError } from './normalize.js';
// Same capability query as meeting-minutes.js, so both share one kit module.
import * as workspaceKit from '../workspace-kit.js?capability=search-band-v1';
const { workspaceCombobox } = workspaceKit;

function transcriptControls(doc, body, summarizeTranscript, syncSave, labelInput) {
  const label = '文字起こしを貼る';
  const { input, wrapper } = labelInput(doc, label, { type: 'textarea', name: 'transcript' });
  input.rows = 5;
  const generate = workspaceKit.workspaceButton(doc, { text: '要約を生成', onClick: generateSummary });
  const actions = workspaceKit.workspaceActions(doc, [generate]);
  const feedback = workspaceKit.makeWorkspaceElement(doc, 'div', { attrs: { 'aria-live': 'polite' } });

  function show(message, tone = 'info') {
    feedback.replaceChildren(workspaceKit.workspaceNotice(doc, { text: message, tone }));
  }

  function finish(message, tone) {
    generate.disabled = false;
    show(message, tone);
    syncSave();
  }

  async function generateSummary() {
    if (generate.disabled) return;
    const transcript = input.value;
    if (!transcript.trim()) return show('文字起こしを貼ってください。');
    generate.disabled = true;
    syncSave();
    show('要約を生成しています…');
    let summary;
    try {
      summary = await summarizeTranscript(transcript);
    } catch {
      return finish('要約を生成できませんでした。もう一度お試しください。', 'danger');
    }
    if (typeof summary !== 'string' || !summary.trim()) {
      return finish('要約が空でした。もう一度お試しください。', 'danger');
    }
    const changed = () => finish('文字起こしが変わったため、要約を反映しませんでした。もう一度生成してください。');
    function apply() {
      if (input.value !== transcript) return changed();
      body.value = summary;
      finish('要約を反映しました。保存前に編集できます。');
      body.focus();
    }
    if (input.value !== transcript) return changed();
    if (!body.value) return apply();
    show('入力済みの本文を生成した要約で上書きしますか？');
    feedback.append(workspaceKit.workspaceActions(doc, [
      { text: '上書きする', onClick: apply },
      { text: 'キャンセル', onClick: () => finish('上書きを取り消しました。入力内容はそのままです。') },
    ]));
  }

  return {
    input,
    generate,
    rows: field => [field ? field(label, input, false, true) : wrapper, actions, feedback],
  };
}

/** Builds the create form renderers over the screen context `ctx`. */
export function createMeetingCreateForm(ctx) {
  const {
    doc,
    state,
    tablePage,
    detailDrawer,
    detailPane,
    makeElement,
    labelInput,
    filterField,
    participantOption,
    participantText,
    createProjectOptions,
    createProjectValue,
    createBodyLabel,
    createBodyPlaceholder,
    participantIdentities,
    currentPrincipalId,
    summarizeTranscript,
    createMeeting,
    runMinutesWrite,
    createWriteScope,
    shouldOpenCreatedMeeting,
    idempotencyKey,
    canCreate,
    createReason,
    clear,
    setDrawerView,
    setDetailTools,
    advanceDetailGeneration,
    renderList,
    renderDetail,
    loadDetail,
    loadMeetings,
    reloadAfterCreate,
    showMinutesWrite,
    mutate,
    setStatus,
  } = ctx;

  function renderCreateUnavailable() {
    clear(detailPane);
    detailPane.append(makeElement(doc, 'p', { className: 'bb-minutes-empty', textContent: '議事録を選ぶと、ここに本文が出ます。' }));
    const reason = createReason();
    if (reason) detailPane.append(makeElement(doc, 'p', { className: 'bb-minutes-create-reason', textContent: reason }));
  }

  function renderCreateForm() {
    detailDrawer?.setTitle?.('会議を作成');
    if (tablePage) { detailDrawer.dialog.classList.remove('has-tools'); setDrawerView('create'); setDetailTools(); detailDrawer.top.replaceChildren(makeElement(doc, 'h2', { textContent: '会議を作成' })); detailDrawer.footer.replaceChildren(); }
    advanceDetailGeneration();
    detailDrawer?.open();
    clear(detailPane);
    if (createWriteScope?.pending()) {
      detailPane.append(makeElement(doc, 'p', {
        textContent: '前の作成結果を確認できるまで、新しい会議は作成できません。',
        attrs: { role: 'status' },
      }));
      return;
    }
    if (!canCreate()) {
      renderCreateUnavailable();
      return;
    }
    const form = makeElement(doc, 'form', { className: 'bb-minutes-create-form' });
    // The drawer already has the title at its top.
    if (!tablePage) form.append(makeElement(doc, 'h2', { textContent: '会議を作成' }));
    const projectOptions = typeof createProjectOptions === 'function' ? createProjectOptions() : null;
    const ownIds = typeof participantIdentities === 'function' ? participantIdentities() : [typeof currentPrincipalId === 'function' ? currentPrincipalId() : currentPrincipalId];
    const myProject = tablePage ? state.meetings.filter(e => (e.meeting?.participant_ids ?? []).some(id => ownIds.includes(id))).flatMap(e => e.meeting.project_codes ?? []).find(code => projectOptions?.some(o => o.value === code)) : '';
    const initialProject = (typeof createProjectValue === 'function' ? createProjectValue() : '') || myProject || '';
    let selectedParticipants = [];

    let projectCode = Array.isArray(projectOptions) && projectOptions.some(option => option.value === initialProject) ? initialProject : '';
    const projectError = makeElement(doc, 'p', { className: 'bb-minutes-warning', attrs: { role: 'alert' } }); projectError.hidden = true;
    if (Array.isArray(projectOptions)) {
      ctx.createProjectBox = workspaceCombobox(doc, { label: 'プロジェクト', options: [{ value: '', label: 'プロジェクトを選択' }, ...projectOptions], value: projectCode,
        showCount: false, searchable: true, onChange: value => { projectCode = value; projectError.hidden = true; } });
      if (!tablePage) form.append(filterField('プロジェクト', ctx.createProjectBox.root), projectError);
    }
    const title = labelInput(doc, '会議名', { name: 'title', placeholder: '例: 週次定例' });
    const date = labelInput(doc, '日時（任意）', { type: 'datetime-local', name: 'scheduled_at' });
    const participants = labelInput(doc, '参加者（任意・カンマ区切り）', { name: 'participant_ids' });
    const minutesTitle = labelInput(doc, '最初の議事録名', { name: 'minutes_title', value: '議事録' });
    const bodyLabel = text(createBodyLabel, tablePage ? '本文' : '本文（任意）');
    const body = labelInput(doc, bodyLabel, {
      type: 'textarea', name: 'initial_body', placeholder: text(createBodyPlaceholder, '会議の本文を入力'),
    });
    body.input.rows = 8;
    const save = makeElement(doc, 'button', { className: 'bb-minutes-button is-primary', textContent: tablePage ? '会議を作成' : '会議を保存', type: 'submit' });
    let syncSave = () => { save.disabled = transcript.generate.disabled; };
    const transcript = typeof summarizeTranscript === 'function'
      ? transcriptControls(doc, body.input, summarizeTranscript, () => syncSave(), labelInput)
      : null;
    title.input.required = true;
    if (tablePage) {
      form.className = 'mp-new-form';
      form.style.padding = '6px var(--mp-drawer-gutter, 28px) 24px';
      const field = (label, control, required=false, top=false) => workspaceKit.workspaceFormRow(doc,{label,control,required,top,appearance:'boxed'});
      form.append(field('会議の名前',title.input,true));
      if (ctx.createProjectBox) form.append(field('プロジェクト',ctx.createProjectBox.root,true),projectError);
      const participantOptions = () => [...new Set(state.meetings.flatMap(participantsOf))].map(participantOption);
      ctx.createParticipantBox = workspaceCombobox(doc, {
        label: '人を足す',
        appearance: 'compact',
        multiple: true,
        options: participantOptions(),
        showCount: false,
        onChange: values => { selectedParticipants = values; paintChosen(); },
      });
      const chosen = makeElement(doc,'div',{className:'mp-chosen-people'});
      const paintChosen = () => {
        chosen.replaceChildren(workspaceKit.workspaceConditionChips(doc,{items:selectedParticipants.map(value=>({label:participantText(value),onRemove:()=>{selectedParticipants=selectedParticipants.filter(id=>id!==value);ctx.createParticipantBox.update({values:selectedParticipants});paintChosen();}}))}));
      };
      ctx.refreshCreateParticipantOptions = () => {
        ctx.createParticipantBox.update({ options: participantOptions(), values: selectedParticipants });
        paintChosen();
      };
      const people = makeElement(doc,'div',{className:'mp-participant-choices'});people.append(chosen,ctx.createParticipantBox.root);
      form.append(field('参加した人',people),field('ほかの人',participants.input),field('日時',date.input),field('議事録の名前',minutesTitle.input),field(bodyLabel,body.input,false,true));
      const sync = () => {
        const titleValue=title.input.value.trim();
        save.disabled=transcript?.generate.disabled || !titleValue || (Array.isArray(projectOptions)&&!projectOptions.some(o=>o.value===projectCode));
      };
      form.addEventListener('input',sync);form.addEventListener('click',()=>{Promise.resolve().then(sync);});
      const hint=makeElement(doc,'span',{className:'mp-hint',textContent:'※の2つを入れると作成できます'});
      form.id='bb-minutes-create-body'; save.setAttribute('form',form.id); detailDrawer.footer.replaceChildren(hint,save);sync();
      detailDrawer.fields.classList.add('mp-create-fields');
      syncSave = sync;
      if (transcript) form.append(...transcript.rows(field));
    } else {
      form.append(title.wrapper, date.wrapper, participants.wrapper, minutesTitle.wrapper, body.wrapper);
      if (transcript) form.append(...transcript.rows());
      form.append(save);
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (transcript?.generate.disabled) return;
      if (!canCreate()) {
        save.disabled = true;
        renderList();
        renderCreateUnavailable();
        return;
      }
      if (Array.isArray(projectOptions) && !projectOptions.some(option => option.value === projectCode)) {
        projectError.textContent = 'プロジェクトを選択してください。'; projectError.hidden = false;
        ctx.createProjectBox?.trigger.focus({ preventScroll: true }); return;
      }
      save.disabled = true;
      if (tablePage) save.textContent = '作成しています…';
      if (transcript) transcript.generate.disabled = true;
      try {
        const scheduledAt = date.input.value ? new Date(date.input.value).toISOString() : undefined;
        const payload = {
          title: title.input.value,
          ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
          participant_ids: [...new Set([...selectedParticipants, ...participants.input.value.split(/[、,]/u).map((value) => value.trim()).filter(Boolean)])],
          ...(minutesTitle.input.value.trim() ? { minutes_title: minutesTitle.input.value } : {}),
          initial_body: body.input.value,
          ...(transcript?.input.value.trim() ? { transcript: transcript.input.value } : {}),
        };
        if (typeof runMinutesWrite === 'function' && createWriteScope) {
          await showMinutesWrite({
            kind: 'createMeeting', projectCode, body: payload, operationKey: idempotencyKey(),
          }, payload.title, payload.initial_body, async (confirmed) => {
            const id = confirmed.meeting.meeting_id;
            state.meetingId = null;
            state.detail = null;
            state.detailError = null;
            const generation = ctx.detailRequestGeneration;
            await reloadAfterCreate();
            if (ctx.disposed || generation !== ctx.detailRequestGeneration) return;
            // The drawer always opens what was created: the list's current filter may not show it.
            if (tablePage || typeof shouldOpenCreatedMeeting !== 'function' || shouldOpenCreatedMeeting(confirmed, projectCode) !== false) {
              await loadDetail(id, confirmed);
              if (tablePage) ctx.pageUI.highlightCreated?.(id);
            } else {
              detailDrawer?.close();
              renderDetail(null);
            }
            if (!ctx.disposed && !state.listError && !state.detailError) setStatus('会議を保存しました。', 'success');
          }, save);
          if (transcript && !save.disabled) transcript.generate.disabled = false;
          return;
        }
        const closeGeneration = ctx.drawerCloseGeneration;
        const created = typeof createMeeting === 'function' && Array.isArray(projectOptions) ? await createMeeting(payload, projectCode) : await mutate('', payload);
        const id = created?.meeting?.meeting_id;
        setStatus('会議を保存しました。', 'success');
        // Only an actual close of the drawer while the create was in flight keeps it closed. A list refresh that
        // dropped the previous meeting also advances detailRequestGeneration, but the drawer is still open then.
        const drawerClosed = tablePage && closeGeneration !== ctx.drawerCloseGeneration;
        if (!ctx.disposed && !drawerClosed) {
          // Still the current operation: drop the previous selection before reloading, as the host path does.
          // Otherwise a previously opened meeting missing from the first page advances the generation and swallows the detail open.
          state.meetingId = null;
          state.minutesId = null;
          state.versionId = null;
          state.detail = null;
          state.detailError = null;
        }
        // Measured after the selection was cleared, so the reload below cannot advance it by dropping the old meeting.
        const generation = ctx.detailRequestGeneration;
        if (drawerClosed) await loadMeetings(); else await reloadAfterCreate();
        if (ctx.disposed) return;
        if (typeof id === 'string') {
          if (tablePage) {
            if (drawerClosed || closeGeneration !== ctx.drawerCloseGeneration || generation !== ctx.detailRequestGeneration) ctx.pageUI.highlightCreated(id);
            else { await loadDetail(id); ctx.pageUI.highlightCreated(id); }
          }
          else if (typeof shouldOpenCreatedMeeting !== 'function' || shouldOpenCreatedMeeting(created, projectCode) !== false) await loadDetail(id);
          else { detailDrawer?.close(); renderDetail(null); if (!state.listError) setStatus('会議を保存しました。', 'success'); }
        }
      } catch (error) {
        save.disabled = false;
        if (tablePage) save.textContent = '会議を作成';
        if (transcript) transcript.generate.disabled = false;
        setStatus(formatActionError('create', error, '会議を保存できませんでした。'), 'error');
      }
    });
    detailPane.append(form);
  }

  return { renderCreateForm, renderCreateUnavailable };
}
