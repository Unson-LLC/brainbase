# Graph maintenance: same-organization cross-project lines — unreleased

Unreleased; the version is chosen when the release gate (all checks, a
different-company model review, formal verification) has passed. Not part of
any published version yet.

## What changes

`applyGraphOperations` / `buildGraphPlan` (`upsert_edge`) accept two more
cross-project lines. Both already exist in Ontology 2.2.0; the Ontology is not
changed.

| rel_type | from | to |
|---|---|---|
| `related_to` | `org`, external, `reference_scope: same_organization`, active | `project`, in the plan's project, active |
| `depends_on` | `project`, in the plan's project, active | `app`, external, `reference_scope: same_organization`, active |

- A `related_to` edge is stored under the local project's `project_code`; a
  `depends_on` edge under the from-project's.
- Reverse direction, other rel types, a `related_to` start that is not an
  `org`, a `depends_on` target that is not an `app` (product / project /
  initiative), another organization's reference and retired endpoints are
  refused as before (`edge endpoint project scope mismatch` / `Unknown entity`).
  Messages carry only the id the caller supplied, never the counterpart's name
  or payload, and a missing id reads the same as an inaccessible one.
- `retire_edge` and `delete_edge` (revert) work on these edges unchanged.
- Existing exceptions (`uses_app`, `owned_by`, `accountable_for`, `member_of`,
  decision owner) and the `merge_entities` / `normalize_merged_lifecycle`
  same-project checks are unchanged.

Loading the external endpoints with organization / permission filtering
(and refusing directory-only connections) stays with the host service.
