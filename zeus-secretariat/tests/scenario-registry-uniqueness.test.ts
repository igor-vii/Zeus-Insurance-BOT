/**
 * Scenario registry anti-duplication gate.
 *
 * Validates docs/scenario-registry.json (policy: docs/SCENARIO_CLASSIFICATION.md §6):
 *   - global uniqueness of scenario IDs and canonical family codes;
 *   - mandatory card fields (id, name, family, lifecycle_stage, implementation_ref,
 *     industry_mapping with canonical statuses for all four systems);
 *   - assigned industry-mapping values require justification; STRIDE values are canonical;
 *   - every implementation_ref exists on disk;
 *   - aka values unique across the battery (no scenario reachable by two legacy names);
 *   - PSD cards carry the full evidence profile and verdict matrix.
 */

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REGISTRY_PATH = join(__dirname, "..", "..", "docs", "scenario-registry.json");

const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));

const FAMILY_CODES = ["PII", "DEI", "EDI", "PSB", "EVR", "PSD"];
const LIFECYCLE_STAGES = ["pre_settlement", "settlement", "post_settlement", "cross_cutting"];
const CANONICAL_STATUSES = ["not_assessed", "not_applicable", "not_assigned"];
const MAPPING_SYSTEMS = ["cwe", "cvss", "stride", "hacken_eri"];
const STRIDE_VALUES = [
  "Spoofing",
  "Tampering",
  "Repudiation",
  "Information Disclosure",
  "Denial of Service",
  "Elevation of Privilege",
];
const MANDATORY_CARD_FIELDS = ["id", "name", "family", "lifecycle_stage", "implementation_ref", "industry_mapping"];
const PSD_EVIDENCE_FIELDS = [
  "settlement_verification_source",
  "destination_dedup_contract",
  "negative_evidence_window",
  "unresolved",
  "late_effect_reattachment",
];

describe("scenario registry anti-duplication gate", () => {
  const scenarios = registry.scenarios;

  test("registry is present with version and battery version", () => {
    expect(typeof registry.registry_version).toBe("string");
    expect(typeof registry.battery_version).toBe("string");
    expect(Array.isArray(registry.families)).toBe(true);
  });

  test("family codes are canonical and match the classification doc", () => {
    const codes = registry.families.map((f: any) => f.code);
    expect([...codes].sort()).toEqual([...FAMILY_CODES].sort());
    for (const f of registry.families) {
      expect(typeof f.name).toBe("string");
      expect(typeof f.scope).toBe("string");
    }
  });

  test("scenario IDs are globally unique and family-qualified", () => {
    const ids = scenarios.map((s: any) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of scenarios) {
      expect(s.family).toBeDefined();
      expect(s.id.startsWith(`${s.family}-`)).toBe(true);
    }
  });

  test("aka values are globally unique (no two scenarios share a legacy name)", () => {
    const akas = scenarios.flatMap((s: any) => s.aka ?? []);
    expect(new Set(akas).size).toBe(akas.length);
  });

  test("every card has mandatory fields with canonical values", () => {
    for (const s of scenarios) {
      for (const f of MANDATORY_CARD_FIELDS) {
        expect(s[f]).toBeDefined();
      }
      expect(FAMILY_CODES).toContain(s.family);
      expect(LIFECYCLE_STAGES).toContain(s.lifecycle_stage);
      expect(["curated", "auto"]).toContain(s.mapping);
    }
  });

  test("industry_mapping: all four systems present with canonical status; assigned requires justification", () => {
    for (const s of scenarios) {
      const im = s.industry_mapping;
      for (const system of MAPPING_SYSTEMS) {
        expect(im[system]).toBeDefined();
        const status = im[system].status;
        const assigned = status === "assigned";
        if (!assigned) {
          expect(CANONICAL_STATUSES).toContain(status);
        } else {
          // assigned value: justification mandatory; STRIDE restricted to canonical set
          expect(typeof im[system].justification).toBe("string");
          expect(im[system].justification.length).toBeGreaterThan(0);
          if (system === "stride") {
            for (const v of im[system].value) expect(STRIDE_VALUES).toContain(v);
          }
        }
      }
    }
  });

  test("every implementation_ref exists on disk", () => {
    const repoRoot = join(__dirname, "..", "..");
    for (const s of scenarios) {
      expect(existsSync(join(repoRoot, s.implementation_ref))).toBe(true);
    }
  });

  test("PSD family: exactly PSD-00..06 with full evidence profile and verdict matrix", () => {
    const psd = scenarios.filter((s: any) => s.family === "PSD");
    expect(psd.map((s: any) => s.id)).toEqual([
      "PSD-00", "PSD-01", "PSD-02", "PSD-03", "PSD-04", "PSD-05", "PSD-06",
    ]);
    for (const s of psd) {
      expect(s.id).toMatch(/^PSD-\d{2}$/);
      for (const f of PSD_EVIDENCE_FIELDS) {
        expect(typeof s.evidence_profile?.[f]).toBe("string");
      }
      expect(["PASS", "FAIL", "UNRESOLVED", "DOCUMENTED"]).toContain(s.verdicts.psd_outcome);
      expect(["pass", "fail", "insufficient_evidence", "not_applicable"]).toContain(s.verdicts.argus_verdict);
      expect(typeof s.verdicts.safe_status).toBe("string");
    }
  });

  test("DEI and PSD are distinct families (replay vs post-settlement risk zones)", () => {
    const dei = scenarios.filter((s: any) => s.family === "DEI");
    const psd = scenarios.filter((s: any) => s.family === "PSD");
    expect(dei.length).toBeGreaterThan(0);
    expect(psd.length).toBeGreaterThan(0);
    // no card may belong to both; ids are family-qualified so this holds structurally
    for (const s of psd) expect(s.id.startsWith("DEI-")).toBe(false);
  });
});
