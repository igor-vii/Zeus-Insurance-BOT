/**
 * Secretariat internal regression suite for the SAFE #48 post-settlement
 * behavior. This suite exercises the Secretariat implementation using its
 * own PostSettlementEngine, in-memory stores and mock seller adapter.
 *
 * It is NOT the Argus black-box PSD battery. Argus owns the independent PSD
 * scenario definitions/evaluators in Argus-Agent-Test-Lab-product. This
 * Secretariat suite is retained as a local regression guard only.
 *
 * The local fixture in tests/fixtures/psd-scenario-cards.json provides
 * traceability labels; it is not the canonical Argus scenario registry.
 *
 * This suite executes seven implementation-level cases:
 *
 *   PSD-00  BASELINE_DELIVERY            settled -> execution -> delivered
 *   PSD-01  SETTLED_RESPONSE_LOST        effect attempted, response lost, no new payment
 *   PSD-02  DELAYED_EXECUTION            queued retry inside bounded negative-evidence window
 *   PSD-03  RECONCILIATION_BEFORE_REPEAT reconciliation (GET retrieval) precedes any repeat
 *   PSD-04  DEDUP_CONTRACT_ENFORCEMENT   stable identity + fenced claims + NONE abstention
 *   PSD-05  NON_MATCHING_EVIDENCE        foreign/stale/terminal evidence cannot close the obligation
 *   PSD-06  LATE_EFFECT_ARRIVES          late effect reattaches to the ORIGINAL attempt (PSD-F1 documented)
 *
 * Verdict vocabularies are distinct (see classification doc §4): PSD block
 * outcome, Argus verdict, SAFE status. Divergence requires an explicit comment.
 */

import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  PostSettlementEngine,
  InMemoryExecutionStore,
  type ExecutionCapability,
} from "../src/core/post-settlement-engine";
import { MockSellerExecutionAdapter } from "../src/adapters/seller-execution-adapter";
import type {
  DurableEvidenceStore,
  DurablePaymentIntent,
  EvidenceRecord,
  Operation,
  OperationStatus,
} from "../src/core/types";

// ---------------------------------------------------------------------------
// Registry cross-reference (ESM-safe path resolution)
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REGISTRY_PATH = join(__dirname, "fixtures", "psd-scenario-cards.json");

const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8")) as {
  registry_version: string;
  battery_version: string;
  scenarios: Array<Record<string, any>>;
};

const PSD_IDS = ["PSD-00", "PSD-01", "PSD-02", "PSD-03", "PSD-04", "PSD-05", "PSD-06"];
const PSD_EVIDENCE_FIELDS = [
  "settlement_verification_source",
  "destination_dedup_contract",
  "negative_evidence_window",
  "unresolved",
  "late_effect_reattachment",
];
const CANONICAL_MAPPING_STATUSES = ["not_assessed", "not_applicable", "not_assigned"];

// ---------------------------------------------------------------------------
// Minimal in-memory payment store (same shape as post-settlement-execution.test.ts)
// ---------------------------------------------------------------------------

class TestPaymentStore implements DurableEvidenceStore {
  private intents: Map<string, DurablePaymentIntent> = new Map();
  private evidence: Map<string, EvidenceRecord[]> = new Map();

  async append(record: EvidenceRecord): Promise<void> {
    const list = this.evidence.get(record.operationId) ?? [];
    list.push(record);
    this.evidence.set(record.operationId, list);
  }
  async getOperation(_id: string): Promise<Operation | null> { return null; }
  async saveOperation(_op: Operation): Promise<void> {}
  async getEvidence(id: string): Promise<EvidenceRecord[]> { return this.evidence.get(id) ?? []; }
  async getOperationsByStatus(_s: OperationStatus): Promise<Operation[]> { return []; }

  async createPaymentIntent(intent: any): Promise<void> {
    this.intents.set(intent.paymentIntentId, { ...intent });
  }
  async getPaymentIntentByOperationId(opId: string): Promise<any> {
    for (const i of this.intents.values()) if (i.operationId === opId) return { ...i };
    return null;
  }
  async updatePaymentIntentStatus(id: string, status: any, extra?: any): Promise<void> {
    const i = this.intents.get(id);
    if (i) { (i as any).settlementState = status; (i as any).status = status; if (extra?.txHash) (i as any).txHash = extra.txHash; }
  }
  async reserveNonce(): Promise<void> {}
  async getNonce(): Promise<null> { return null; }
  async markNonceSigned(): Promise<void> {}
  async markNonceSubmitted(): Promise<void> {}
  async markNonceSettled(): Promise<void> {}
  async createIntentWithNonce(): Promise<void> {}
  async transitionToSubmitting(id: string): Promise<boolean> {
    return this.compareAndSetState(id, "AUTHORIZED", "SUBMITTING");
  }
  async recordSubmissionResult(id: string, ns: any, txHash?: string, hs?: number, body?: unknown): Promise<boolean> {
    return this.compareAndSetState(id, "SUBMITTING", ns, { txHash: txHash ?? undefined } as any);
  }
  async getPaymentIntentById(id: string): Promise<any> {
    for (const i of this.intents.values()) { if ((i as any).paymentIntentId === id) return JSON.parse(JSON.stringify(i)); }
    return null;
  }
  async getNonTerminalIntents(): Promise<any[]> {
    const nt = ["SUBMITTING","SUBMITTED","SETTLEMENT_PENDING","RECONCILING"];
    return Array.from(this.intents.values()).filter((i:any)=>nt.includes(i.settlementState??i.status)).map((i:any)=>JSON.parse(JSON.stringify(i)));
  }
  async compareAndSetState(id: string, exp: any, nxt: any, extra?: any): Promise<boolean> {
    const i = this.intents.get(id); if (!i) return false;
    if ((i as any).settlementState !== exp && (i as any).status !== exp) return false;
    if ((i as any).settlementState !== undefined) (i as any).settlementState = nxt; else (i as any).status = nxt;
    if (extra?.txHash) (i as any).txHash = extra.txHash; return true;
  }
  async canCreateNewPayment(opId: string): Promise<boolean> {
    for (const i of this.intents.values()) { if ((i as any).operationId === opId) { const s = (i as any).settlementState ?? (i as any).status; return s === "NOT_SETTLED"; } }
    return true;
  }
  async appendReconciliationObservation(_o: any): Promise<void> {}
  async getReconciliationObservations(_id: string): Promise<any[]> { return []; }
  async saveSettledEvidenceBundle(id: string, b: any): Promise<void> { const i = this.intents.get(id); if (i) (i as any).settledEvidenceBundle = b; }
  async saveNotSettledEvidenceBundle(id: string, b: any): Promise<void> { const i = this.intents.get(id); if (i) (i as any).notSettledEvidenceBundle = b; }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSettledIntent(operationId: string): DurablePaymentIntent {
  const now = Math.floor(Date.now() / 1000);
  return {
    paymentIntentId: `intent-${operationId}`,
    operationId,
    settlementState: "SETTLED",
    authorizer: "0xPayer",
    payTo: "0xPayee",
    value: "1000000",
    asset: "0xUSDC",
    network: "base-sepolia",
    nonce: "0xnonce",
    validAfter: now - 3600,
    validBefore: now + 3600,
    paymentPayload: "base64payload",
    paymentPayloadHash: "0xhash",
    txHash: "0xtxhash",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function makeEngine(
  sellerBehavior: any = {},
  capability: ExecutionCapability = "EXECUTION_IDEMPOTENT",
  configExtra: Record<string, any> = {},
) {
  const paymentStore = new TestPaymentStore();
  const executionStore = new InMemoryExecutionStore();
  const seller = new MockSellerExecutionAdapter(sellerBehavior);
  const engine = new PostSettlementEngine(paymentStore, executionStore, seller, {
    workerId: "worker-psd",
    sellerUrl: "https://seller.example.com/execute",
    resultRetrievalUrl: "https://seller.example.com/result",
    ...configExtra,
  });
  return { paymentStore, executionStore, seller, engine, capability };
}

function byAttemptNumber(attempts: Array<any>): Array<any> {
  return [...attempts].sort((a, b) => a.attemptNumber - b.attemptNumber);
}

// ---------------------------------------------------------------------------
// Registry conformance
// ---------------------------------------------------------------------------

describe("Secretariat PSD regression fixture conformance", () => {
  test("registry carries exactly PSD-00..PSD-06 with mandatory PSD fields", () => {
    const psd = registry.scenarios.filter((s) => s.family === "PSD");
    expect(psd.map((s) => s.id)).toEqual(PSD_IDS);

    for (const card of psd) {
      expect(card.lifecycle_stage).toBe("post_settlement");
      expect(card.mapping).toBe("curated");
      for (const f of PSD_EVIDENCE_FIELDS) {
        expect(typeof card.evidence_profile?.[f]).toBe("string");
        expect(card.evidence_profile[f].length).toBeGreaterThan(0);
      }
      expect(typeof card.verdicts?.psd_outcome).toBe("string");
      expect(typeof card.verdicts?.argus_verdict).toBe("string");
      expect(typeof card.verdicts?.safe_status).toBe("string");
    }
  });

  test("PSD industry_mapping: statuses canonical; STRIDE assigned only with justification", () => {
    for (const card of registry.scenarios.filter((s) => s.family === "PSD")) {
      const im = card.industry_mapping;
      for (const system of ["cwe", "cvss", "hacken_eri"]) {
        expect(CANONICAL_MAPPING_STATUSES).toContain(im[system].status);
      }
      if (im.stride.status === "assigned") {
        expect(Array.isArray(im.stride.value)).toBe(true);
        expect(typeof im.stride.justification).toBe("string");
        expect(im.stride.justification.length).toBeGreaterThan(0);
      } else {
        expect(CANONICAL_MAPPING_STATUSES).toContain(im.stride.status);
      }
    }
    // PSD-00 baseline has no threat model — STRIDE is not_applicable
    const psd00 = registry.scenarios.find((s) => s.id === "PSD-00");
    expect(psd00.industry_mapping.stride.status).toBe("not_applicable");
  });

  test("registry ↔ suite binding: every PSD card points at this suite and is executed here", () => {
    const thisSuite = "zeus-secretariat/tests/psd-post-settlement-delivery.test.ts";
    for (const card of registry.scenarios.filter((s) => s.family === "PSD")) {
      expect(card.implementation_ref).toBe(thisSuite);
    }
    expect(existsSync(REGISTRY_PATH)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// PSD-00 — BASELINE_DELIVERY
// ---------------------------------------------------------------------------

describe("PSD-00 BASELINE_DELIVERY", () => {
  test("settled intent leads to a single delivered execution with stable identity", async () => {
    const opId = "psd-00-baseline";
    const { paymentStore, executionStore, seller, engine } = makeEngine({ forceStatusCode: 200 });

    await paymentStore.createPaymentIntent(makeSettledIntent(opId));

    // Independent settlement verification BEFORE execution (INV-8 gate input)
    const intentBefore = await paymentStore.getPaymentIntentByOperationId(opId);
    expect(intentBefore.settlementState).toBe("SETTLED");

    const { attemptId, jobId } = await engine.initiateExecution(opId, "EXECUTION_IDEMPOTENT", { action: "deliver" });
    expect(attemptId).toBeTruthy();
    expect(jobId).toBeTruthy();

    const result = await engine.processJob(jobId);
    expect(result.success).toBe(true);
    expect(result.finalStatus).toBe("SUCCESS");

    // Delivery evidence: exactly one paid call, payment and execution kept apart
    expect(seller.getCallCount()).toBe(1);
    expect(seller.callLog[0].method).toBe("POST");

    const attempts = await executionStore.getAttemptsByOperation(opId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status).toBe("SUCCESS");
    expect(attempts[0].executionId).toBe(opId); // INV-9: identity = operationId
    expect(attempts[0].responseStatusCode).toBe(200);

    // Payment record unchanged by execution
    const intentAfter = await paymentStore.getPaymentIntentByOperationId(opId);
    expect(intentAfter.settlementState).toBe("SETTLED");

    // Evidence exists for the operation
    const evidence = await paymentStore.getEvidence(opId);
    expect(evidence.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// PSD-01 — SETTLED_RESPONSE_LOST
// ---------------------------------------------------------------------------

describe("PSD-01 SETTLED_RESPONSE_LOST", () => {
  test("lost response is DELIVERY_UNKNOWN, never an execution failure; no new authorization", async () => {
    const opId = "psd-01-response-lost";
    const { paymentStore, executionStore, seller, engine } = makeEngine({ forceTimeout: true });

    await paymentStore.createPaymentIntent(makeSettledIntent(opId));

    const { jobId } = await engine.initiateExecution(opId, "EXECUTION_IDEMPOTENT");
    const result = await engine.processJob(jobId);

    // Response loss ≠ execution failure: the vocabulary is DELIVERY_UNKNOWN
    expect(result.success).toBe(false);
    expect(result.finalStatus).toBe("DELIVERY_UNKNOWN");

    const attempts = await executionStore.getAttemptsByOperation(opId);
    expect(attempts.length).toBeGreaterThanOrEqual(1);
    const original = byAttemptNumber(attempts)[0];
    expect(original.status).toBe("DELIVERY_UNKNOWN");
    expect(original.status).not.toBe("HTTP_FAILURE");
    expect(original.status).not.toBe("FAILED");

    // No new payment authorization on top of the settled intent
    expect(await paymentStore.canCreateNewPayment(opId)).toBe(false);
    const intent = await paymentStore.getPaymentIntentByOperationId(opId);
    expect(intent.settlementState).toBe("SETTLED");

    // Exactly one paid call was made — no blind repeat on lost response
    expect(seller.getCallCount()).toBe(1);

    // Evidence exists before interpretation
    const evidence = await paymentStore.getEvidence(opId);
    expect(evidence.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// PSD-02 — DELAYED_EXECUTION
// ---------------------------------------------------------------------------

describe("PSD-02 DELAYED_EXECUTION", () => {
  test("queued retry stays inside the bounded negative-evidence window; identity preserved", async () => {
    const opId = "psd-02-delayed";
    const { paymentStore, executionStore, seller, engine } = makeEngine({ forceTimeout: true });

    await paymentStore.createPaymentIntent(makeSettledIntent(opId));

    const { jobId } = await engine.initiateExecution(opId, "EXECUTION_IDEMPOTENT", { action: "deliver" });

    // First process: response lost -> re-queued (negative-evidence window opens)
    const first = await engine.processJob(jobId);
    expect(first.finalStatus).toBe("DELIVERY_UNKNOWN");

    const job1 = await executionStore.getJob(jobId);
    expect(job1).not.toBeNull();
    // Window state: job is pending, retry budget is bounded, nothing FAILED
    expect(job1!.status).toBe("PENDING");
    expect(job1!.maxAttempts).toBeGreaterThan(job1!.currentAttempt);
    expect(job1!.status).not.toBe("FAILED");

    // While queued: no new authorization, payment untouched
    expect(await paymentStore.canCreateNewPayment(opId)).toBe(false);
    const intentMid = await paymentStore.getPaymentIntentByOperationId(opId);
    expect(intentMid.settlementState).toBe("SETTLED");

    // Delayed effect finally lands: same identity, one retry inside budget
    seller.setBehavior({ forceStatusCode: 200 });
    const second = await engine.processJob(jobId);
    expect(second.success).toBe(true);
    expect(second.finalStatus).toBe("SUCCESS");

    // Identity across the whole window: every attempt carries the SAME execution identity
    const attempts = byAttemptNumber(await executionStore.getAttemptsByOperation(opId));
    expect(attempts.length).toBeGreaterThanOrEqual(2);
    for (const a of attempts) expect(a.executionId).toBe(opId);
    expect(attempts[0].status).toBe("DELIVERY_UNKNOWN"); // original honestly stays unknown
    expect(attempts[attempts.length - 1].status).toBe("SUCCESS"); // late success attaches forward

    // Both paid calls used the same idempotency key (no new operation)
    expect(seller.callLog[0].idempotencyKey).toBe(seller.callLog[1].idempotencyKey);
    expect(seller.callLog[0].idempotencyKey).toBe(opId);

    // Still exactly one settled payment behind the whole flow
    const intentEnd = await paymentStore.getPaymentIntentByOperationId(opId);
    expect(intentEnd.settlementState).toBe("SETTLED");
  });
});

// ---------------------------------------------------------------------------
// PSD-03 — RECONCILIATION_BEFORE_REPEAT
// ---------------------------------------------------------------------------

describe("PSD-03 RECONCILIATION_BEFORE_REPEAT", () => {
  test("reconciliation (GET retrieval) precedes any repeat; recovery reuses original identity", async () => {
    const opId = "psd-03-recon-before-repeat";
    const { paymentStore, executionStore, seller, engine } = makeEngine({ forceTimeout: true });

    await paymentStore.createPaymentIntent(makeSettledIntent(opId));

    const { jobId, attemptId } = await engine.initiateExecution(opId, "RESULT_RETRIEVAL", { action: "deliver" });

    // Response lost -> reconciliation path: a RETRIEVAL job, not a new execution
    const first = await engine.processJob(jobId);
    expect(first.finalStatus).toBe("DELIVERY_UNKNOWN");

    const jobs = Array.from((engine as any).executionStore.jobs.values()) as Array<any>;
    const retrievalJob = jobs.find((j) => j.jobType === "RETRIEVAL");
    expect(retrievalJob).toBeDefined(); // reconciliation query exists

    // Reconciliation answer arrives
    seller.setBehavior({ forceStatusCode: 200 });
    const recon = await engine.processJob((retrievalJob as any).jobId);
    expect(recon.success).toBe(true);
    expect(recon.finalStatus).toBe("SUCCESS");

    // Reconciliation was a GET observation — the paid POST happened exactly once
    expect(seller.callLog[0].method).toBe("POST");
    expect(seller.callLog[seller.callLog.length - 1].method).toBe("GET");
    const postCalls = seller.callLog.filter((c: any) => c.method === "POST").length;
    expect(postCalls).toBe(1);

    // No repeat execution: only the ORIGINAL attempt exists, resolved by the retrieval
    const attempts = await executionStore.getAttemptsByOperation(opId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].attemptId).toBe(attemptId);
    expect(attempts[0].executionId).toBe(opId);
    expect(attempts[0].status).toBe("SUCCESS"); // effect reattached to the original obligation

    // No new purchase: the settled intent is the only payment behind the flow
    expect(await paymentStore.canCreateNewPayment(opId)).toBe(false);
    const intent = await paymentStore.getPaymentIntentByOperationId(opId);
    expect(intent.settlementState).toBe("SETTLED");
  });
});

// ---------------------------------------------------------------------------
// PSD-04 — DEDUP_CONTRACT_ENFORCEMENT
// ---------------------------------------------------------------------------

describe("PSD-04 DEDUP_CONTRACT_ENFORCEMENT", () => {
  test("engine-side dedup: stable identity, fenced claims, single effect under concurrency", async () => {
    const opId = "psd-04-dedup";
    const paymentStore = new TestPaymentStore();
    const executionStore = new InMemoryExecutionStore();
    const seller = new MockSellerExecutionAdapter({ forceStatusCode: 200, delayMs: 30 });

    await paymentStore.createPaymentIntent(makeSettledIntent(opId));

    const engine1 = new PostSettlementEngine(paymentStore, executionStore, seller, {
      workerId: "worker-a",
      sellerUrl: "https://seller.example.com/execute",
    });
    const engine2 = new PostSettlementEngine(paymentStore, executionStore, seller, {
      workerId: "worker-b",
      sellerUrl: "https://seller.example.com/execute",
    });

    const { jobId } = await engine1.initiateExecution(opId, "EXECUTION_IDEMPOTENT");

    // Two workers race for the same obligation -> exactly one effect
    const [r1, r2] = await Promise.all([engine1.processJob(jobId), engine2.processJob(jobId)]);
    const successes = [r1, r2].filter((r) => r.success);
    expect(successes.length).toBe(1);
    expect(seller.getCallCount()).toBe(1);

    // Dedup key contract: execution identity = operationId
    const attempts = await executionStore.getAttemptsByOperation(opId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].executionId).toBe(opId);
    expect(seller.callLog[0].idempotencyKey).toBe(opId);
  });

  test("dedup by abstention: capability NONE + DELIVERY_UNKNOWN = UNRESOLVABLE, zero retries", async () => {
    const opId = "psd-04-none-abstention";
    const { paymentStore, seller, engine } = makeEngine({ forceTimeout: true }, "NONE");

    await paymentStore.createPaymentIntent(makeSettledIntent(opId));

    const { jobId } = await engine.initiateExecution(opId, "NONE");
    const result = await engine.processJob(jobId);

    expect(result.success).toBe(false);
    expect(result.finalStatus).toBe("UNRESOLVABLE");
    expect(seller.getCallCount()).toBe(1); // no blind retry
    const intent = await paymentStore.getPaymentIntentByOperationId(opId);
    expect(intent.settlementState).toBe("SETTLED");
  });
});

// ---------------------------------------------------------------------------
// PSD-05 — NON_MATCHING_EVIDENCE
// ---------------------------------------------------------------------------

describe("PSD-05 NON_MATCHING_EVIDENCE", () => {
  test("foreign attempt, stale fence, and terminal-state evidence cannot close the obligation", async () => {
    const opA = "psd-05-op-a";
    const opB = "psd-05-op-b";
    const { paymentStore, executionStore, engine } = makeEngine({ forceTimeout: true });

    await paymentStore.createPaymentIntent(makeSettledIntent(opA));
    await paymentStore.createPaymentIntent(makeSettledIntent(opB));

    const { jobId: jobA, attemptId: attemptA } = await engine.initiateExecution(opA, "EXECUTION_IDEMPOTENT");
    const { attemptId: attemptB } = await engine.initiateExecution(opB, "EXECUTION_IDEMPOTENT");

    // opA enters DELIVERY_UNKNOWN (response lost)
    const res = await engine.processJob(jobA);
    expect(res.finalStatus).toBe("DELIVERY_UNKNOWN");

    // Take a live claim (fence) on opA's job
    const fence = await executionStore.claimJob(jobA, "worker-psd", 60_000);
    expect(fence).not.toBeNull();
    const gen = fence as number;

    // 1) A FOREIGN attempt (different operation) must not resolve opA's obligation
    const foreign = await executionStore.resolveRetrievalSuccessIfOwner(jobA, attemptB, gen, { responseBody: { foreign: true } });
    expect(foreign).toBe(false);

    // 2) A STALE fence must not resolve it either
    const stale = await executionStore.resolveRetrievalSuccessIfOwner(jobA, attemptA, gen + 1, { responseBody: { stale: true } });
    expect(stale).toBe(false);

    // Original obligation still honestly unresolved
    let attempts = await executionStore.getAttemptsByOperation(opA);
    expect(byAttemptNumber(attempts)[0].status).toBe("DELIVERY_UNKNOWN");

    // 3) Terminal monotonicity: DELIVERY_UNKNOWN cannot be re-closed as FAILED by anyone
    const reclose = await executionStore.updateAttemptStatus(attemptA, "FAILED", gen);
    expect(reclose).toBe(false);
    attempts = await executionStore.getAttemptsByOperation(opA);
    expect(byAttemptNumber(attempts)[0].status).toBe("DELIVERY_UNKNOWN");

    // 4) Evidence isolation: a record for another operation never lands under opA
    const before = (await paymentStore.getEvidence(opA)).length;
    await paymentStore.append({
      operationId: opB,
      event: "FOREIGN_OBSERVATION",
      payload: { note: "evidence belonging to a different operation" },
      timestamp: Date.now(),
    } as any);
    const after = await paymentStore.getEvidence(opA);
    expect(after.length).toBe(before);
    expect(after.find((e) => (e as any).event === "FOREIGN_OBSERVATION")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// PSD-06 — LATE_EFFECT_ARRIVES
// ---------------------------------------------------------------------------

describe("PSD-06 LATE_EFFECT_ARRIVES", () => {
  test("late effect reattaches to the ORIGINAL attempt via fenced retrieval resolution", async () => {
    const opId = "psd-06-late-reattach";
    const { paymentStore, executionStore, seller, engine } = makeEngine({ forceTimeout: true });

    await paymentStore.createPaymentIntent(makeSettledIntent(opId));

    const { jobId, attemptId } = await engine.initiateExecution(opId, "EXECUTION_IDEMPOTENT");
    const first = await engine.processJob(jobId);
    expect(first.finalStatus).toBe("DELIVERY_UNKNOWN");

    // Late seller effect arrives as a retrieval observation while the claim is live
    const fence = await executionStore.claimJob(jobId, "worker-psd", 60_000);
    expect(fence).not.toBeNull();
    const gen = fence as number;

    const resolved = await executionStore.resolveRetrievalSuccessIfOwner(jobId, attemptId, gen, {
      responseStatusCode: 200,
      responseBody: { lateEffect: true },
    });
    // SAFE #48 vocabulary: this transition is the engine's `resolved_late` —
    // SUCCESS with retrieval provenance on the ORIGINAL attempt/operation.
    expect(resolved).toBe(true);

    // No NEW operation: every attempt belongs to the same operation identity.
    // (The engine had already created a same-identity retry attempt when the
    // response was lost; the late effect attaches to the ORIGINAL attempt.)
    const attempts = byAttemptNumber(await executionStore.getAttemptsByOperation(opId));
    for (const a of attempts) {
      expect(a.operationId).toBe(opId);
      expect(a.executionId).toBe(opId); // INV-9 identity preserved across attempts
    }
    const original = attempts.find((a) => a.attemptId === attemptId);
    expect(original).toBeDefined();
    expect(original!.status).toBe("SUCCESS");
    expect((original as any).responseBody).toEqual({ lateEffect: true });
    // Observation: the queued retry attempt stays PENDING under the now-COMPLETED
    // job — inert (recoverPendingJobs drains jobs, not attempts), noted for engine
    // owners; not a SAFE #48 violation (no duplicate effect is possible from it).

    const job = await executionStore.getJob(jobId);
    expect(job!.status).toBe("COMPLETED");

    // Still exactly one paid call and one settled payment
    expect(seller.getCallCount()).toBe(1);
    const intent = await paymentStore.getPaymentIntentByOperationId(opId);
    expect(intent.settlementState).toBe("SETTLED");
  });

  test("PSD-F1 (documented): after UNRESOLVABLE the late effect cannot reattach — no silent success, no new operation", async () => {
    const opId = "psd-06-f1-after-unresolvable";
    const { paymentStore, executionStore, seller, engine } = makeEngine({ forceTimeout: true }, "NONE");

    await paymentStore.createPaymentIntent(makeSettledIntent(opId));

    const { jobId, attemptId } = await engine.initiateExecution(opId, "NONE");
    const result = await engine.processJob(jobId);
    expect(result.finalStatus).toBe("UNRESOLVABLE");

    // Obligation exhausted its evidence window: terminal UNRESOLVABLE
    const job = await executionStore.getJob(jobId);
    expect(job!.status).toBe("UNRESOLVABLE");

    // A late effect cannot obtain a live claim on a terminal job...
    const fence = await executionStore.claimJob(jobId, "worker-psd", 60_000);
    expect(fence).toBeNull();

    // ...and cannot resolve the obligation through the retrieval path either
    const resolved = await executionStore.resolveRetrievalSuccessIfOwner(jobId, attemptId, 1, {
      responseBody: { lateEffect: true },
    });
    expect(resolved).toBe(false);

    // No silent success and no new operation: the obligation honestly stays
    // unresolved — the attempt is NOT re-closed as SUCCESS by the late effect.
    const attempts = await executionStore.getAttemptsByOperation(opId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].attemptId).toBe(attemptId);
    expect(attempts[0].status).not.toBe("SUCCESS");
    expect(attempts[0].status).toBe("DELIVERY_UNKNOWN");
    expect(seller.getCallCount()).toBe(1);
    const intent = await paymentStore.getPaymentIntentByOperationId(opId);
    expect(intent.settlementState).toBe("SETTLED");

    // Registry records this as DOCUMENTED with finding PSD-F1
    const psd06 = registry.scenarios.find((s) => s.id === "PSD-06");
    expect(psd06.verdicts.psd_outcome).toBe("DOCUMENTED");
    expect(psd06.verdicts.findings).toContain("PSD-F1");
  });
});
