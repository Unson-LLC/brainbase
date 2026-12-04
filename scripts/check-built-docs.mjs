#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { publicSiteChecks } from './lib/public-site-checks.mjs';

const root = resolve(process.cwd());
const dist = join(root, 'docs/.vitepress/dist');

async function read(relativePath) {
  return readFile(join(dist, relativePath), 'utf8');
}

function requireText(text, expected, path) {
  if (!text.includes(expected)) {
    throw new Error(`${path} must contain: ${expected}`);
  }
}

const publicPaths = [];
for (const { path, required } of publicSiteChecks) {
  const file = path === '/' ? 'index.html'
    : path.startsWith('/assets/') ? path.slice(1)
    : `${path.slice(1)}.html`;
  const text = await read(file);
  for (const expected of required) {
    requireText(text, expected, file);
  }
  publicPaths.push(file);
}

const index = await read('index.html');
const grandDesign = await read('guide/grand-design.html');
const ontology = await read('guide/ontology.html');
const judgmentSystem = await read('guide/judgment-system.html');

requireText(index, '全体像を見る', 'index.html');
requireText(index, '同じ資料を読ませても、同じ判断にはならない', 'index.html');
requireText(grandDesign, 'Brainbaseがある場合', 'guide/grand-design.html');
requireText(grandDesign, 'Brainbaseが増幅する二つの能力', 'guide/grand-design.html');
requireText(grandDesign, '/assets/brainbase-grand-design.svg', 'guide/grand-design.html');
requireText(ontology, '/assets/brainbase-ontology.svg', 'guide/ontology.html');
requireText(judgmentSystem, 'オントロジーとGraphとの関係', 'guide/judgment-system.html');
requireText(judgmentSystem, '重要なのは反証できること', 'guide/judgment-system.html');

if (index.includes('自分の仕事文脈をAIに渡すためのMCPマニュアル')) {
  throw new Error('index.html contains the obsolete product definition');
}

const expectedSha = process.env.GITHUB_SHA ?? process.env.CF_PAGES_COMMIT_SHA;
if (expectedSha) {
  requireText(index, expectedSha.slice(0, 12), 'index.html');
}

process.stdout.write(`${JSON.stringify({
  status: 'built_docs_valid',
  paths: [...publicPaths, 'guide/grand-design.html', 'guide/judgment-system.html']
}, null, 2)}\n`);
