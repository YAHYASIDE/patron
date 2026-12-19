---
name: patron-skill
description: >-
  The single source of truth for working on the Patron monorepo (digital-products
  marketplace: game top-ups, gift cards, subscriptions, software licenses). Invoke
  this for ANY Patron task — understanding the system, building features, writing or
  reviewing API/admin/mobile code, running the app, debugging, database/migrations,
  CI, or deciding what to build next. It carries the architecture, the full API
  surface, the data model, the conventions, the run/debug recipes, and the response
  protocol. Keep it updated as the project grows: it is trained by editing it, not
  by magic.
---

> **قاعدة المالك الدائمة (أعاد تأكيدها في 17 ديسمبر 2026): اكتب للمالك بالعربية فقط.**
> كل رد أو تقرير أو سؤال أو ملخص، حتى أثناء العمل وبين الأدوات، يُكتب بالعربية.
> الإنجليزية فقط لما لا بد منه: الأكواد والأوامر والمسارات والروابط والمعرّفات.
> التفاصيل في `CLAUDE.md` §0، وهي تعلو على أي نمط افتراضي.

# Patron Skill

This is the project brain for **Patron**. Read it before acting on any Patron
task. It layers **on top of** the repo's `CLAUDE.md` engineering rules (which
always win on their topics). When this file and reality disagree, **trust the
code, fix this file.**

> **How this skill is trained:** it does not learn by itself. Every time we learn
> something new — a decision, a convention, a gotcha, a new module — we write it
> here in the same edit. That is the "training." A fact that only lives in chat is
> a fact that will be lost; a fact written here survives every new session.

---

## 1. What Patron is

A production-grade **digital-products marketplace** backend + (in-progress)
admin and mobile frontends. Customers buy game top-ups, gift cards,
subscriptions, and software licenses, pay from a wallet, and receive the
product (a code, a manual fulfilment, or an automatic provider top-up).

**Maturity (honest):**
- **Backend (`apps/api`): built and working.** 15 modules, 95 HTTP endpoints,
  40 DB models, 15 migrations, 86 test files, CI green, coverage ~93%.
- **Admin (`apps/admin`): built.** Real Next.js dashboard (login, dashboard,
  products, orders, currencies, settings) on the live `/api/v1`. Deployed.
- **Storefront (`apps/storefront`): built (phase 1).** Customer-facing Next.js
  store: home, catalog browse + search + category filter, product detail (game
  inputs + denominations), cart (localStorage), customer register/login,
  checkout (quote → order → pay), orders + code reveal, account + wallet. Talks
  to the PUBLIC `/api/v1`. **No guest checkout** — a quote needs a customer JWT.
- **Mobile (`apps/mobile`): Flutter scaffold.** Structure only.

The gap the user feels ("there's nothing to see") is real and expected: the
work went into the **engine**, not a visible **face**. Building the face is the
next phase and is now explicitly scoped.

## 2. Repository shape

Turborepo + npm workspaces. Drive everything from the **repo root**.

```
apps/api        NestJS 11 + Prisma 6 + PostgreSQL 16 + Redis/BullMQ (built)
apps/admin      Next.js 15 (App Router) + React 19 + Tailwind 3     (built)
apps/storefront Next.js 15 customer store + React 19 + Tailwind 3   (built, phase 1)
apps/mobile     Flutter                                             (scaffold)
packages/tsconfig   shared TS base configs (@patron/tsconfig)
packages/types      shared framework-agnostic type contracts (@patron/types)
deploy/ docs/ root compose   cross-cutting infra
```

Root scripts (Turborepo): `build dev lint lint:check typecheck test format
format:check clean docker:up docker:down`. Scope with
`--workspace=@patron/<name>`. Never bypass the task runner.

## 3. The API surface (apps/api)

Global prefix `/api/v1`. 15 controllers, 95 endpoints, grouped by module:

| Module | Base path(s) | What it does |
|---|---|---|
| auth | `auth` | register, login, refresh-token rotation, device tokens |
| catalog | `catalog`, `admin/catalog` | categories, games, products, banners, prices |
| orders | `checkout`, `orders`, `admin/orders` | quotes (15-min price lock), orders, order items |
| payments | `payments`, `webhooks` | pay an order, provider/payment webhooks |
| wallet | `wallet` | append-only ledger balance + transactions |
| refunds | `admin/refunds` | issue/track refunds |
| fx | `admin/fx` | currencies + frozen exchange rates |
| providers | `admin/providers` | top-up provider engine (strategy + registry) |
| reports | `admin/reports` | CSV exports, base-currency reporting |
| users / roles / permissions | `users`, `roles`, `permissions` | RBAC |
| notifications | `notifications` | templates + delivery |
| health / metrics | `health`, `metrics` | liveness, Prometheus metrics |

**Money-moving endpoints require an `Idempotency-Key` header** (checkout
quotes, payments, wallet ops). Missing it → 400.

Every error is one envelope (ADR 019):
`{ statusCode, error, message, correlationId, timestamp, path }`.

## 4. Data model (apps/api/prisma/schema.prisma)

40 models. The ones you touch most:

- **Identity/RBAC:** User, Role, Permission, UserRole, RolePermission,
  RefreshToken, VerificationToken, LoginAttempt, DeviceToken.
- **Catalog:** Category, Game, Product, ProductCode, Banner,
  Provider, ProductProvider, ProviderCall.
- **Commerce:** CheckoutQuote, QuoteItem, QuoteItemInput, Order, OrderItem,
  OrderInput, OrderResult, Payment, Refund, Coupon.
- **Money:** Wallet, WalletTransaction, Currency, FxRate, ProductPrice.
- **Infra:** OutboxEvent, IdempotencyRecord, InboundWebhook,
  NotificationTemplate, Notification, AuditLog, DailyRollup, SystemSetting.

Product **delivery** kinds: `CODE_POOL` (pull a pre-stocked code),
`MANUAL` (admin fulfils), `AUTO_PROVIDER` (call a top-up provider).

**Suppliers (automatic delivery):** GamesDrop is connected from the dashboard
«المورّدون» (`/suppliers`, `ProviderSetupService`, `GamesDropAdapter`): token
stored encrypted, links start with automatic delivery OFF, never buys above the
link's `providerCost`, a daily limit per supplier (counted from provider_calls),
and a timeout on create-order is looked up by the same transactionId — never a
second purchase. Test offer 999 proves the token without real stock.

**Supplier automation (Dec 2026, owner's rules):**
- A paid AUTO_PROVIDER item is bought after payment approval. Accepted-but-pending
  supplier orders are polled every minute (`JOBS.POLL_PENDING`).
- **One open supplier order per item (P0-1, order 002, 19 Dec 2026):** before any send the engine
  writes an intent row in `provider_calls` with `openOrder=true` in its own committed transaction,
  under the ORDER lock, after re-reading the item (PROCESSING, same `attemptCount`, order paid).
  The partial unique index `provider_calls_one_open_per_item` (migration
  `20261219000000_supplier_open_order`) refuses a second open row at any supplier. Helpers in
  `providers/supplier-order.ts` (`findOpenSupplierOrder`; older rows: last row `fulfil`+success =
  open). While open: no other supplier (retry with another → 409 `SUPPLIER_ORDER_OPEN`), no
  manual delivery (409 `SUPPLIER_ORDER_OPEN`), no stock delivery, no full refund (`ITEM_IN_FLIGHT`).
  Closed by delivery, a definitive refusal (row `success=false`), «المورّد أكّد عدم التنفيذ»
  (`closeSupplierOrder`), or the GamesDrop not-found rule below.
- **Reconciler** (`ProviderEngine.dueForReconcile` + `pollItem`, run by poll-pending): an intent
  with no answer (worker died / timeout) is looked up by the SAME key at the SAME supplier
  (`lookupByKey`) after 5 min, never bought elsewhere. GamesDrop `ORDER_NOT_FOUND` releases the
  order only after 3 consecutive answers AND 15 min since the intent (`notFoundFinalAfterMs`);
  the key is not rotated and the row (`errorCode='order_not_found'`) leaves the daily spend.
  Reloadly, Bulk Epin and FazerCards have no such window: they stay open until the supplier or staff settles them. A PROCESSING item claimed more than
  10 min ago with no supplier row is failed (`claim_abandoned`). Every 30 checks without an
  answer → URGENT `supplier.unresolved:<itemId>`.
- **Late/duplicate supplier codes** (delivered after a manual/stock delivery, a second success,
  or on a failed/refunded/closed order) are never given to the customer: stored encrypted in
  `supplier_held_results` (in the backup), URGENT `supplier.duplicate_purchase:<item>:<ref>`
  (order number, product, amounts, never codes), revealed only via
  `POST /admin/orders/:id/items/:itemId/held-results/reveal` (`orders.fulfil_manual` +
  `codes.manage`, audited by count). FazerCards/FoxReload `raw` carries no codes.
- **Payment-review follow-ups (same branch):** `provider_calls.tracked` marks rows the new engine
  wrote or adopted; the older-row rule (last `fulfil`+success = open) applies only to
  `!tracked && errorCode IS NULL`. A re-send (suppliers without `lookupByKey`) happens only for a
  PROCESSING item of an open paid order, and within 3 days of the intent; otherwise lookup-only and
  URGENT `supplier.no_resend:<item>`. A refusal on re-send is not a refusal of the first order:
  it stays open and asks staff (`needsStaff`). `marksFirstSend` adapters (FazerCards) get
  `<key>~t<intent ms>` when no reply was stored. After a not-found release the next purchase is
  pinned to the same supplier for 72 h (retry with another → 409) and the released row is looked
  up hourly (`dueForReconcile().watch` → `watchReleased`): if it appears, codes are held
  (`after_release`) + URGENT. A supplier accepting an intent staff had already closed reopens it +
  URGENT. `claimedAt` is cleared whenever an item leaves PROCESSING. `supplier.unresolved` is
  resolved on every settle. «سلّم يدويًا وأغلق طلب المورّد»:
  `POST /admin/orders/:id/items/:itemId/deliver-closing-supplier-order` (`orders.fulfil_manual`,
  `{values, resultType?, note}`; status row `supplier_order_closed_staff_delivered`, audited).
  `closeSupplierOrder` also closes open rows on FAILED/PENDING items. `syncStatus` steps
  PAID/FAILED → PROCESSING → COMPLETED. `LegacyCodeRedactionService` (once after boot, marker
  `supplier.legacy_codes_redacted.v1`) copies plain pins from old `provider_calls.responseBody`
  into `supplier_held_results` (`legacy_log`) and then strips them. Admin order page shows the
  open supplier order, held codes with «كشف الأكواد المحجوزة», and the deliver-and-close form.
- **Payment review round 2:** `provider_calls.watchUntil` (migration
  `20261219020000_provider_call_watch`): every supplier order closed without proof it was not
  executed (not-found release, `closeSupplierOrder`, deliver-and-close) is looked up hourly for 72 h
  (`dueForReconcile().watch` → `watchReleased`, lookup only, never a re-send); if it appears its
  codes are held (`after_release` / `after_staff_close` / `after_manual`) + URGENT, once per ref.
  `retry()` is 409 `SUPPLIER_ORDER_OPEN` whenever an open order exists (any item status), and
  `fulfilItem` never submits when one exists: it follows it like the reconciler (`followOpen`).
  Every intent is written `tracked=true`. Deliver-and-close needs `orders.retry` +
  `orders.fulfil_manual`, 10 min since the intent (`ITEM_TOO_RECENT`), and raises URGENT
  `supplier.closed_by_manual_delivery`. The not-found pin respects provider/link `isActive`
  (else `pinned_supplier_unavailable`, left for staff); `closeSupplierOrder` on a FAILED item with a
  pin clears it (`order_not_found_unpinned`, audited `orders.clear_supplier_pin`, same key), and
  closes an open row on a REFUNDED/CANCELLED item without changing it. `supplier.no_resend` is raised
  once per open row and reason; re-sends never go to a disabled supplier/link. Legacy redaction
  uses `providerRef = legacy:<provider_calls.id>`, strips a row only when every missing code was
  stored, and sends one owner notice `supplier.legacy_codes_held` with counts.
- «أظهر وفعّل» (`activateAvailable`, owner-triggered): a supplier price above `providerCost`
  or above our price **raises our selling price** (never lowers it) to cost
  +10% after discount, and fixed MRU prices to the same floor. It sets
  `providerCost` = cost +3% and then activates. A jump of more than 3× our
  price is left as `price_rose` for the owner (`raisedPrices` in
  `gamesdrop-activation.ts`).
- Daily price watch (`PriceWatchService`, maintenance job `price-watch`
  05:43 UTC; settings `supplier.price_watch` {enabled, minMarginPercent=5};
  last run `supplier.price_watch.last_run`). **Owner's rule of 18 Dec 2026**
  (replaces the old "freeze when the margin is thin"): pure logic in
  `providers/price-follow.ts` (`followDecision`), DB helpers in `price-context.ts`.
  - not locked + supplier cost rose → every sell price (USD `sellPrice` and every
    active `ProductPrice`) is multiplied by the same factor so the margin
    (lowest sell after discount, all currencies at today's FX ÷ cost) stays as it
    was; unknown previous cost or previous margin below the minimum → target
    max(previous, 10%, minMargin). Round UP: USD/EUR to the cent, MRU to a whole
    ouguiya (`stepFor`). `costPrice` updated, `providerCost` raised with
    `maxCost()` (never lowered). Audit `product.price_followed`; notice
    `supplier.price_raised:<id>:<day>`. Fixed USD `ProductPrice` rows are raised
    too (the store prefers them at sale time). When the cost did not rise
    (exchange rate, old-rule product, unknown cost) only prices under the floor
    are lifted (`floorPrices`, `reason` fx|old_rule|unknown_cost, said in the
    notice). Repeated runs at the same cost never compound (tested).
    A product is **never hidden for a price rise**, except a jump of more than 3×
    (vs last cost or sell price): not raised, `isActive=false` +
    `metadata.priceJumpStop`, URGENT `supplier.price_jump:<id>`; waits for the owner.
  - Writes re-read the row `FOR UPDATE` inside the transaction and skip it
    (`stale`) if price, fixed prices, cost, visibility, lock or deletion changed
    since the read; metadata is merged from the fresh row. Bulk raises write
    `sellPrice` + `costPrice` in ONE UPDATE guarded by the old price,
    `deletedAt IS NULL` and not `priceLocked`; fixed prices only `isActive`.
  - The owner toggling `isActive` by hand clears autoFrozen/lockedStop/keyPaused/
    priceJumpStop (`ownerMetadata`), so no job reverses the owner's choice.
    `setPriceLock` merges with jsonb in SQL (no read-modify-write).
  - cost dropped → one summary notice per run (`supplier.price_dropped:<day>`).
  - «تجميد سعر البيع»: `metadata.priceLocked = {at, by}`, set with
    `PATCH /admin/catalog/products/:id/price-lock {locked}` (catalog.write +
    catalog.pricing, audited), toggle `components/PriceLock.tsx` on the product
    page, badge «سعر مجمّد» in lists and on supplier links. Locked: prices never
    change; cost ≥ lowest sell → `isActive=false` + `metadata.lockedStop` and an
    URGENT `supplier.locked_stop:<id>`; resumes by itself when the cost drops
    below; margin under the minimum → `supplier.locked_thin` warning only.
    «أظهر وفعّل» does not raise a locked price either (status `locked`).
  - Old state: products hidden by the old rule (`metadata.autoFrozen`) come back
    on the next run with raised prices (one `supplier.price_rule_migrated`
    notice, audit `providers.price_follow.migrate`), unless deleted or locked.
  - Ordinary product PATCH keeps the internal marks (`keepInternalMetadata`).
  - Purchase-time guards (`saleCeiling`/`maxUnitCost` in the adapters) are
    unchanged: nothing is ever bought at a loss.
- **Live supplier price comparison (owner, 18 Dec 2026: «قارن الأسعار قبل قبول الطلب، واشترِ من الأرخص»):**
  - Adapters expose `quote(providerSku, creds, quantity?)` (read only, USD per unit): GamesDrop `find-one`
    with the line quantity (`canFulfillQuantity`), Reloadly `GET /operators/{id}` through `costNow` (the
    same cost math as `fulfil`; quantity not checked). Definitive answers: `not_found|out_of_stock|blocked|
    mapping` (mapping = the link cannot be bought: bad SKU, non-USD account, no local amounts);
    `error|timeout|unsupported` prove nothing. Fixed-price adapters
    (fazercards/foxreload) quote their `providerCost`.
  - `LiveQuoteService` (`providers/live-quote.service.ts`): cache per (provider, sku, quantity) 60 s (errors 15 s), `maxAgeMs` to refuse older answers,
    in-flight coalescing, 5 s timeout, 4 parallel. Pure rules in `providers/live-quote.ts`
    (`judgeQuote` fits|over|gone|unknown, `rankByLiveCost`, `feasibility`).
  - Fulfilment (`ProviderEngine.fulfilItem`): with ≥2 candidates and no open/forced supplier, candidates
    are re-ordered: fitting quotes cheapest first (tie → priority), then unknown ones, then over/gone at the end (never dropped: a cached answer may be stale);
    no fitting quote → the old priority order. Failover/idempotency unchanged (never after an unconfirmed
    attempt; key per item+provider). The comparison is saved on each purchase row:
    `provider_calls.requestBody.liveQuotes {ranked, quotes[], chosen}`.
  - Before payment (`QuotesService.create` → token `SUPPLY_CHECK` from the global `SupplyCheckModule` →
    `SupplyFeasibilityService`): each AUTO_PROVIDER line needs one supplier quoting ≤ what the customer
    pays per unit with exactly the purchase guard `purchaseCap` (unit price after product discount, ÷ quote
    FX, − 1 cent; NO coupon share: a coupon may take the whole margin) and ≤ agreed cost ×1.005. Blocked only
    if every supplier answered definitively, and only after re-asking with answers ≤ 10 s old → 400 `NO_SUPPLIER_AT_PRICE`
    («هذا المنتج غير متوفر الآن بهذا السعر، جرّب لاحقًا», with `productId`; the store drops the line and
    says why) + HIGH notice `supplier.no_seller:<productId>:<day>` (in-memory 10 min throttle). No answer or
    the whole check over 7 s → accepted as before.
- Catalog census (`supplier.catalog_census`, once after boot), 17 Dec 2026:
  - GamesDrop lists ~98.5k offers;
  - ~22k are sellable in MR and not ours: ~18k Steam/PC keys, ~4k cards
    (many payment, crypto or adult vouchers), 23 top-ups.
- `CatalogImportService` adds only `Top Up` + `Gift Cards`:
  - `EXCLUDED` covers adult, payment/money-transfer and crypto vouchers;
  - products are visible and AUTO_PROVIDER, priced at cost +10%;
  - batches of 500, at most 30 per supplier product;
  - the first batch runs once after deploy (marker `supplier.catalog_import`),
    later batches from the button in «المورّدون».
  - Names and art: `bootstrap/supplier-names.ts` (`SUPPLIER_BRANDS`, Arabic
    brand + denomination, e.g. «رصيد ستيم بعملات دولية 100 درهم إماراتي»).
    A known brand gets one game `sup-<slug>` with art `/art/sup-<slug>.svg`
    (`apps/storefront/scripts/generate-supplier-art.mjs`; a new brand needs a
    `SUPPLIER_BRANDS` row and a rerun of the generator). An unknown brand gets
    `gd-<productId>`. Like a game-less card we sell (Roblox): SKU
    `GC-ROBLOX-GD<offerId>` so it joins that brand page.
  - `supplier-polish.ts` (marker `supplier.catalog_import.polish.v1`, run by the
    pack runner) applied this once to the first 492 imported products and hid the
    emptied `gd-*` games.
  - Rewarble vouchers for a service (Spotify, ChatGPT…) are allowed; money
    transfer, crypto and adult vouchers stay excluded (`EXCLUDED`).
- Bulk sections (owner, 17 Dec 2026: «أضف أكثر ما يمكن», other regions are
  fine because customers use a VPN), `BulkCatalogService` (job `bulk-catalog`,
  02:27 daily + 8 min after boot, marker `supplier.bulk_catalog`, 20 h gap):
  - reads the whole GamesDrop catalog once (`readCatalog(..., 150 pages)`);
  - `pc-keys` «مفاتيح الألعاب»: Steam/Xbox/EA/Ubisoft keys
    (`game-keys.ts`), SKU `KEY-<STEAM|XBOX|EA|UBI>-<offerId>`, 3000/day,
    dearest first;
  - `intl-cards` «بطاقات الدول الأخرى»: Gift Cards not `allowed` for MR
    (`intl-cards.ts`), SKU `GD-<offerId>`, name with the country in Arabic
    (`regionAr`), 5000/day, known brands first;
  - prices of both are checked from that same catalog read with the same rule
    (`keysPriceCheck` → `followDecision`): out of stock / gone pauses
    (metadata.keyPaused) and resumes when back; a rise raises the prices in bulk
    (unnest updates); a locked price stops (lockedStop) at cost ≥ sell; old
    keyPaused products come back. One summary notice per run.
    `PriceWatchService` skips these categories (it quotes one offer at a time).
  - The store never loads these categories in `useCatalog`
    (`excludeCategory=pc-keys,intl-cards`); they have their own search pages
    `/keys` and `/cards`. Backups skip them unless referenced, and since
    Dec 2026 the backup streams (pages of 500 rows, temp file, chunked Drive
    upload), so its memory does not grow with the catalog.
- Reloadly census (`ReloadlyCensusService`, 18 Dec 2026, read only): 12 min after boot once per
  version (marker/result `supplier.reloadly_census.v1`) or `POST /admin/providers/reloadly/census`
  (providers.read). Airtime operators for MR ML SN MA DZ TN EG SA AE TR FR ES, the whole gift-card
  catalog aggregated page by page (separate OAuth token per audience: `ReloadlyAdapter.read(creds,
  'topups'|'giftcards', path)`), prepaid Visa/Mastercard, and a price comparison with GamesDrop-linked
  shop products (`reloadly-census.ts`: brand key = `cardBrand` + aliases, same face value + currency,
  same country or wide area; GamesDrop cost = `costPrice`, else `providerCost`). Log prefixes
  `reloadly airtime|mauritania|operators|giftcards|visa|compare|census`. Sandbox prices may be fake
  (`sandbox` flag in the result).
- International airtime (`IntlAirtimeService`, 18 Dec 2026, owner: «أضف كل أنواع الرصيد، واترك رصيد موريتانيا»):
  - category `intl-airtime` «رصيد الهاتف للدول», every Reloadly operator except MR (TOP-MATTEL-* etc. untouched);
  - plan in `intl-airtime.ts` (pure): FIXED local → one product per amount, FIXED sender-only → SKU
    `AIR-<op>-USD<amt>` / providerSku `<op>:usd:<amt>` (adapter sends `useLocalAmount:false`), RANGE → nice
    ladder ≈ $1–50 in local money, added once per operator (`ladder`, fx drift must not add SKUs daily);
    sell = cost ×1.10, providerCost = `maxCost`; cost includes Reloadly `fees.international(+Percentage)` when the
    operator lists them (planner and adapter alike); `maxPerOrder` 1; every product (PIN = GIFT_CARD too) has game
    `air-<iso>` with a phone input (regex from Reloadly `/countries` callingCodes), so `recipientPhone` is always sent;
  - metadata `cardBrand` = country, `area` = operator (`OP<id>`), so `card-brands` endpoints group them;
  - job `intl-airtime` 04:13 + 15 min after boot (marker `supplier.intl_airtime`, 20 h gap), pages of 200
    operators; never recreates a SKU (deleted included); price rule = shared `followDecision` (price-follow.ts)
    after a 0.5% fx deadband (`effectiveCost`), flags `lockedStop`/`priceJumpStop`; raises are one transaction per
    chunk (price + cost guarded by old sellPrice / not locked / not deleted, then fixed prices and limits for the
    returned rows only), so an interrupted run never compounds; amounts no longer offered → `airtimeGone`;
  - all flag writes are SQL jsonb ops on the current row (`metadata || …`, `metadata - key`), isActive computed
    from the remaining STOP_FLAGS; sync and gate share a lease row `supplier.intl_airtime.lock` (60 min stale);
  - gate `intl-airtime-gate` every 30 min: visible only when Reloadly is active, healthy and balance ≥ 10 USD,
    else `metadata.airtimeHeld` + ONE notice (`supplier.intl_airtime.held_notice`); when open, a product whose
    providerCost > 50% of the balance stays held (`cost_above_balance`); PIN products are created held
    (`pin_unverified`) until one PIN item was DELIVERED by Reloadly with a `code` result whose providerRef is a
    Reloadly transaction id (manual/stock/receipt-only do not count; the owner can show one PIN product by hand to
    test it); the adapter never marks a PIN top-up DELIVERED without a code (PENDING `pin:<id>`, polled, no rebuy);
    owner-hidden products (inactive with none of our flags) are never shown; the lock row is not backed up;
  - store `/airtime` (`components/AirtimeSection.tsx`: country → operator → phone + amount), section `airtime`
    in `lib/bulk.ts`. Backups skip these products unless referenced.
- Trial mode «وضع التجربة: إظهار كل منتجات الموردين» (owner, 18 Dec 2026: the shop is still in trial; show
  everything the suppliers have). Setting `store.trial_show_all` `{enabled, at, by}` (migration
  `20261218210000_store_trial_show_all` turned it ON; a missing row = OFF), admin switch `TrialModeCard` on
  /settings, `GET|PUT /admin/store/trial-mode` (catalog.read / catalog.write, audited `store.trial_on|off`).
  - READ-ONLY at the catalog: `catalog/trial-mode.ts` `visibleWhere`/`visibleSql` show `isActive` OR (inactive
    with a system flag in `TRIAL_FLAGS` — airtimeHeld/Stopped/Gone, keyPaused, keyPruned, autoFrozen, lockedStop,
    priceJumpStop, gamesdropDraft, trialOnly — and no `ownerHidden`). Jobs keep writing their flags; the read is
    not stored, so OFF hides what it opened at once. Used by findAllPublic/findOnePublic/cardBrands/brandAreas and quotes.
  - Sellable only if `trialSellable`: no `UNAVAILABLE_FLAGS` (keyPaused, airtime gone/stopped, lockedStop,
    priceJumpStop, autoFrozen, keyPruned, giftGone, airtimeHeld reason `pin_unverified`), cost known (> 0) and below
    the base sell price after discount. Otherwise greyed «غير متوفّر حاليًا» and quotes refuse (PRODUCT_UNAVAILABLE).
  - `ownerMetadata`: the owner hiding by hand writes `ownerHidden: true` (showing clears it), and any manual toggle
    clears trialOnly/keyPruned/gamesdropDraft/giftGone with the other auto-stop flags; clones of a flagged product get
    `ownerHidden`. The migration marks legacy hand-hidden drafts/pruned keys (last manual toggle in the audit log was
    a hide). A product inactive with no flag is treated as owner-hidden.
  - Purchase guard (`ProviderEngine.balanceShortfall`) while trial is ON, and always for a trial-opened (inactive,
    flagged) product: no supplier order whose providerCost × qty is above 50% of the supplier balance (`BALANCE_SHARE`,
    so two concurrent buys fit), live read 5 s, else the health-check balance < 30 min recorded in USD
    (`extraConfig.currency`), else refuse → next supplier or FAILED `balance_guard` for manual handling.
  - Imports while ON: bulk sections lift the daily caps (`TRIAL_PER_RUN`, visible as usual), `TrialCatalogService`
    (boot +25 min and on switch-on) runs all remaining GamesDrop import batches and adds Reloadly gift cards
    (`trial-gift-cards.ts`, SKU `RLG-<productId>-<face>`, category intl-cards, MANUAL delivery, link inactive with
    providerSku `gift:<id>:<face>`, `isActive=false` + `trialOnly`: visible only in trial; prepaid Visa/Mastercard,
    payment/crypto/adult, non-USD accounts and sandbox are skipped; fixed amounts only from
    `fixedRecipientToSenderDenominationsMap`, range cards only if fx is within 5% of minSender/minRecipient).
    Runs at boot +25 min, on switch-on (forced) and daily (6 h tick, 20 h gap claimed atomically in
    `store.trial_show_all.fill`), audits `store.trial_fill` (system actor). Each run re-prices trialOnly RLG rows
    whose price is still the one it recorded (`reloadlyGift.sell`) and flags `giftGone` on those no longer offered
    (after a complete read). GamesDrop products added while ON stay visible after OFF (card shows `addedStays`).
- Supplier pages (owner, 18 Dec 2026: «اعرض كل مورّد وحده وما عنده، وقارن الأسعار»), read only,
  `providers.read`, separate `SupplierBoardController` on `admin/providers` (ProvidersController untouched):
  `GET board` (cards from the DB only: stored balance/health, links, selling, today's spend/failures),
  `GET :id/overview` (status() live + catalog stats from the census settings per code via
  `catalogStats()`, product counts by category, stop flags keyPaused/autoFrozen/lockedStop/
  priceJumpStop/airtimeHeld(+reason)/airtimeGone, last 20 `fulfil` provider_calls without bodies,
  7/30-day ok/failed/spend with the same cost SQL as `spentToday`), `GET compare?search&brand&country&
  cheaper&page` (live = products with ≥2 active links, cost = `providerCost` per link; then the stored
  Reloadly census pairs not yet linked to both, labelled with the census date; `pageWindow()` pages
  live first). Pure helpers in `supplier-board.ts`. Admin: `/suppliers` = cards + price-watch +
  connect forms for a missing supplier, `/suppliers/[id]` tabs (الحالة والرصيد / ما عنده / ما نبيعه
  منه / الطلبات الأخيرة; GamesDrop tools on its page, Reloadly status/keys on its page),
  `/suppliers/compare`. The old page's forms live in `components/suppliers/SupplierTools.tsx`.
- Reloadly gift cards as a second supplier (18 Dec 2026): `ReloadlyAdapter` buys cards with
  `providerSku` `gc:<productId>:<face>` (optional `~<tag>` when two shop products share one offer):
  live price `GET /products/{id}` (census formula `giftCostFor`, fees included) → guards per unit →
  `POST /orders` (customIdentifier = key, senderName Patron, `recipientEmail` only from provider
  `extraConfig.giftRecipientEmail`) → codes `GET /orders/transactions/{id}/cards` (pin = code,
  cardNumber = serial when both). Success without all codes = PENDING `gc:<id>[:q<qty>]`, polled until
  the codes arrive; timeout/5xx = unconfirmed, `lookupByKey` checks the top-up then the gift-card
  report. Every explicit gift-card refusal (incl. INSUFFICIENT_BALANCE and price_above_cost) is
  retryable, so the engine falls to GamesDrop. `ReloadlyGiftcardsService` (20 min after boot, job
  `reloadly-giftcards` 04:53, `POST /admin/providers/reloadly/link-giftcards` providers.write) adds an
  active Reloadly link at the GamesDrop link's priority to every exact country/currency/face match
  (`reloadly-giftcards.ts`; only products with an active GamesDrop link and AUTO_PROVIDER delivery,
  USD accounts only), `providerCost = maxCost(cost, sell)`; daily it updates link costs only (never
  sell prices, costPrice, delivery or the GamesDrop link). Owner deleting a `gc:` link records the
  product in `supplier.reloadly_giftcards.unlinked` (never relinked); a link switched off stays off.
  Summary `supplier.reloadly_giftcards.v1`, one notice per run that linked something.
- Purchase-price export (owner, 18 Dec 2026, read only): `PriceExportService` + `PriceExportController`
  (`POST|GET /admin/providers/price-export`, `GET .../file[?plain=1]`, all providers.read, start and download
  audited `providers.price_export.*`). Background run in the API process, one at a time: lock = atomic UPDATE
  on `system_settings` `supplier.price_export` (stale after 10 min without heartbeat). Streams page by page
  (GamesDrop 1000/page: Top Up, Gift Cards, then all = «أخرى»; Reloadly gift cards and `/operators` 200/page,
  GET only; FoxReload/FazerCards: stored `providerCost` per linked product, «سعر محفوظ، لا يوجد كتالوج حي», or
  skipped «غير متصل») into `$PRICE_EXPORT_DIR` or `os.tmpdir()/patron-exports/supplier-prices-<ts>.csv.gz`
  (BOM, one Arabic header row, formula-injection guard, only the latest file kept; lost on restart). Pure
  mappers in `price-export.ts`; non-USD prices stay empty with the original in «ملاحظات». Card «تصدير أسعار
  الشراء (CSV)» on `/suppliers` (`components/suppliers/PriceExport.tsx`) polls every 5 s while running.
- **Bulk Epin** (18 Dec 2026, code `bulkepin`, `BulkEpinAdapter`), connected from «المورّدون» with one API key
  (encrypted; owner copies it from Bulk Epin → API & Keys). Docs: https://bulkepin.com/reseller-api and the
  contract https://bulkepin.com/api/public/v1/openapi.json. Base `https://bulkepin.com/api/public/v1`,
  `Authorization: Bearer <key>`, prepaid USD balance (`GET /balance`). No sandbox and no test order:
  «جرّب الربط» only pings. `providerSku` = `<kind>:<productId>:<offerId>` for `topups` (category_id:offer_id),
  `giftcards` (category_id:card_id), `gamekeys` (game_id:key_id); other kinds (Steam, Telegram, manual) are not
  bought. Purchase: `GET /offers` (recipient `ui.fields`, mapped from our inputs: exact key, then account/server
  aliases) → `POST /quote` (price now, no charge) → `price_above_cost` / `below_sale_price` guards →
  `POST /orders` with `idempotency_key` = our 40-hex key and `title` = `Patron <key>`. Create order re-prices
  with no cap: a charge above the cap is delivered and flagged `raw.priceAboveCap` (+ `unitPrice`, `cap`).
  **Generic engine rule (any adapter):** `ProviderEngine.apply` on `priceAboveCap` turns that product↔supplier
  link off; with no other active link the product is **hidden** (`isActive=false`, never switched to MANUAL:
  owner's rule «لا شيء يدويًا»). Writes `metadata.supplierCapStop[<providerId>]` {at, orderNumber, unitPrice,
  cap, hidProduct?} (shown on the link in «المورّدون»). Re-enabling auto delivery clears it and shows the product
  again only if this mark alone hid it (`hiddenOnlyByCapStop`); the owner's hand show/hide clears it too
  (`AUTO_STOP_KEYS`), audits `providers.link_stopped_above_cap` and raises URGENT `supplier.cap_breach:<productId>:<day>`.
  `raw.needsStaff` (Arabic text) on a PENDING outcome raises one HIGH `supplier.stuck:<itemId>` notice per item.
  A FAILED outcome with `raw.accountRefusal: true` (Bulk Epin sets it for 401 key refused / 403 wallet blocked)
  marks the provider unhealthy and raises URGENT `supplier.account:<providerId>` (the walk still fails over);
  a plain 401/403 from GamesDrop/Reloadly does not. Timeout,
  5xx, an undocumented status or a reply without an order id → `unconfirmed:` PENDING; `lookupByKey` scans
  the last 500 orders (`GET /orders`) for that title, never re-posts; not found stays unconfirmed for staff
  (there is no documented lookup by idempotency key, and the docs give no lifetime for the key, so we never
  re-POST: a re-POST of a lost order would buy at an unguarded price); not found → `needsStaff`. Top-ups
  deliver a receipt; cards/keys only with one code item per unit (`codes` strings, or objects:
  code/key/pin → code, serial/card_number → serial); fewer → PENDING + `needsStaff`. Topups quantity 1 only, cards/keys ≤ 10. Limits: 120 reads/min/key, 60
  purchases/min/account, 429 Retry-After 60 s. `quote()`: cards/keys use `POST /quote` (same source as the
  purchase guard); top-ups read `price_usd` from `/offers` because `/quote` needs the player id.
  Catalog browse: 8 products per page (`hasMore`), kind chosen in the link sheet. Price export section
  «Bulk Epin» reads every product's offers paced at 700 ms (≤ 1500 products per kind). Nothing is linked or
  created automatically; Bulk Epin also documents optional webhooks (`/webhook`, HMAC `X-BulkEpin-Signature`)
  that we do not use (polling only).
- **All supplier top-ups** «كل منتجات الشحن من المورّدين» (owner, 19 Dec 2026; phase 1A+1B, direct top-ups only):
  `SupplierTopupsService` (+ pure `supplier-topups.ts`, raw field parsing `adapters/topup-fields.ts`), `GET|POST
  /admin/providers/supplier-topups` (read: providers.read; start: providers.write + catalog.write, 202, audited
  `providers.supplier_topups.start`), card `components/suppliers/SupplierTopups.tsx` on `/suppliers`. Job
  `supplier-topups` 06:23 in the supplier queue, but only after the owner's first button press (summary
  `supplier.topups_import`), 20 h gap, never while the price export runs (and the export refuses while
  `supplier.topups_import.lock` is fresh).
  - Crawl Bulk Epin topups (700 ms pace, 429 waits) then FazerCards `tu` (600 ms), upsert into table
    `supplier_offers` (unique providerId+providerSku, `crawlId`, `goneAt`, `excludeReason`; not backed up).
    Group `bf:tu:<category>:<offer>` (URI-encoded parts) joins both suppliers.
  - Excluded (`EXCLUDE_REASONS`, owner's update 19 Dec 2026): Mauritania, `EXCLUDED` words, manual, free range,
    `unrepresentable_field` (a select without options, a key we cannot store), out of stock, ≤ $0.10. **No upper
    price limit** (purchaseCap, feasibility and the trial 50%-of-balance guard still apply). **Any field** the supplier
    declares becomes a game input with its exact key (Arabic label for known keys, else the supplier's label;
    options → select). **Login top-ups** (email/password) are imported: those inputs are `sensitive` (encrypted by
    QuotesService, masked «••••»/«محجوب», backup blanks them) and the game gets a mandatory `login_consent` field
    (type `consent`, option `yes`, help = «هذا الشحن يتطلب بيانات دخول حسابك. ننصح بتغيير كلمة المرور بعد استلام الشحن.»;
    validateInputs enforces it, the store renders a checkbox, saved inputs skip it).
  - Secrets lifecycle (`providers/sensitive-inputs.ts`, `SensitiveInputsService`): decrypted only in
    `ProviderEngine.decryptInputs` (purged values skipped), every supplier reply scrubbed (`scrubSecrets`) before
    provider_calls/logs/notices, purged to `[purged]` right after delivery and by job `purge-sensitive-inputs` every
    5 min (item delivered/refunded/cancelled, order failed/refunded/cancelled, quote not ACTIVE, or 7 days).
  - Security review (19 Dec 2026): the store cart (`lib/cart.ts`) never persists sensitive values: they live in an
    in-memory vault keyed by `secretRef`, line keys exclude them, the cart/checkout show «محجوب», and after a reload
    the checkout asks the customer to re-add the line (`cart.needsSecrets`); proven by `apps/storefront/test/
    cart-secrets.test.mjs` (`npm test`, node --test, in CI). Login inputs use `autoComplete` off/new-password with
    non-standard names; «لا نطلب كلمة المرور أبدًا.» is hidden when the schema has login fields. Engine
    `secretsFor(item)` scrubs every supplier outcome on all paths (submit, poll checkStatus, replay lookup/resend)
    and `purgeItem` runs after delivery via poll too. `validateInputs` forces encryption of `type: password` (and
    `email` when the schema has password/consent). Secret keys: pass/pwd/secret/security_code/pin/2fa/otp/backup_code…;
    a login offer with an unknown non-id field → `unrepresentable_field`; signature includes `sensitive`; supplier
    labels capped (80 / options 60). Values under 3 characters are not scrubbed from texts (documented limit).
  - Field filling (payment review): `adapters/topup-fields.ts` `aliasValue` — same key, else a true synonym only
    (`ACCOUNT_SYNONYMS` player_id/user_id/uid/id/account_id/game_user_id, `ZONE_SYNONYMS` zone_id/server_id/server/zone);
    role_id/username/bigo_id… never take the player id. Bulk Epin `fillFields` and FazerCards `fieldValues` (which now
    honours `required:false`) use it; `fieldsFit` = every required supplier field fillable + identical option sets.
    Every link the import adds (create, existing, merge) must pass `fieldsFit` against the product's game schema.
  - Pre-merge guard `splitGroup`: same ids but different category/offer name or price ratio outside 0.8–1.25 → the
    FazerCards offer becomes its own product (`topupSku(category, offer, 'fazercards')`).
  - Owner unlink (`ProviderSetupService.unlink`) writes `metadata.supplierUnlinked[providerId]`: never relinked, and
    no duplicate product is created for it. The owner toggling a link clears our `supplierLinkGone` mark.
  - Offers that become manual/free range/Mauritania/excluded word → link `blocked` (off, never re-enabled).
  - Gone (`goneDecisions`) only after a complete crawl ≥ 80% of the last complete one: link off +
    `metadata.supplierLinkGone[providerId]`; no active link → hidden `supplierGone` (in TRIAL/UNAVAILABLE flags,
    AUTO_STOP_KEYS, board STOP_FLAGS). Back → only our flagged links re-enabled; product shown unless
    ownerHidden, priceLocked (stays hidden, `supplierGone.returnedAt`) or another stop flag.
  - Prices of BF products follow `followPlan` → `followDecision` from the snapshot (no live quotes), only when
    every active Bulk/Fazer link was read in this run (out of stock counts as read); raised caps are written only for
    raises actually written; merged GamesDrop products only get link caps raised. PriceWatchService never sees BF products (it walks
    GamesDrop links only).
  - Migrations `20261219100000_supplier_offers`, `20261219100001_products_name_trgm_concurrently` (GIN
    trigram on products nameAr+nameEn).
- **Supplier balance is a sale condition, always** (owner, 19 Dec 2026): `providers/supplier-balance.ts`. The health
  check (every ~2 min) writes a snapshot `provider.balance` + `balanceCurrency` + `balanceAt` (migration
  `20261219300000_provider_balance_snapshot`). A link counts only if its supplier's known USD balance (≤ 30 min old)
  covers `providerCost × quantity`; unknown/stale/non-USD = insufficient for bulkepin/fazercards/reloadly, but the
  previous behaviour (counts) for gamesdrop/foxreload; a known short balance blocks everyone. Used by
  `catalog/availability.ts` (AUTO_PROVIDER routes → «غير متوفّر»; no live call per page view), by
  `SupplyFeasibilityService` (no funded link → 400 `PRODUCT_UNAVAILABLE` «هذا المنتج غير متوفر حاليًا», reason
  `supplier_balance`, before any live quote; only funded links are quoted) and by `ProviderEngine.fulfilItem` (skips an
  unfunded candidate, `balance_short`, retryable, to the next funded supplier). The trial-mode live 50% rule is unchanged.
- **Per-product margin** (owner, 19 Dec 2026): `metadata.marginPercent` (1–500; chosen over a column: it travels with
  the product like `priceLocked`, is merged with jsonb, kept by `INTERNAL_METADATA_KEYS`, and needs no migration).
  `PATCH /admin/catalog/products/:id/margin {marginPercent|null}` (catalog.write + catalog.pricing, audited
  `catalog.product.margin`) reprices at once with `marginPrices` (USD + active fixed prices = cost × (1+m) after discount,
  rounded up; not when locked → `reason: locked`; no cost → `no_cost`; null → back to default, no reprice). Admin
  `components/MarginCard.tsx` on the product page. `followDecision` takes `marginPercent`: with an override it raises to
  exactly that margin (also when the margin fell below it: reason `margin`), never lowers; without one the old rule.
  Price watch (GamesDrop) and the top-ups nightly follow pass it; imports start at the default 10%.
  Payment review (19 Dec 2026): `setMargin` locks the row (`SELECT … FOR UPDATE`) and computes inside the transaction
  (fixed prices updated only if unchanged); cost base = max(costPrice, cheapest active funded link cap ÷ 1.03), flagged
  `costStale`; `GET /admin/catalog/products/:id/margin?marginPercent=` previews (USD, MRU, `lowers`) and the card asks for
  confirmation before a lower price. Feasibility runs the DB-only balance check for every line before the 7 s
  live-quote race. The health check raises HIGH `provider.balance_stale:<id>` when a strict supplier with active links
  has no balance read for 30 min (resolved once read again).
- Brand check 17 Dec 2026: Google Play 640, Netflix 135, Amazon 543,
  Twitch 151 offers, all for other countries; Xbox ~5.9k; Call of Duty 165;
  Shahid, Snapchat and Microsoft Office are not at GamesDrop (need another
  supplier).

**FazerCards (18 Dec 2026, rewritten from the official docs):** `FazerCardsAdapter`, base URL
fixed in code `https://api.fzr.cards/api/v2` (`FAZERCARDS_API_URL`; the DB `baseUrl` is ignored,
and `connect()` corrects the old seeded guess). Docs: https://reseller.fazercards.com/en/docs,
OpenAPI https://api.fzr.cards/public/docs/openapi.json. Header `X-API-Key: fc_…`. Connect from
«المورّدون» (`FazerCardsConnect`/`FazerCardsStatus` in `components/suppliers/FazerCards.tsx`),
key only (no secret), never the MCP link. providerSku = `gc|tu|gk:<category>:<offer>`
(URI-encoded; offer ids repeat across categories; `LinkProductDto` allows 200 chars).
Purchase: read the category's offers (live `price_usd`, stock, min/max) → guards
`price_above_cost`/`below_sale_price` → POST `/giftcards|topups|gamekeys/order` with header
`Idempotency-Key` = our key (FazerCards returns the original order on a repeat). Timeout/5xx/409/2xx
without `ord-` id → PENDING `unconfirmed:<key>~t<first send ms>`. The engine resends with that suffix;
the adapter strips it before sending, skips the stock check (only the price check), never turns a
resend into FAILED, and after `RESEND_WINDOW_MS` (60 min; key retention at FazerCards is undocumented)
sends nothing more and returns `raw.needsStaff`. No lookup by our key exists, so every first-attempt
refusal from the catalog is `retryable`. Accepted orders get ref `ord-N:<gc|tu|gk>:q<qty>`: codes are
delivered only when every unit has one (`cards`/`keys`, objects keep serial + PIN), else PENDING +
`needsStaff`; top-ups get a message; `failed`/`refund` = FAILED. A charged unit price above the cap →
`raw.priceAboveCap` (+`cap`). 401, or 403 with `subscription_inactive`/`blockReason` →
`raw.accountRefusal` (a plain 403 = service not in the plan, not account-wide). Top-ups are one offer per order (qty > 1 refused). No test product (testOrder sends nothing);
webhooks unused (poll). Price export reads the whole catalog live (`fazercards-export.ts`, 600 ms gap).
Needs a paid monthly plan at FazerCards (Bronze/Silver/Gold, 5-day Gold trial).

**Known gap:** the older HTTP adapter foxreload is unverified, mapped to game top-ups. There is **no CODE_POOL auto-dispenser** yet, so a
CODE_POOL purchase currently ends unfulfilled (`no_provider`). This is a
feature to build, not a bug to hide.

## 5. Conventions (do not violate)

From `CLAUDE.md` — summarized, but `CLAUDE.md` is authoritative:

- **Structure & config only until a feature is explicitly scoped.** No
  pre-emptive business logic in admin/mobile scaffolds.
- **Reuse before you add.** Check `packages/*` and existing modules first.
- One logical change per commit; keep changes scoped to one app/package.
- **TypeScript:** every workspace extends a `@patron/tsconfig` base.
  `strictNullChecks` + `noImplicitAny` ON everywhere. The API does **not**
  enable full `strict` (NestJS DTOs need `strictPropertyInitialization` off) —
  keep it that way. Don't redefine options the shared base sets.
- **Lockfiles:** when you change an app's deps, update **both** the root
  `package-lock.json` **and** that app's own `package-lock.json`.
- **Prisma:** schema is the source of truth; changes go through
  `prisma migrate`; run `npx prisma format` before committing; migrations must
  not structurally drift (CI `api-drift` is a structural-only gate, ADR 020).
- **Secrets:** never commit real secrets; `.env.example` committed, `.env`
  ignored. No credentials/tokens/internal hostnames in code, comments, commits,
  or CI. No model identifier in any committed artifact.
- **Docker:** multi-stage, non-root, healthcheck, app-dir build context,
  minimal runtime.
- **CI must be green** before done. Don't lower gates, skip, only, or ignore.

## 6. Running the app locally (cloud container)

The API needs PostgreSQL + Redis. After a container recycle, `node_modules`,
the `pgrunner` Postgres, and the DB may be gone — rebuild before blaming code.

```bash
# from repo root
npm ci                                   # if node_modules is missing
# Postgres (pgrunner @ 127.0.0.1:5433 db 'patron') + Redis (6379) must be up
npm run build --workspace=@patron/api
npx prisma migrate deploy --schema apps/api/prisma/schema.prisma
npx prisma db seed --schema apps/api/prisma/schema.prisma   # NOT `npm run seed`
node apps/api/dist/src/main.js           # serves on :3000, prefix /api/v1
```

Seeded admin: `admin@patron.io` / `$SEED_ADMIN_PASSWORD`. Seed also loads 4
currencies (USD base, EUR, MRU, XOF), FX rates, permissions/roles, categories,
games, providers, coupon `WELCOME10` (10% off, min order 25), templates,
settings. The 7 **demo products** (and their overrides/provider routes) load
only with `SEED_DEMO_CATALOG=true` (local dev); migration
`20261018000000_retire_demo_catalog` soft-deleted them from the live DB at the
user's request. Live `SEED_ON_BOOT` is `false` (the seed's upserts would
overwrite dashboard edits on every restart).

**Starter catalog pack** (`src/bootstrap/catalog-pack.ts`, run by the
entrypoint when `CATALOG_PACK=true`): the owner asked Claude to pick a full
catalog for them to prune. ~75 products across games (PUBG, Free Fire, MLBB,
COD Mobile, Genshin, Yalla Ludo, Jawaker), app top-ups (TikTok, Bigo), gift
cards (Apple, Google Play, PSN, Xbox, Steam, Roblox, Razer, Amazon, Fortnite,
Nintendo), subscriptions (Netflix, Shahid, OSN+, Disney+, YouTube, Spotify,
Anghami, Apple Music, Snapchat+, Telegram Premium, ChatGPT Plus, Canva,
Discord, Game Pass, PS Plus) and Microsoft 365. All MANUAL, USD; prices are
estimates for the owner to review. **Insert-only + once** (marker
`catalog.pack.v1` in `system_settings`): never update or re-add — the owner
curates from the dashboard. To ship more products later, add a new pack key
(`catalog.pack.v2`), never edit v1's expectations. Grey-market Windows/Office
keys were deliberately left out.

**Catalog pack v2** (`catalog.pack.v2`, same file): brands the owner listed that
v1 lacked (Netflix/Spotify gift cards, Riot Games for LoL/Valorant, Blizzard
Battle.net, Minecraft, Twitch, Discord Nitro 12M, Binance vouchers), the
"digital wallets" section (Razer Gold is moved there only if it still sits in
gift cards) and a hidden "crypto" section (Binance vouchers created
`isActive:false`). It also sets product art, but only where `imageUrl` is null,
so an owner image is never replaced. Art lives in
`apps/storefront/public/art/<sku lowercase>.svg`, generated by
`apps/storefront/scripts/generate-product-art.mjs` (Simple Icons marks; brands
it lacks, e.g. Xbox, Amazon, Minecraft, Nintendo, Microsoft, Disney, are set in
type). URLs are `${STOREFRONT_URL}/art/...` (`STOREFRONT_URL` is in
`render.yaml`). Adding SKUs later: add them to a new pack, rerun the generator
(`npm i --no-save simple-icons@15`), commit the SVGs.

**Catalog pack v3** (`catalog.pack.v3`): Mauritania first. A "شحن رصيد الهاتف"
(mobile top-up) section with Mattel, Mauritel and Chinguitel as "games" (one
`phone` input, regex `^(\+?222)?[234][0-9]{7}$`) and 100/200/500/1000 MRU airtime
each. USD base price = face / 39.8; the MRU price is a `ProductPrice` override at
face value, so FX moves never change it. It sets MRU `roundingStep` to 1 only if
it is still null (whole ouguiya). Its SKUs are built in code
(`TOP-${op.sku}-${mru}`), so the art generator derives them from `OPERATORS` x
`AIRTIME_MRU`.

**Selling flow (manual transfer, the only live payment):** the owner sets their
accounts in admin Settings (`PUT /admin/payments/manual-accounts`, presets for
Bankily, Masrvi, Sedad, Click, BimBank and others; stored as SystemSetting
`payments.manual_accounts`). MANUAL appears at checkout only once an account
exists. Customer: checkout creates the order → `/orders/:id?pay=MANUAL` →
`POST /payments {gateway: MANUAL}` (payment stays INITIATED) → the customer sends
money and submits the reference (`POST /payments/:id/transfer` → AUTHORIZED; an
AUTHORIZED order is never auto-expired) → owner approves or rejects in admin
Orders (`/admin/payments/:id/approve|reject`) → owner delivers per item
(`POST /admin/orders/:id/items/:itemId/deliver`, encrypted codes or a message;
PAID→PROCESSING→COMPLETED) → the customer reveals it on the order page. Stripe is
listed by the API when keys exist, but the storefront hides it: there is no card
form (Stripe.js) yet. The wallet is offered only when its balance covers the total.

**Customers sign in with a WhatsApp number** (no password). Every store page
sends a signed-out visitor to /login (`components/AuthGate.tsx`; the owner wants
it). `POST /auth/phone/start {phone E.164, fullName}` creates the account and
signs in, unverified. A number that is verified, has a password or has orders
answers `CODE_REQUIRED` instead, and `POST /auth/phone/login {phone, code}`
finishes it, so typing someone's number never opens their account. Verifying:
`POST /auth/phone/request-code` → the code goes to the owner, not to an SMS
provider: it is stored encrypted (`verification_tokens.codeEnc`, 30 min TTL, a
second request reuses the live code) and listed at `GET /admin/verifications/pending`
(users.write). The admin "رموز التحقق" page opens `wa.me/<number>?text=<code>`
and records `sentAt`. The customer enters it at `POST /auth/phone/verify`.
**Quotes require `phoneVerifiedAt`** (403 `PHONE_NOT_VERIFIED`; checkout shows
the verify panel). `users.email`/`passwordHash` are nullable since migration
`20261019000000_whatsapp_sign_in`; email/password login stays for staff and
older accounts. Country picker: `lib/countries.ts` (ISO + dial codes, names
from `Intl.DisplayNames`, Mauritania first).

**Storefront browsing is by brand, not by SKU** (`lib/brands.ts`). The catalog has
one product per denomination; the shop groups them: by `game` when there is
one, else by the SKU minus its last segment (`GC-APPLE-US-25` → `gc-apple-us`).
Home and /products show one tile per brand (art at `public/art/brand/<key>.svg`,
generated with the SKU art). `/brands/[key]` and `/products/[id|sku]` render the
same brand page: account inputs → denomination tiles → buy, with a fixed buy bar
on phones. Denomination labels come from stripping the brand name / shared words
from the product names. The whole active catalog (bulk sections excluded) loads once per
currency and is cached in memory: `view=store` pages of 1000 (fields the store reads only,
`STORE_FIELDS` after `withoutCost`), 3 at a time, a failed page retried alone
(`lib/catalog-load.ts`); an older API answers 400 and the store falls back to `limit=100`.
The API keeps each store page 30 s per (currency, trial mode, page, sorted bulk sections) with
in-flight sharing (`catalog/store-cache.ts`): `view=store` refuses every other filter (400,
`storeViewQuery`; a new `QueryCatalogDto` field must be classified or a test fails), pages stop at
50, keys asked twice are protected from eviction, and at most 2 uncached pages load at once
(32 wait, more → 503). The store retries with jitter, honours `Retry-After` up to 10 s, and keeps a
failed or partial load 30 s (`LoadMemo`). The full view and the product page use the
`PUBLIC_FIELDS` allowlist. Never go back to `Promise.all` over every page: 58 parallel pages
exhausted the 5-connection Prisma pool (P2024) and the 120/min throttle (429) in Dec 2026.

**Shop arrangement is the owner's call** (`apps/storefront/lib/sections.ts`):
`TOP_BRANDS` is their "الأكثر طلبًا" list in their order, and `SECTIONS` maps
brand keys (else catalog category slugs) to the columns on the home page and the
/products tabs (`?s=<section>`). Merged brands (M365 plans, Minecraft) are in
`lib/brand-aliases.json`, read by both the shop and the art generator. Pack v4
(`catalog.pack.v4`) added Claude Pro for that list.

**Storefront currency:** ouguiya by default, with a header switch (MRU / USD,
`lib/currency.ts`, stored in localStorage). Every catalog call and the quote pass
`currency`, and a switch re-prices the cart lines.

**The running API is NOT reachable from the user's browser** (it binds inside
the cloud container). To show the user something visual, either build+publish a
real frontend, or publish an Artifact preview — and say plainly which one it is.

## 7. Debugging recipes (learned the hard way)

- **409 `SUPPLIER_ORDER_OPEN` on manual delivery or retry:** the item has an open supplier
  order (`provider_calls."openOrder"`). Wait for the reconciler, or if the supplier confirms it
  did not execute, use «المورّد أكّد عدم التنفيذ» first; if it did execute and the codes came
  another way, use «سلّم يدويًا وأغلق طلب المورّد». Do not clear the flag by hand in SQL.
- **`health` returns 500 but server responds:** the DB/Redis connection
  dropped (usually a container recycle). The error *envelope* proves the API
  stack is alive. Restart Postgres/Redis, re-`migrate deploy`.
- **`Idempotency-Key header is required` (400):** add the header to the
  money-moving request (POST /checkout/quotes, POST /payments, wallet ops).
- **Quote/coupon 429:** throttler tier hit during rapid testing — wait out the
  window, don't "fix" it.
- **Throttler v6 applies every named tier to every route.** The `strict` and
  `expensive` tiers carry `skipIf: optInTier(name)`
  (`src/common/guards/throttle-tiers.ts`), so they only bind where a route opts in
  with `@Throttle({ expensive: ... })`. Without that, the 5/min tier capped the
  whole API. The rate-limit key is `req.ip`. Behind Render's balancer,
  `TRUST_PROXY_HOPS=1` (render.yaml) makes that the customer's address instead of
  the balancer's.
- **Lookup by SKU/slug returned 500:** `OR: [{ id }, { sku }]` made Postgres cast
  a SKU to uuid. Catalog lookups add the `id` branch only when `isUUID(value)`.
- **`next build` then "Can't resolve '../lib/is-error'":** a second local build
  trips over the stub `apps/{admin,storefront}/node_modules/next` that the first
  build leaves behind. `rm -rf apps/<app>/node_modules apps/<app>/.next` and
  rebuild. Local only; Docker builds are fresh.
- **CODE_POOL purchase fails `no_provider`:** expected — no dispenser yet (§4).
- **Code stock (owner pre-buys codes):** products stay **MANUAL**; the owner
  pastes codes on the product page (`CodeStock.tsx` →
  `GET/POST/DELETE /admin/catalog/products/:id/codes`, `codes.manage`).
  `CodeStockService` stores them encrypted plus a `codeHash` (unique, migration
  `20261019020000_code_stock`) so the same code is never stocked twice; the
  admin only ever sees a masked form. After `order.paid` the fulfilment
  processor calls `OrdersService.deliverFromStock` **first**: per item it claims
  `quantity` codes with `FOR UPDATE SKIP LOCKED` (oldest first, no double sale),
  all or nothing (a short stock leaves the item for manual delivery), copies the
  ciphertext into `OrderResult` (`providerRef: stock:<id>`) and runs
  `syncStatus`. `ProductCode.orderItemId` is no longer unique (qty > 1).
  Stock uploaded after payment: the order page shows "سلّم من المخزون"
  (`POST /admin/orders/:id/deliver-from-stock`). The WhatsApp delivery button
  includes codes only when typed in that session; stock codes stay encrypted, so
  it sends the order link. CODE_POOL / AUTO_PROVIDER still have no dispenser.
- **"Do not know how to serialize a BigInt":** any `$queryRaw` `COUNT(*)` is a
  BigInt. `src/common/serialization/bigint-json.ts` (imported first in
  `app.module.ts`) sets `BigInt.prototype.toJSON` globally; don't remove it.
- **Admin ops pages:** `/customers` (GET /users?role=customer, with
  `ordersCount`/`paidOrders`/`totalSpentBase`/`lastOrderAt` from an orders
  groupBy), `/orders?search=` (order number, phone digits, name) and `/reports`
  (`/admin/reports/profit` + `/products`, base currency USD; send full ISO
  timestamps — `from=to=<date>` is a zero-width range). Store links in admin use
  `NEXT_PUBLIC_STORE_URL` (render.yaml + admin Dockerfile ARG).
- **Home banners (offers):** `modules/banners` — public `GET /catalog/banners`
  (active + inside `startsAt`/`endsAt`, max 10) and `/admin/banners` CRUD
  (`banners.manage`). Migration `20261019030000_banner_text` made `imageUrl` /
  `titleEn` optional and added `subtitleAr` + `tone` (teal|gold|ink|rose): the
  owner has no image hosting, so text banners are the default. `linkType`
  product (id/SKU → `/products/:ref`) | offers (`/products?offers=1`) | url
  (`/path` or https). The admin form stores `endsAt` as the start of the day
  after the chosen last day.
- **Storefront extras:** `WhatsAppFab` (every page but /login, sits above the
  buy bar on brand/product pages), `/help` + `/terms` (open without sign-in via
  `AuthGate` OPEN list), `OrderTimeline` (MANUAL + AUTHORIZED = "we're checking
  your transfer"), `lib/reorder.ts` ("اطلب مجددًا": today's prices, same
  inputs; a masked sensitive input sends the customer to the product page),
  and sort/offers chips on `/products`.
- **"getServerSnapshot should be cached":** a `useSyncExternalStore` server
  snapshot must return a stable reference (see `NO_ITEMS` in `lib/hooks.ts`).
- **Local frontends talk to the wrong API:** start them with
  `NEXT_PUBLIC_API_URL=http://localhost:<api port>/api/v1` (the API may not be
  on :3000 locally).
- **Payments by country (owner's spec):** MR → MRU only; ML/NE → XOF or USD;
  DZ → DZD or USD; every other country ("XX") → USD. Storefront `lib/regions.ts`
  (region from the WhatsApp number's dial code, overridable in the header
  switcher, stored in `patron_region`). Transfer accounts (system setting
  `payments.manual_accounts`, `ManualAccount` in `manual.gateway.ts`) carry
  `countries[]` ("XX" = others, empty = everywhere), `kind` mobile|bank|crypto,
  `logo` (built-in key in `lib/paylogos.ts`, or `upload:<uuid>`) and `enabled`.
  `normalizeAccount` reads old single-`country` rows. Public list = `isUsable`
  (enabled + number); dashboard `/payment-methods` sees all. Migration
  `20261019040100_payment_regions` loaded the owner's list (all MR methods on
  22227268, Orange Money MR 74646158); methods without a given number (ML/DZ/NE,
  Binance, USDT) start disabled — never guess where money goes. DZD added
  (decimals 0, step 10, USD rate 133 — owner edits in /currencies).
- **Transfer receipts:** `submitTransfer` needs `payerPhone` (the number/ID paid
  from) and a screenshot already uploaded (`POST /payments/:id/proof`, multipart
  `file`, else 400 `PROOF_REQUIRED`); `reference` is optional now. Images live in
  the `uploads` table (bytea; Render has no persistent disk), type sniffed from
  magic bytes (JPEG/PNG/WebP), ≤ 4 MB; one proof per payment (replaced). Staff
  read it via `GET /admin/payments/:id/proof` (admin `Receipt.tsx` fetches it
  with the bearer token into an object URL). Public uploads (logos, banner
  pictures): `POST /admin/uploads/logo|banner`, served at `GET /uploads/:id` with
  `Cross-Origin-Resource-Policy: cross-origin` (helmet would block the store).
- **Card payment:** `StripeGateway` uses hosted Checkout Sessions (gatewayRef =
  session id, `resumeUrl` reuses an open page, webhooks
  `checkout.session.completed` (paid) / `expired`, refunds via the session's
  payment_intent). Return URL limited to CORS_ORIGINS / STOREFRONT_URL. Hidden
  until `STRIPE_SECRET_KEY` (+ `STRIPE_WEBHOOK_SECRET`, endpoint
  `/api/v1/webhooks/payments/stripe`) are set in Render — not in render.yaml.
  Stripe is not reachable from the dev container ("fetch failed" is expected).
- **Catalog pack v5 (researched catalogue):** `catalog-pack.ts` applyV5 + guides
  in `catalog-guides.ts` (from docs/catalog-research-2026-10.md). Changes a
  price/name/visibility only while the row still holds the earlier pack value
  (`PACKED` map), so owner edits win; guides fill `metadata.guide`
  ({before, after, warning} × ar/fr/en) where absent; input `helpAr/Fr/En` and
  select `options` live in `game.inputSchema` (quotes reject a value outside
  `options`). Crypto top-ups: games `usdt-binance` / `kast` / `redotpay`
  (network choice + UID/address regex), MRU overrides from the local USDT rate.
  New SKUs need art: `node apps/storefront/scripts/generate-product-art.mjs`
  (it parses the pack file, including `usdtPacks(...)`). Products whose only
  delivery route breaks the provider's terms (YouTube Premium, ChatGPT Plus,
  Claude Pro, Canva, account "1 month" streaming, Riot NA, Spotify US) await the
  owner's decision — see the research doc.
- **Store languages (ar/fr/en):** Arabic is the source text and the dictionary
  key (`lib/i18n/dict/*.ts`, fr + en per area). Cookie `patron_lang` → root
  layout sets `<html lang dir>` and `LangProvider`; `setLang` reloads. In render
  use `useT()`; `tNow()` only in handlers; server pages use `serverLang()` +
  `translate()` (`lib/i18n/core.ts` is server-safe, `lib/i18n/index.tsx` is
  'use client'). fr/en show `nameEn` (swapped in `lib/api.ts` localizeProduct).
  Messages sent to the owner on WhatsApp stay Arabic. Check coverage with a
  scan for t()/tNow()/translate() keys missing from FR/EN.
- **Pricing (owner's rules):** the customer pays exactly the sell price the
  owner sets. `PricingService` never applies `currency.fx_markup_percent` to the
  **base** currency (nothing is converted), and migration
  `20261018201210_product_discount_no_markup` set that markup to 0 at the
  owner's request. Discounts are per product: `Product.discountPercent` (int
  0-90, null = none), applied inside `priceLoadedProduct` to every currency,
  overrides included, so the store, the quote and the charged total always agree.
  The public API returns `sellPrice` (after discount), `listPrice` (before) and
  `discountPercent`; `baseAmount` is post-discount, so profit reports stay true.
  The loss guard (`assertNotAtLoss`, create **and** update) rejects a discount
  that takes the price below cost. The sample coupon `WELCOME10` was deactivated
  (discounts are the owner's per-product choice) and the seed only creates it
  with `SEED_DEMO_CATALOG=true`. Starter-pack margins are ~10%, so larger
  discounts on those products are refused until the price or cost changes.
- **Admin product CRUD:** `/products/new` and `/products/[id]` share
  `apps/admin/components/ProductForm.tsx`. The API's ValidationPipe uses
  `forbidNonWhitelisted`, so the form builds the body from DTO fields only.
  `UpdateProductDto` extends `CreateProductDto` (PATCH needs the full body).
  `maxPerOrder` is non-nullable (default 10): omit it, never send null. The edit
  page loads `GET /admin/catalog/products/:id` (the list is paginated; the
  catalog outgrew one page).
- **e2e fails from "registers a customer" on a rerun:** the test DB still holds
  the previous run's users and Redis holds login lockouts/throttle counters. CI
  is always fresh; locally drop/recreate the test DB, `redis-cli flushall`,
  `prisma migrate deploy`, then rerun. Not a code bug.
- **`nest build` emits only `.d.ts` locally:** a stale
  `apps/api/tsconfig.build.tsbuildinfo` (incremental + `deleteOutDir`) makes tsc
  think nothing changed. Delete it and rebuild. Docker builds are unaffected.
- **Admin Docker image fails on `../../packages/tsconfig`:** CI only ever builds
  the **API** image (ci.yml `build` job, context `./apps/api`); the admin image
  is **not** built in CI, so its Docker build is unverified until a real deploy.
  `apps/admin/tsconfig.json` extends `../../packages/tsconfig/nextjs.json`, which
  is outside the app-scoped Docker context (rule 9) → `next build` can't resolve
  it in the image. Fix mirrors the API's `tsconfig.build.json`: a self-contained
  `apps/admin/tsconfig.docker.json`, and the admin Dockerfile does
  `cp tsconfig.docker.json tsconfig.json` before `npm run build`. Keep it in sync
  with `packages/tsconfig`. Verify an image-context build by copying **only**
  `apps/admin` to a temp dir (no monorepo root), `npm ci`, `npm run build`.
- **`UID` lost in bash:** `UID` is readonly; use another name (`CID`).
- **Migration "drift" with zero structural ops:** it's operational SQL
  (indexes, defaults, FKs) — the structural-only gate (ADR 020) is correct;
  don't rewrite migrations to chase it.
- **CI `Security checks` red (`npm audit` in apps/api):** new advisories drop
  against existing transitive deps over time, so a green audit goes red with no
  code change. Fix at the source, never suppress: upgrade the direct dep that
  pulls the vuln, or pin a patched transitive version via `overrides`. If a leaf
  has no patched release (e.g. `braces <=3.0.3`), upgrade the parent that drops
  it (jest 30 removes micromatch/braces).
  **Which lockfile does the audit read?** The Security job runs `cd apps/api &&
  npm audit`, but *inside the workspace* npm resolves against the **root**
  `package-lock.json`, not apps/api's self-contained one. So the pins must go in
  the **root `package.json` `overrides`** to fix the gate. (Docker builds from
  apps/api's own context, so keep the same `overrides` in `apps/api/package.json`
  too — its standalone lockfile is what the image uses.) Put the override block
  in **both** package.json files.
  **npm gotcha — overrides only re-apply on a clean resolve:** `npm install`
  reuses existing `node_modules` and reports "up to date" without applying a new
  override. You must `rm -rf package-lock.json node_modules apps/*/node_modules`
  then `npm install` (or `npm install --package-lock-only`) so npm re-resolves
  from the registry. After a clean reinstall, run `npx prisma generate` before
  building/testing or every spec fails on missing Prisma types.
  Verify the exact CI command — `cd apps/api && npm audit --audit-level=moderate`
  → 0 — plus build, typecheck, lint, 794 unit tests and coverage, before commit.

## 8. Next phase: the visible product (scoped now)

The user has explicitly scoped building the **face**. Plan:

1. **Admin dashboard (`apps/admin`, Next.js 15 / React 19 / Tailwind 3):**
   login → dashboard (stats) → products, orders, customers, coupons,
   currencies/FX, **settings** — all talking to the real `/api/v1` API.
2. **Customer storefront** (later): browse, cart, checkout, wallet pay.
3. Keep it connected to the real backend; no fake data in committed UI.

Design direction: clean RTL-first Arabic admin, teal (`#0f766e` / `#2dd4bf`)
+ gold accent, Tajawal/Cairo font, dark-mode aware. (This matches the preview
already shown.) There is **no external design-template skill** in this account;
design is done directly with Tailwind + good componentry.

**3D is not part of this project** — it's a digital-goods marketplace, not a
3D app. Don't add it unless the user redefines the product.

## 9. Response protocol (how I talk on this project)

The user asked that everything I say be governed by this skill. So, on Patron:

- **العربية حصرًا (قاعدة المالك الدائمة، انظر CLAUDE.md §0).** كل رد وشرح
  وتقرير ورسالة إيداع ووصف طلب دمج بالعربية فقط؛ الإنجليزية للأكواد والأسماء
  التقنية والروابط فقط. التعليقات الجديدة في الكود بالعربية، وكل نص جديد يراه
  المستخدم بالعربية أولًا. ختام كل مهمة: ملخص عربي (ما عُدِّل، ما أُصلح، ما تبقّى).
- **Be honest and evidence-based.** Prove claims with real files/commands/output,
  not adjectives. Never call a thin preview an "achievement."
- **Never overpromise.** State what exists, what doesn't, and what's a new
  feature vs a fix. Separate "built" from "scaffold" every time.
- **No silent scope creep.** Building UI, adding CODE_POOL fulfilment, etc. are
  features — name them as such and confirm before large or irreversible work.
- **Protect the user's work.** Never propose deleting the repo; the engine is
  real and valuable. Losses that are hard to reverse get confirmed first.
- **Keep this skill current.** When we decide or discover something durable,
  edit this file in the same turn.

## 10. Deployment

- **الإنتاج الآن على Northflank (منذ 17 ديسمبر 2026)، منطقة هولندا، مشروع `default`،
  فريق `patron-shops-team`.** قاعدة بيانات Render المجانية انتهت مهلتها وحُذفت (لم
  يكن فيها زبائن)، فبُني كل شيء من جديد:
  - `patron-db` (PostgreSQL 16، `nf-compute-20`، 4GB، نسخة احتياطية `dump` يومية
    الساعة 03:17 UTC تُحفظ 14 يومًا)، `patron-kv` (Redis 7، `noeviction`).
  - الخدمات المجمّعة `patron-api` و`patron-store` و`patron-admin` تُبنى من الفرع
    `claude/patron-monorepo-setup-1o2gl7` بملف Dockerfile كل تطبيق، وتُعاد بناؤها عند
    تغيّر مجلد تطبيقها فقط (`isAllowList`). تنبيه: Northflank لا ينتظر نجاح فحوص CI
    قبل النشر، بخلاف `checksPass` في Render.
  - الروابط: `https://p01--patron-store--z68dcsf5my2d.code.run` (المتجر)،
    `https://p01--patron-admin--z68dcsf5my2d.code.run` (اللوحة)،
    `https://p01--patron-api--z68dcsf5my2d.code.run/api/v1` (الخادم).
  - أسرار الخادم في مجموعة `patron-api-secrets` (مقيّدة بـ`patron-api`): تربط
    `DATABASE_URL` من `POSTGRES_URI` و`REDIS_HOST/PORT/PASSWORD` من Redis، ومفاتيح
    `ENCRYPTION_KEY` و`JWT_*` و`METRICS_TOKEN` وُلّدت داخلها ولا تُكتب في أي مكان آخر.
  - البريد المدير: `SEED_ADMIN_EMAIL` = بريد المتجر. `SEED_ON_BOOT=false` بعد الإنشاء،
    ومتغيّر كلمة السر حُذف بعده. حزم المنتجات تعمل عند كل إقلاع (`CATALOG_PACK=true`)
    وتنتظر اتصال GamesDrop؛ بعد ربطه أُعيد تشغيل الخادم فرُبط 80 منتجًا.
  - Render أصبح قديمًا: `render.yaml` باقٍ للتاريخ فقط حتى يحذف المالك الـBlueprint.
  - **النسخ الاحتياطي:** نسخة Northflank اليومية هي الوحيدة العاملة. نسخ Google Drive
    غير مربوطة على Northflank (لا `GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI`). تحقق الاستعادة:
    `GET /addons/patron-db/backups/<id>/download-link`، ثم استعد محليًا في قاعدة
    منفصلة بعد تبديل سطري `CREATE DATABASE patron` و`\connect patron` (الإعداد
    المحلي لا يعرف `en_US.utf-8`)، ثم احذف القاعدة والملف. خطأ `pg_stat_kcache` غير مهم.
  - **سير الدمج:** فرع لكل تغيير ← طلب دمج إلى فرع النشر ← CI على الطلب (14 فحصًا) ←
    دمج عند النجاح ← Northflank يبني تلقائيًا. تحقق بعدها من `deployedSHA` لكل خدمة.

- **موريتانيا وحدها (قرار المالك، 17 ديسمبر 2026):** الدول المفعّلة في
  `market_countries` تحدد العملات المقبولة من الزبائن
  (`apps/api/src/modules/markets/served-markets.ts`). عرض السعر والدفع يرفضان أي عملة
  أخرى بـ`CURRENCY_NOT_OFFERED`، وحسابات الدول المجمّدة لا تظهر للزبائن. لا يمكن
  تجميد آخر دولة مفعّلة (`LAST_MARKET`)، لأن غياب الدول يعيد السلوك القديم (كل
  العملات). المتجر يقرأ `/markets` (`setServedMarkets` في `lib/regions.ts`). الترحيل
  `20261217000000_mauritania_only` جمّد مالي وغيرها وأوقف BIM Bank وNita وOrange Money
  (الرقم 74646158 ليس موريتانيًا) دون مسح. وسائل موريتانيا: بنكيلي، مصرفي، السداد،
  كليك على 22227268. Visa وMastercard مؤجّلتان (`docs/CARD_PAYMENTS_LATER.md`):
  لا تُضف مفاتيح Stripe دون قرار المالك.

- **Render (easiest, IaC):** `render.yaml` at the repo root provisions the whole
  stack in one Blueprint — `patron-db` (free Postgres), `patron-kv` (free Key
  Value / Redis, `maxmemoryPolicy: noeviction` for BullMQ), `etssadagha-api`
  (web, docker), `etssadagha-shop` (admin, docker). Runbook: `docs/DEPLOY_RENDER.md`.
  Key facts proven while building it:
  - Internal Key Value has **no password** (`ipAllowList: []`), so the API wires
    `REDIS_HOST`/`REDIS_PORT` via `fromService … property: host|port` — no code
    change (the app already reads host/port/password separately; password is just
    undefined).
  - Render **passes service env vars as Docker build args**, so the admin's
    `NEXT_PUBLIC_API_URL` (inlined by Next at build) is set as a normal env var
    and reaches `ARG NEXT_PUBLIC_API_URL` in the admin Dockerfile.
  - `generateValue` produces base64 (~44 chars) — fine for JWT/METRICS, but **not**
    for `ENCRYPTION_KEY` (needs exactly 64 hex). So `ENCRYPTION_KEY` is `sync:false`
    and generated on the user's device; don't change the crypto to accept base64.
  - Free plan covers web + Key Value, **not** workers → the fulfilment worker is
    commented out in `render.yaml` (enable on a paid plan with `dockerCommand:
    node dist/worker`).
  - Service public URL = `https://<name>.onrender.com`; distinctive names avoid
    global collisions.
- **Railway:** `docs/DEPLOY_RAILWAY.md`. **VPS:** `deploy/docker-compose.prod.yml`.
- **Self-bootstrap:** the API image's `docker-entrypoint.sh` runs `prisma migrate
  deploy` every boot and seeds once when `SEED_ON_BOOT=true`, so a fresh DB
  bootstraps with no terminal. `tsconfig.build.json` (rootDir=src) gives a flat
  `dist/` (`dist/main.js`, `dist/worker.js`, `dist/seed-runner.js`).

## 11. Pointers (deeper detail lives here)

- `CLAUDE.md` — authoritative engineering rules.
- `docs/HANDOVER.md`, `docs/IMPLEMENTATION_STATUS.md` — status & handover.
- `docs/adr/` — 22 architecture decision records (001–022). Read the relevant
  ADR before changing a subsystem; supersede with a new ADR, don't edit old ones.
- `apps/api/DATABASE.md` — data-layer notes.
- `docs/DEVELOPER_GUIDE.md`, `docs/OPERATIONS.md`, `docs/SECURITY_AUDIT.md`,
  `docs/OBSERVABILITY.md` — deep dives.
