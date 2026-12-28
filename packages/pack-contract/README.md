# pack-contract

Shared boundary contract for domain packs (`pack_manifest.v1`). A domain pack is pure declarative data. This package holds the types and the pure functions that check it. Nothing here runs I/O or keeps state.

| Export | What it does |
|---|---|
| `PackManifestV1` and related types | The manifest shape: ontology additions, modules, bot template references, company questions, data boundary, and eval gate. |
| `validatePackManifestV1(input)` | Fail-closed validation. It reports every problem with a code and a path. It rejects unknown top-level fields, billing, pricing, and seat keys anywhere (D-114), overclaims in Japanese text, an empty `limitation_notice_ja`, seeds that are not human-approved candidates, and question owners other than `ceo` or `gm`. |
| `composeOntologyLayers(core, packs, orgOverrides)` | Deterministic Core → packs → organization composition. An override may only strengthen a boundary (P6). Organization customizations are kept across pack updates, and any conflicts are returned in a structured list (P7). |
| `detectP12ScopeCollisions(existing, candidate)` | Finds cross-pack collisions on one organization and component in all three directions. Claims from the same pack never collide. |
| `evaluateEffectivePackAccessMode(snapshot, target)` | Returns `read_write` only when the component, owner pack, owner module, and project-pack axes are all `read_write`. Anything else gives `read_only` (P8/P13). |

## Limits

These checks cover only the declared shape and a fixed list of words and keys. They do not prove that free text holds no sensitive data. They also do not replace the database and API checks that enforce the same rules at runtime.

## Verify

```bash
npx vitest run tests/unit/pack-contract/
npx tsc -p packages/pack-contract/tsconfig.json
```
