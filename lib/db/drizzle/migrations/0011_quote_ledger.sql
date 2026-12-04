-- 0011_quote_ledger.sql — P2 (ecosystem research 2026-11-10)
--
-- Quote ledger: the LAST observed 402 quote per (METHOD, target) route.
-- The Secretariat policy engine (state-machine.ts validatePolicy) rejects a
-- new operation whose discovered requirement.amount differs from the previous
-- observation for the same route — cross-operation price-drift detection
-- (the x402#3866 x10-overcharge family). maxPrice alone is only a ceiling.
--
-- One row per quote_key, updated in place; a price CHANGE therefore requires
-- an explicit operator decision (updated policy / expectedPrice), never a
-- silent acceptance.

CREATE TABLE IF NOT EXISTS secretariat_quote_ledger (
  quote_key    TEXT PRIMARY KEY,
  method       TEXT NOT NULL,
  target       TEXT NOT NULL,
  amount       TEXT NOT NULL,
  network      TEXT NOT NULL,
  asset        TEXT NOT NULL,
  pay_to       TEXT NOT NULL,
  seen_at      BIGINT NOT NULL,
  operation_id TEXT,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
