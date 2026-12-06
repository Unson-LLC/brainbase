#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { organizationTeaserRequired } from './lib/organization-teaser-checks.mjs';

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

const index = await read('index.html');
const organization = await read('organization.html');

for (const [path, html] of [
  ['index.html', index],
  ['organization.html', organization]
]) {
  for (const expected of organizationTeaserRequired) {
    requireText(html, expected, path);
  }
}

process.stdout.write(`${JSON.stringify({
  status: 'built_organization_teaser_valid',
  pages: ['index.html', 'organization.html'],
  visible_fields: 1
}, null, 2)}\n`);
