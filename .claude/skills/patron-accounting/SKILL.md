---
name: patron-accounting
description: >-
  Protect Patron's books: the append-only wallet ledger and its drift check, profit and
  cost (frozen unit cost at purchase, base currency, /admin/reports/profit), net revenue,
  supplier spend and the daily cap (SPENT_CALL_SQL / spentToday), refunds to the wallet and
  deferred delivery, reconciliation, what is forbidden, and the tests every financial
  change needs. Use for "الأرباح", "التكلفة", "المحاسبة", "دفتر المحفظة", "تقارير المال",
  "المطابقة", "صرف المورّدين", "الهامش", profit, margin, ledger, reconciliation, or before
  touching reports, wallet, refunds, prices or supplier spend. Pair with
  patron-payment-guardian (its invariants are not repeated here).
---

# Patron accounting guard

`patron-payment-guardian` holds the money invariants (one charge per order, locks,
idempotency, server-side totals, refunds ≤ captured, the order state machine, commissions).
Load it first. This skill adds where each money figure is **recorded** and **reported**,
and how to change those without rewriting history.

## 1. Where money lives (read these before any change)

| Figure | Source of truth | Code |
|---|---|---|
| Wallet balance | `wallet_transactions` (append-only); `wallets.balance` is a cached projection | `wallet/wallet.service.ts` `WalletService.post` / `credit` / `debit` / `adjust` |
| Order price | frozen on the order: `unitPrice`, `lineTotal` (order currency), `fxRate` (order units per base unit), `total`, `totalBase` | `orders/quotes.service.ts` → `OrdersService.createFromQuote` |
| Order cost | `order_items.unitCost`, base currency, frozen from the quote's `unitCostBase` (planned link's `providerCost`, else `product.costPrice`) | `quotes.service.ts` (`unitCostBase`), `orders.service.ts` (`unitCost: qi.unitCostBase`) |
| Wholesale terms | `orders.priceTier`, `fxMarkup`, `wholesaleMinMarginPercent` (frozen) | `catalog/wholesale.ts`, `providers/purchase-cap.ts` |
| Refunds | `refunds` (`amountBase`, status PROCESSED) | `refunds/refunds.service.ts` |
| Supplier spend | `provider_calls` purchase rows (`unitPrice` the supplier reported, else `maxUnitCost` sent) | `ProviderEngine.spentToday`, `providers/supplier-board.ts` |
| Commissions | `commissions` (one per order) | `agents/commissions.service.ts` → `patron-agents` |
| Base currency | `currency.base` = `BASE_CURRENCY` env, default `USD` | `config/configuration.ts`, `fx/fx.service.ts` |

Money helpers: `common/money/money.ts` (`D()`, `sum`, `roundMoney`, `serialiseMoney`).

## 2. The ledger
- Every balance change is one `WalletService.post` call inside the caller's transaction: it
  takes the wallet lock (`acquireLocks`, rank WALLET), re-reads the balance, refuses a
  negative result, updates the projection and inserts a `wallet_transactions` row with
  `balanceBefore`, `balanceAfter`, `type` (`WalletTxnType`: TOPUP, ORDER_PAYMENT, REFUND,
  ADMIN_ADJUSTMENT, CASHBACK) and a `referenceType` / `referenceId`.
- **Append-only by convention**: there is no `walletTransaction.update` or `.delete`
  anywhere in `src/`. Keep it that way (check with
  `grep -rn "walletTransaction\.\(update\|delete\)" apps/api/src`). A mistake is corrected
  by a new entry: `WalletService.adjust(userId, currency, amount, reason, actorId)` writes an
  ADMIN_ADJUSTMENT plus an audit row.
- Drift: `WalletService.findDrift(since)` compares `wallets.balance` with `SUM(amount)`;
  `JOBS.RECONCILE_WALLETS` (`queues/processors/maintenance.processor.ts`) logs drift and
  **never auto-corrects** (the evidence matters). `findDriftFull()` for a full sweep. Any
  drift is a bug in a write path: find it, do not "fix the number".
- Wallet top-ups (`wallet/topup/`) credit once per approved request (the transaction id is
  stored on the request).

## 3. Profit and cost
- `GET /admin/reports/profit` → `ReportsService.profit`: per period of `paidAt`,
  revenue = `SUM(lineTotal / fxRate)`, cost = `SUM(unitCost × quantity)`, only items with
  status `DELIVERED`. `/admin/reports/profitability` (`AnalyticsService.profitability`) and
  `/admin/reports/price-tiers` (`ReportsService.priceTiers`) use the same frozen columns.
- Net revenue everywhere comes from `reports/sales-sql.ts`: `PAID_ORDER`, `COUNTED_ITEM`,
  `NET_JOINS`, `NET_REVENUE` = `totalBase − max(processed refunds, owed failed lines)`.
  The reports page and the dashboard summary (`summary.service.ts`) share it so they agree.
  A new money figure reuses these fragments; it does not re-derive them.
- The cost is what we planned to pay at quote time, frozen. What the supplier actually
  charged is in `provider_calls` (`responseBody.unitPrice`). If the owner wants "actual
  margin", add it as a separate figure from `provider_calls`; do not overwrite `unitCost`.
- Currency: all report math is in the base currency (divide order amounts by the order's
  own `fxRate`). Never convert an old order with today's rate.

## 4. Supplier spend and the daily cap
- One purchase call costs `CALL_COST_SQL` =
  `COALESCE(responseBody.unitPrice, requestBody.maxUnitCost, 0) × requestBody.quantity`.
- It counts as spent when `SPENT_CALL_SQL`: `success AND (errorCode IS NULL OR errorCode =
  CLOSED_STAFF_DELIVERED_CODE)`. "Not found" releases and staff closes after "supplier did
  not execute" are not spent.
- `ProviderEngine.spentToday(providerId)` applies the same rule for the UTC day and enforces
  `extraConfig.dailyLimit` before each purchase. The supplier board (`spend7`, `spend30`)
  uses `CALL_COST_SQL` and `SPENT_CALL_SQL`. **Change one, change both**, with a test in
  `test/integration/supplier-board-spend.spec.ts`.
- Spend is in the supplier's currency (USD for all current suppliers).

## 5. Refunds, wallet returns and deferred delivery
- WALLET payments refund to the wallet (`WalletTxnType.REFUND` via `RefundsService`);
  manual transfers refund to the original method with the owner's reference (rules in
  `patron-payment-guardian`).
- Deferred delivery (ADR 023, `deferred/deferred-delivery.service.ts`): an item with no
  funded supplier waits; after the deadline `refundItem` creates the refund inside the
  order's transaction and marks the item (`deferredRefundId` unique, status CANCELLED) by a
  conditional update; `RefundsService.process` flips REQUESTED → PROCESSED once, so the
  wallet is credited once. A sweep that died mid-way is finished by `resumeRefunds`. An
  item with an open supplier order is never refunded in full (`SUPPLIER_ORDER_OPEN`).
- A refunded / cancelled / failed line leaves revenue through `NET_REVENUE` and leaves cost
  through `COUNTED_ITEM` / `DELIVERED` filters. Do not also subtract it elsewhere.

## 6. Reconciliation checks (run before saying "the books are right")
- Wallet drift: `findDriftFull()` returns 0 rows.
- Duplicate settled payments: `GET /admin/orders/attention` → `duplicatePayments` empty
  (unique index `payments_one_settled_per_order`).
- Refund ceiling: per payment `refundedAmount ≤ amount`.
- Supplier spend vs supplier statement: board `spend30` vs the supplier's own report;
  differences point to calls with `priceAboveCap` or unresolved open orders.
- Orders PAID / PROCESSING with no open supplier order and no manual action for > 15 min:
  the attention list.

## 7. Forbidden
- Updating or deleting old `wallet_transactions`, `payments`, `refunds`, `commissions`
  paid rows, or `provider_calls`; editing `orders.totalBase`, `fxRate`, `unitPrice`,
  `lineTotal` or `order_items.unitCost` after payment (migrations included).
- Computing profit of past orders with today's `providerCost`, `costPrice` or FX rate.
- JS `number` for ledger, order or report math: use `Prisma.Decimal` (`D()`), SQL `numeric`,
  and return strings (`serialiseMoney`). `Number` is accepted only at the supplier boundary
  (adapter prices, `purchaseCap().maxUnitCost`, `spentToday`), never stored back as money.
- Writing a wallet balance directly (`wallet.update({ balance })`) outside `post`.
- "Fixing" drift or a report by an UPDATE in production. Find the write path and fix code.
- Showing `unitCost`, supplier ids or supplier prices to customers or partners
  (`STAFF_ONLY_ITEM_FIELDS`, `forCustomer()` in `orders.service.ts`).
- A new money table not in the backup (`patron-backup`) or not in the reports' filters.

## 8. Tests every financial change needs
Write the test that shows old vs new behaviour first (`patron-auto-fixer`), then run:
- Unit: `wallet.service.spec`, `money.spec`, `reports.service.spec`,
  `report-summary.service.spec`, `analytics.service.spec`, `refunds.service.spec`,
  `payments.service.spec`, `deferred-delivery.spec`, `wholesale.spec`,
  `commissions.service.spec` (whichever the diff touches, plus the full unit suite).
- Integration (real Postgres, concurrency with `Promise.all`):
  `wallet.concurrency.spec`, `wallet-payment.concurrency.spec`,
  `wallet-topup.concurrency.spec`, `money-states.concurrency.spec`,
  `report-summary.spec`, `deferred-delivery.spec`, `supplier-board-spend.spec`,
  `agents-commissions.concurrency.spec`.
- E2E: `money-flows.e2e-spec`, `agent-wholesale.e2e-spec`.
- A report change asserts exact Decimal strings on a fixture with a refund, a failed line,
  a non-USD order and a wholesale order.
How to run them fast: `patron-dev-fast`.

## 9. Review before merge
Every diff under `wallet/`, `payments/`, `refunds/`, `reports/`, `deferred/`, `orders/`
money fields, `agents/commissions*`, `providers/purchase-cap.ts`, `spentToday` or
`supplier-board.ts` goes through `patron-payment-guardian` (agent
`.claude/agents/payment-guardian.md` in the AI team flow) and names, per figure touched,
the invariant and the test that proves it. Migrations on money tables are additive only and
rehearsed (`patron-release`).

## Verify this skill worked
For the change: every money figure it touches is listed with its source of truth, no
historical row is rewritten, drift and duplicate checks are clean, and the tests in §8 for
those figures pass.
