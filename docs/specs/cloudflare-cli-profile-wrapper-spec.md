# Cloudflare CLI organization profile wrapper spec

## Story

Let an operator choose a Cloudflare organization identity explicitly, for both
Wrangler and `cf` 1.0, and stop before execution when the project configuration
targets another account.

## Invariants

- INV-1: Profile aliases and profile files are explicit; there is no implicit default.
- INV-2: OAuth credentials remain owned by Wrangler and `cf`. Tokens, keys, and email
  addresses are not accepted in the Brainbase profile JSON.
- INV-3: A declared account mismatch fails closed before invoking Wrangler or `cf`.
- INV-4: The wrapper never prints credential values, email addresses, or a full
  Account ID.
- INV-5: The wrapper alone selects the `cf` profile. Callers cannot pass `--profile`
  or bind a directory with `cf auth activate`.

## Contracts

- C-1: Profiles live outside repositories under
  `~/.brainbase/cloudflare/profiles/<alias>.json` by default.
- C-2: A profile contains `wranglerProfile` and `accountId`, plus optional
  `wranglerBin`, `cfProfile`, and `cfBin`. `cfProfile` defaults to `wranglerProfile`
  and must be a safe profile name. `cfBin` defaults to `BRAINBASE_CF_BIN`, then `cf`.
- C-3: `cloudflare-profile <alias> login` runs Wrangler's named-profile login flow.
- C-4: `cloudflare-profile <alias> doctor [--config <path>]` validates the profile,
  account binding, Wrangler availability, and named authentication.
- C-5: `cloudflare-profile <alias> -- <wrangler arguments...>` runs Wrangler with the
  selected native profile and expected account ID.
- C-6: `cloudflare-profile <alias> cf-login` runs `cf auth create <cfProfile>`.
- C-7: `cloudflare-profile <alias> cf-doctor [--config <path>]` checks `wrangler.*` and
  `cloudflare.config.*`, then runs `cf --profile=<cfProfile> auth whoami` and requires
  the expected account to be visible. When `whoami` reports a profile, it must be
  `cfProfile`. Only the alias, `cf` profile, last six Account ID characters, checked
  config paths, and authentication availability are printed.
- C-8: `cloudflare-profile <alias> cf -- <cf arguments...>` runs
  `cf --profile=<cfProfile> <cf arguments...>`.
- C-8a: `cf --` and `cf-doctor` check every `--config`, `--config=`, `-c`, and `-c=`
  value; an empty value is an error. `.ts`/`.mts`/`.cts`/`.js`/`.mjs`/`.cjs` files use
  the `cloudflare.config.*` rules whatever their name, `.toml`/`.json`/`.jsonc` use the
  Wrangler rules, and any other type fails closed.
- C-8b: In a `cloudflare.config.*` file every mention of `accountId` (any letter case)
  must be `accountId: "<32-hex>"` (key optionally quoted) or
  `accountId: process.env.CLOUDFLARE_ACCOUNT_ID` (or the bracket form), with nothing
  after the value but an optional line comment and `,`, `;`, or `}`. Every other form
  (shorthand, assignment, trailing expressions, comments) fails closed.
- C-9: Every `cf` run removes `CLOUDFLARE_API_TOKEN`, `CF_API_TOKEN`,
  `CLOUDFLARE_API_KEY`, `CF_API_KEY`, `CLOUDFLARE_EMAIL`, `CF_EMAIL`, `CF_API_EMAIL`,
  and `CF_ACCOUNT_ID`, and sets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_AUTH_PROFILE`.

## Scenarios

- S-1: An `org-a` profile executes `whoami` with `--profile org-a` and the expected
  `CLOUDFLARE_ACCOUNT_ID`.
- S-2: Another organization's config passed to the `org-a` profile is rejected without
  starting Wrangler.
- S-3: A missing, malformed, or credential-bearing profile is rejected.
- S-4: Inherited Cloudflare API-token variables are removed before OAuth execution.
- S-5: `doctor` rejects a named authentication that cannot see the expected account.
- S-6: `cf -- deploy --profile other`, `--profile=other`, and `auth activate` are
  rejected without starting `cf`.
- S-7: A mismatched `cloudflare.config.ts` or `wrangler.*` is rejected by `cf --` and
  `cf-doctor` without starting `cf`.
- S-7a: Quoted keys, shorthand, assignment, and expressions after
  `process.env.CLOUDFLARE_ACCOUNT_ID` are rejected; a non-default-named `.ts`/`.js`
  config, a repeated `--config`, and an unsupported config type are all checked or
  rejected before `cf` starts.
- S-8: `cf-doctor` succeeds with a masked account even when `cf whoami` prints an email
  and token, and fails closed without echoing them.

## Verification

- V-1: Unit tests use fake Wrangler and `cf` processes and temporary profile/config
  directories.
- V-2: Tests prove both the successful argument/environment handoff and fail-closed
  paths without performing a real login or Cloudflare write.
