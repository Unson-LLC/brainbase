import { readFile } from 'node:fs/promises';
import { parsePublicReleaseState } from './public-release-state.mjs';

const packageJson = JSON.parse(
  await readFile(new URL('../../package.json', import.meta.url), 'utf8')
);
const sourceStatus = await readFile(new URL('../../docs/manual/guide/status.md', import.meta.url), 'utf8');
const releaseState = parsePublicReleaseState(sourceStatus, packageJson.version);

export const publicSiteChecks = [
  {
    path: '/',
    required: [
      '自分の判断力を、ひとり分で終わらせない。',
      '自分の判断を1つ、AIへ渡してみる',
      '判断は、あなたのまま。思考と実行は、並列に。'
    ]
  },
  {
    path: '/guide/architecture',
    required: ['<title>しくみとシステム構成 | Brainbase</title>', '意味と事実の中核', 'resolve_entity']
  },
  { path: '/guide/ontology', required: ['オントロジーとは', 'オントロジー、Graph、Judgment DAGの違い'] },
  {
    path: '/guide/status',
    required: [
      `Released — v${releaseState.releasedVersion}`,
      ...(releaseState.state === 'candidate' ? [`Candidate — v${packageJson.version}`] : []),
      'Planned — 未実装または未完成'
    ]
  },
  { path: '/reference/mcp-tools', required: ['Ontology 2.0.0', 'resolve_entity'] },
  { path: '/assets/brainbase-grand-design.svg', required: ['Brainbaseのシステム構成', '意味と事実の中核'] },
  { path: '/assets/brainbase-ontology.svg', required: ['Brainbaseのオントロジー概念図', 'supersedes'] }
];
