#!/usr/bin/env node
// Local runner for the SEALED Argus engine bundle (ci-local mode).
//
// This reproduces exactly what igor-vii/argus-action does inside CI, minus
// the console registration/billing:
//   1. manifest + tarball (argus-bundles, untrusted transport);
//   2. seal verification with the keys PINNED IN THE ACTION
//      (schema → active key_id → Ed25519 over canonical manifest → tree_sha256);
//   3. extraction → SUT spawn from argus.sut*.json → readiness gate;
//   4. the sealed engine executes REAL protocol sessions against the SUT;
//   5. argus-result.v0 verdicts, printed per session.
//
// The SUT boot itself (Secretariat standalone + bridge) is the contract's
// `start` command — identical in CI and locally.
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify as ed25519Verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "../../..");

// canonical() from the sealed engine's own protocol module is authoritative;
// re-derived here (sorted keys, no whitespace) so verification is exact.
function canonicalJson(obj) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return JSON.stringify(obj) ?? "null";
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}

const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf("--" + name);
  return i >= 0 ? args[i + 1] : undefined;
};
const BUNDLE_DIR = getArg("bundle-dir") ?? process.env.ARGUS_BUNDLE_DIR ?? "/home/z/my-project/argus/argus-bundles/bundles/x402-core";
const KEYS_PATH = getArg("keys") ?? process.env.ARGUS_BUNDLE_KEYS ?? "/home/z/my-project/argus/argus-action/keys/bundle-keys.json";
const WORKSPACE = getArg("workspace") ?? process.env.ARGUS_RUN_WORKSPACE ?? "/home/z/my-project/argus/live-run";
const contractPath = path.resolve(getArg("contract") ?? "api-server/e2e/argus-live/argus.sut.json");
const label = getArg("label") ?? path.basename(contractPath, ".json");

function fail(msg) {
  console.error(`[run-live-engine] ${msg}`);
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killTree(pid) {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch { /* gone */ }
  }
}

async function waitReady(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (r.ok) return true;
    } catch { /* keep polling */ }
    await sleep(400);
  }
  return false;
}

// ---- 1. load manifest + keys, verify the seal (fail-closed) ---------------
const manifest = JSON.parse(fs.readFileSync(path.join(BUNDLE_DIR, "manifest.json"), "utf8"));
const tarball = path.join(BUNDLE_DIR, "engine.bundle.tar.gz");
const keys = JSON.parse(fs.readFileSync(KEYS_PATH, "utf8"));
if (manifest.schema !== "argus.bundle.v0") fail(`unsupported bundle schema: ${manifest.schema}`);
const key = keys.keys?.find((k) => k.key_id === manifest.key_id && k.status === "active");
if (!key) fail(`unknown key_id: ${manifest.key_id}`);
let sealOk = false;
try {
  const pub = createPublicKey({ key: Buffer.from(key.public_key_b64, "base64"), type: "spki", format: "der" });
  const { signature, ...rest } = manifest;
  sealOk = ed25519Verify(null, Buffer.from(canonicalJson(rest)), pub, Buffer.from(signature, "base64"));
} catch {
  sealOk = false;
}
if (!sealOk) fail("bundle seal signature invalid — engine NOT executed");
const sha = createHash("sha256").update(fs.readFileSync(tarball)).digest("hex");
if (sha !== manifest.tree_sha256) fail(`tree_sha256 mismatch: ${sha}`);
console.log(`[seal] OK — engine v${manifest.engine_version}, key ${manifest.key_id}, sha ${sha.slice(0, 12)}…`);

// ---- 2. extract (cache per engine version) --------------------------------
const ws = path.join(WORKSPACE, `${label}-${manifest.engine_version}`);
fs.mkdirSync(ws, { recursive: true });
const pkgDir = path.join(ws, "pkg");
const engineEntry = path.join(pkgDir, "engine", "run.mjs");
if (!fs.existsSync(engineEntry)) {
  fs.rmSync(pkgDir, { recursive: true, force: true });
  fs.mkdirSync(pkgDir, { recursive: true });
  // system tar — no npm dependency needed for extraction
  execFileSync("tar", ["-xzf", tarball, "-C", pkgDir]);
}
if (!fs.existsSync(engineEntry)) fail("bundle payload has no engine/run.mjs");

// ---- 3. SUT contract + spawn ----------------------------------------------
const contract = JSON.parse(fs.readFileSync(contractPath, "utf8"));
if (contract.schema !== "argus.sut.v0") fail(`unsupported SUT contract schema: ${contract.schema}`);

const sutLog = fs.openSync(path.join(ws, "sut.log"), "a");
const sutChild = spawn(contract.start, {
  shell: true,
  cwd: REPO_ROOT,
  env: { ...process.env, ...(contract.env ?? {}) },
  detached: true,
  stdio: ["ignore", sutLog, sutLog],
});
sutChild.unref();

const ready = await waitReady(contract.ready.url, contract.ready.timeout_ms ?? 30000);
if (!ready) {
  killTree(sutChild.pid ?? 0);
  await sleep(800);
  fail(`SUT did not become ready at ${contract.ready.url}`);
}
console.log(`[sut] ready: ${contract.ready.url} (role ${contract.role ?? "seller"})`);

// ---- 4. sealed engine run --------------------------------------------------
const engineLog = fs.openSync(path.join(ws, "engine-run.log"), "a");
const exitCode = await new Promise((resolve) => {
  const child = spawn(
    process.execPath,
    [
      engineEntry,
      "--sut", contractPath,
      "--workspace", ws,
      "--mode", "ci-local",
      "--engine-version", manifest.engine_version,
      "--bundle-key-id", manifest.key_id,
      "--bundle-sha256", manifest.tree_sha256,
    ],
    { cwd: ws, env: process.env, stdio: ["ignore", engineLog, engineLog] },
  );
  const budget = setTimeout(() => {
    try { child.kill("SIGKILL"); } catch { /* ignore */ }
    resolve(124);
  }, 600_000);
  child.on("exit", (code) => { clearTimeout(budget); resolve(code ?? 1); });
  child.on("error", () => { clearTimeout(budget); resolve(1); });
});
killTree(sutChild.pid ?? 0);
await sleep(800);

// ---- 5. verdicts ------------------------------------------------------------
const resultPath = path.join(ws, "argus-result.json");
if (!fs.existsSync(resultPath)) fail(`engine produced no argus-result.json (exit ${exitCode}) — engine-run.log tail:`);
const result = JSON.parse(fs.readFileSync(resultPath, "utf8"));
console.log(`\n===== ARGUS LIVE ENGINE — ${label} (battery ${result.battery}, role ${result.role}, engine v${result.engine_version}) =====`);
for (const v of result.verdicts ?? []) {
  console.log(`${v.session_id} ${v.name.padEnd(30)} → ${v.verdict}${v.refusal ? ` [${v.refusal.code}]` : ""}${v.note ? ` (${v.note})` : ""}`);
}
console.log(`rollup: ${result.rollup} — ledgers: ${(result.ledgers ?? []).length}`);
fs.copyFileSync(resultPath, path.join(ws, `argus-result-${label}.json`));
process.exit(result.rollup === "FAIL" || result.rollup === "HARNESS_ERROR" ? 1 : 0);
