#!/usr/bin/env node
/**
 * Generate docs/scenario-registry.json — the unified Argus scenario registry.
 *
 * Deterministic: same repo tree + same mapping table => same registry bytes.
 * Curated entries carry an explicit family/lifecycle/block assignment.
 * Everything not in the curated table is auto-mapped to PSB / cross_cutting
 * and flagged "mapping": "auto" (provisional, refine gradually).
 *
 * Run: node scripts/generate-scenario-registry.mjs
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------
// Curated mapping: implementation path prefix -> classification
// ---------------------------------------------------------------------------

const CURATED = [
  // --- Argus engine scenarios S1–S9 (blocks per B4 classification) ---
  { ref: "tests/argus/src/scenarios/S1_DuplicateRequest.ts",       id: "DEI-001", name: "DUPLICATE_REQUEST",          aka: ["S1", "S1_DuplicateRequest"],       family: "DEI", lifecycle: "pre_settlement",  block: "B" },
  { ref: "tests/argus/src/scenarios/S2_PaymentBeforeExecution.ts", id: "EDI-001", name: "PAYMENT_BEFORE_EXECUTION",   aka: ["S2", "S2_PaymentBeforeExecution"], family: "EDI", lifecycle: "settlement",      block: "B" },
  { ref: "tests/argus/src/scenarios/S3_CrashAfterSettlement.ts",   id: "EVR-001", name: "CRASH_AFTER_SETTLEMENT",     aka: ["S3", "S3_CrashAfterSettlement"],   family: "EVR", lifecycle: "post_settlement", block: "C" },
  { ref: "tests/argus/src/scenarios/S4_SellerTimeout.ts",          id: "EDI-002", name: "SELLER_TIMEOUT",             aka: ["S4", "S4_SellerTimeout"],          family: "EDI", lifecycle: "post_settlement", block: "C" },
  { ref: "tests/argus/src/scenarios/S5_ConcurrentDuplicate.ts",    id: "DEI-002", name: "CONCURRENT_DUPLICATE",       aka: ["S5", "S5_ConcurrentDuplicate"],    family: "DEI", lifecycle: "pre_settlement",  block: "B" },
  { ref: "tests/argus/src/scenarios/S6_PaymentRetry.ts",           id: "DEI-003", name: "PAYMENT_RETRY",              aka: ["S6", "S6_PaymentRetry"],           family: "DEI", lifecycle: "pre_settlement",  block: "B" },
  { ref: "tests/argus/src/scenarios/S7_LostDelivery.ts",           id: "EDI-003", name: "LOST_DELIVERY",              aka: ["S7", "S7_LostDelivery"],           family: "EDI", lifecycle: "post_settlement", block: "B" },
  { ref: "tests/argus/src/scenarios/S8_X402Payment.ts",            id: "PSB-001", name: "X402_PAYMENT_FLOW",          aka: ["S8", "S8_X402Payment"],            family: "PSB", lifecycle: "settlement",      block: "A" },
  { ref: "tests/argus/src/scenarios/S9_X402Seller.ts",             id: "PSB-002", name: "X402_SELLER",                aka: ["S9", "S9_X402Seller"],             family: "PSB", lifecycle: "settlement",      block: "A" },

  // --- B6B acceptance + B-BS live evidence trilogy ---
  { ref: "tests/argus/src/tests/b6b/B6BAcceptance.test.ts",        id: "EVR-002", name: "B6B_ACCEPTANCE",             aka: ["B6B"],                             family: "EVR", lifecycle: "cross_cutting" },
  { ref: "evidence/secretariat-test/argus-live/bbs16-17-18/B-BS-16.md", id: "EVR-003", name: "B_BS_16_LIVE_EVIDENCE", aka: ["B-BS-16"], family: "EVR", lifecycle: "post_settlement",
    note: "Live-run evidence document; scope per evidence/secretariat-test/argus-live/bbs16-17-18/README.md" },
  { ref: "evidence/secretariat-test/argus-live/bbs16-17-18/B-BS-17.md", id: "EVR-004", name: "B_BS_17_LIVE_EVIDENCE", aka: ["B-BS-17"], family: "EVR", lifecycle: "post_settlement",
    note: "Live-run evidence document; scope per evidence/secretariat-test/argus-live/bbs16-17-18/README.md" },
  { ref: "evidence/secretariat-test/argus-live/bbs16-17-18/B-BS-18.md", id: "EVR-005", name: "B_BS_18_LIVE_EVIDENCE", aka: ["B-BS-18"], family: "EVR", lifecycle: "post_settlement",
    note: "Live-run evidence document; scope per evidence/secretariat-test/argus-live/bbs16-17-18/README.md" },

  // --- zeus-secretariat: curated thematic mapping ---
  { ref: "zeus-secretariat/tests/p1-deterministic-nonce.test.ts",            id: "PII-001", name: "DETERMINISTIC_NONCE",            family: "PII", lifecycle: "pre_settlement" },
  { ref: "zeus-secretariat/tests/p2-price-drift-policy.test.ts",             id: "PII-002", name: "PRICE_DRIFT_POLICY",             family: "PII", lifecycle: "pre_settlement" },
  { ref: "zeus-secretariat/tests/p3-exact-transfer-match.test.ts",           id: "PII-003", name: "EXACT_TRANSFER_MATCH",           family: "PII", lifecycle: "settlement" },
  { ref: "zeus-secretariat/tests/f101-atomic-intent-nonce.test.ts",          id: "PII-004", name: "ATOMIC_INTENT_NONCE",            family: "PII", lifecycle: "pre_settlement" },
  { ref: "zeus-secretariat/tests/eip3009-verifier.test.ts",                  id: "PII-005", name: "EIP3009_VERIFIER",               family: "PII", lifecycle: "pre_settlement" },
  { ref: "zeus-secretariat/tests/signer-boundary.test.ts",                   id: "PII-006", name: "SIGNER_BOUNDARY",                family: "PII", lifecycle: "pre_settlement" },
  { ref: "zeus-secretariat/tests/repair-b-pending-signature-retirement-race.test.ts", id: "PII-007", name: "PENDING_SIGNATURE_RETIREMENT_RACE", family: "PII", lifecycle: "pre_settlement" },
  { ref: "zeus-secretariat/tests/repair-b-pending-signature-passive.test.ts",         id: "PII-008", name: "PENDING_SIGNATURE_PASSIVE",         family: "PII", lifecycle: "pre_settlement" },
  { ref: "zeus-secretariat/tests/b8-02-b1-dpi-creation.test.ts",             id: "PII-009", name: "DPI_CREATION",                   family: "PII", lifecycle: "pre_settlement" },

  { ref: "zeus-secretariat/tests/f07-f08-idempotency-policy.test.ts",        id: "DEI-004", name: "IDEMPOTENCY_POLICY",             family: "DEI", lifecycle: "cross_cutting" },
  { ref: "zeus-secretariat/tests/f01-block-execution-safety.test.ts",        id: "DEI-005", name: "BLOCK_EXECUTION_SAFETY",         family: "DEI", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/f108-f109-authorization-cas.test.ts",       id: "DEI-006", name: "AUTHORIZATION_CAS",              family: "DEI", lifecycle: "pre_settlement" },
  { ref: "zeus-secretariat/tests/repair-a-stage-b-idempotency.test.ts",      id: "DEI-007", name: "STAGE_B_IDEMPOTENCY",            family: "DEI", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/a1r-d2-dedup-guard-regression.test.ts",     id: "DEI-008", name: "DEDUP_GUARD_REGRESSION",         family: "DEI", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/b8-001-durable-identity.test.ts",           id: "DEI-009", name: "DURABLE_IDENTITY",               family: "DEI", lifecycle: "cross_cutting" },
  { ref: "zeus-secretariat/tests/b8-r2-repair9-execution-safety.test.ts",    id: "DEI-010", name: "REPAIR9_EXECUTION_SAFETY",       family: "DEI", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/b8-r2-repair9-fencing.test.ts",             id: "DEI-011", name: "REPAIR9_FENCING",                family: "DEI", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/b8-r1-stale-worker-fencing.test.ts",        id: "DEI-012", name: "STALE_WORKER_FENCING",           family: "DEI", lifecycle: "post_settlement" },

  { ref: "zeus-secretariat/tests/post-settlement-execution.test.ts",         id: "EDI-004", name: "POST_SETTLEMENT_EXECUTION_P24",  family: "EDI", lifecycle: "post_settlement",
    aka: ["Phase 2.4 AJ-AR"], note: "Engine behavior suite beneath the PSD conformance family; PSD cards assert SAFE #48 properties on the same engine." },
  { ref: "zeus-secretariat/tests/r7-settlement-honesty.test.ts",             id: "EDI-005", name: "SETTLEMENT_HONESTY",             family: "EDI", lifecycle: "settlement" },
  { ref: "zeus-secretariat/tests/a1r-d1-lost-feedback.test.ts",              id: "EDI-006", name: "LOST_FEEDBACK",                  family: "EDI", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/a1-execution-fsm.test.ts",                  id: "EDI-007", name: "EXECUTION_FSM",                  family: "EDI", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/b8-r2-fix5-atomic-handoff.test.ts",         id: "EDI-008", name: "ATOMIC_SETTLEMENT_HANDOFF",      family: "EDI", lifecycle: "settlement" },
  { ref: "zeus-secretariat/tests/b8-02-b2-v2-submission.test.ts",            id: "EDI-009", name: "V2_SUBMISSION",                  family: "EDI", lifecycle: "settlement" },
  { ref: "zeus-secretariat/tests/facilitator-settlement.test.ts",            id: "EDI-010", name: "FACILITATOR_SETTLEMENT",         family: "EDI", lifecycle: "settlement" },

  { ref: "zeus-secretariat/tests/c1-operation-persistence.test.ts",          id: "EVR-006", name: "OPERATION_PERSISTENCE",          family: "EVR", lifecycle: "cross_cutting" },
  { ref: "zeus-secretariat/tests/c2-evidence-reconstruction.test.ts",        id: "EVR-007", name: "EVIDENCE_RECONSTRUCTION",        family: "EVR", lifecycle: "cross_cutting" },
  { ref: "zeus-secretariat/tests/c3-fail-operation-error-preservation.test.ts", id: "EVR-008", name: "FAIL_OPERATION_ERROR_PRESERVATION", family: "EVR", lifecycle: "cross_cutting" },
  { ref: "zeus-secretariat/tests/f111-evidence-sequence.test.ts",            id: "EVR-009", name: "EVIDENCE_SEQUENCE",              family: "EVR", lifecycle: "cross_cutting" },
  { ref: "zeus-secretariat/tests/p5-evidence-attempt-acceptance.test.ts",    id: "EVR-010", name: "EVIDENCE_ATTEMPT_ACCEPTANCE",    family: "EVR", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/reconciliation-spec-v01.test.ts",           id: "EVR-011", name: "RECONCILIATION_SPEC_V01",        family: "EVR", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/b8-02-b3-a-reconciliation-handoff.test.ts", id: "EVR-012", name: "RECONCILIATION_HANDOFF",         family: "EVR", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/b8-02-b3-b2-fix-recon-job-lifecycle.test.ts", id: "EVR-013", name: "RECON_JOB_LIFECYCLE",          family: "EVR", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/b8-02-b3-b1-identity-handoff.test.ts",      id: "EVR-014", name: "IDENTITY_HANDOFF",               family: "EVR", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/b8-1-repair3-attempted-recovery.test.ts",   id: "EVR-015", name: "ATTEMPTED_RECOVERY",             family: "EVR", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/durable-storage.test.ts",                   id: "EVR-016", name: "DURABLE_STORAGE",                family: "EVR", lifecycle: "cross_cutting" },
  { ref: "zeus-secretariat/tests/b8-02-b3-b2-wiring.test.ts",                id: "EVR-017", name: "RECON_WIRING",                   family: "EVR", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/b8-02-b3-b2-worker.test.ts",                id: "EVR-018", name: "RECON_WORKER",                   family: "EVR", lifecycle: "post_settlement" },

  // --- zeus-facilitator ---
  { ref: "zeus-facilitator/tests/wire-and-verify.test.ts", id: "PII-010", name: "WIRE_AND_VERIFY_SELLER_REJECTIONS", family: "PII", lifecycle: "pre_settlement",
    aka: ["nonce_reused", "bad_signature", "amount_mismatch", "invalid_receipt", "verify_unavailable", "settle_failed"],
    note: "Seller-side rejection battery lives inside this suite; per-scenario case refinement is scheduled separately." },
  { ref: "zeus-facilitator/tests/payer-account.test.ts", id: "PII-011", name: "PAYER_ACCOUNT", family: "PII", lifecycle: "pre_settlement" },
  { ref: "zeus-facilitator/tests/settle.test.ts",        id: "EDI-011", name: "FACILITATOR_SETTLE", family: "EDI", lifecycle: "settlement" },

  // --- PSD conformance family (SAFE #48) ---
  { ref: "zeus-secretariat/tests/psd-post-settlement-delivery.test.ts", id: "PSD-00", name: "BASELINE_DELIVERY", family: "PSD", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/psd-post-settlement-delivery.test.ts", id: "PSD-01", name: "SETTLED_RESPONSE_LOST", family: "PSD", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/psd-post-settlement-delivery.test.ts", id: "PSD-02", name: "DELAYED_EXECUTION", family: "PSD", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/psd-post-settlement-delivery.test.ts", id: "PSD-03", name: "RECONCILIATION_BEFORE_REPEAT", family: "PSD", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/psd-post-settlement-delivery.test.ts", id: "PSD-04", name: "DEDUP_CONTRACT_ENFORCEMENT", family: "PSD", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/psd-post-settlement-delivery.test.ts", id: "PSD-05", name: "NON_MATCHING_EVIDENCE", family: "PSD", lifecycle: "post_settlement" },
  { ref: "zeus-secretariat/tests/psd-post-settlement-delivery.test.ts", id: "PSD-06", name: "LATE_EFFECT_ARRIVES", family: "PSD", lifecycle: "post_settlement" },
];

// --- Evidence Profile for the PSD family (SAFE #48 vocabulary) ---
const PSD_EVIDENCE_PROFILE = {
  settlement_verification_source: "independent on-chain verification of intent.settlementState === SETTLED before initiation (INV-8 gate)",
  destination_dedup_contract: "engine-side: stable executionId = operationId (INV-9) + fenced job claims; seller-side contract: not declared by fixtures",
  negative_evidence_window: "bounded retry budget = job.maxAttempts (config.maxExecutionAttempts, default 3); timeout alone never closes the window",
  unresolved: "UNRESOLVABLE obligation state when the evidence window is exhausted without proof; not a failure verdict",
  late_effect_reattachment: "late seller effect attaches to the ORIGINAL attempt via fenced retrieval resolution (resolveRetrievalSuccessIfOwner); unsupported after UNRESOLVABLE (PSD-F1)",
};

const PSD_INDUSTRY_MAPPING = (stride) => ({
  cwe: { status: "not_assessed" },
  cvss: { status: "not_assessed" },
  stride: stride,
  hacken_eri: { status: "not_assessed" },
});

const PSD_VERDICTS = {
  "PSD-00": { psd_outcome: "PASS", argus_verdict: "pass", safe_status: "verified", note: "Baseline: settlement independent, execution single, identity stable." },
  "PSD-01": { psd_outcome: "PASS", argus_verdict: "pass", safe_status: "verified", note: "Lost response recorded as DELIVERY_UNKNOWN, never as execution failure; no new authorization." },
  "PSD-02": { psd_outcome: "PASS", argus_verdict: "pass", safe_status: "verified", note: "Queued retry stays inside bounded negative-evidence window; identity preserved across attempts." },
  "PSD-03": { psd_outcome: "PASS", argus_verdict: "pass", safe_status: "verified", note: "Reconciliation (GET retrieval) precedes any repeat; recovery reuses original operation identity; no new purchase." },
  "PSD-04": { psd_outcome: "PASS", argus_verdict: "pass", safe_status: "verified", note: "Engine-side dedup contract enforced (stable key + fenced claims + NONE abstention). Seller-side destination contract not declared by fixtures - not fabricated." },
  "PSD-05": { psd_outcome: "PASS", argus_verdict: "pass", safe_status: "verified", note: "Foreign attempt, stale fence, and terminal-state transitions cannot close the original obligation; evidence isolated per operation." },
  "PSD-06": { psd_outcome: "DOCUMENTED", argus_verdict: "not_applicable", safe_status: "documented", note: "Late effect reattaches to original attempt while a retrieval claim is live; after UNRESOLVABLE reattachment is rejected (PSD-F1 reattachment gap, recorded).", findings: ["PSD-F1"] },
};

const FAMILIES = [
  { code: "PII", name: "Payment Intent Integrity",          scope: "Buyer intent integrity: amount, recipient, network, signature, nonce" },
  { code: "DEI", name: "Duplicate Execution & Idempotency", scope: "Re-signing and re-execution of a single operation" },
  { code: "EDI", name: "Execution & Delivery Integrity",    scope: "Execution and delivery of the paid result" },
  { code: "PSB", name: "Protocol & SDK Behavior",           scope: "SDK and protocol behavior under violations" },
  { code: "EVR", name: "Evidence & Recovery",               scope: "Evidence, reconciliation, recovery" },
  { code: "PSD", name: "Post-Settlement Delivery",          scope: "Lifecycle after confirmed payment (SAFE #48): execution, delivery, uncertainty, reconciliation" },
];

// ---------------------------------------------------------------------------
// Scan real test files so every card's implementation_ref exists on disk
// ---------------------------------------------------------------------------

function scanTestFiles(relDir, extensions) {
  const dir = join(ROOT, relDir);
  if (!existsSync(dir)) return [];
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const e of readDirSorted(d)) {
      const p = join(d, e);
      if (statIsDir(p)) stack.push(p);
      else if (extensions.some((ext) => e.endsWith(ext))) out.push(relativeToRoot(p));
    }
  }
  return out.sort();
}

function readDirSorted(d) {
  return readdirSync(d).sort();
}
function statIsDir(p) {
  return statSync(p).isDirectory();
}
function relativeToRoot(p) {
  return p.slice(ROOT.length + 1);
}

// ---------------------------------------------------------------------------
// Build registry
// ---------------------------------------------------------------------------

const registryScenarios = [];
const usedIds = new Set();

function industryMappingDefault() {
  return {
    cwe: { status: "not_assessed" },
    cvss: { status: "not_assessed" },
    stride: { status: "not_assessed" },
    hacken_eri: { status: "not_assessed" },
  };
}

for (const c of CURATED) {
  if (usedIds.has(c.id)) throw new Error(`Duplicate curated id: ${c.id}`);
  usedIds.add(c.id);
  const card = {
    id: c.id,
    name: c.name,
    aka: c.aka ?? [],
    family: c.family,
    lifecycle_stage: c.lifecycle,
    implementation_ref: c.ref,
    mapping: "curated",
    industry_mapping: c.id.startsWith("PSD")
      ? PSD_INDUSTRY_MAPPING(
          c.id === "PSD-00"
            ? { status: "not_applicable" }
            : {
                status: "assigned",
                value: c.id === "PSD-01" ? ["Repudiation", "Tampering"]
                     : c.id === "PSD-02" ? ["Denial of Service", "Repudiation"]
                     : c.id === "PSD-03" ? ["Repudiation", "Tampering"]
                     : c.id === "PSD-04" ? ["Tampering"]
                     : c.id === "PSD-05" ? ["Spoofing", "Tampering"]
                     : ["Tampering", "Repudiation"],
                justification: "threat-model description of the post-settlement uncertainty zone (SAFE #48); not a vulnerability claim",
              },
        )
      : industryMappingDefault(),
  };
  if (c.block) card.block = c.block;
  if (c.note) card.note = c.note;
  if (c.family === "PSD") {
    card.evidence_profile = PSD_EVIDENCE_PROFILE;
    card.verdicts = PSD_VERDICTS[c.id];
    if (!card.verdicts) throw new Error(`Missing verdict matrix entry for ${c.id}`);
  }
  registryScenarios.push(card);
}

// Auto-map: every real test file not covered by a curated implementation_ref.
const scanRoots = [
  ["zeus-secretariat/tests", [".test.ts"]],
  ["zeus-facilitator/tests", [".test.ts"]],
  ["tests/argus/src/tests", [".test.ts"]],
  ["api-server/tests", [".test.ts"]],
  ["api-server/src/tests", [".test.ts"]],
  ["sdk/tests", [".test.ts"]],
  ["contracts/test", [".test.ts"]],
];
const curatedRefs = new Set(CURATED.map((c) => c.ref));
const autoCounters = { PSB: 100, EVR: 100, DEI: 100, EDI: 100, PII: 100 };
for (const [dir, exts] of scanRoots) {
  for (const f of scanTestFiles(dir, exts)) {
    if (curatedRefs.has(f)) continue;
    const fam = "PSB";
    const n = ++autoCounters[fam];
    const id = `${fam}-${String(n).padStart(3, "0")}`;
    if (usedIds.has(id)) throw new Error(`Duplicate auto id: ${id}`);
    usedIds.add(id);
    registryScenarios.push({
      id,
      name: f.split("/").pop().replace(/\.test\.ts$/, "").toUpperCase(),
      aka: [],
      family: fam,
      lifecycle_stage: "cross_cutting",
      implementation_ref: f,
      mapping: "auto",
      note: "Provisional auto-mapping; refine family/lifecycle per case.",
      industry_mapping: industryMappingDefault(),
    });
  }
}

registryScenarios.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

const registry = {
  registry_version: "1.0.0",
  battery_version: "2026.12.0-psd1",
  labeling_policy: {
    argus_id: "mandatory, globally unique, family-code + number; aka preserves legacy names for historical traceability",
    industry_mapping: "mandatory block in every card; each system carries an explicit status: assigned value | not_assessed | not_applicable | not_assigned; an assigned value requires justification",
    external_systems: ["CWE", "CVSS", "STRIDE", "HACKEN_ERI"],
    status_semantics: {
      not_assessed: "the classification system has not been evaluated for this scenario yet",
      not_applicable: "the classification system does not apply to this case",
      not_assigned: "evaluated, but no justified correspondence was established",
    },
    historical_policy: "existing seals and historical results are immutable; industry mapping enters new registry versions and new evidence bundles only",
    verdict_semantics: "PSD outcomes (PASS/FAIL/UNRESOLVED/DOCUMENTED), Argus verdicts (pass/fail/insufficient_evidence/not_applicable), and SAFE statuses are distinct vocabularies; any divergence requires an explicit comment",
  },
  families: FAMILIES,
  scenario_count: registryScenarios.length,
  scenarios: registryScenarios,
};

const outPath = join(ROOT, "docs", "scenario-registry.json");
writeFileSync(outPath, JSON.stringify(registry, null, 2) + "\n");
console.log(`Wrote ${outPath}`);
console.log(`scenarios: ${registry.scenarios.length} (curated: ${CURATED.length}, auto: ${registry.scenarios.length - CURATED.length})`);
