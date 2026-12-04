import { readFile } from 'node:fs/promises';

const teaser = JSON.parse(
  await readFile(new URL('../../docs/publication/organization-teaser.json', import.meta.url), 'utf8')
);

export const organizationTeaserRequired = [
  teaser.copy.headline,
  teaser.copy.cta,
  teaser.form.endpoint,
  'name="_replyto"',
  teaser.form.privacy_url
];
