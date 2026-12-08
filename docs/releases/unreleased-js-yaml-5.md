# js-yaml 5.5.0 for the config parser — unreleased

Unreleased; publish needs separate approval.

- The runtime dependency `js-yaml` moves from `^4.1.1` (locked 4.3.2) to
  `^5.5.0` (locked 5.5.0). js-yaml 5 has no default ESM export, so
  `@unson/brainbase-mcp/config-parser` now imports the named `load` family and
  uses the types bundled with js-yaml. The local `src/js-yaml.d.ts` shim is
  removed; it was not part of the published package.
- `ConfigParser` keeps the js-yaml 4 loading contract for `config.yml` and the
  Slack YAML files. Empty, whitespace-only and comment-only files still load as
  an empty value and fall back to the existing defaults. Merge keys (`<<`),
  timestamps, `!!binary`, `!!omap`, `!!pairs`, `!!set` and complex mapping keys
  load with the same values as js-yaml 4. Syntax errors, duplicated keys and
  multiple documents still mark `config.yml` as `invalid`.
- Known differences from js-yaml 4: a binary integer such as `0b101` loads as a
  string instead of a number, `-0` loads as `-0` instead of `0`, and an explicit
  `!!null ""` loads as `null` instead of failing. No `ConfigParser` field uses
  these forms.
