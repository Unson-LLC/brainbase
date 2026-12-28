export type PackAccessMode = 'read_write' | 'read_only';

/**
 * Snapshot of the four access axes (P8/P13). Anything missing is treated as read-only.
 * `project_pack_modes` is keyed by `${project_id}:${owner_pack_id}`.
 */
export interface PackAccessSnapshot {
  component_modes?: Readonly<Record<string, PackAccessMode>>;
  pack_modes?: Readonly<Record<string, PackAccessMode>>;
  module_modes?: Readonly<Record<string, PackAccessMode>>;
  project_pack_modes?: Readonly<Record<string, PackAccessMode>>;
}

/** The record being written: which component, which pack and module own it, and where it lives. */
export interface PackAccessTarget {
  component_id: string;
  owner_pack_id: string;
  owner_module_id: string;
  project_id: string;
}

function axisIsReadWrite(axis: unknown, key: unknown): boolean {
  if (typeof key !== 'string' || key.length === 0) return false;
  if (typeof axis !== 'object' || axis === null || Array.isArray(axis)) return false;
  if (!Object.prototype.hasOwnProperty.call(axis, key)) return false;
  return (axis as Record<string, unknown>)[key] === 'read_write';
}

/**
 * Effective access for one record. Returns `read_write` only when the component, the
 * owner pack, the owner module, and the project-pack pair are all `read_write`.
 * Any missing, unknown, or malformed value yields `read_only` (fail-closed).
 * Pure: it reads the snapshot and never changes it.
 */
export function evaluateEffectivePackAccessMode(snapshot: PackAccessSnapshot, target: PackAccessTarget): PackAccessMode {
  if (typeof snapshot !== 'object' || snapshot === null) return 'read_only';
  if (typeof target !== 'object' || target === null) return 'read_only';
  const { component_id, owner_pack_id, owner_module_id, project_id } = target;
  if (typeof project_id !== 'string' || project_id.length === 0) return 'read_only';
  if (typeof owner_pack_id !== 'string' || owner_pack_id.length === 0) return 'read_only';

  const allReadWrite =
    axisIsReadWrite(snapshot.component_modes, component_id) &&
    axisIsReadWrite(snapshot.pack_modes, owner_pack_id) &&
    axisIsReadWrite(snapshot.module_modes, owner_module_id) &&
    axisIsReadWrite(snapshot.project_pack_modes, `${project_id}:${owner_pack_id}`);
  return allReadWrite ? 'read_write' : 'read_only';
}
