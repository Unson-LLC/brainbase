import {
  CANONICAL_TASK_EXECUTION_MODES,
  DEFAULT_CANONICAL_TASK_EXECUTION_MODE,
  isCanonicalTaskExecutionMode,
  type CanonicalTaskExecutionMode,
  type ExecutionMode,
} from './canonical-task-contract.js';

export {
  CANONICAL_TASK_EXECUTION_MODES,
  DEFAULT_CANONICAL_TASK_EXECUTION_MODE,
  isCanonicalTaskExecutionMode,
  type CanonicalTaskExecutionMode,
  type ExecutionMode,
};

export const EXECUTION_MODES = CANONICAL_TASK_EXECUTION_MODES;
export const DEFAULT_EXECUTION_MODE: ExecutionMode = DEFAULT_CANONICAL_TASK_EXECUTION_MODE;
export const TASK_EXECUTION_MODES: Set<string> = new Set(CANONICAL_TASK_EXECUTION_MODES);
export const isExecutionMode = isCanonicalTaskExecutionMode;

/** New tasks default to agent_executable; invalid values return null. */
export function normalizeExecutionModeForCreate(value: unknown): CanonicalTaskExecutionMode | null {
  if (value === undefined) return DEFAULT_CANONICAL_TASK_EXECUTION_MODE;
  return isCanonicalTaskExecutionMode(value) ? value : null;
}

/** Updates omitted keep the stored mode; invalid values return null. */
export function normalizeExecutionModeForUpdate(value: unknown): CanonicalTaskExecutionMode | null | undefined {
  if (value === undefined) return undefined;
  return isCanonicalTaskExecutionMode(value) ? value : null;
}

/** Stored rows without a valid mode read back as the additive default. */
export function normalizeStoredExecutionMode(value: unknown): CanonicalTaskExecutionMode {
  return isCanonicalTaskExecutionMode(value) ? value : DEFAULT_CANONICAL_TASK_EXECUTION_MODE;
}

export function omitDefaultExecutionModeForFingerprint(mode: unknown): boolean {
  return mode === undefined || mode === DEFAULT_CANONICAL_TASK_EXECUTION_MODE;
}
