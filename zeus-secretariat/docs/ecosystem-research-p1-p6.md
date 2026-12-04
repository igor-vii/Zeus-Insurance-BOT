# Экосистемное исследование x402 → Secretariat: P1–P6

Дата: 2026-11-10. Источник: поручение «изучи репозитории и ссылки в них,
сопоставь обсуждаемые проблемы и варианты решения, сравни с техническими
решениями Zeus-Secretariat, предложи модификации». Все шесть пропозалов
реализованы в этом же пакете; каждый — с тестами (файлы `tests/p1…p6-*.test.ts`).

## 1. Что изучалось

| Источник | Якорь | О чём |
|---|---|---|
| x402-foundation/x402 issue **#3866** | comment 7390031725 | x10-overcharge: продавец дрейфит цену 402 между вызовами, потолок `maxPrice` не спасает; обсуждение quote-контуров (Boundra/402Shield cross-checks) |
| x402-foundation/x402 issue **#4367** | comment 7406284891 | перепись 25 011 платных вызовов: 6.3% неудач, дубли settle 5/10, различие occurrence-vs-attempt, on-chain census 0.18% |
| x402-foundation/x402 issue **#4198** | comment 7417922315 | дизайн caller-supplied idempotency key: стабильный ключ от клиента как основа дедупликации |
| PR **#3922** (+ #3920) | — | expected-amount pre-sign control: сверка точной суммы ДО подписи, а не только потолка |
| PR **#4541** | — | docs: cap ≠ price check — «limit не является проверкой цены», фиксация честной семантики |
| PR **#4391** | — | testing guide: коды-не-сообщения, честный `settlement_pending` + tx |
| holistis/**agent-receipt-verify** | репо + CONFORMANCE.md edition 1 | лестница conformance 0–5 (offer-receipt), attempt-identity §5.5, salted commitment §5.6 (= PR #3827), ERC-1271/smart-wallet payerScope, ERC-8004 grounding, vectors/ как нормативные фикстуры |

## 2. Что у Secretariat УЖЕ было сильнее (не менять)

- Повтор платного ответа сохраняется durably (`STANDARD_PAID_CALL` →
  SettlementFeedbackService) — ровно то, чего нет у twzrd-x402-gate из #4367.
- Один submit на интент: durable CAS до сети; 2xx-без-квитанции = fail-closed
  (UNKNOWN), продавец не доверяется (его tx-claim проверяется reconcile).
- Seller tx claim не trusted: nonce-scan + multi-RPC консенсус.
- Egress-guard, канонические коды ошибок (codes-not-messages — совпадает с #4391).

## 3. Сопоставление «проблема → решение» и реализованные P1–P6

### P1 — детерминированный nonce (по #4198 + #4367)
- **Проблема:** случайный nonce привязывает авторизацию только к локальному
  реестру. Потеря стора / второй инстанс / replay Stage-B → on-chain дедупа
  нет, единственный универсальный ключ — сам EIP-3009 nonce, но он должен быть
  ПЕРЕВОДИМЫМ (re-derivable).
- **Решение upstream:** caller-supplied idempotency key (#4198).
- **Наше:** nonce = `keccak256("zeus.nonce.v1" | operationId | authorizer |
  payTo | value | asset | network)` — чистая функция интент-кортежа
  (`src/core/nonce-generator.ts: deriveDeterministicNonce`). Реестр остаётся
  in-flight-слоем; on-chain `authorizationState` фасилитатора становится
  кросс-инстансовым дедупом. Тесты: `p1-deterministic-nonce.test.ts`.

### P2 — quote-ledger + expectedPrice (по #3866, PR #3922/#4541)
- **Проблема:** `maxPrice` — только потолок; дрейф 402 МЕЖДУ операциями не
  ловится (наш же C2-контроль из лабы не был перенесён в прод).
- **Наше:** ①`PaymentPolicy.expectedPrice` — точная цена, принятая клиентом
  (например из offer-receipt, P6): любое расхождение → `POLICY_REJECTED`
  (fail-closed, дисциплина единиц как F-08); ②quote-ledger — последняя
  наблюдённая котировка на (METHOD, target): иное количество на следующей
  операции → `QUOTE_DRIFT_DETECTED` (изменение цены теперь требует явного
  решения оператора, не тихого принятия). Чистая логика:
  `src/core/price-binding.ts`; проводка в `validatePolicy`; хранилище:
  миграция `0011_quote_ledger.sql` + `postgres-store.getQuoteLedgerEntry/
  saveQuoteLedgerEntry` (опциональные методы стора — duck-typing). Тесты:
  `p2-price-drift-policy.test.ts`.

### P3 — точное совпадение Transfer (по #4367 occurrence-vs-attempt)
- **Проблема:** `value >= expectedMinValue` в §8-матчинге пропускал ЧУЖОЙ
  больший Transfer к той же паре (from, to) в мультиплатёжной транзакции
  (батчинг/свиры из on-chain census) — он мог «доказать» наш settle.
- **Наше:** `transferWithAuthorization` переносит РОВНО `authorization.value`,
  поэтому матчинг — равенство (`reconciliation-engine.parseTransferLogs`,
  `viem-onchain-checker.verifySettledProof`). Только больший Transfer →
  `UNRESOLVED_MANUAL`, не SETTLED. Тесты: `p3-exact-transfer-match.test.ts`.

### P4 — честная фиксация payer-аккаунтов (по holistis payerScope/ERC-1271)
- **Проблема:** смарт-кошелёк (ERC-1271/Safe) мог бы пройти verify, но settle
  ВСЕГДА упал бы on-chain: FiatToken `transferWithAuthorization` восстанавливает
  только ECDSA-подпись (ecrecover). Асимметрия verify/settle — ловушка.
- **Наше:** точный вердикт `payer_contract_wallet_unsupported` (eth_getCode
  проба ТОЛЬКО при рассогласовании подписи; верный EOA-подписант не затрагивается
  — EIP-7702-делегированные EOA остаются рабочими) + раскрытие в `/supported`:
  `payerAccountTypes: ["eoa","eoa-eip7702-delegated"]`. Тесты:
  `zeus-facilitator/tests/payer-account.test.ts` (6 шт.).

### P5 — occurrence/attempt/acceptance в evidence (по holistis §5.5)
- **Проблема:** «четыре слоя доказательств зависят от attempt-identity,
  которую никто не определяет» (ruiruii, erc-8004#99 → векторы attempt-identity).
- **Наше:** `SettledEvidenceBundle.attempt` (+ `NotSettledEvidenceBundle.attempt`)
  — id прогона, стратегия, время; ВСЕ наблюдения прогона несут тот же attemptId
  (свойство all-paths-agree); `SettledEvidenceBundle.acceptance` — явная запись
  принятия (expectedValue, valueExactMatch=true по P3, nonce-binding,
  requirement). Тесты: `p5-evidence-attempt-acceptance.test.ts`.

### P6 — offer-receipt с salted commitment + векторы holistis (по §5.6, PR #3827)
- **Проблема:** продавец не оставляет связующего артефакта котировки; лестница
  holistis показывает, что уровень 1–2 (объявление/подпись оффера) не достигает
  почти никто.
- **Наше (seller-side, api-server):** `GET /api/x402/offer` — тампер-эвидент
  оффер-риквиzit `{schema, offerId, method, path, network, asset, price, payTo,
  maxTimeoutSeconds, issuedAt, expiresAt, salt, commitment}`; commitment =
  keccak256 канонического преимиджа (соль внутри) — проверяется любым третьим
  лицом (`GET /api/x402/offer-verify`). Потребитель: клиент пинит offer.price в
  `policy.expectedPrice` (P2) — дрейф цены между котировкой и 402 теперь
  РАЗРЫВАЕТ операцию. **Честная граница:** это НЕ подпись (уровень 2 требует
  ключа) — тампер-эвидент коммитмент; 402-заголовок `extensions` пока не несёт
  offer-receipt (требует инъекции в официальный middleware — follow-up).
  Векторы holistis (attempt-identity/all-paths-agree) вендорены как регрессия:
  `tests/fixtures/holistis/` + `p6-holistis-vector-conformance.test.ts`.

## 4. Остатки и follow-ups

1. **Conformance ladder:** прогнать `node src/x402-conformance-check.mjs` из
   holistis/agent-receipt-verify против нашего продавца (уровни 0–2 бесплатны)
   — ожидаемо: 0 достигнут, 1–2 не достигнуты (замер, не приговор).
2. **Подписанный offer (уровень 2):** EdDSA/EIP-712 артефакт с ключом продавца
   — когда появится серверный ключ подписи.
3. **§5.6.4 on-chain opening:** коммитмент, вскрывающийся ровно в один
   AuthorizationUsed — требует платного уровня 5 (векторы PR #3827).
4. **X402Parser OfferLink:** научить клиента секретариата автоматически
   захватывать offer-receipt из 402, когда middleware начнёт его отдавать.

## 5. Дисциплина правок

- Все изменения — аддитивные/сужающие; ни один существующий тест не ослаблен.
- Миграция 0011 включена в канонический набор `scripts/apply-migrations.sh`
  (как требует F-16: свежий бутстрап + апгрейд проверяются сценарием раннера).
- Новые причины отказов НЕ расширяют поверхность отказов: quote-ledger недоступен
  → решение остаётся на maxPrice/expectedPrice (QUOTED_LEDGER_UNAVAILABLE в
  evidence), probe eth_getCode падает → сохраняется исходный крипто-вердикт.
