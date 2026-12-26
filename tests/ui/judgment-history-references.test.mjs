import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as history from '../../ui/judgment-history.js';
import * as references from '../../ui/judgment-history/references.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('judgment history references module', () => {
  it('keeps the 16 public exports of judgment-history.js unchanged', () => {
    expect(Object.keys(history).sort()).toEqual([
      'JUDGMENT_HISTORY_UI_CONTRACT_VERSION',
      'JUDGMENT_HISTORY_WRITE_MODES',
      'aggregateJudgmentHistory',
      'createJudgmentFeedbackAction',
      'createJudgmentHistoryUI',
      'deriveJudgmentHistory',
      'describeJudgmentBasis',
      'isUnsummarizedJudgmentRow',
      'judgmentHistorySurfaceScope',
      'judgmentReferenceKind',
      'missingJudgmentReasonText',
      'missingJudgmentSummaryText',
      'normalizeJudgmentHistoryHome',
      'parseJudgmentFrameUsage',
      'partitionJudgmentHistoryRows',
      'projectJudgmentHistory',
    ]);
    expect(history.JUDGMENT_HISTORY_UI_CONTRACT_VERSION).toBe('brainbase.judgment-history-ui.v1');
    expect(history.projectJudgmentHistory).toBe(history.aggregateJudgmentHistory);
    expect(history.deriveJudgmentHistory).toBe(history.aggregateJudgmentHistory);
  });

  it('re-exports the basis helpers from the new module by identity', () => {
    expect(history.describeJudgmentBasis).toBe(references.describeJudgmentBasis);
    expect(history.judgmentReferenceKind).toBe(references.judgmentReferenceKind);
    expect(history.parseJudgmentFrameUsage).toBe(references.parseJudgmentFrameUsage);
  });

  it('reads the reference kind from the record or the Graph id prefix', () => {
    expect(references.judgmentReferenceKind({ kind: 'objective', ref: 'phi_1' })).toBe('objective');
    expect(references.judgmentReferenceKind({ ref: 'fnd_unson_model_1' })).toBe('model');
    expect(references.judgmentReferenceKind({ id: 'phi_2' })).toBe('philosophy');
    expect(references.judgmentReferenceKind({ ref: 'unknown_1' })).toBeNull();
    expect(references.referenceKindLabel({ ref: 'obj_1' })).toBe('目的');
    expect(references.referenceKindLabel({ ref: 'x' })).toBe('その他の参照');
    expect(references.referenceLabel({ id: 'a', label: 'a' })).toBe('');
    expect(references.referenceLabel({ id: 'a', label: ' 名前 ' })).toBe('名前');
    expect(references.personalMemoryExcerpt(`  ${'あ'.repeat(61)}  `)).toBe(`${'あ'.repeat(60)}…`);
  });

  it('moves the reference renderers out of judgment-history.js and shares one kit module identity', () => {
    const screen = read('../../ui/judgment-history.js');
    const moved = read('../../ui/judgment-history/references.js');
    expect(screen).toContain("from './judgment-history/references.js'");
    for (const name of ['appendJudgmentBasis', 'appendReferenceList', 'makeReferenceSummary', 'appendOwnerJudgment', 'describeJudgmentBasis']) {
      expect(screen).not.toContain(`function ${name}(`);
      expect(moved).toContain(`export function ${name}(`);
    }
    expect(screen).not.toContain('const REFERENCE_KIND_LABELS');
    expect(moved).toContain("from '../workspace-kit.js?capability=workspace-skeleton-v1'");
    expect(screen).toContain("from './workspace-kit.js?capability=workspace-skeleton-v1'");
    expect(moved).toContain("from './normalize.js'");
  });
});
