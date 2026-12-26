import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as minutes from '../../ui/meeting-minutes.js';
import * as createForm from '../../ui/meeting-minutes/create-form.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('meeting minutes create form module', () => {
  it('keeps the public exports of meeting-minutes.js unchanged', () => {
    expect(Object.keys(minutes).sort()).toEqual(['MEETING_MINUTES_UI_CONTRACT_VERSION', 'createMeetingMinutesUI', 'default']);
    expect(minutes.MEETING_MINUTES_UI_CONTRACT_VERSION).toBe('brainbase.meeting-minutes-ui.v1');
    expect(minutes.default).toBe(minutes.createMeetingMinutesUI);
  });

  it('exposes only the create form factory, which returns both renderers', () => {
    expect(Object.keys(createForm)).toEqual(['createMeetingCreateForm']);
    const view = createForm.createMeetingCreateForm({});
    expect(Object.keys(view).sort()).toEqual(['renderCreateForm', 'renderCreateUnavailable']);
  });

  it('moves the form out of meeting-minutes.js and shares one kit module identity', () => {
    const screen = read('../../ui/meeting-minutes.js');
    const form = read('../../ui/meeting-minutes/create-form.js');
    expect(screen).toContain("from './meeting-minutes/create-form.js'");
    expect(screen).not.toContain('function transcriptControls(');
    expect(screen).not.toContain("className: 'bb-minutes-create-form'");
    expect(form).toContain("className: 'bb-minutes-create-form'");
    expect(form).toContain("from '../workspace-kit.js?capability=search-band-v1'");
    expect(screen).toContain("from './workspace-kit.js?capability=search-band-v1'");
  });
});
