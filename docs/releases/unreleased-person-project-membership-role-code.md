# Person project membership `role_code` removed — unreleased

**Breaking change.** The next release removes `role_code` from the person
project membership projection. Roles and responsibilities are read only from
`raci_assignment`; a `person -> project` `member_of` edge now means membership
and visibility only. Published npm packages through `0.52.45` are unchanged.
Publication requires separate approval.

## Removed public surface

| Kind | Name | Note |
|---|---|---|
| type field | `PersonProjectMembership.role_code` | Removed from the exported type in `src/sources/graph-project-roles.ts` and its declaration in `dist/` |
| MCP response field | `project_memberships[].role_code` | No longer present in the person response; `member_of.payload.role_code` is no longer read, set or used as a sort key |

## Consumers checked (2026-12-22)

The OSS repository no longer reads `project_memberships[].role_code`.
External consumers (MCP clients, custom UIs) should check for reads of
`role_code` on `project_memberships` before upgrading.

## Migration

Read the role from the person's `raci_assignment` records (`role`, `roleCode`,
`authorityScope`). Do not infer a role from a membership entry; a membership
with no active RACI assignment means the role is unassigned.

Version: shipped as the `0.52.46` Candidate, which follows this repository's
convention of recording breaking removals in `docs/releases/` without a minor
bump while the line is still `0.52.x` candidates (see
`unreleased-remove-slack-channel-transcript-intake.md`).

No npm publication or deployment is included.
