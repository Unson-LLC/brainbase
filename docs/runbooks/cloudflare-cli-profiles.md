# Cloudflare CLI profiles

Use `scripts/cloudflare-profile.mjs` when operating more than one Cloudflare
organization from the same machine. It selects a Wrangler named-auth profile and
checks the intended Account ID before starting Wrangler or `cf` 1.0.

## One-time setup

Wrangler 4 or newer is required because the wrapper uses named authentication
profiles.

```bash
mkdir -p ~/.brainbase/cloudflare/profiles
chmod 700 ~/.brainbase/cloudflare/profiles
cp scripts/setup/cloudflare-profile.example.json \
  ~/.brainbase/cloudflare/profiles/org-a.json
cp scripts/setup/cloudflare-profile.example.json \
  ~/.brainbase/cloudflare/profiles/org-b.json
chmod 600 ~/.brainbase/cloudflare/profiles/*.json
```

Set `wranglerProfile` and `accountId` in each JSON file. Do not put an API token,
global API key, email address, or other credential in these files. Wrangler owns the
OAuth credentials for its named profiles.

Optionally install a local command:

```bash
ln -sfn "$PWD/scripts/cloudflare-profile.mjs" ~/.local/bin/cloudflare-profile
```

## Login and diagnosis

Create or refresh each named Wrangler login explicitly:

```bash
cloudflare-profile org-a login
cloudflare-profile org-b login
```

Check the current directory's Wrangler config and named authentication without
changing Cloudflare resources:

```bash
cloudflare-profile org-a doctor
cloudflare-profile org-b doctor --config /path/to/wrangler.toml
```

`doctor` prints only profile names, a shortened Account ID, the checked config path,
and authentication availability. It does not print credentials.

## Run Wrangler

Put all Wrangler arguments after `--`:

```bash
cloudflare-profile org-a -- deployments list --config /path/to/wrangler.toml
cloudflare-profile org-b -- tail --config /path/to/wrangler.jsonc
```

For production log tails, keep the existing bounded-tail safety wrapper outside the
profile wrapper:

```bash
wrangler-tail-bounded --duration 10m -- \
  cloudflare-profile org-a -- tail --config /path/to/wrangler.toml
```

The wrapper refuses a config containing any Account ID different from the selected
profile. It also removes inherited API-token and global-key environment variables so
they cannot override the selected OAuth identity. CI and non-interactive API-token
authentication remain separate from this interactive operator wrapper.

## Use `cf` 1.0

`cf` (installed with `npm install --global cf@latest`) stores its profiles in its own
config directory and uses its own OAuth client. A Wrangler login is not reused, so log
in once per alias for `cf` as well.

Add `cfProfile` to a profile file when the `cf` profile name should differ from
`wranglerProfile`; otherwise the Wrangler profile name is used. `cfBin` (or
`BRAINBASE_CF_BIN`) overrides the `cf` executable.

```bash
cloudflare-profile org-a cf-login
cloudflare-profile org-a cf-doctor
cloudflare-profile org-a cf-doctor --config /path/to/cloudflare.config.ts
cloudflare-profile org-a cf -- deploy
```

`cf` chooses an identity in this order: `--profile`, `CLOUDFLARE_AUTH_PROFILE`, a
directory bound with `cf auth activate`, then `default`. API-token variables override
all of them. The wrapper therefore:

- removes `CLOUDFLARE_API_TOKEN`, `CF_API_TOKEN`, `CLOUDFLARE_API_KEY`, `CF_API_KEY`,
  `CLOUDFLARE_EMAIL`, `CF_EMAIL`, `CF_API_EMAIL`, and `CF_ACCOUNT_ID`;
- sets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_AUTH_PROFILE` from the profile;
- adds `--profile=<cfProfile>` itself, and refuses a caller-supplied `--profile` and
  `cf auth activate`, so no directory is bound to a profile behind its back;
- refuses to start when `cloudflare.config.ts` declares a different literal
  `accountId` or `wrangler.*` declares a different `account_id`. Use a quoted literal
  or `process.env.CLOUDFLARE_ACCOUNT_ID` as the whole property value; anything else
  (shorthand, `config.accountId = ...`, a fallback expression, even a comment that
  mentions `accountId`) cannot be verified and stops the run;
- checks every `--config` / `-c` it is given. `.ts`/`.js` files are checked as
  `cloudflare.config.*` whatever their name, `.toml`/`.json`/`.jsonc` as Wrangler
  configs, and any other file type is refused.

`cf-doctor` prints the alias, the `cf` profile, the last six characters of the Account
ID, the checked config paths, and whether authentication is available. It never prints
`cf auth whoami` output, so tokens, email addresses, and the full Account ID stay hidden.

### Searching `cf` commands

`cf` asks agents to use `cf cli search <words>` instead of walking nested `--help`.
Search only for command words such as `deploy` or `auth`. Never put an organization
name, Account ID, zone, or domain in a search query.
