export const CONSTRAINT_FRAME_CAPABILITY = 'judgment.frame.constraint';
export const LEGACY_JUDGMENT_FRAME_KINDS = Object.freeze(['philosophy', 'objective', 'model'] as const);
export const JUDGMENT_FRAME_KINDS = Object.freeze([...LEGACY_JUDGMENT_FRAME_KINDS, 'constraint'] as const);
export type JudgmentFrameKind = typeof JUDGMENT_FRAME_KINDS[number];
export type JudgmentFrameRole = 'constraint' | 'criterion' | 'prediction';

/** Each kind is used in exactly one way inside an option evaluation. */
export const JUDGMENT_FRAME_ROLE_BY_KIND: Readonly<Record<JudgmentFrameKind, JudgmentFrameRole>> = Object.freeze({
  philosophy: 'constraint',
  objective: 'criterion',
  model: 'prediction',
  constraint: 'constraint',
});
