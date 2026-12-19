---
name: patron-supplier-onboarding
description: >-
  Add a new supplier (مورّد) to Patron the way GamesDrop, Reloadly, Bulk Epin, FazerCards
  and FoxReload were built in apps/api/src/modules/providers: the ProviderAdapter class
  and its registration, encrypted keys entered from the dashboard, catalog import and
  sync, the double-payment guards (open supplier order, stable supplierKey, lookupByKey or
  marksFirstSend, the reconciler), the balance guard funded() / BALANCE_STRICT_CODES, the
  maxUnitCost / saleCeiling price caps, scrubSecrets, hiding password products
  (requiresSecretLogin), off-by-default until the owner approves, and the required tests.
  Use for "إضافة مورّد", "مورّد جديد", "ربط مورّد", "محوّل", "adapter", "supplier API".
---

# Patron supplier onboarding

Money rules for purchases are in `patron-payment-guardian`; profit and spend are in
`patron-accounting`; product data is in `patron-product-manager`. This skill is the
build order for one new supplier. All paths below are under `apps/api/src/modules/providers/`
unless stated.

## 0. Read the supplier's API first (write the answers in the adapter's doc comment)
- Does it accept **our idempotency key** (header or body) and return the original order on
  a repeat? FazerCards: `Idempotency-Key` header; Bulk Epin: `idempotency_key`; FoxReload:
  `request_id`.
- Can we **find an order by our key** without buying? (Bulk Epin, GamesDrop, Reloadly: yes →
  `lookupByKey`. FazerCards: no → `marksFirstSend`.)
- **Live price** endpoint (quote without buying)? **Balance** endpoint and its currency?
- A documented **test order** or sandbox? Webhooks and their signature? Rate limits?
- Which products need a password / login code from the customer (they will be hidden).
Pick the closest existing adapter as the template: `adapters/foxreload.adapter.ts` (smallest,
HMAC-signed), `bulkepin.adapter.ts` (bearer, quote → order, lookup by key),
`fazercards.adapter.ts` (Idempotency-Key header, no lookup), `reloadly.adapter.ts` (OAuth2
client secret, `NEEDS_SECRET`), `gamesdrop.adapter.ts`.

## 1. The adapter: `adapters/<code>.adapter.ts`
`@Injectable() export class XAdapter extends BaseHttpAdapter implements ProviderAdapter`
(+ `ProviderAdapterCatalog` when it has a catalog). Contract:
`adapters/provider-adapter.interface.ts`.
- `readonly code = '<code>'`: lowercase, equals `providers.code` in the database.
- `fulfil(req, creds)`: **MUST be safe to call twice with the same key**. Send
  `req.idempotencyKey` as the supplier's idempotency field; `req.reference` is our item id.
  On an exception return `this.toSubmitFailure(err, req.idempotencyKey)`: a timeout, a drop
  after sending or a 5xx (`ProviderHttpError.maybeExecuted`) becomes
  `PENDING` with ref `unconfirmed:<key>` (`UNCONFIRMED_REF_PREFIX`), never a failover.
  A refusal that provably bought nothing is `FAILED` (`retryable` = would another supplier
  succeed?).
- `checkStatus(ref, creds)`: on error return `this.lookupFailed(ref, err)` (stays PENDING).
  A ref starting with `unconfirmed:` is resolved through `lookupByKey` (see
  `bulkepin.adapter.ts` `checkStatus`).
- Never return `DELIVERED` for a code / gift card without the codes, quantity included
  ("completed without codes" stays PENDING with `raw.needsStaff`).
- Optional `raw` fields the engine reads: `unitPrice` (what the supplier really charged, for
  daily spend), `priceAboveCap`, `accountRefusal` (bad key / frozen wallet → supplier marked
  unhealthy + urgent notice), `needsStaff` (Arabic text for a stuck case).
- Flags: `quotesLivePrice` (adapter prices at purchase and enforces the caps itself),
  `notFoundFinalAfterMs` (when "order not found" by key may count as "not executed";
  leave undefined if the supplier reports late, like Reloadly), `marksFirstSend` (adapter
  understands and strips the `<key>~t<ms>` first-send suffix; only FazerCards today; an
  adapter without it would send the suffix as a new key → second purchase).
- `quote(sku, creds, qty)`: read only, never throws, returns `SupplierQuote`.
- `getBalance`, `healthCheck`: cheap; the health job (`ProvidersService.runHealthChecks`)
  stores `balance`, `balanceCurrency`, `balanceAt` every couple of minutes.
- Requests go through `this.request()` (timeout from `creds.timeoutMs`, uniform errors).
  Anything persisted to `provider_calls.requestBody` goes through `this.redact()`; never
  log the key, the secret or delivered codes.

## 2. Price caps (no sale at a loss)
The engine passes `maxUnitCost` and `saleCeiling` from `purchaseCap()` (`purchase-cap.ts`):
the agreed `product_providers.providerCost`, never above what the customer paid per unit
minus one cent, and for wholesale orders the frozen minimum margin. A live-price adapter
refuses above them with the existing codes: `price_above_cost` and `below_sale_price`
(see `bulkepin.adapter.ts` / `fazercards.adapter.ts`). A fixed-price adapter is checked by
`ProviderEngine.fulfilItem` before sending. If the supplier re-prices after accepting,
set `raw.priceAboveCap: true`: the engine delivers, then `stopAboveCap` disables that link
(`CAP_STOP_KEY = 'supplierCapStop'` in product metadata) and alerts the owner.

## 3. Register it (all five places, or it silently does nothing)
1. `provider-registry.service.ts` → the class list in `onModuleInit`.
2. `providers.module.ts` → `providers: [...]`.
3. `dto/provider-setup.dto.ts` → `CONNECTABLE`; and `NEEDS_SECRET` if it needs a client secret.
4. `provider-setup.service.ts` → `DEFAULTS` (`name`, documented `baseUrl`).
5. `supplier-balance.ts` → add the code to `BALANCE_STRICT_CODES` if it reports a USD
   balance (then an unknown or stale balance blocks sales, see §5).
Dashboard: `apps/admin/lib/suppliers.ts` (`SupplierCode`, description), the connect form in
`apps/admin/app/(app)/suppliers/page.tsx` and the detail page `suppliers/[id]/page.tsx`
(follow `BulkEpinConnect` in `apps/admin/components/suppliers/BulkEpinTools.tsx`). Arabic UI text first (`patron-admin`).

## 4. Keys: encrypted in the database, never in code or env
The owner pastes the key in the dashboard → `POST /admin/providers/connect`
(`providers.rotate_key`) → `ProviderSetupService.connect` stores `apiKeyEnc` /
`apiSecretEnc` with `CryptoService.encrypt` (`ENCRYPTION_KEY`), audits
`providers.connect`, and `status()` never returns it. `ProviderRegistry.credentialsFor`
decrypts per call. So: no supplier key in `.env`, `render.yaml`, tests, fixtures, commits
or chat; tests use fake keys and `nock`/mocked `fetch`. Sandbox flag lives in
`extraConfig.sandbox`; owner limits in `extraConfig.dailyLimit` and `lowBalanceAlert`.

## 5. Balance guard and daily cap
- `funded(snapshot, need)` / `anyFunded(links, qty)` in `supplier-balance.ts`: a product is
  sellable only if one active link's supplier balance covers `providerCost × qty`. Snapshot
  older than `BALANCE_MAX_AGE_MS` (30 min) or not USD = unknown → **not** funded for codes in
  `BALANCE_STRICT_CODES` (bulkepin, fazercards, reloadly), still funded for the others.
- The engine skips an unfunded supplier (`balance_short`), parks the item when none is
  funded (`parkIfUnfunded` → deferred delivery, ADR 023), and stops a supplier for the day
  at `dailyLimit` using `ProviderEngine.spentToday` (same rule as `SPENT_CALL_SQL` in
  `supplier-board.ts`; see `patron-accounting`).

## 6. Double payment: what protects you (do not bypass it)
- `openIntent` writes a `provider_calls` row with `openOrder = true` and commits it
  **before** sending. Partial unique index `provider_calls_one_open_per_item`
  (`OPEN_ORDER_INDEX`, `supplier-order.ts`) = one open supplier order per item, any supplier.
  While open: no other supplier, no manual delivery, no stock delivery, no full refund
  (`supplierOrderOpen()` → 409 `SUPPLIER_ORDER_OPEN`).
- `supplierKey(orderItemId, providerId)` is a stable sha256 per item+supplier; it changes
  only after an explicit refusal recorded for that pair (or `STAFF_CLOSED_CODE`).
- The reconciler: `JOBS.POLL_PENDING` every minute → `FulfilmentProcessor.pollPending` →
  `ProviderEngine.dueForReconcile` → `pollItem` asks the **same** supplier by ref or by key
  (`lookupByKey`), resends with the same key only within `RESEND_MAX_AGE_MS`, releases after
  `NOT_FOUND_RELEASE_COUNT` "not found" answers (and `notFoundFinalAfterMs`), and watches
  released orders for 72 h (`CLOSED_WATCH_MS`); codes that appear later are held and the
  owner is alerted.
Your adapter's job is only to make these work: honour the key, report "maybe executed"
as PENDING, and answer lookups truthfully.

## 7. Customer secrets
- `requiresSecretLogin(inputSchema)` (`sensitive-inputs.ts`): password / OTP / login-code
  fields. Products of such games are created hidden by imports
  (`SupplierTopupsService.createProducts`), never re-shown by sync, and refused by
  `QuotesService` (owner rule, 19 Dec 2026). Read recipient fields with
  `adapters/topup-fields.ts` (`TopupField`: key, label, type kept as the supplier gives
  them) so the rule sees the real names.
- Sensitive inputs (email etc.) are encrypted, decrypted only at purchase, and every
  supplier response is passed through `scrubSecrets(outcome, secrets)` in the engine before
  it is stored, logged or notified; `SensitiveInputsService` purges them after delivery
  (`SENSITIVE_TTL_DAYS` = 7 at most). Do not log `req.inputs` in the adapter.

## 8. Catalog import and sync
- Search for the owner: `searchCatalog` + `testOrder` (`ProviderAdapterCatalog`); linking is
  `ProviderSetupService.link` (link created `isActive: false`).
- Mass top-up import (Bulk Epin, FazerCards today): `supplier-topups.service.ts`
  (`SupplierTopupsService.run` → `crawl` → snapshot → `importGroups` → `applyGone` →
  `followPrices`), pure rules in `supplier-topups.ts` (`TopupSupplier`, `TOPUP_SUPPLIERS`,
  `excludeReason`). It buys nothing, deletes nothing, never re-shows what the owner hid,
  runs with a lock, chunks writes (`CREATE_CHUNK`, `SQL_CHUNK`) and pauses between pages to
  respect rate limits. First run by the owner's button only, then the schedule
  (`JOBS.SUPPLIER_TOPUPS` in `SUPPLIER_SCHEDULE`, supplier-catalog queue, concurrency 1).
- Huge catalogs stay in the bulk sections (`BULK_CATEGORIES` in `bulk-catalog.service.ts`),
  which the store's catalog load excludes; never add 10k products to the normal store.
- Price follow and hide/show reuse `price-follow.ts`, `STOP_FLAGS` (`supplier-board.ts`).

## 9. Off by default until the owner says yes
Connecting is the owner's act. New links start `isActive: false`; products stay
`delivery: MANUAL` until the owner turns automatic delivery on (`setAuto`,
`POST /admin/providers/links/:linkId/auto`, or `activateAvailable` after a quote check).
New scheduled jobs for the supplier stay off until the owner's first manual run. Never
flip these in a migration, a seed or a catalog pack.

## 10. Tests (all required before asking for activation)
- `test/unit/<code>.adapter.spec.ts` (mock `fetch` like `foxreload.adapter.spec.ts`): key
  sent as the idempotency field; success with codes; timeout / 5xx → PENDING
  `unconfirmed:`; 4xx → FAILED with the right `retryable`; `price_above_cost` and
  `below_sale_price`; no DELIVERED without codes; `lookupByKey` mapping; balance currency;
  the key never appears in `raw`.
- Engine with the real adapter: like `test/unit/bulkepin.engine.spec.ts`.
- Integration on Postgres: add the adapter to
  `test/integration/supplier-double-pay.adapters.spec.ts` (nock; concurrent fulfils buy
  once, timeout then same-key resend returns the original order, switch of link while an
  order is open). Keep `supplier-double-pay.concurrency.spec.ts` green.
- Registration: `provider-registry.service.spec.ts`, `provider-setup.dto.spec.ts`; balance
  rule: `supplier-balance.spec.ts`; import: `supplier-topups*.spec.ts` if it joins topups.
- Then the gates in `patron-dev-fast`, and a review by `patron-payment-guardian` +
  `patron-security` (secrets, logging).

## Checklist before the owner activates it
- [ ] Adapter doc comment answers every question of §0 with links to the supplier docs.
- [ ] Registered in all five places of §3; dashboard can connect it; key never echoed.
- [ ] Same key twice → one purchase, proven by the integration test.
- [ ] Unknown outcome → PENDING, resolved by the reconciler at the same supplier only.
- [ ] Caps enforced; `unitPrice` reported; strict-balance decision recorded.
- [ ] Password / login-code products hidden; no customer secret or code in logs.
- [ ] Test order (or sandbox) done from the dashboard, with the owner watching.
- [ ] Owner sets `dailyLimit` and `lowBalanceAlert`, then enables links one by one.
- [ ] Backup covers any new table (`patron-backup`); docs in `docs/suppliers/`.

## Verify this skill worked
The new supplier buys exactly once per item under concurrency and timeouts (tests), its key
lives only encrypted in the database, and nothing sells through it until the owner enables it.
