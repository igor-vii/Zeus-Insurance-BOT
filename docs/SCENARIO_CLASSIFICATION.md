# Scenario classification ownership

This file previously contained a draft of the Argus scenario taxonomy. It was created in the Zeus/Secretariat repository by mistake and is **not** the source of truth.

The canonical Argus taxonomy now belongs in the separate Argus product repository:
`igor-vii/Argus-Agent-Test-Lab-product/docs/SCENARIO_CLASSIFICATION.md`.

The old generated 123-card draft is retained only as an immutable migration snapshot at:
`docs/archive/argus-scenario-registry-draft-2026-12-05.json`.

Secretariat tests under `zeus-secretariat/tests/` are implementation-level regression tests of Secretariat's own behavior. They may use Argus family identifiers for traceability, but they are not the Argus black-box test battery and must not be presented as such.

The SAFE #48 suite remains in this repository because it is valuable for regression-testing the Secretariat implementation. Its local fixture is:
`zeus-secretariat/tests/fixtures/psd-scenario-cards.json`.

No historical Argus seal, run result, or test evidence is rewritten by this ownership correction.
