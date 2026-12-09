import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { describe, expect, it } from "vitest";

const script = resolve("scripts/cloudflare-profile.mjs");
const accountId = "11111111111111111111111111111111";

async function fixture(options: { whoamiAccount?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "cloudflare-profile-"));
  const profiles = join(root, "profiles");
  const calls = join(root, "calls.jsonl");
  const wrangler = join(root, "fake-wrangler.mjs");
  await mkdir(profiles);
  await writeFile(
    join(profiles, "org-a.json"),
    JSON.stringify({ wranglerProfile: "org-a", accountId, wranglerBin: wrangler }),
  );
  await writeFile(
    wrangler,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), env: {
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  token: process.env.CLOUDFLARE_API_TOKEN ?? null
} }) + "\\n");
if (process.argv.includes("whoami")) console.log("account ${options.whoamiAccount ?? accountId}");
`,
  );
  await chmod(wrangler, 0o755);
  return { root, profiles, calls };
}

function invoke(profiles: string, args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: profiles,
    encoding: "utf8",
    env: {
      ...process.env,
      BRAINBASE_CLOUDFLARE_PROFILE_DIR: profiles,
      ...extraEnv,
    },
  });
}

describe("cloudflare-profile", () => {
  it("passes the selected native profile and account while removing inherited tokens", async () => {
    const context = await fixture();
    const result = invoke(
      context.profiles,
      ["org-a", "--", "deployments", "list"],
      { CLOUDFLARE_API_TOKEN: "must-not-leak" },
    );

    expect(result.status).toBe(0);
    const call = JSON.parse((await readFile(context.calls, "utf8")).trim());
    expect(call.args).toEqual(["--profile", "org-a", "deployments", "list"]);
    expect(call.env).toEqual({ accountId, token: null });
  });

  it("rejects a conflicting account before Wrangler starts", async () => {
    const context = await fixture();
    const config = join(context.root, "wrangler.toml");
    await writeFile(config, `account_id = "22222222222222222222222222222222"\n`);

    const result = invoke(context.profiles, ["org-a", "--", "deploy", "--config", config]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("account mismatch");
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects an account declaration it cannot verify", async () => {
    const context = await fixture();
    const config = join(context.root, "wrangler.toml");
    await writeFile(config, `account_id = env.CLOUDFLARE_ACCOUNT_ID\n`);

    const result = invoke(context.profiles, ["org-a", "--", "deploy", "--config", config]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot verify account_id");
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("runs named-profile login without writing credentials to the profile", async () => {
    const context = await fixture();
    const result = invoke(context.profiles, ["org-a", "login"]);

    expect(result.status).toBe(0);
    const call = JSON.parse((await readFile(context.calls, "utf8")).trim());
    expect(call.args).toEqual(["auth", "create", "org-a"]);
  });

  it("doctor verifies that the authenticated profile can see the expected account", async () => {
    const context = await fixture();
    const result = invoke(context.profiles, ["org-a", "doctor"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("authentication: available");
    expect(result.stdout).toContain("account: ...111111");
    expect(result.stdout).not.toContain(accountId);
    const calls = (await readFile(context.calls, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).args);
    expect(calls).toHaveLength(3);
    expect(calls[0][0]).toBe("auth");
    expect(calls[0][1]).toBe("activate");
    expect(calls[0][2]).toBe("org-a");
    expect(calls[1]).toEqual(["--cwd", calls[0][3], "whoami"]);
    expect(calls[2]).toEqual(["auth", "deactivate", calls[0][3]]);
  });

  it("doctor fails when named authentication cannot see the expected account", async () => {
    const context = await fixture({ whoamiAccount: "33333333333333333333333333333333" });
    const result = invoke(context.profiles, ["org-a", "doctor"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot see the expected Cloudflare account");
  });

  it("rejects credential fields in a local profile", async () => {
    const context = await fixture();
    await writeFile(
      join(context.profiles, "org-a.json"),
      JSON.stringify({
        wranglerProfile: "org-a",
        accountId,
        apiToken: "do-not-store-this",
      }),
    );

    const result = invoke(context.profiles, ["org-a", "doctor"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("credentials are not allowed");
    expect(result.stderr).not.toContain("do-not-store-this");
  });

  it("rejects an attempt to override the wrapper-owned profile", async () => {
    const context = await fixture();
    const result = invoke(context.profiles, ["org-a", "--", "whoami", "--profile", "other"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("wrapper owns profile selection");
  });
});

const cfAuthEnvKeys = [
  "CLOUDFLARE_API_TOKEN",
  "CF_API_TOKEN",
  "CLOUDFLARE_API_KEY",
  "CF_API_KEY",
  "CLOUDFLARE_EMAIL",
  "CF_EMAIL",
  "CF_API_EMAIL",
  "CF_ACCOUNT_ID",
];
const secretToken = "tok_must_never_be_printed_0123456789";
const secretEmail = "operator@example.invalid";

async function cfFixture(
  options: {
    whoamiAccount?: string;
    whoamiProfile?: string;
    cfProfile?: string;
    whoamiExit?: number;
    whoamiJson?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "cloudflare-profile-cf-"));
  const profiles = join(root, "profiles");
  const project = join(root, "project");
  const calls = join(root, "calls.jsonl");
  const cf = join(root, "fake-cf.mjs");
  await mkdir(profiles);
  await mkdir(project);
  await writeFile(
    join(profiles, "org-a.json"),
    JSON.stringify({
      wranglerProfile: "org-a",
      accountId,
      cfBin: cf,
      ...(options.cfProfile ? { cfProfile: options.cfProfile } : {}),
    }),
  );
  await writeFile(
    cf,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const keys = ${JSON.stringify(cfAuthEnvKeys)};
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), env: {
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? null,
  authProfile: process.env.CLOUDFLARE_AUTH_PROFILE ?? null,
  leaked: keys.filter((key) => process.env[key] !== undefined)
} }) + "\\n");
if (process.argv.includes("whoami") && ${JSON.stringify(options.whoamiJson ?? false)}) {
  console.log(JSON.stringify({ profile: ${JSON.stringify(options.whoamiProfile ?? options.cfProfile ?? "org-a")}, email: "${secretEmail}", accounts: [{ id: "${options.whoamiAccount ?? accountId}" }] }));
  process.exit(${options.whoamiExit ?? 0});
}
if (process.argv.includes("whoami")) {
  console.log("profile: ${options.whoamiProfile ?? options.cfProfile ?? "org-a"}");
  console.log("email: ${secretEmail}");
  console.log("token: ${secretToken}");
  console.log("account: ${options.whoamiAccount ?? accountId}");
  console.error("debug account ${options.whoamiAccount ?? accountId} for ${secretEmail}");
  process.exit(${options.whoamiExit ?? 0});
}
`,
  );
  await chmod(cf, 0o755);
  return { root, profiles, project, calls };
}

function invokeIn(cwd: string, profiles: string, args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, BRAINBASE_CLOUDFLARE_PROFILE_DIR: profiles, ...extraEnv },
  });
}

async function readCalls(path: string) {
  return (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

const leakingEnv = Object.fromEntries(cfAuthEnvKeys.map((key) => [key, secretToken]));

describe("cloudflare-profile cf 1.0", () => {
  it("runs cf with the wrapper-owned profile, account, and auth profile", async () => {
    const context = await cfFixture();
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "deploy", "--dry-run"]);

    expect(result.status).toBe(0);
    const [call] = await readCalls(context.calls);
    expect(call.args).toEqual(["--profile=org-a", "deploy", "--dry-run"]);
    expect(call.env.accountId).toBe(accountId);
    expect(call.env.authProfile).toBe("org-a");
  });

  it("uses cfProfile when it differs from the Wrangler profile", async () => {
    const context = await cfFixture({ cfProfile: "org-a-cf" });
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "auth", "whoami"]);

    expect(result.status).toBe(0);
    const [call] = await readCalls(context.calls);
    expect(call.args).toEqual(["--profile=org-a-cf", "auth", "whoami"]);
    expect(call.env.authProfile).toBe("org-a-cf");
  });

  // Negative model 1: the caller cannot choose another profile.
  it.each([
    ["--profile", "other"],
    ["--profile=other"],
  ])("rejects a caller-supplied profile (%s)", async (...flag) => {
    const context = await cfFixture();
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "deploy", ...flag]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("wrapper owns profile selection");
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  // Negative model 2: no directory binding outside the wrapper.
  it("rejects cf auth activate", async () => {
    const context = await cfFixture();
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "auth", "activate", "org-a"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cf auth activate is not allowed");
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  // Negative model 3: inherited credentials never reach cf.
  it.each([
    ["cf", "--", "auth", "list"],
    ["cf-login"],
    ["cf-doctor"],
  ])("removes every inherited auth variable for %s", async (...args) => {
    const context = await cfFixture();
    const result = invokeIn(context.project, context.profiles, ["org-a", ...args], {
      ...leakingEnv,
      CLOUDFLARE_AUTH_PROFILE: "other",
      CLOUDFLARE_ACCOUNT_ID: "22222222222222222222222222222222",
    });

    expect(result.status).toBe(0);
    const calls = await readCalls(context.calls);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.env.leaked).toEqual([]);
      // Negative model 4: the selected account and auth profile always win.
      expect(call.env.accountId).toBe(accountId);
      expect(call.env.authProfile).toBe("org-a");
    }
  });

  it("cf-login creates the named cf profile", async () => {
    const context = await cfFixture({ cfProfile: "org-a-cf" });
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf-login"]);

    expect(result.status).toBe(0);
    const [call] = await readCalls(context.calls);
    expect(call.args).toEqual(["auth", "create", "org-a-cf"]);
  });

  // Negative model 5: a config for another account stops before cf starts.
  it.each([
    ["cloudflare.config.ts", `export default { accountId: "22222222222222222222222222222222" };\n`],
    ["wrangler.toml", `account_id = "22222222222222222222222222222222"\n`],
    ["wrangler.jsonc", `{ "account_id": "22222222222222222222222222222222" }\n`],
  ])("rejects a mismatched account in %s", async (name, source) => {
    const context = await cfFixture();
    await writeFile(join(context.project, name), source);

    for (const action of [["cf", "--", "deploy"], ["cf-doctor"]]) {
      const result = invokeIn(context.project, context.profiles, ["org-a", ...action]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("account mismatch");
    }
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a mismatched cloudflare.config.ts passed with --config", async () => {
    const context = await cfFixture();
    const config = join(context.root, "cloudflare.config.ts");
    await writeFile(config, `export default { accountId: '22222222222222222222222222222222' };\n`);

    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "deploy", "--config", config]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("account mismatch");
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a cloudflare.config.ts accountId it cannot verify", async () => {
    const context = await cfFixture();
    await writeFile(join(context.project, "cloudflare.config.ts"), `export default { accountId: pickAccount() };\n`);

    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "deploy"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot verify accountId");
  });

  it("accepts a matching literal or the wrapper-set CLOUDFLARE_ACCOUNT_ID", async () => {
    const context = await cfFixture();
    await writeFile(
      join(context.project, "cloudflare.config.ts"),
      `export const a = { accountId: "${accountId}" };\nexport const b = { accountId: process.env.CLOUDFLARE_ACCOUNT_ID };\n`,
    );

    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "deploy"]);

    expect(result.status).toBe(0);
  });

  // Negative model 6: cf-doctor shows only the last six characters of the account.
  it("cf-doctor masks the account and never prints credentials or email", async () => {
    const context = await cfFixture();
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf-doctor"], leakingEnv);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("cf profile: org-a");
    expect(result.stdout).toContain("account: ...111111");
    expect(result.stdout).toContain("authentication: available");
    for (const output of [result.stdout, result.stderr]) {
      expect(output).not.toContain(accountId);
      expect(output).not.toContain(secretToken);
      expect(output).not.toContain(secretEmail);
    }
    const [call] = await readCalls(context.calls);
    expect(call.args).toEqual(["--profile=org-a", "auth", "whoami"]);
  });

  it.each([
    [{ whoamiAccount: "33333333333333333333333333333333" }, "cannot see the expected Cloudflare account"],
    [{ whoamiProfile: "org-b" }, "profile other than the expected one"],
    [{ whoamiExit: 1 }, "cf named authentication is unavailable"],
    [{ whoamiProfile: "org-b", whoamiJson: true }, "profile other than the expected one"],
    [{ whoamiProfile: "org-a.other" }, "profile other than the expected one"],
  ])("cf-doctor fails closed without echoing cf output (%o)", async (options, message) => {
    const context = await cfFixture(options);
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf-doctor"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    for (const output of [result.stdout, result.stderr]) {
      expect(output).not.toContain(accountId);
      expect(output).not.toContain(options.whoamiAccount ?? accountId);
      expect(output).not.toContain(secretToken);
      expect(output).not.toContain(secretEmail);
    }
  });

  it("cf-doctor accepts the JSON whoami output for the expected profile", async () => {
    const context = await cfFixture({ whoamiJson: true });
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf-doctor"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("authentication: available");
    expect(result.stdout).not.toContain(secretEmail);
  });

  // Negative model 7 (review P1-1): any accountId form that is not a whole literal or
  // the wrapper-set environment variable fails closed before cf starts.
  const otherAccount = "22222222222222222222222222222222";
  it.each([
    ["double-quoted key", `export default { "accountId": "${otherAccount}" };\n`, "account mismatch"],
    ["single-quoted key", `export default { 'accountId': '${otherAccount}' };\n`, "account mismatch"],
    ["shorthand property", `const accountId = "${otherAccount}";\nexport default { accountId };\n`, "cannot verify accountId"],
    ["property assignment", `const config = {};\nconfig.accountId = "${otherAccount}";\nexport default config;\n`, "cannot verify accountId"],
    [
      "expression after the environment variable",
      `export default { accountId: process.env.CLOUDFLARE_ACCOUNT_ID ? "${otherAccount}" : "${accountId}" };\n`,
      "cannot verify accountId",
    ],
    [
      "environment fallback",
      `export default { accountId: process.env.CLOUDFLARE_ACCOUNT_ID || pickAccount() };\n`,
      "cannot verify accountId",
    ],
    ["literal concatenation", `export default { accountId: "${accountId}" + suffix };\n`, "cannot verify accountId"],
    [
      "lower-case literal padding a later expression",
      `// accountid: "${accountId}"\nexport default { accountId: pickAccount() };\n`,
      "cannot verify accountId",
    ],
    ["computed key alias", `export default { [\`accountId\`]: pickAccount() };\n`, "cannot verify accountId"],
  ])("rejects an unverifiable cloudflare.config.ts accountId (%s)", async (_name, source, message) => {
    const context = await cfFixture();
    await writeFile(join(context.project, "cloudflare.config.ts"), source);

    for (const action of [["cf", "--", "deploy"], ["cf-doctor"]]) {
      const result = invokeIn(context.project, context.profiles, ["org-a", ...action]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stderr).not.toContain(otherAccount);
    }
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("accepts quoted keys, trailing comments, and the bracket environment form when they match", async () => {
    const context = await cfFixture();
    await writeFile(
      join(context.project, "cloudflare.config.mjs"),
      `export const a = { "accountId": "${accountId.toUpperCase()}", name: "x" };\n` +
        `export const b = {\n  accountId: process.env["CLOUDFLARE_ACCOUNT_ID"] // set by the wrapper\n};\n`,
    );

    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "deploy"]);

    expect(result.status).toBe(0);
  });

  // Negative model 8 (review P1-2): every explicit --config is checked by file type,
  // and a type that cannot be checked stops before cf starts.
  it.each([
    ["staging.config.ts", `export default { accountId: "${otherAccount}" };\n`, "account mismatch"],
    ["cloudflare.prod.config.cjs", `module.exports = { accountId: "${otherAccount}" };\n`, "account mismatch"],
    ["deploy.config.mts", `export default { accountId: pickAccount() };\n`, "cannot verify accountId"],
    ["deploy.yaml", `account_id: ${otherAccount}\n`, "unsupported config file type"],
  ])("rejects an explicit non-default config %s", async (name, source, message) => {
    const context = await cfFixture();
    const config = join(context.root, name);
    await writeFile(config, source);

    for (const flag of [["--config", config], [`--config=${config}`], ["-c", config]]) {
      for (const action of [["cf", "--", "deploy", ...flag], ["cf-doctor", ...flag]]) {
        const result = invokeIn(context.project, context.profiles, ["org-a", ...action]);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(message);
      }
    }
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("checks every --config when several are passed", async () => {
    const context = await cfFixture();
    const good = join(context.root, "good.toml");
    const bad = join(context.root, "bad.toml");
    await writeFile(good, `account_id = "${accountId}"\n`);
    await writeFile(bad, `account_id = "${otherAccount}"\n`);

    for (const args of [
      ["--config", good, "--config", bad],
      ["--config", bad, "--config", good],
      [`--config=${good}`, "-c", bad],
    ]) {
      const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "deploy", ...args]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("account mismatch");
    }
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([["--config="], ["--config"], ["-c"]])("rejects an empty config path (%s)", async (flag) => {
    const context = await cfFixture();
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "deploy", flag]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("requires a path");
    await expect(readFile(context.calls, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("accepts several matching configs of different types", async () => {
    const context = await cfFixture();
    const toml = join(context.root, "a.toml");
    const ts = join(context.root, "staging.config.ts");
    await writeFile(toml, `account_id = "${accountId}"\n`);
    await writeFile(ts, `export default { accountId: "${accountId}" };\n`);

    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "--", "deploy", "--config", toml, "-c", ts]);

    expect(result.status).toBe(0);
    const [call] = await readCalls(context.calls);
    expect(call.args).toEqual(["--profile=org-a", "deploy", "--config", toml, "-c", ts]);
  });

  it.each([["CF_API_TOKEN"], ["CF_API_KEY"], ["CF_EMAIL"], ["CF_API_EMAIL"]])(
    "rejects the legacy credential key %s in a profile",
    async (key) => {
      const context = await cfFixture();
      await writeFile(
        join(context.profiles, "org-a.json"),
        JSON.stringify({ wranglerProfile: "org-a", accountId, [key]: secretToken }),
      );

      const result = invokeIn(context.project, context.profiles, ["org-a", "cf-doctor"]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("credentials are not allowed");
      expect(result.stderr).not.toContain(secretToken);
    },
  );

  it("rejects an unsafe cfProfile name", async () => {
    const context = await cfFixture();
    await writeFile(
      join(context.profiles, "org-a.json"),
      JSON.stringify({ wranglerProfile: "org-a", accountId, cfProfile: "../escape" }),
    );

    const result = invokeIn(context.project, context.profiles, ["org-a", "cf-doctor"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cfProfile must be a safe profile name");
  });

  it("requires -- before cf arguments", async () => {
    const context = await cfFixture();
    const result = invokeIn(context.project, context.profiles, ["org-a", "cf", "deploy"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cf arguments must follow --");
  });
});
