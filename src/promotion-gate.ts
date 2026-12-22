import { scan } from './pii-scanner.js';

type Findings = ReturnType<typeof scan>['findings'];

export type PromotionContentAssessment =
  | { verdict: 'blocked' | 'needs_redaction'; findings: Findings }
  | { verdict: 'clear'; findings: Findings };

/** Evaluate the exact text proposed for promotion, including replacement text after redaction. */
export function assessPromotionContent(body: string): PromotionContentAssessment {
  const { block, review, findings } = scan(body);
  if (block) return { verdict: 'blocked', findings };
  if (review) return { verdict: 'needs_redaction', findings };
  return { verdict: 'clear', findings };
}

export { PromotionGateService, CandidateRedactionRequiredError, resolveGraphWriteType, CATALOG_SUBJECT_TYPES } from './promotion-gate-service.js';
