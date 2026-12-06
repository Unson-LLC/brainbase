import { parseFragment } from 'parse5';
import { cssName, declarationRules, fontStylesheet, measurements, parseCss, scanCss } from './css.mjs';

export function cssSource(source, file, ctx, offset = 0, options = {}) {
  const root = parseCss(source, file);
  const bom = source.startsWith('\uFEFF') ? 1 : 0;
  scanCss(root, {
    ...ctx,
    ...options,
    map(node, header) {
      const from = node.source.start.offset;
      const end = header ? from + node.selector.length : node.source.end.offset;
      return [ctx.line(offset + bom + from), ctx.line(offset + bom + Math.max(from, end - 1))];
    },
  });
}

function htmlSource(source, ctx, locate, inherited = []) {
  const fragment = parseFragment(source, {
    sourceCodeLocationInfo: true,
    onParseError(error) {
      // Missing spaces, duplicate attributes and broken tags can hide style.
      if (ctx.active(locate(error.startOffset, error.endOffset), inherited)) {
        throw new Error(`HTML parse error (${error.code}) at line ${locate(error.startOffset, error.endOffset)[0]}`);
      }
    },
  });
  function walk(parent) {
    let previousWaivers = [];
    for (const node of parent.childNodes ?? []) {
      const location = node.sourceCodeLocation;
      if (node.nodeName === '#text' && !node.value.trim()) continue;
      if (node.nodeName === '#comment' && location) {
        const record = ctx.waiver(node.data, ...locate(location.startOffset, location.endOffset));
        previousWaivers = record ? [...previousWaivers, record] : [];
        continue;
      }
      const waivers = [...inherited, ...previousWaivers];
      previousWaivers = [];
      if (location?.startTag) {
        const { startTag, endTag } = location;
        const attributes = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
        if (Object.hasOwn(attributes, 'style')) {
          const position = startTag.attrs.style;
          const span = locate(position.startOffset, position.endOffset);
          if (ctx.active(span, waivers)) {
            ctx.emit('inline', span, waivers);
            const root = parseCss(attributes.style, ctx.file);
            scanCss(root, { ...ctx, attribute: true, map: () => span,
              emit: (rule, range, local) => ctx.emit(rule, range, [...local, ...waivers]) });
          }
        }
        if (node.tagName === 'style') {
          const start = startTag.endOffset;
          const end = endTag?.startOffset ?? location.endOffset;
          const header = locate(startTag.startOffset, startTag.endOffset);
          const root = parseCss(source.slice(start, end), ctx.file);
          scanCss(root, {
            ...ctx,
            inline: true,
            map: (cssNode) => locate(start + cssNode.source.start.offset, start + cssNode.source.end.offset),
            emit: (rule, span, local) => ctx.emit(rule, span, [...local, ...waivers], header),
            active: (span, local) => ctx.active(span, [...local, ...waivers], header),
          });
          if (!endTag && ctx.active(locate(startTag.startOffset, startTag.endOffset), waivers)) {
            throw new Error('Unclosed HTML style element');
          }
        }
        if (node.tagName === 'link' && /(?:^|\s)stylesheet(?:\s|$)/i.test(attributes.rel ?? '')) {
          const span = locate(startTag.startOffset, startTag.endOffset);
          const url = attributes.href ?? '';
          if (fontStylesheet(url)) ctx.emit('font', span, waivers);
          if (/^(?:https?:|data:|\/\/)/i.test(url.trim())) ctx.emit('page-css', span, waivers);
        }
      }
      walk(node.content ?? node);
    }
  }
  walk(fragment);
}

export function markupSource(source, ctx) {
  htmlSource(source, ctx, (start, end) => ctx.span(start, end));
}

export async function scriptSource(source, ctx, languagePath) {
  const { default: ts } = await import('typescript');
  const htmlStyle = /<(?:style(?=[\s/>])|link(?=[\s/>])|[a-z][\w:-]*\b[^<>]*\sstyle\s*=)/i;
  const propertyName = (name) => name?.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  const literal = (node) => node && ts.isStringLiteralLike(node) ? node.text : undefined;

  function member(node) {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node)) return literal(node.argumentExpression);
  }

  function styleObject(node) {
    return node && member(node) === 'style';
  }

  function measurement(name, value) {
    if (!measurements.has(name)) return false;
    if (/^-?\d+(?:\.\d+)?px$/.test(literal(value) ?? '')) return true;
    if (!value || !ts.isTemplateExpression(value) || value.head.text !== '' || value.templateSpans.length !== 1) return false;
    const [{ expression, literal: tail }] = value.templateSpans;
    return tail.text === 'px' && (
      ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression) ||
      ts.isCallExpression(expression) || ts.isNumericLiteral(expression)
    );
  }

  const file = ts.createSourceFile(languagePath, source, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) {
    const [error] = file.parseDiagnostics;
    throw new Error(`Script parse error at line ${ctx.line(error.start ?? 0)}: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
  }

  const comments = new Map();
  function waiversFor(node) {
    const waivers = [];
    let anchor = node;
    // Comments can sit at a JSX attribute, statement or variable declaration.
    while (anchor && !ts.isSourceFile(anchor)) {
      const ranges = ts.getLeadingCommentRanges(source, anchor.pos) ?? [];
      const adjacent = ranges.at(-1);
      if (adjacent && !source.slice(adjacent.end, anchor.getStart(file)).trim()) {
        const { pos, end, kind } = adjacent;
        if (!comments.has(pos)) comments.set(pos, ctx.waiver(
          source.slice(pos + 2, kind === ts.SyntaxKind.MultiLineCommentTrivia ? end - 2 : end),
          ...ctx.span(pos, end),
        ));
        waivers.push(comments.get(pos));
        break;
      }
      if (ts.isStatement(anchor)) break;
      anchor = anchor.parent;
    }
    return waivers;
  }
  const span = (node) => ctx.span(node.getStart(file), node.end);

  function inspectInline(node, property, value, important = false) {
    if (!ctx.active(span(node), waiversFor(node))) return;
    const name = property?.startsWith('--') ? property : propertyName(property);
    if (!important && measurement(name, value)) return;
    const waivers = waiversFor(node);
    ctx.emit('inline', span(node), waivers);
    if (important) ctx.emit('important', span(node), waivers);
    const text = literal(value);
    if (text === undefined) {
      if (name && declarationRules(name, '', false, false).includes('token')) ctx.emit('token', span(node), waivers);
      return;
    }
    if (name === 'css-text') {
      scanCss(parseCss(text, ctx.file), { ...ctx, attribute: true, map: () => span(node),
        emit: (rule, range, local) => ctx.emit(rule, range, [...local, ...waivers]) });
    } else if (name && text) {
      for (const rule of declarationRules(name, text, false, false)) ctx.emit(rule, span(node), waivers);
    }
  }

  function decodeMarkup(raw, start) {
    // Keep the source offsets of cooked markup. A JS escape may add a newline
    // to the HTML without adding a line to the Git diff.
    const escapes = /\\(?:\r\n|[\n\r\u2028\u2029]|u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|[0-7]{1,3}|[\s\S])|\r\n?/gi;
    const offsets = [];
    let text = '';
    let cursor = 0;
    function append(value, from, escape = false) {
      text += value;
      for (let index = 0; index < value.length; index++) offsets.push(start + from + (escape ? 0 : index));
    }
    for (const match of raw.matchAll(escapes)) {
      append(raw.slice(cursor, match.index), cursor);
      const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, `"${match[0]}"`);
      scanner.scan();
      append(match[0].startsWith('\\') ? scanner.getTokenValue() : '\n', match.index, true);
      cursor = match.index + match[0].length;
    }
    append(raw.slice(cursor), cursor);
    const at = (offset) => offsets[offset] ?? start + raw.length;
    return { text, locate: (from, to) => ctx.span(at(from), at(Math.max(from, to - 1)) + 1) };
  }

  function inspectMarkup(node) {
    const start = node.getStart(file) + 1;
    const spanOfNode = span(node);
    const taggedCss = ts.isTaggedTemplateExpression(node.parent) && node.parent.template === node &&
      memberOrIdentifier(node.parent.tag) === 'css';
    let raw = source.slice(start, node.end - 1);
    if (!taggedCss && !htmlStyle.test(literal(node) ?? raw) && !raw.includes('\\')) return;
    const waivers = waiversFor(node);
    if (!ctx.active(spanOfNode, waivers)) return;
    if (ts.isTemplateExpression(node)) {
      const characters = raw.split('');
      for (const part of node.templateSpans) {
        const from = part.expression.pos - start - 2;
        const to = part.literal.getStart(file) - start + 1;
        characters[from] = 'x';
        for (let offset = from + 1; offset < to; offset++) {
          if (!/[\r\n]/.test(characters[offset])) characters[offset] = ' ';
        }
      }
      raw = characters.join('');
    }
    const { text, locate } = /[\\\r]/.test(raw) ? decodeMarkup(raw, start) : {
      text: raw,
      locate: (from, to) => ctx.span(start + from, start + to),
    };
    if (taggedCss) {
      const root = parseCss(text, ctx.file);
      scanCss(root, { ...ctx, inline: true,
        map: (cssNode) => locate(cssNode.source.start.offset, cssNode.source.end.offset),
        emit: (rule, range, local) => ctx.emit(rule, range, [...local, ...waivers]),
        active: (range, local) => ctx.active(range, [...local, ...waivers]),
      });
    } else if (htmlStyle.test(text)) {
      htmlSource(text, ctx, locate, waivers);
    }
  }

  function visit(node) {
    if (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const lhs = node.left;
      const name = member(lhs);
      if ((ts.isPropertyAccessExpression(lhs) || ts.isElementAccessExpression(lhs)) && styleObject(lhs.expression)) {
        inspectInline(node, name, node.right);
      } else if (name === 'style') {
        inspectInline(node, 'cssText', node.right);
      } else if (name === 'fillStyle' || name === 'strokeStyle') {
        const text = literal(node.right);
        const waivers = text === undefined ? [] : waiversFor(node);
        if (text && ctx.active(span(node), waivers) && declarationRules('fill', text, false, false).includes('color')) {
          ctx.emit('color', span(node), waivers);
        }
      }
    }
    if (ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))) {
      const method = member(node.expression);
      const [key, value, priority] = node.arguments;
      if (method === 'setAttribute' && literal(key)?.toLowerCase() === 'style') inspectInline(node, 'cssText', value);
      if (method === 'setProperty' && styleObject(node.expression.expression)) {
        inspectInline(node, literal(key), value, literal(priority)?.toLowerCase() === 'important');
      }
    }
    if (ts.isJsxAttribute(node) && node.name.getText(file) === 'style') {
      const waivers = waiversFor(node);
      ctx.emit('inline', span(node), waivers);
      const initializer = node.initializer;
      if (initializer && ts.isJsxExpression(initializer) && initializer.expression && ts.isObjectLiteralExpression(initializer.expression)) {
        for (const property of initializer.expression.properties) {
          if (!ts.isPropertyAssignment(property)) continue;
          const name = cssName(literal(property.name) ?? property.name.getText(file));
          const value = literal(property.initializer);
          if (value && ctx.active(span(property), waivers)) {
            for (const rule of declarationRules(propertyName(name), value, false, false)) {
              ctx.emit(rule, span(property), waivers);
            }
          }
        }
      }
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) inspectMarkup(node);
    ts.forEachChild(node, visit);
  }

  function memberOrIdentifier(node) {
    return ts.isIdentifier(node) ? node.text : member(node);
  }
  visit(file);
}
