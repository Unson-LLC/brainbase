#!/bin/sh
# Run the Digital Twin suite, and optionally the brainbase-organization WorkOS client on both connection paths,
# inside a network namespace where only loopback is up. Both runs also carry the in-process loopback guard
# (Vitest setupFiles, and `node --import` for the organization client). strace records every network system
# call (trace=%network) in the same run; any connect, sendto, sendmsg or sendmmsg to an address other than
# 127.0.0.0/8 or ::1 fails the check. Run after `npm ci` and `npm run build`: nothing here needs the network.
#
#   sh scripts/digital-twin/netns-check.sh [--org-repo <brainbase-organization checkout> --org-ref <commit>]
#
# --org-ref is required with --org-repo and is resolved to a full commit SHA, which the log records.
#
# CI: not wired into a workflow yet. Repository hygiene allows only listed workflow files, and the self-hosted
# runners refuse unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns=1). Run it by hand
# on a host that allows them.
#
# Exit 0: all passed with zero non-loopback attempts. 1: a test failed or an outbound attempt was seen.
# 2: this host cannot create an unprivileged user and network namespace (the log says which permission is missing).
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
org_repo=''
org_ref=''
while [ $# -gt 0 ]; do
  case $1 in
    --org-repo) org_repo=$2; shift 2 ;;
    --org-ref) org_ref=$2; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 64 ;;
  esac
done
if [ -n "$org_repo" ] && [ -z "$org_ref" ]; then echo "netns-check: --org-repo needs a fixed --org-ref" >&2; exit 64; fi
out=${DIGITAL_TWIN_NETNS_OUT:-$(mktemp -d)}
mkdir -p "$out"
echo "netns-check: output in $out"
echo "netns-check: brainbase $(git -C "$root" rev-parse HEAD)"

for tool in unshare ip strace node; do
  command -v "$tool" >/dev/null || { echo "netns-check: missing $tool" >&2; exit 2; }
done
if ! unshare -rn true 2>"$out/unshare.err"; then
  echo "netns-check: cannot create a user and network namespace:" >&2
  cat "$out/unshare.err" >&2
  for knob in /proc/sys/kernel/apparmor_restrict_unprivileged_userns /proc/sys/kernel/unprivileged_userns_clone /proc/sys/user/max_user_namespaces; do
    [ -r "$knob" ] && echo "  $knob = $(cat "$knob")" >&2
  done
  echo "netns-check: needs unprivileged user namespaces (on Ubuntu 23.10+: kernel.apparmor_restrict_unprivileged_userns=0," >&2
  echo "  or an AppArmor profile that grants 'userns' to $(command -v unshare)), or CAP_SYS_ADMIN for this runner user." >&2
  exit 2
fi

org_dir=''
if [ -n "$org_repo" ]; then
  # Copy the unmodified organization client at a fixed ref. Only git objects are read; the checkout is not changed.
  org_dir="$out/org-client"
  rev=$(git -C "$org_repo" rev-parse --verify "$org_ref^{commit}")
  mkdir -p "$org_dir/organization-auth/providers" "$org_dir/organization-server"
  for file in auth-provider-registry.js google-registration.js providers/slack-auth-provider.js providers/workos-auth-provider.js; do
    git -C "$org_repo" show "$rev:packages/organization-auth/$file" > "$org_dir/organization-auth/$file"
  done
  {
    echo "const text = (v) => typeof v === 'string' ? v.trim() : ''; const WORKOS_AUTH_ACTION_MEMBERSHIP_TIMEOUT_MS = 2000; const MAX_MEMBERSHIP_PAGES = 20;"
    git -C "$org_repo" show "$rev:packages/organization-server/workos-auth-action-route.js" \
      | awk '/^export function createWorkosOrganizationMembershipsReader/{p=1} p{print} p&&/^}$/{exit}'
  } > "$org_dir/organization-server/memberships-reader.js"
  echo '{"type":"module"}' > "$org_dir/package.json"
  echo "netns-check: organization client from $org_repo at $rev"
fi

# Inside the namespace: bring loopback up, prove the outside is unreachable, then run under strace.
status=0
unshare -rn sh -c '
  set -eu
  ip link set lo up
  ip -o link show | grep -v " lo:" && { echo "netns-check: unexpected interface" >&2; exit 1; }
  cd "$1"
  strace -f -qq -e trace=%network -o "$2/network.trace" \
    node node_modules/vitest/vitest.mjs run tests/digital-twin --maxWorkers=1 > "$2/vitest.log" 2>&1
  if [ -n "$3" ]; then
    strace -f -qq -e trace=%network -o "$2/org-client.trace" \
      node --import ./scripts/digital-twin/loopback-guard.register.mjs \
        scripts/digital-twin/org-client-smoke.mjs "$1/dist" "$3" > "$2/org-client.log" 2>&1
  fi
' netns-check "$root" "$out" "$org_dir" || status=$?
tail -5 "$out/vitest.log"
[ -n "$org_dir" ] && cat "$out/org-client.log"
[ "$status" -eq 0 ] || { echo "netns-check: run failed with $status" >&2; exit 1; }

node -e '
  const { readFileSync, existsSync } = require("node:fs");
  const loopback = address => /^127\./.test(address) || address === "::1" || /^::ffff:127\./.test(address);
  const sending = /^\d+\s+(connect|sendto|sendmsg|sendmmsg)\(/;
  const addresses = /inet_addr\("([^"]+)"\)|inet_pton\(AF_INET6?, "([^"]+)"/g;
  let calls = 0, ipCalls = 0, sockets = 0; const outside = [];
  for (const file of process.argv.slice(1)) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (/^\d+\s+socket\(AF_INET6?,/.test(line)) sockets += 1;
      if (!sending.test(line)) continue;
      calls += 1;
      const found = [...line.matchAll(addresses)].map(match => match[1] ?? match[2]);
      if (found.length) ipCalls += 1;
      if (found.some(address => !loopback(address))) outside.push(line.trim());
    }
  }
  console.log(`netns-check: ${sockets} IP sockets, ${calls} connect/send calls, ${ipCalls} with an IP address, ${outside.length} outside loopback`);
  if (outside.length) { console.error(outside.join("\n")); process.exit(1); }
' "$out/network.trace" "$out/org-client.trace"
