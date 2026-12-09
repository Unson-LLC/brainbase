import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AntigravityHookOptions } from './antigravity-judgment-hook.js';
import { canonicalFilePath, canonicalRepositoryIdentifier, REGISTRATION_ID } from './judgment-hook-config-identity.js';

export const ANTIGRAVITY_HOOK_CONFIG_SCHEMA = 'brainbase-antigravity-judgment-hook-v1';

export interface AntigravityHookTimeoutsMs {
  PreInvocation?: number;
  PreToolUse?: number;
  PostToolUse?: number;
  Stop?: number;
}

export interface AntigravityHookConfig {
  schema_version: typeof ANTIGRAVITY_HOOK_CONFIG_SCHEMA;
  /** Base URL of the hosted MCP serving `host/judgment/hook` (path prefix such as `/runtime-mcp` is preserved). */
  origin: string;
  /** Optional explicit hook endpoint URL (overrides `origin` + `host/judgment/hook`). */
  endpoint?: string;
  /** Origin of the Brainbase API the person logged in to via `brainbase login`. */
  login_server: string;
  /** Sent as `x-brainbase-project-code`. Required for non-git workspaces. */
  project_code?: string;
  /** Allow auditing non-git directories when `project_code` is configured. */
  allow_non_git?: boolean;
  /** Optional canonical directory prefixes allowed for auditing (canary & scope control). */
  cwd_prefixes?: string[];
  /** Optional audited repositories allowlist (`host/owner/name`). */
  repositories?: string[];
  /** Registration identity tying this config to one Antigravity `hooks.json` entry. */
  registration: { id: string; settings: string };
  /** Optional per-event HTTP timeout overrides in milliseconds. */
  timeouts_ms?: AntigravityHookTimeoutsMs;
}

export type AntigravityHookPayload = Record<string, unknown>;
export type AntigravityHookOutput = Record<string, unknown>;

const MAX_CONFIG_TIMEOUT_MS = 60_000;

export function brainbaseHome(env: NodeJS.ProcessEnv): string {
  return join(env.HOME || homedir(), '.brainbase');
}

export function defaultAntigravityHookConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.BRAINBASE_ANTIGRAVITY_JUDGMENT_HOOK_CONFIG?.trim()
    || join(brainbaseHome(env), 'antigravity-judgment-hook.json');
}

/** Fail-open stdout contract per Antigravity lifecycle event. */
export function antigravityFailOpenOutput(eventName: unknown): AntigravityHookOutput {
  if (eventName === 'Stop') return { decision: '' };
  if (eventName === 'PreToolUse') return { decision: 'allow' };
  return {};
}

function parseTimeouts(raw: unknown): AntigravityHookTimeoutsMs | undefined | null {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const result: AntigravityHookTimeoutsMs = {};
  for (const key of ['PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop'] as const) {
    if (record[key] === undefined) continue;
    const value = record[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_CONFIG_TIMEOUT_MS) {
      return null;
    }
    result[key] = Math.trunc(value);
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function readAntigravityHookConfig(path: string): AntigravityHookConfig | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  return parseAntigravityHookConfig(text);
}

/** Parses an Antigravity hook config from JSON text, or null if unusable. */
export function parseAntigravityHookConfig(text: string): AntigravityHookConfig | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const value = parsed as Partial<AntigravityHookConfig> | null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.schema_version !== ANTIGRAVITY_HOOK_CONFIG_SCHEMA) return null;
  if (typeof value.origin !== 'string' || !value.origin.trim()) return null;
  if (typeof value.login_server !== 'string' || !value.login_server.trim()) return null;
  if (value.endpoint !== undefined && (typeof value.endpoint !== 'string' || !value.endpoint.trim())) return null;
  if (value.allow_non_git !== undefined && typeof value.allow_non_git !== 'boolean') return null;

  let repositories: string[] | undefined;
  if (value.repositories !== undefined) {
    if (!Array.isArray(value.repositories)) return null;
    repositories = [];
    for (const entry of value.repositories) {
      const normalized = typeof entry === 'string' ? canonicalRepositoryIdentifier(entry) : null;
      if (!normalized) return null;
      repositories.push(normalized);
    }
  }

  let cwdPrefixes: string[] | undefined;
  if (value.cwd_prefixes !== undefined) {
    if (!Array.isArray(value.cwd_prefixes)) return null;
    cwdPrefixes = [];
    for (const entry of value.cwd_prefixes) {
      if (typeof entry !== 'string' || !entry.trim()) return null;
      cwdPrefixes.push(canonicalFilePath(entry.trim()));
    }
  }

  const timeouts = parseTimeouts(value.timeouts_ms);
  if (timeouts === null) return null;

  const registration = value.registration as Partial<AntigravityHookConfig['registration']> | undefined;
  if (!registration || typeof registration.id !== 'string' || !REGISTRATION_ID.test(registration.id)
    || typeof registration.settings !== 'string' || !registration.settings) {
    return null;
  }

  return {
    schema_version: ANTIGRAVITY_HOOK_CONFIG_SCHEMA,
    origin: value.origin.trim(),
    ...(value.endpoint ? { endpoint: value.endpoint.trim() } : {}),
    login_server: value.login_server.trim(),
    registration: { id: registration.id, settings: registration.settings },
    ...(typeof value.project_code === 'string' && value.project_code.trim()
      ? { project_code: value.project_code.trim() } : {}),
    ...(value.allow_non_git !== undefined ? { allow_non_git: value.allow_non_git } : {}),
    ...(cwdPrefixes !== undefined ? { cwd_prefixes: cwdPrefixes } : {}),
    ...(repositories !== undefined ? { repositories } : {}),
    ...(timeouts !== undefined ? { timeouts_ms: timeouts } : {}),
  };
}

/** Handles one Antigravity lifecycle hook event and fails open on errors. */
export async function handleAntigravityJudgmentHook(
  payload: AntigravityHookPayload,
  options: AntigravityHookOptions = {},
): Promise<AntigravityHookOutput> {
  const env = options.env ?? process.env;
  const eventName = payload?.hookEventName;
  try {
    if (env.BRAINBASE_ANTIGRAVITY_JUDGMENT_HOOK === 'disabled') {
      return antigravityFailOpenOutput(eventName);
    }
    const configPath = resolve(options.configPath ?? defaultAntigravityHookConfigPath(env));
    const config = readAntigravityHookConfig(configPath);
    if (!config) return antigravityFailOpenOutput(eventName);
    if (options.registrationId !== config.registration.id) {
      return antigravityFailOpenOutput(eventName);
    }
    const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
    if (!conversationId) return antigravityFailOpenOutput(eventName);

    const { dispatchAntigravityJudgmentHook } = await import('./antigravity-judgment-hook.js');
    return await dispatchAntigravityJudgmentHook(payload, eventName, conversationId, config, configPath, env, options);
  } catch {
    return antigravityFailOpenOutput(eventName);
  }
}
