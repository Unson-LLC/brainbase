import { Buffer } from 'node:buffer';
import { describe, it, expect } from 'vitest';
import {
  PROJECT_ICON_MAX_BYTES,
  PROJECT_ICON_MIME_TYPES,
  projectIconInitial,
  projectIconMimeLabel,
  projectIconSummary,
  renderProjectIcon,
  validateProjectIconDataUrl,
} from '../../ui/project-icon.js';

const png = 'data:image/png;base64,iVBORw0KGgo=';

function pngOfSize(bytes) {
  const data = Buffer.alloc(bytes);
  data.write('89504e470d0a1a0a', 'hex');
  return `data:image/png;base64,${data.toString('base64')}`;
}

describe('project icon data URLs', () => {
  it('limits uploads to PNG, JPEG and WebP', () => {
    expect(PROJECT_ICON_MIME_TYPES).toEqual(['image/png', 'image/jpeg', 'image/webp']);
    expect(projectIconMimeLabel('image/gif')).toBe('画像');
  });

  it.each([
    ['image/png', 'PNG', png, 8],
    ['image/jpeg', 'JPEG', 'data:image/jpeg;base64,/9j//9k=', 5],
    ['image/webp', 'WebP', 'data:image/webp;base64,UklGRgAAAABXRUJQ', 12],
  ])('accepts %s and omits its payload from the summary', (mimeType, label, value, bytes) => {
    expect(validateProjectIconDataUrl(value)).toEqual({ ok: true, value, mimeType, bytes });
    expect(projectIconSummary(value)).toEqual({ present: true, mimeType, bytes });
    expect(projectIconMimeLabel(mimeType)).toBe(label);
  });

  it.each([null, undefined, ''])('treats %j as removal', (value) => {
    expect(validateProjectIconDataUrl(value)).toEqual({ ok: true, value: null, mimeType: null, bytes: 0 });
    expect(projectIconSummary(value)).toBeNull();
  });

  it.each([
    [42, 'type'],
    ['data:image/gif;base64,R0lGODlh', 'format'],
    ['data:image/svg+xml;base64,PHN2Zy8+', 'format'],
    [png + '\n', 'format'],
    ['data:image/png;base64,iVBORw0KGgp=', 'base64'],
    [png.replace('image/png', 'image/jpeg'), 'signature'],
  ])('rejects %j with %s', (value, code) => {
    expect(validateProjectIconDataUrl(value)).toMatchObject({ ok: false, code });
    expect(projectIconSummary(value)).toBeNull();
  });

  it('accepts exactly 256 KiB decoded and rejects one extra byte', () => {
    expect(PROJECT_ICON_MAX_BYTES).toBe(256 * 1024);
    const limit = pngOfSize(PROJECT_ICON_MAX_BYTES);
    const over = pngOfSize(PROJECT_ICON_MAX_BYTES + 1);
    expect(validateProjectIconDataUrl(limit)).toMatchObject({ ok: true, bytes: PROJECT_ICON_MAX_BYTES });
    expect(validateProjectIconDataUrl(over)).toMatchObject({ ok: false, code: 'too_large' });
    expect(projectIconSummary(over)).toBeNull();
  });
});

// Only expose attribute and child operations. Assigning innerHTML must fail.
function createElement(tagName) {
  return Object.seal({
    tagName,
    className: '',
    attributes: {},
    children: [],
    setAttribute(key, value) { this.attributes[key] = String(value); },
    append(child) { this.children.push(child); },
  });
}

describe('project icon rendering', () => {
  it.each([
    ['', 'P', 'プロジェクト'],
    ['　 ', 'P', 'プロジェクト'],
    [null, 'P', 'プロジェクト'],
    ['  alpha ', 'A', 'alpha'],
    ['　日本語　', '日', '日本語'],
    ['🌱開発', '🌱', '🌱開発'],
  ])('uses the first trimmed code point or P for %j', (name, initial, label) => {
    expect(projectIconInitial(name)).toBe(initial);
    const icon = renderProjectIcon({ createElement }, null, name);
    expect(icon.attributes['data-initial']).toBe(initial);
    expect(icon.attributes['aria-label']).toBe(`${label}のアイコン（未登録）`);
    expect(icon.children).toHaveLength(0);
  });

  it('keeps markup and quotes in attribute values when an icon is invalid', () => {
    const name = `<b title="'&">名前</b>`;
    const icon = renderProjectIcon({ createElement }, 'data:image/png;base64,AAAA', name);
    expect(icon.attributes).toEqual({
      'data-state': 'unregistered',
      'data-initial': '<',
      'aria-label': `${name}のアイコン（未登録）`,
      title: `${name}のアイコン（未登録）`,
    });
    expect(icon.children).toHaveLength(0);
  });

  it('renders the registered image without an initial or duplicate accessible text', () => {
    const icon = renderProjectIcon({ createElement }, png, ' 日本語 ', { size: 'sm' });
    expect(icon.tagName).toBe('span');
    expect(icon.className).toContain('is-sm');
    expect(icon.attributes).toEqual({
      'data-state': 'registered',
      'aria-label': '日本語のアイコン',
      title: '日本語のアイコン',
    });
    expect(icon.children).toMatchObject([
      { tagName: 'img', attributes: { src: png, alt: '', 'aria-hidden': 'true' } },
    ]);
  });
});
