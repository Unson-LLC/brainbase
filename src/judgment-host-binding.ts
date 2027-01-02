/**
 * The resolver adapter binding accepted by the Judgment Host, and the runtime pairs a
 * trusted connection may present. Both come from consumer code only: they are never
 * inferred from a receipt, hook input, or free-form environment text.
 */

/** One runtime version and manifest digest pair a trusted connection may present. */
export interface JudgmentAcceptedRuntime {
  runtime_version: string;
  manifest_digest: string;
}

/**
 * The resolver adapter binding accepted by the Host. The adapter identity is
 * supplied by the Host configuration and is never inferred from a receipt.
 */
export interface JudgmentHostBinding {
  adapter_id: string;
  adapter_version: string;
  status: 'managed';
  enforcement_level: 'host_contract';
  /**
   * Runtime pairs accepted for this non-default binding, matched exactly on both fields.
   * When omitted only the built-in portable runtime is accepted; when given the portable
   * runtime is not added. Not allowed on the default `brainbase-local` binding.
   */
  acceptedRuntimes?: readonly JudgmentAcceptedRuntime[];
}

export const DEFAULT_HOST_BINDING: JudgmentHostBinding = Object.freeze({
  adapter_id: 'brainbase-local',
  adapter_version: '1',
  status: 'managed',
  enforcement_level: 'host_contract'
});

function configInvalid(): Error {
  return new Error('judgment_host_binding_config_invalid');
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function normalizeAcceptedRuntimes(value: unknown, defaultBinding: boolean): readonly JudgmentAcceptedRuntime[] | undefined {
  if (value === undefined) return undefined;
  if (defaultBinding || !Array.isArray(value) || value.length === 0) throw configInvalid();
  const versions = new Set<string>();
  return Object.freeze(value.map((item: unknown) => {
    const entry = plainRecord(item);
    if (!entry
      || Object.keys(entry).sort().join(',') !== 'manifest_digest,runtime_version'
      || typeof entry.runtime_version !== 'string'
      || entry.runtime_version.trim().length === 0
      || typeof entry.manifest_digest !== 'string'
      || !/^[a-f0-9]{64}$/u.test(entry.manifest_digest)
      || versions.has(entry.runtime_version)) {
      throw configInvalid();
    }
    versions.add(entry.runtime_version);
    return Object.freeze({ runtime_version: entry.runtime_version, manifest_digest: entry.manifest_digest });
  }));
}

/** Validates a configured binding. Keeps `acceptedRuntimes` so every later check sees the same list. */
export function normalizeExpectedHostBinding(value: JudgmentHostBinding | undefined): JudgmentHostBinding {
  const candidate = value === undefined ? DEFAULT_HOST_BINDING : plainRecord(value);
  if (!candidate
    || typeof candidate.adapter_id !== 'string'
    || candidate.adapter_id.trim().length === 0
    || typeof candidate.adapter_version !== 'string'
    || candidate.adapter_version.trim().length === 0
    || candidate.status !== 'managed'
    || candidate.enforcement_level !== 'host_contract') {
    throw configInvalid();
  }
  const acceptedRuntimes = normalizeAcceptedRuntimes(
    candidate.acceptedRuntimes,
    candidate.adapter_id === DEFAULT_HOST_BINDING.adapter_id
  );
  return {
    adapter_id: candidate.adapter_id,
    adapter_version: candidate.adapter_version,
    status: 'managed',
    enforcement_level: 'host_contract',
    ...(acceptedRuntimes ? { acceptedRuntimes } : {})
  };
}

/**
 * The single runtime check shared by new receipts, stored turns, prior receipts, and Stop.
 * `binding` must already be normalized; `portable` is used only when no list is configured.
 */
export function isAcceptedRuntime(
  receipt: { runtime_version?: unknown; manifest_digest?: unknown },
  binding: JudgmentHostBinding,
  portable: JudgmentAcceptedRuntime
): boolean {
  return (binding.acceptedRuntimes ?? [portable]).some((pair) => receipt.runtime_version === pair.runtime_version
    && receipt.manifest_digest === pair.manifest_digest);
}
