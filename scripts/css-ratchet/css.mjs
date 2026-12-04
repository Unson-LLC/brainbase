import names from 'color-name';
import postcss from 'postcss';
import parseValue from 'postcss-value-parser';

export const fixes = {
  color: 'Use a semantic var(--bb-color-*) from ui/brainbase-tokens.css.',
  font: 'Use var(--bb-font-sans) and the shared font-weight tokens.',
  important: 'Use the owning shared component and its normal cascade.',
  token: 'Use the shared token or a documented component property.',
  inline: 'Move presentation to workspace-kit.js, graph-view-shared.css or local-web-shell.css.',
  'page-css': 'Extend the owning shared component or use its existing stylesheet.',
};

const colorFunctions = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|device-cmyk|light-dark)$/i;
const colorProperties = /^(?:--|.*color$|background|border|outline|box-shadow|text-shadow|fill|stroke|caret|filter|text-decoration|column-rule|scrollbar-color|mask)/i;
const approvedFamilies = new Set(['noto sans jp', 'hiragino sans', 'system-ui', 'sans-serif', 'ui-sans-serif']);
const size = /^(?:[\d.]+[a-z%]+|0|(?:xx?-)?small|(?:xx?-)?large|xxx-large|medium|smaller|larger|math)$/i;
const global = /^(?:inherit|initial|unset|revert|revert-layer)$/i;
const fontImport = /(?:fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net|fonts?\.[\w.-]+\/|\.(?:woff2?|ttf|otf)(?:[?#"'\s)]|$))/i;

export function cssName(value) {
  return value.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([^\r\n\f]))/gi,
    (_, hex, char) => {
      const code = Number.parseInt(hex, 16);
      return hex ? code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD' : char;
    });
}

function parseNodes(value) {
  // The value parser treats the terminator of a CSS hex escape as whitespace.
  // Decode identifier characters before tokenizing so escaped color names and
  // function names have the same meaning as their unescaped spellings.
  const normalized = value.replace(/\\([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?/gi, (match, hex) => {
    const code = Number.parseInt(hex, 16);
    const character = code < 128 ? String.fromCharCode(code) : '';
    return /[\w#-]/.test(character) ? character : match;
  });
  const parsed = parseValue(normalized);
  parsed.walk((node) => {
    if (node.unclosed) throw new Error('Unclosed CSS value');
  });
  return parsed.nodes;
}

function hasColor(nodes, allowNames) {
  let found = false;
  parseValue.walk(nodes, (node) => {
    const value = cssName(node.value).toLowerCase();
    if (node.type === 'function') {
      if (colorFunctions.test(value)) found = true;
      if (value === 'url') return false;
    }
    if (node.type === 'word' && (
      /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) ||
      (allowNames && Object.hasOwn(names, value))
    )) found = true;
    return !found;
  });
  return found;
}

function approvedFont(nodes, shorthand) {
  if (nodes.length === 1 && nodes[0].type === 'word' && global.test(cssName(nodes[0].value))) return true;
  if (shorthand) {
    const sizeIndex = nodes.findIndex((node) =>
      (node.type === 'word' && size.test(cssName(node.value))) ||
      (node.type === 'function' && (['calc', 'clamp', 'min', 'max'].includes(node.value.toLowerCase()) ||
        /^--bb-font-size(?:-|$)/.test(node.nodes[0]?.value ?? ''))));
    if (sizeIndex >= 0) nodes = nodes.slice(sizeIndex + (nodes[sizeIndex + 1]?.value === '/' ? 3 : 1));
    else if (nodes.length !== 1 || nodes[0].type !== 'function') return false;
  }
  const families = [[]];
  for (const node of nodes) {
    if (node.type === 'div' && node.value === ',') families.push([]);
    else families.at(-1).push(node);
  }
  return families.every((family) => {
    if (family.length === 1 && family[0].type === 'function' && cssName(family[0].value).toLowerCase() === 'var') {
      const [token, comma, ...fallback] = significant(family[0].nodes);
      return /^--bb-font-(?:sans|help)$/.test(cssName(token?.value ?? '')) &&
        (!comma || (comma.value === ',' && approvedFont(fallback, false)));
    }
    return family.every(({ type }) => type === 'word' || type === 'string') &&
      approvedFamilies.has(family.map(({ value }) => cssName(value).toLowerCase()).join(' '));
  });
}

function significant(nodes) {
  return nodes.filter(({ type }) => type !== 'space' && type !== 'comment');
}

export const measurements = new Set([
  '--bb-inbox-toolbar-height', '--bb-tab-indicator-x', '--bb-tab-indicator-width', '--bb-world-task-pointer-x',
  '--bb-world-agent-cluster-bottom',
]);
const componentColors = new Set([
  '--bb-tab-prominent-ink', '--bb-tab-prominent-hover', '--bb-area-section-label-color',
]);

export function declarationRules(property, value, important, canonical) {
  const name = cssName(property);
  const prop = name.toLowerCase();
  const nodes = parseNodes(value);
  const rules = [];
  if (important) rules.push('important');
  if (canonical && prop.startsWith('--bb-')) return rules;
  if (hasColor(nodes, colorProperties.test(prop))) rules.push('color');
  if (/^(?:--bb-|--sidebar-)/i.test(prop) &&
      !(componentColors.has(name) && /^var\(--bb-color-[\w-]+\)$/.test(value.trim())) &&
      !(measurements.has(name) && /^-?\d+(?:\.\d+)?px$/.test(value.trim()))) rules.push('token');
  if ((prop === 'font-family' || prop === 'font') &&
      !approvedFont(significant(nodes), prop === 'font')) rules.push('font');
  return rules;
}

export function fontStylesheet(url) {
  return fontImport.test(cssName(url));
}

export function parseCss(source, file) {
  // Keep positions relative to the supplied Git blob.
  return postcss.parse(source, { from: file, map: false });
}

export function scanCss(root, { emit, waiver, map, canonical, inline, attribute = false, sheet, active }) {
  const tokenBlocks = canonical ? root.nodes.filter((node) =>
    node.type === 'rule' && node.selector.trim() === ':root') : [];
  const tokenBlock = tokenBlocks.length === 1 ? tokenBlocks[0] : undefined;
  const comments = new Map();
  root.walkComments((node) => {
    const record = waiver(node.text, ...map(node));
    if (record) comments.set(node, record);
  });
  function attached(node) {
    const waivers = [];
    for (let comment = node.prev(); comments.has(comment); comment = comment.prev()) {
      waivers.push(comments.get(comment));
    }
    return waivers;
  }
  if (sheet) emit('page-css', [1, 1], [comments.get(root.first)]);
  root.walk((node) => {
    const span = map(node);
    const definesTokens = node.type === 'decl' && node.parent === tokenBlock;
    const header = definesTokens || !canonical || node.type !== 'decl' ||
      node.parent.type !== 'rule' ? undefined : map(node.parent, true);
    const waivers = attached(node);
    if (attribute && !['decl', 'comment'].includes(node.type)) {
      throw new Error('Expected CSS declarations in the style attribute');
    }
    if (!active(span, waivers, header)) return;
    if (node.type === 'decl') {
      for (const rule of declarationRules(node.prop, node.value, node.important, definesTokens)) {
        emit(rule, span, waivers, header);
      }
      if (inline) emit('inline', span, waivers, header);
    }
    if (node.type === 'atrule') {
      const name = cssName(node.name).toLowerCase();
      if (name === 'font-face' || (name === 'import' && fontStylesheet(node.params))) {
        emit('font', span, waivers);
      }
      if (name === 'property' && /^(?:--bb-|--sidebar-)/i.test(cssName(node.params.trim()))) emit('token', span, waivers);
      if (name === 'import' && /(?:https?:|data:|\/\/)/i.test(cssName(node.params))) emit('page-css', span, waivers);
    }
  });
}
