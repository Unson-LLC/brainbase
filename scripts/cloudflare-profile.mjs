#!/usr/bin/env node

import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawn } from "node:child_process";

const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FORBIDDEN_PROFILE_KEYS = new Set([
  "apiToken",
  "apiKey",
  "email",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_EMAIL",
  "CF_API_TOKEN",
  "CF_API_KEY",
  "CF_EMAIL",
  "CF_API_EMAIL",
]);
// Removed before every Wrangler run. Kept as-is so the Wrangler path behaves exactly
// as before the cf 1.0 support was added.
const WRANGLER_AUTH_ENV_KEYS = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_EMAIL",
  "CF_API_TOKEN",
  "CF_API_KEY",
  "CF_API_EMAIL",
];
// Removed before every cf run. cf gives API-token variables (and their legacy CF_*
// names) priority over the saved profile, so any of them would silently replace the
// selected identity. CF_ACCOUNT_ID is removed so only the profile's account is visible.
const AUTH_ENV_KEYS = [
  "CLOUDFLARE_API_TOKEN",
  "CF_API_TOKEN",
  "CLOUDFLARE_API_KEY",
  "CF_API_KEY",
  "CLOUDFLARE_EMAIL",
  "CF_EMAIL",
  "CF_API_EMAIL",
  "CF_ACCOUNT_ID",
];
const CF_CONFIG_NAMES = [
  "cloudflare.config.ts",
  "cloudflare.config.mts",
  "cloudflare.config.cts",
  "cloudflare.config.js",
  "cloudflare.config.mjs",
  "cloudflare.config.cjs",
];

function usage() {
  return `Usage:
  cloudflare-profile <alias> login
  cloudflare-profile <alias> doctor [--config <path>]
  cloudflare-profile <alias> -- <wrangler arguments...>
  cloudflare-profile <alias> cf-login
  cloudflare-profile <alias> cf-doctor [--config <path>]
  cloudflare-profile <alias> cf -- <cf arguments...>

Profiles: ~/.brainbase/cloudflare/profiles/<alias>.json
Override directory with BRAINBASE_CLOUDFLARE_PROFILE_DIR.`;
}

function fail(message) {
  console.error(`cloudflare-profile: ${message}`);
  process.exitCode = 1;
}

function profilePath(alias) {
  const directory = process.env.BRAINBASE_CLOUDFLARE_PROFILE_DIR
    ? resolve(process.env.BRAINBASE_CLOUDFLARE_PROFILE_DIR)
    : join(homedir(), ".brainbase", "cloudflare", "profiles");
  return join(directory, `${alias}.json`);
}

async function loadProfile(alias) {
  if (!PROFILE_NAME.test(alias)) {
    throw new Error(`invalid profile alias: ${alias ?? "(missing)"}`);
  }

  const path = profilePath(alias);
  let parsed;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error(`profile not found: ${path}`);
    }
    throw new Error(`cannot read profile ${path}: ${error.message}`);
  }

  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new Error(`profile must be a JSON object: ${path}`);
  }
  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_PROFILE_KEYS.has(key)) {
      throw new Error(`credentials are not allowed in profile files (${key})`);
    }
  }
  if (!PROFILE_NAME.test(parsed.wranglerProfile ?? "")) {
    throw new Error("wranglerProfile is required and must be a safe profile name");
  }
  if (typeof parsed.accountId !== "string" || !/^[a-f0-9]{32}$/i.test(parsed.accountId)) {
    throw new Error("accountId is required and must be a 32-character Cloudflare Account ID");
  }
  if (parsed.wranglerBin !== undefined && typeof parsed.wranglerBin !== "string") {
    throw new Error("wranglerBin must be a string when provided");
  }
  if (parsed.cfProfile !== undefined && !PROFILE_NAME.test(parsed.cfProfile)) {
    throw new Error("cfProfile must be a safe profile name when provided");
  }
  if (parsed.cfBin !== undefined && typeof parsed.cfBin !== "string") {
    throw new Error("cfBin must be a string when provided");
  }

  return { ...parsed, path };
}

function configFromArgs(args) {
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--config" || value === "-c") {
      if (!args[index + 1]) throw new Error(`${value} requires a path`);
      return args[index + 1];
    }
    if (value.startsWith("--config=")) return value.slice("--config=".length);
  }
  return undefined;
}

async function defaultConfig() {
  for (const name of ["wrangler.jsonc", "wrangler.json", "wrangler.toml"]) {
    const candidate = resolve(name);
    try {
      await access(candidate, constants.R_OK);
      return candidate;
    } catch {
      // Try the next conventional name.
    }
  }
  return undefined;
}

function declaredAccountIds(source) {
  const ids = new Set();
  const patterns = [
    /(?:^|\n)\s*account_id\s*=\s*["']([a-f0-9]{32})["']/gi,
    /["']account_id["']\s*:\s*["']([a-f0-9]{32})["']/gi,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) ids.add(match[1].toLowerCase());
  }
  return [...ids];
}

async function validateConfig(profile, requestedPath) {
  const path = requestedPath ? resolve(requestedPath) : await defaultConfig();
  if (!path) return undefined;

  let source;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    throw new Error(`cannot read Wrangler config ${path}: ${error.message}`);
  }
  const expected = profile.accountId.toLowerCase();
  const declared = declaredAccountIds(source);
  if (/\baccount_id\b/i.test(source) && declared.length === 0) {
    throw new Error(`cannot verify account_id in ${basename(path)}; use a quoted literal Account ID`);
  }
  const mismatches = declared.filter((id) => id !== expected);
  if (mismatches.length > 0) {
    throw new Error(
      `account mismatch: ${basename(path)} declares an account other than profile '${profile.wranglerProfile}'`,
    );
  }
  return path;
}

// A cf config is TypeScript/JavaScript, so it is not parsed. Instead every mention of
// accountId (in any letter case) must be one of the two verifiable forms below, each
// ending the property. Anything else — shorthand, assignment, a computed or trailing
// expression, a comment — fails closed.
const CF_ACCOUNT_KEY = String.raw`(?:(["'])accountId\1|\baccountId)\s*:\s*`;
const CF_PROPERTY_END = String.raw`(?=[ \t]*(?:\/\/[^\n]*)?\s*(?:[,;}]|$))`;
const CF_LITERAL_ACCOUNT = new RegExp(
  String.raw`${CF_ACCOUNT_KEY}(["'\`])([a-fA-F0-9]{32})\2${CF_PROPERTY_END}`,
  "g",
);
// An accountId taken from CLOUDFLARE_ACCOUNT_ID is bound to the account the wrapper
// sets, so it is accepted when it is the whole value.
const CF_ENVIRONMENT_ACCOUNT = new RegExp(
  String.raw`${CF_ACCOUNT_KEY}process\.env(?:\.CLOUDFLARE_ACCOUNT_ID|\[\s*(["'])CLOUDFLARE_ACCOUNT_ID\2\s*\])${CF_PROPERTY_END}`,
  "g",
);

function cfConfigAccountIds(source) {
  const ids = new Set();
  const withoutLiterals = source.replace(CF_LITERAL_ACCOUNT, (_match, _key, _quote, id) => {
    ids.add(id.toLowerCase());
    return "";
  });
  const unverified = /accountid/i.test(withoutLiterals.replace(CF_ENVIRONMENT_ACCOUNT, ""));
  return { ids: [...ids], unverified };
}

async function validateCfConfigFile(profile, path) {
  let source;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    throw new Error(`cannot read cf config ${path}: ${error.message}`);
  }
  const expected = profile.accountId.toLowerCase();
  const { ids, unverified } = cfConfigAccountIds(source);
  if (ids.some((id) => id !== expected)) {
    throw new Error(
      `account mismatch: ${basename(path)} declares an account other than profile '${cfProfileName(profile)}'`,
    );
  }
  if (unverified) {
    throw new Error(
      `cannot verify accountId in ${basename(path)}; use accountId: "<32-character ID>" or process.env.CLOUDFLARE_ACCOUNT_ID`,
    );
  }
  return path;
}

async function firstReadable(names) {
  for (const name of names) {
    const candidate = resolve(name);
    try {
      await access(candidate, constants.R_OK);
      return candidate;
    } catch {
      // Try the next conventional name.
    }
  }
  return undefined;
}

const CF_SCRIPT_CONFIG = /\.[cm]?[jt]s$/i;
const WRANGLER_CONFIG = /\.(?:toml|json|jsonc)$/i;

// Every --config / -c is collected, because a CLI may honour any of them. An empty or
// missing path is an error rather than "no config".
function cfConfigsFromArgs(args) {
  const paths = [];
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    let path;
    if (value === "--config" || value === "-c") {
      path = args[index + 1];
      index += 1;
    } else if (value.startsWith("--config=") || value.startsWith("-c=")) {
      path = value.slice(value.indexOf("=") + 1);
    } else {
      continue;
    }
    if (!path) throw new Error(`${value.split("=")[0]} requires a path`);
    paths.push(path);
  }
  return paths;
}

// cf reads cloudflare.config.* and still understands wrangler.* projects, so both
// are checked. An explicit --config is checked by its extension; any other file type
// cannot be verified and fails closed.
async function validateCfConfigs(profile, requestedPaths) {
  if (requestedPaths.length > 0) {
    const checked = [];
    for (const requestedPath of requestedPaths) {
      const path = resolve(requestedPath);
      if (CF_SCRIPT_CONFIG.test(path)) checked.push(await validateCfConfigFile(profile, path));
      else if (WRANGLER_CONFIG.test(path)) checked.push(await validateConfig(profile, path));
      else throw new Error(`cannot verify account in ${basename(path)}; unsupported config file type`);
    }
    return checked;
  }
  const checked = [];
  const wrangler = await validateConfig(profile, undefined);
  if (wrangler) checked.push(wrangler);
  const cfConfig = await firstReadable(CF_CONFIG_NAMES);
  if (cfConfig) checked.push(await validateCfConfigFile(profile, cfConfig));
  return checked;
}

function cfProfileName(profile) {
  return profile.cfProfile || profile.wranglerProfile;
}

function cfBinary(profile) {
  return profile.cfBin || process.env.BRAINBASE_CF_BIN || "cf";
}

function cfEnvironment(profile) {
  const environment = { ...process.env };
  for (const key of AUTH_ENV_KEYS) delete environment[key];
  environment.CLOUDFLARE_ACCOUNT_ID = profile.accountId;
  environment.CLOUDFLARE_AUTH_PROFILE = cfProfileName(profile);
  return environment;
}

async function runCf(profile, args, options = {}) {
  const result = await run(cfBinary(profile), args, {
    ...options,
    env: cfEnvironment(profile),
  });
  if (result.signal) throw new Error(`cf terminated by signal ${result.signal}`);
  return result;
}

function rejectCfProfileOverride(args) {
  if (args.some((value) => value === "--profile" || value.startsWith("--profile="))) {
    throw new Error("do not pass --profile; the wrapper owns profile selection");
  }
  const authIndex = args.indexOf("auth");
  if (authIndex >= 0 && args.slice(authIndex + 1).includes("activate")) {
    throw new Error("cf auth activate is not allowed; it binds a directory to a profile outside the wrapper");
  }
}

// cf prints JSON when stdout is not a TTY and text otherwise; read the profile from
// either. A reported value that is not a whole safe profile name counts as a mismatch.
function reportedCfProfile(identity) {
  try {
    const parsed = JSON.parse(identity);
    if (parsed && typeof parsed === "object" && "profile" in parsed) {
      return typeof parsed.profile === "string" ? parsed.profile : "";
    }
  } catch {
    // Not JSON; fall back to the text form.
  }
  const match = /(?:^|[{,])\s*["']?profile["']?\s*[:=]\s*["']?([^"',}\s]*)/im.exec(identity);
  return match ? match[1] : undefined;
}

async function cfDoctor(alias, profile, args) {
  const checked = await validateCfConfigs(profile, cfConfigsFromArgs(args));
  const expectedProfile = cfProfileName(profile);
  const result = await runCf(profile, [`--profile=${expectedProfile}`, "auth", "whoami"], {
    capture: true,
  });
  if (result.code !== 0) throw new Error("cf named authentication is unavailable");
  const identity = result.stdout;
  if (!identity.toLowerCase().includes(profile.accountId.toLowerCase())) {
    throw new Error("authenticated cf profile cannot see the expected Cloudflare account");
  }
  const reportedProfile = reportedCfProfile(identity);
  if (reportedProfile !== undefined && reportedProfile !== expectedProfile) {
    throw new Error("cf authenticated with a profile other than the expected one");
  }
  // Never echo cf output: it can contain email addresses and full Account IDs.
  console.log(`profile: ${alias}`);
  console.log(`cf profile: ${expectedProfile}`);
  console.log(`account: ...${profile.accountId.slice(-6)}`);
  console.log(`config: ${checked.length > 0 ? checked.join(", ") : "none (account selected by environment)"}`);
  console.log("authentication: available");
}

function safeEnvironment(profile) {
  const environment = { ...process.env, CLOUDFLARE_ACCOUNT_ID: profile.accountId };
  for (const key of WRANGLER_AUTH_ENV_KEYS) delete environment[key];
  return environment;
}

function wranglerBinary(profile) {
  return profile.wranglerBin || process.env.BRAINBASE_WRANGLER_BIN || "wrangler";
}

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      env: options.env,
      stdio: options.capture ? ["inherit", "pipe", "pipe"] : "inherit",
    });
    let stdout = "";
    let stderr = "";
    if (options.capture) {
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
    }
    child.on("error", reject);
    child.on("close", (code, signal) => resolvePromise({ code, signal, stdout, stderr }));
  });
}

async function runWrangler(profile, args, options = {}) {
  const result = await run(wranglerBinary(profile), args, {
    ...options,
    env: safeEnvironment(profile),
  });
  if (result.signal) throw new Error(`Wrangler terminated by signal ${result.signal}`);
  return result;
}

async function inspectNamedProfile(profile) {
  const directory = await mkdtemp(join(tmpdir(), "cloudflare-profile-auth-"));
  let activated = false;
  try {
    const activation = await runWrangler(
      profile,
      ["auth", "activate", profile.wranglerProfile, directory],
      { capture: true },
    );
    if (activation.code !== 0) {
      throw new Error("Wrangler named authentication is unavailable");
    }
    activated = true;

    const result = await runWrangler(profile, ["--cwd", directory, "whoami"], { capture: true });
    if (result.code !== 0) throw new Error("Wrangler named authentication is unavailable");
    return result.stdout;
  } finally {
    if (activated) {
      await runWrangler(profile, ["auth", "deactivate", directory], { capture: true });
    }
    await rm(directory, { recursive: true, force: true });
  }
}

async function main() {
  const [alias, action, ...rest] = process.argv.slice(2);
  if (!alias || !action || ["-h", "--help", "help"].includes(alias)) {
    console.log(usage());
    return;
  }

  const profile = await loadProfile(alias);
  if (action === "login") {
    if (rest.length > 0) throw new Error("login does not accept additional arguments");
    const result = await runWrangler(profile, ["auth", "create", profile.wranglerProfile]);
    if (result.code !== 0) throw new Error(`Wrangler login failed with exit code ${result.code}`);
    return;
  }

  if (action === "doctor") {
    const config = await validateConfig(profile, configFromArgs(rest));
    const identity = await inspectNamedProfile(profile);
    if (!identity.toLowerCase().includes(profile.accountId.toLowerCase())) {
      throw new Error("authenticated profile cannot see the expected Cloudflare account");
    }
    console.log(`profile: ${alias}`);
    console.log(`wrangler profile: ${profile.wranglerProfile}`);
    console.log(`account: ...${profile.accountId.slice(-6)}`);
    console.log(`config: ${config ?? "none (account selected by environment)"}`);
    console.log("authentication: available");
    return;
  }

  if (action === "cf-login") {
    if (rest.length > 0) throw new Error("cf-login does not accept additional arguments");
    const result = await runCf(profile, ["auth", "create", cfProfileName(profile)]);
    if (result.code !== 0) throw new Error(`cf login failed with exit code ${result.code}`);
    return;
  }

  if (action === "cf-doctor") {
    await cfDoctor(alias, profile, rest);
    return;
  }

  if (action === "cf") {
    const [separator, ...cfArgs] = rest;
    if (separator !== "--") throw new Error("cf arguments must follow --");
    if (cfArgs.length === 0) throw new Error("cf arguments are required after --");
    rejectCfProfileOverride(cfArgs);
    await validateCfConfigs(profile, cfConfigsFromArgs(cfArgs));
    const result = await runCf(profile, [`--profile=${cfProfileName(profile)}`, ...cfArgs]);
    if (result.code !== 0) process.exitCode = result.code;
    return;
  }

  if (action !== "--") throw new Error(`unknown action: ${action}\n${usage()}`);
  if (rest.length === 0) throw new Error("Wrangler arguments are required after --");
  if (rest.some((value) => value === "--profile" || value.startsWith("--profile="))) {
    throw new Error("do not pass --profile; the wrapper owns profile selection");
  }
  await validateConfig(profile, configFromArgs(rest));
  const result = await runWrangler(profile, ["--profile", profile.wranglerProfile, ...rest]);
  if (result.code !== 0) process.exitCode = result.code;
}

main().catch((error) => fail(error.message));
