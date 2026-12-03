export interface LearningEpisode {
    summary: string;
    source_type: string;
    outcome: string;
    project_id?: string | null;
    skill_name?: string;
    skill_refs?: readonly string[];
    wiki_refs?: readonly string[];
    promotion_hint?: 'auto' | 'wiki' | 'skill' | 'both';
    evidence?: Record<string, unknown>;
}

const WIKI_ROUTE_RULES = [
    { docType: 'decisions', keywords: ['decision', 'adr', '採択', '採用', '判断', '方針決定', 'guardrail'] },
    { docType: 'stories', keywords: ['story', '受け入れ', 'acceptance', 'ユーザー', '導線', 'behavior', 'ふるまい'] },
    { docType: 'specs', keywords: ['spec', '仕様', 'schema', 'contract', 'checklist', 'api', 'field', 'input', 'output'] },
    { docType: 'spikes', keywords: ['spike', 'experiment', '仮説', '検証', 'prototype', 'trial'] }
];

const WIKI_SIGNAL_KEYWORDS = ['原則', '方針', '判断基準', '定義', '背景', 'rule', 'policy', 'decision', 'why', 'spec', 'story', 'adr'];
const SKILL_SIGNAL_KEYWORDS = ['手順', 'チェックリスト', '発火', 'trigger', '運用', 'コマンド', '回避', 'fix', 'how', 'steps', 'procedure'];

function toArray(value: unknown) {
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim()) : [];
}

function flattenValue(value: unknown): string {
    if (Array.isArray(value)) {
        return value.map(flattenValue).filter(Boolean).join(' ');
    }
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'object') {
        return Object.values(value).map(flattenValue).filter(Boolean).join(' ');
    }
    return '';
}

function flattenEvidence(evidence: unknown) {
    if (!evidence || typeof evidence !== 'object') return '';
    return flattenValue(evidence).trim();
}

function countKeywords(text: string, keywords: readonly string[]) {
    return keywords.reduce((count, keyword) => (
        text.includes(keyword.toLowerCase()) ? count + 1 : count
    ), 0);
}

// Codex/Claude skill loader は SKILL.md frontmatter の `name` フィールドに
// 64 文字上限を要求する（exceeds maximum length of 64 characters エラー）。
// project segment + skill slug の合計が 64 を超えないよう保守的に絞る。
const SKILL_SLUG_MAX = 48;

function slugify(value: string, maxLen = SKILL_SLUG_MAX) {
    return (value || 'untitled')
        .toLowerCase()
        .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, maxLen) || 'untitled';
}

// --- Skill \u540d \u54c1\u8cea\u30b2\u30fc\u30c8 ---
// Skill \u30c7\u30a3\u30ec\u30af\u30c8\u30ea/name \u306f ASCII kebab-case \u306b\u9650\u5b9a\u3059\u308b\u3002\u65e5\u672c\u8a9e summary \u304b\u3089\u540d\u524d\u3092
// \u81ea\u52d5\u751f\u6210\u3059\u308b\u3068\u58ca\u308c\u305f skill \u540d\u306b\u306a\u308b\uff082026-07 \u306b105\u4ef6\u8aa4\u751f\u6210\u3057\u305f\u6559\u8a13\uff09\u3002ASCII kebab \u3092
// \u5c0e\u51fa\u3067\u304d\u306a\u3044 episode \u306f skill \u3078\u6607\u683c\u3055\u305b\u305a wiki/lessons \u306b\u56de\u3059\u3002
const SKILL_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SKILL_NAME_MIN = 3;
const SKILL_NAME_MAX = 64;
const SKILL_MIN_STEPS_CHARS = 20;

function asciiSlugify(value: unknown, maxLen = SKILL_SLUG_MAX) {
    return String(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')  // ASCII \u82f1\u6570\u5b57\u4ee5\u5916\u306f\u5168\u3066 '-' \u306b\uff08\u65e5\u672c\u8a9e\u306f\u4fdd\u6301\u3057\u306a\u3044\uff09
        .replace(/^-+|-+$/g, '')
        .slice(0, maxLen)
        .replace(/-+$/g, '');
}

export function isValidSkillName(name: unknown) {
    if (typeof name !== 'string') return false;
    const n = name.trim();
    return n.length >= SKILL_NAME_MIN && n.length <= SKILL_NAME_MAX && SKILL_NAME_PATTERN.test(n);
}

// episode \u304b\u3089\u6607\u683c\u53ef\u80fd\u306a ASCII kebab skill slug \u3092\u5c0e\u51fa\u3002\u5c0e\u51fa\u3067\u304d\u306a\u3051\u308c\u3070 null\u3002
export function deriveSkillSlug(episode: LearningEpisode) {
    const refs = toArray(episode.skill_refs);
    if (refs.length > 0) {
        const fromRef = (refs[0].split('/').slice(-2, -1)[0] || '').trim();
        if (isValidSkillName(fromRef)) return fromRef;
    }
    if (episode.skill_name && isValidSkillName(String(episode.skill_name))) {
        return String(episode.skill_name).trim();
    }
    const projectSegment = asciiSlugify(episode.project_id || 'brainbase');
    const summarySlug = asciiSlugify(episode.summary);
    if (!summarySlug) return null;  // summary \u304c\u65e5\u672c\u8a9e\u4e3b\u4f53\u306a\u3089 ASCII \u90e8\u5206\u304c\u7a7a \u2192 skill \u5316\u3057\u306a\u3044
    const combined = `${projectSegment ? projectSegment + '-' : ''}${summarySlug}`
        .slice(0, SKILL_NAME_MAX).replace(/-+$/g, '');
    return isValidSkillName(combined) ? combined : null;
}

// YAML 値に特殊文字（`:`, `#`, `&`, `*`, `?`, `|`, `<`, `>`, `=`, `!`, `%`, `@`,
// `` ` ``, 改行, 先頭/末尾の空白）が含まれる場合は double quote で囲む。
// 含まないキーは plain で出力（読みやすさ優先）。
function yamlQuote(value: unknown) {
    const text = String(value ?? '');
    const needsQuote = /[:#&*?|<>=!%@`\n]|^\s|\s$/.test(text)
        || text.startsWith('-') || text === '';
    if (!needsQuote) return text;
    return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

function truncate(value: string, max = 120) {
    if (!value) return '';
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function getEpisodeText(episode: LearningEpisode) {
    return [
        episode.summary,
        flattenEvidence(episode.evidence),
        ...toArray(episode.skill_refs),
        ...toArray(episode.wiki_refs)
    ].join(' ').toLowerCase();
}

export function classifyWikiDocumentType(episode: LearningEpisode) {
    const refs = toArray(episode.wiki_refs);
    if (refs.length > 0) {
        const prefix = refs[0].split('/')[0];
        if (['architecture', 'specs', 'stories', 'decisions', 'spikes'].includes(prefix)) {
            return prefix;
        }
    }

    const text = getEpisodeText(episode);
    for (const rule of WIKI_ROUTE_RULES) {
        if (countKeywords(text, rule.keywords) > 0) {
            return rule.docType;
        }
    }

    return 'architecture';
}

export function shouldCreateSkillCandidate(episode: LearningEpisode) {
    // 品質ゲート（必須）: ASCII kebab の skill 名を導出できること
    if (!deriveSkillSlug(episode)) return false;
    // 品質ゲート（必須）: 実行手順という最小内容があること（明示 skill_refs がある場合は免除）
    const gateEvidence = episode.evidence || {};
    const gateSteps = typeof gateEvidence.proposed_steps === 'string' ? gateEvidence.proposed_steps.trim() : '';
    if (gateSteps.length < SKILL_MIN_STEPS_CHARS && toArray(episode.skill_refs).length === 0) return false;

    // --- 従来の昇格シグナル ---
    const hint = episode.promotion_hint || 'auto';
    if (hint === 'skill' || hint === 'both') return true;
    if (toArray(episode.skill_refs).length > 0) return true;

    const evidence = episode.evidence || {};
    if (typeof evidence.proposed_steps === 'string' && evidence.proposed_steps.trim()) {
        return true;
    }

    return countKeywords(getEpisodeText(episode), SKILL_SIGNAL_KEYWORDS) > 0;
}

export function shouldCreateWikiCandidate(episode: LearningEpisode) {
    const hint = episode.promotion_hint || 'auto';
    if (hint === 'wiki' || hint === 'both') return true;
    if (toArray(episode.wiki_refs).length > 0) return true;

    const evidence = episode.evidence || {};
    if (typeof evidence.proposed_rule === 'string' && evidence.proposed_rule.trim()) {
        return true;
    }

    if (countKeywords(getEpisodeText(episode), WIKI_SIGNAL_KEYWORDS) > 0) {
        return true;
    }

    return shouldCreateSkillCandidate(episode);
}

export function deriveCanonicalWikiTargetRef(episode: LearningEpisode, docType = classifyWikiDocumentType(episode)) {
    const refs = toArray(episode.wiki_refs);
    if (refs.length > 0) return refs[0];
    return `${docType}/${slugify(episode.summary)}`;
}

export function deriveSkillTargetRef(episode: LearningEpisode) {
    const refs = toArray(episode.skill_refs);
    if (refs.length > 0) return refs[0];
    const slug = deriveSkillSlug(episode);
    if (!slug) {
        throw new Error(`Cannot derive ASCII skill name for episode: ${truncate(episode.summary, 60)}`);
    }
    return `.claude/skills/${slug}/SKILL.md`;
}

export function buildWikiCandidateContent(episode: LearningEpisode, targetRef: string, docType = classifyWikiDocumentType(episode)) {
    return [
        `# ${truncate(episode.summary, 60)}`,
        '',
        '## Summary',
        episode.summary,
        '',
        '## Type',
        `- ${docType}`,
        '',
        '## Rule',
        episode.evidence?.proposed_rule || 'Reusable learning promoted from review evidence.',
        '',
        '## Evidence',
        `- source_type: ${episode.source_type}`,
        `- outcome: ${episode.outcome}`,
        `- target_path: ${targetRef}`,
        '',
        '## Notes',
        flattenEvidence(episode.evidence) || 'No additional notes.'
    ].join('\n');
}

export function buildSkillCandidateContent(episode: LearningEpisode, wikiTargetRef: string, targetRef = deriveSkillTargetRef(episode)) {
    const rawName = targetRef.split('/').slice(-2, -1)[0] || slugify(episode.summary);
    // codex skill loader の 64 文字上限を満たすよう保守的に切る
    const skillName = rawName.slice(0, 64);
    const description = truncate(episode.summary, 100);
    const proposedSteps = episode.evidence?.proposed_steps;

    return [
        '---',
        `name: ${yamlQuote(skillName)}`,
        `description: ${yamlQuote(description)}`,
        '---',
        '',
        `# ${skillName}`,
        '',
        '## Trigger',
        `- Use when this pattern appears: ${episode.summary}`,
        '',
        '## Steps',
        ...(typeof proposedSteps === 'string' && proposedSteps.trim()
            ? proposedSteps.trim().split('\n').map((line) => line.trim() ? `- ${line.trim().replace(/^-+\s*/, '')}` : null).filter(Boolean)
            : [
                '- Confirm the linked wiki guidance first.',
                '- Execute the corrective workflow consistently.',
                '- Record any new deviations as fresh learning episodes.'
            ]),
        '',
        '## Guardrails',
        '- Do not override the linked wiki rule.',
        '- Escalate if the current case contradicts the wiki guidance.',
        '',
        '## Linked Wiki',
        `- ${wikiTargetRef}`,
        '',
        '## Source',
        `- Promoted from ${episode.source_type} / ${episode.outcome}`
    ].join('\n');
}
