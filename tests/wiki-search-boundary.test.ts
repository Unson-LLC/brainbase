import { describe, expect, it } from 'vitest';
import { filterWikiPages } from '../src/tools/wiki-search.js';

describe('filterWikiPages の検索語の境界', () => {
  const pathMatch = { path: 'docs/QuickStart', title: '入門', project_id: 'docs' };
  const unrelated = { path: 'notes/index', title: '目次', project_id: 'notes' };
  const titleMatch = { path: 'common/setup', title: 'QuickStart Guide', project_id: null };
  const pages = [pathMatch, unrelated, titleMatch];

  it('大文字小文字を区別せず、パスまたはタイトルに部分一致したページを入力順に返す', () => {
    expect(filterWikiPages(pages, 'sTaRT')).toEqual([pathMatch, titleMatch]);
  });

  it('空文字では全ページを入力順に返す', () => {
    expect(filterWikiPages(pages, '')).toEqual([pathMatch, unrelated, titleMatch]);
  });

  it('空白は取り除かず、空白を含むページだけを返す', () => {
    expect(filterWikiPages(pages, ' ')).toEqual([titleMatch]);
  });

  it('パスにもタイトルにも一致しない場合は空配列を返す', () => {
    expect(filterWikiPages(pages, 'missing')).toEqual([]);
  });
});
