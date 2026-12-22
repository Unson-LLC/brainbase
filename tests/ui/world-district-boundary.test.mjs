import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { projectWorldWork } from '../../src/world-extension.js';
import { FakeDocument } from './world-canvas-harness.mjs';
import { createDistrictView } from '../../ui/world/world-district.js';

vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
vi.mock('../../ui/world/world-vendor.js', async () => {
  const three = await import('three');
  class WebGLRenderer {
    domElement = document.createElement('canvas');
    shadowMap = {};
    capabilities = {};
    setPixelRatio() {}
    setSize(width, height) {
      this.domElement.clientWidth = width;
      this.domElement.clientHeight = height;
    }
    dispose() {}
  }
  class MapControls {
    target = new three.Vector3();
    dispose() {}
  }
  return { THREE: { ...three, WebGLRenderer }, MapControls };
});

const business = { id: 'sample', code: 'sample', name: 'Sample' };
const cleared = { taskId: null, x: null, y: null, visible: false };

function work(...ids) {
  const items = ids.map((id) => ({
    id, title: id, status: 'pending', project_codes: ['sample'], source_refs: [],
    created_at: '2026-10-01T00:00:00.000Z',
  }));
  return projectWorldWork({
    business,
    tasks: { state: 'complete', items },
    persons: { state: 'complete', items: [] },
    decisions: { state: 'complete', items: [] },
    relations: { state: 'complete', items: [] },
  }, { now: new Date('2026-10-09T00:00:00.000Z') });
}

class DistrictDocument extends FakeDocument {
  createElement(tag) {
    const node = super.createElement(tag);
    if (tag === 'canvas') {
      node.getContext = () => new Proxy({ createLinearGradient: () => ({ addColorStop() {} }) }, {
        get: (target, key) => target[key] ?? (() => {}),
      });
    }
    return node;
  }
}

function harness(onEscape) {
  const doc = new DistrictDocument();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  const stage = doc.createElement('div');
  doc.body.append(stage);
  stage.rect = { left: 0, top: 0, width: 800, height: 600 };
  const project = vi.fn();
  const view = createDistrictView({
    doc, stage, reducedMotion: true, focusSelection: false, onEscape, onProjectSelection: project,
  });
  onTestFinished(() => view.dispose());
  return { doc, stage, view, project, canvas: stage.querySelector('canvas') };
}

afterEach(() => vi.unstubAllGlobals());

describe('district data and selection boundaries', () => {
  it('announces an unreadable district but accepts a confirmed empty result', () => {
    const { view, stage, project } = harness();
    const notice = stage.querySelector('.bb-world-district-notice');
    expect(notice.getAttribute('role')).toBe('status');
    view.show(business, undefined);
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain('理由不明');
    expect(notice.textContent).toContain('0件とは確認できません');
    view.refresh(business, work());
    expect(notice.hidden).toBe(true);
    expect(stage.querySelectorAll('.is-site')).toHaveLength(0);
    expect(view.select('missing')).toBe(false);
    expect(view.enterStreet('')).toBe(false);
    expect(project).toHaveBeenLastCalledWith(cleared);
  });

  it('retains the selected ID after a failed lookup and a partial refresh', () => {
    const { view, stage, project } = harness();
    view.show(business, work('a', 'b'));
    expect(view.select('b')).toBe(true);
    project.mockClear();
    expect(view.select('missing')).toBe(false);
    expect(project).not.toHaveBeenCalled();
    const partial = work('b', 'c');
    partial.reads.tasks.state = 'partial';
    view.refresh(business, partial);
    expect(stage.querySelector('.bb-world-district-notice').hidden).toBe(true);
    expect(project.mock.lastCall[0]).toMatchObject({ taskId: 'b', visible: true });
  });

  it('drops the selection and street when the last lot disappears and stays clear on return', () => {
    const { view, project } = harness();
    view.show(business, work('a'));
    expect(view.enterStreet('')).toBe(true);
    expect(view.street()).toBe('');
    expect(view.select('a')).toBe(true);
    view.refresh(business, work());
    expect(view.street()).toBeNull();
    expect(project).toHaveBeenLastCalledWith(cleared);
    expect(view.select('a')).toBe(false);
    project.mockClear();
    view.refresh(business, work('a'));
    expect(project).toHaveBeenLastCalledWith(cleared);
    expect(view.select('a')).toBe(true);
  });

  it('keeps rebuilt map labels out of the accessibility tree', () => {
    const { view, stage } = harness();
    view.show(business, work());
    view.refresh(business, work('a'));
    expect(stage.querySelectorAll('.is-site')).toHaveLength(1);
    for (const label of stage.querySelectorAll('.bb-world-label')) {
      expect(label.getAttribute('aria-hidden')).toBe('true');
    }
  });
});

describe('district keyboard boundaries', () => {
  it('focuses the canvas on entry and consumes only an unhandled Escape', () => {
    const onEscape = vi.fn();
    const { doc, view, canvas, stage } = harness(onEscape);
    expect(canvas.hidden).toBe(true);
    view.show(business, work());
    expect(canvas.hidden).toBe(false);
    expect(canvas.tabIndex).toBe(0);
    expect(doc.activeElement).toBe(canvas);
    for (const key of ['Tab', 'Enter', 'ArrowLeft', ' ']) {
      expect(canvas.dispatch('keydown', { key }).defaultPrevented).toBe(false);
    }
    expect(onEscape).not.toHaveBeenCalled();
    expect(canvas.dispatch('keydown', { key: 'Escape' }).defaultPrevented).toBe(true);
    expect(onEscape).toHaveBeenCalledTimes(1);
    stage.addEventListener('keydown', (event) => event.preventDefault(), true);
    canvas.dispatch('keydown', { key: 'Escape' });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it('leaves Escape available to the host without an escape callback', () => {
    const { view, canvas } = harness();
    view.show(business, work());
    expect(canvas.dispatch('keydown', { key: 'Escape' }).defaultPrevented).toBe(false);
  });
});
