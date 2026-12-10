# Cloudflare CLI organization profile wrapper

## Background

An operator may run more than one Cloudflare organization from the same machine,
each with its own account. They must not depend on whichever Wrangler or `cf` login
happened to be active most recently.

`cf` 1.0 (the Cloudflare CLI, now generally available) keeps its profiles in a
different directory from Wrangler and uses its own OAuth client, so a Wrangler login
is not shared with `cf`. `cf` also lets API-token variables, a directory binding
(`cf auth activate`), and `CLOUDFLARE_AUTH_PROFILE` choose the identity. The wrapper
must keep the same fail-closed guarantees for `cf` as for Wrangler.

## Acceptance Criteria

1. Every Wrangler invocation names a local Brainbase profile explicitly.
2. A profile binds a Wrangler named-auth profile to one expected Cloudflare Account ID.
3. A conflicting `account_id` in `wrangler.toml`, `wrangler.json`, or `wrangler.jsonc`
   fails before Wrangler is started.
4. Inherited API-token and legacy global-key variables cannot silently override the
   selected OAuth profile.
5. Login and read-only diagnosis are available without storing credentials in this
   repository or in the profile file.
6. The wrapper can be composed with `wrangler-tail-bounded` for bounded log tails.
7. The Wrangler commands (`login`, `doctor`, `--`) behave exactly as before `cf`
   support was added.
8. `cf-login`, `cf-doctor`, and `cf --` use the same profile file. `cfProfile` names the
   `cf` profile and defaults to `wranglerProfile`.
9. Every `cf` run gets `--profile=<cfProfile>`, `CLOUDFLARE_AUTH_PROFILE=<cfProfile>`,
   and `CLOUDFLARE_ACCOUNT_ID=<accountId>` from the wrapper. A caller-supplied
   `--profile` and `cf auth activate` are refused.
10. API-token, global-key, email, and `CF_ACCOUNT_ID` variables (current and legacy
    names) are removed before `cf` starts.
11. A different literal `accountId` in `cloudflare.config.ts`, or a different
    `account_id` in `wrangler.*`, stops `cf` before it starts. An `accountId` that is
    neither a literal nor `process.env.CLOUDFLARE_ACCOUNT_ID` cannot be verified and
    also stops it.
12. `cf-doctor` prints only the last six characters of the Account ID and never prints
    a token, email address, or the full Account ID.

## Verification

- `npx vitest run tests/cloudflare-profile.test.ts`
- `git diff --check`
