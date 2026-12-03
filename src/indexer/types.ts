import type { Decision } from '../entity-indexer.js';

export interface GraphEntityMetadata {
  organization_id?: string;
  tenant_id?: string;
}

export interface DecisionReviewPromise {
  review_at?: string;
  revisit_when?: string;
  owner?: string;
  success_metric?: string;
}

export interface GraphDecision extends Decision, GraphEntityMetadata {
  review_promise?: DecisionReviewPromise;
}
