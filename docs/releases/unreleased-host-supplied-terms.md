# Search term equivalents and run receipt sources supplied by the host — unreleased

Unreleased; publish needs separate approval. The latest npm release is 0.52.72,
which still has the built-in values. The release that first ships this change
must call it out as a breaking change and choose its version accordingly.

## Changed public surface

| Kind | Name | Note |
|---|---|---|
| package export | `@unson/brainbase-mcp/run-receipt` | The default `source.type` values are now `mana`, `codex_automations`, `github_actions`, `openryoko`, `openclaw` and `orca`. One source that used to be built in is no longer accepted by default: `normalizeRunReceipt` rejects it with `unsupported_source_type` until the host adds it. `RunReceiptSourceType` also accepts other strings, so an exhaustive `switch` on it needs a default branch. |
| package export | `@unson/brainbase-mcp/indexer` | No search term equivalents are built in. A query finds another spelling of a name only when the host supplies it, or when the entity itself has it as an alias. An invalid `BRAINBASE_TERM_EQUIVALENTS` throws while the module loads. |

`readSourceTypes` and `readTermEquivalents` are added to the same exports.

## Settings for the host

Set these in the environment of every process that loads the package, before
upgrading, if the host relied on a built-in value.

```sh
# Comma-separated names, added to the defaults.
BRAINBASE_RUN_RECEIPT_SOURCE_TYPES='sample_runner,other_runner'

# JSON object: a term and the other spellings to search for with it.
BRAINBASE_TERM_EQUIVALENTS='{"sampleco":["サンプル社"],"サンプル社":["sampleco"]}'
```

- `BRAINBASE_RUN_RECEIPT_SOURCE_TYPES`: each name matches
  `^[a-z][a-z0-9_]{0,63}$`. It is read on every `normalizeRunReceipt` call, and
  an invalid name throws there.
- `BRAINBASE_TERM_EQUIVALENTS`: it is read once, when the module loads, so
  restart the process after a change. Equivalents apply in one direction; list
  each spelling as its own term to search both ways. Terms are compared after
  NFKC, lower-casing and collapsing spaces. An empty term, or two terms that are
  the same after that, is an error instead of one replacing the other.

Without the settings, the package still starts. Only the searches and receipts
that depended on the old built-in values change.

No npm publication, version bump or deployment is included.
