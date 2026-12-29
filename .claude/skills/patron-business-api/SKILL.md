---
name: patron-business-api
description: >-
  Guide for building Patron's Business API (واجهة الأعمال) for resellers, distributors and
  partners, which does not exist yet: inventory what the code already offers (agents and
  wholesale prices, the quote → order → wallet checkout, Idempotency-Key, the throttler,
  permissions, @Public with a custom guard), then the rules (hashed API keys shown once,
  scopes, per-key rate limit, mandatory idempotency, prepaid wallet only, daily spend cap,
  audit log, HMAC-signed webhooks with retries, /api/v1/business/..., no cost or supplier
  exposed, tests and e2e, owner approval before enabling) and the proposed module layout.
  Use for "واجهة الأعمال", "Business API", "API للموزعين", "API للشركاء", "مفتاح API",
  "reseller API", "webhook للشركاء".
---

# Patron Business API (not built yet)

Status (19 Dec 2026): there is **no** business module, API-key table or partner webhook in
`apps/api`. Building it is a new feature: get the owner's explicit go-ahead and scope first
(CLAUDE.md §2, "no silent scope creep" in `patron-skill` §9), and ship it switched off.
Security rules: `patron-security`. Money rules: `patron-payment-guardian`,
`patron-accounting`. Agents and wholesale: `patron-agents`.

## 0. First, re-check what exists (it moves fast)
```bash
cd apps/api
grep -rn "business\|apiKeyHash\|ApiKey" src prisma/schema.prisma | grep -vi "apiKeyEnc"
```
If something appeared since this skill was written, extend it instead of adding a second one.

## 1. What to reuse (do not rebuild)
| Need | Existing code |
|---|---|
| Partner identity and pricing tier | `Agent` model (`userId` unique, `code`, `isActive`, `wholesaleEnabled`, `wholesaleMarginPercent`); role `agent` with permission `agents.self` (`bootstrap/db-seed.ts`) |
| Wholesale price | `catalog/wholesale.ts` (`wholesaleUnitPrice`, `wholesaleCostBase`, `readWholesale`, `WHOLESALE_KEY = 'agents.wholesale'`, off by default) and `WholesaleService` (`quoteContext`, `pricesFor`, `costBase`); today exposed as `POST /agent/prices` (`agents.controller.ts`) |
| Quote with frozen totals | `QuotesService.create(userId, dto, ip)`: applies wholesale when `quoteContext` returns terms, sets `priceTier = WHOLESALE` and freezes `fxMarkup` / `wholesaleMinMarginPercent`; refuses unavailable products, password products (`requiresSecretLogin`) and currencies outside served markets (`CURRENCY_NOT_OFFERED`) |
| Order | `OrdersService.createFromQuote(userId, quoteId, meta)` |
| Pay from balance | `PaymentsService.initiate(orderId, userId, 'WALLET')`: wallet lock → order lock → debit → capture, one transaction |
| Funding the balance | wallet top-up requests approved by the owner (`wallet/topup/`) |
| Purchase at no loss | `purchaseCap()` (`providers/purchase-cap.ts`) enforces the frozen wholesale minimum margin at supplier purchase |
| Delivered codes | order results, revealed per item by `OrdersService.revealResult(orderItemId, userId)` |
| Hiding staff fields | `forCustomer()` and `STAFF_ONLY_ITEM_FIELDS` (`unitCost`, `plannedProviderId`, `fulfilledByProviderId`, …) in `orders/orders.service.ts` |
| Idempotency | `@Idempotent()` + `IdempotencyInterceptor` (`common/idempotency/`), header `Idempotency-Key`, 8–200 chars, replay of the stored response, 409 on reuse with another body |
| Rate limits | `ThrottlerModule` tiers in `app.module.ts`: `default` 120/min, `strict` 10/min, `expensive` 5/min (opt-in via `optInTier`, `common/guards/throttle-tiers.ts`); tracker is `req.ip` |
| Auth pipeline | global guards in order: `ThrottlerGuard` → `JwtAuthGuard` (skips `@Public()`) → `PermissionsGuard` (`@RequirePermissions`) |
| Token guard pattern | `intelligence/ingest.guard.ts`: `@Public()` route + own guard, constant-time `tokenMatches` |
| Hashing and secrets | `CryptoService.hmac(value, label)` (HKDF-derived key from `ENCRYPTION_KEY`), `timingSafeEquals`, `randomToken`, `encrypt` / `decrypt` |
| Audit and events | `AuditService.record(tx, entry)`; `OutboxService.emit(tx, {aggregate, aggregateId, eventType, payload})`, relayed to BullMQ (`queues/outbox-relay.service.ts`) |
| URL prefix | `main.ts` sets the global prefix from `app.apiPrefix` (default `api/v1`): `@Controller('business')` serves `/api/v1/business/...` |

## 2. Rules (each one is a test)
1. **Keys hashed, shown once.** Format `pbk_<keyId>_<secret>` with `secret = randomToken(32)`.
   Store only `keyHash = crypto.hmac(secret, 'business-api-key')` (unique) and a short
   display prefix; compare with `timingSafeEquals`. The full key is returned only by the
   create/rotate response; list endpoints show prefix, name, scopes, last use.
2. **Scopes** per key, checked by the guard: `catalog:read`, `balance:read`, `orders:read`,
   `orders:create`, `webhooks:manage`. Least privilege by default (`catalog:read` only).
3. **Per-key rate limit.** A `BusinessThrottlerGuard extends ThrottlerGuard` overriding
   `getTracker` to return `keyId` parsed from the header (no DB read). Global
   `ThrottlerGuard` runs first by IP, so keep the IP limit too.
4. **Idempotency mandatory** on every POST that can spend. Keys in `idempotency_records`
   are global, so namespace them: the guard rewrites the header to `biz:<keyId>:<value>`
   before `IdempotencyInterceptor` runs (guards run before interceptors). Without that,
   two partners using the same key and body could see each other's response.
5. **Prepaid only.** Gateway `WALLET` only; no MANUAL, no card, no credit. An order the
   balance does not cover fails before any supplier call.
6. **Daily spend cap per key** (`dailyLimitBase`, base currency): sum today's captured
   WALLET payments of the partner **inside the payment transaction, after the wallet lock**,
   so two concurrent orders cannot both pass. Exceeding → 422 `BUSINESS_DAILY_LIMIT`.
7. **Audit** every key create / rotate / revoke / scope change (staff) and every order
   (`actor` = key id) with `AuditService.record` in the same transaction.
8. **Signed webhooks** (`order.paid`, `order.completed`, `order.failed`, `order.refunded`
   from the outbox): header `X-Patron-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret,
   t + "." + rawBody)>`, plus `X-Patron-Event-Id` for dedupe. Per-partner signing secret
   stored with `CryptoService.encrypt` (it must be readable to sign). Delivery through a
   BullMQ queue with exponential backoff (e.g. 8 attempts over ~24 h), every attempt logged,
   HTTPS URLs only, no private or internal addresses (SSRF), 10 s timeout. Codes are never
   in a webhook body: the partner fetches them.
9. **Versioned path** `/api/v1/business/...`; breaking changes go to `v2`, never in place.
10. **Never expose** cost, margin, supplier name/id, supplier prices, `provider_calls`,
    other customers, or staff fields. Responses go through an explicit allowlist DTO, not
    `forCustomer()` alone.
11. **Errors** in the shared envelope (ADR 019) with stable codes (`QUOTE_EXPIRED`,
    `INSUFFICIENT_FUNDS`, `CURRENCY_NOT_OFFERED`, `BUSINESS_SCOPE_MISSING`, …).
12. **Off by default.** Global setting `business.api` (`{ enabled: false }`, like
    `WHOLESALE_DEFAULTS`) plus `isActive: false` on every new key. The owner turns each on.

## 3. Proposed module (names consistent with the codebase)
```
apps/api/src/modules/business/
  business.module.ts             imports OrdersModule, PaymentsModule, CatalogModule, WalletModule
  business.controller.ts         @Public() @UseGuards(BusinessThrottlerGuard, BusinessKeyGuard)
                                 @Controller('business'): GET catalog, GET balance,
                                 POST orders (@Idempotent, scope orders:create), GET orders/:id,
                                 POST orders/:id/items/:itemId/reveal, webhooks CRUD
  business-admin.controller.ts   @Controller('admin/business') @RequirePermissions('business.manage'):
                                 keys (create → shows key once, rotate, revoke), limits, webhooks, deliveries
  business-key.guard.ts          parse pbk_<id>_<secret> → hmac → active key + active Agent + scopes;
                                 sets req.user (AuthUser of the partner) and req.businessKey
  business-throttler.guard.ts    ThrottlerGuard with getTracker = keyId
  business-scopes.decorator.ts   @BusinessScopes('orders:create')
  business-keys.service.ts       issue / rotate / revoke / touch lastUsedAt
  business-orders.service.ts     quote → order → WALLET payment in one call, daily cap, allowlist DTOs
  business-webhooks.service.ts   outbox consumer → signed POST with retries (BullMQ queue)
  business.dto.ts                class-validator DTOs; amounts as strings
```
Do not put `@RequirePermissions` on the partner controller: the global `PermissionsGuard`
runs before controller guards, while `req.user` is still empty. Scopes are the business
guard's job.

Prisma (one additive migration, then `npx prisma format`; add the tables to the backup):
- `BusinessApiKey` (`business_api_keys`): id, userId, name, prefix, keyHash @unique,
  scopes String[], rateLimitPerMin Int, dailyLimitBase Decimal(14,4), isActive false,
  lastUsedAt, revokedAt, createdById, createdAt.
- `BusinessWebhook` (`business_webhooks`): id, userId, url, secretEnc, events String[], isActive.
- `BusinessWebhookDelivery` (`business_webhook_deliveries`): id, webhookId, eventId,
  attempt, httpStatus, error, nextAttemptAt, deliveredAt; unique (webhookId, eventId).
Permission seed (`bootstrap/db-seed.ts` `PERMISSIONS` / `ROLE_PERMISSIONS`): `business.manage`.
Dashboard pages: `apps/admin/app/(app)/agents/...` (partners are agents), Arabic first.

## 4. Tests (before asking to enable)
- Unit: key parse / hash / constant-time verify; scopes; tracker; webhook signature
  (known vector); DTO allowlist has no cost or supplier field.
- Integration (Postgres, `Promise.all`): the same Idempotency-Key from two partners does
  not collide; ten concurrent orders against one wallet and one daily cap never overspend;
  revoked key refused immediately; webhook retries stop after success and dedupe by event.
- E2E `test/e2e/business-api.e2e-spec.ts`: create key (shown once) → catalog shows
  wholesale price → order with key → wallet debited once → replay returns the same order →
  reveal codes → webhook received and verified → key revoked → 401.
- Security review with `patron-security` (auth, SSRF, leakage) and money review with
  `patron-payment-guardian`. Gates and DB setup: `patron-dev-fast`.

## 5. Owner approval checklist
- [ ] Scope approved: who gets keys, which products, which currencies, which limits.
- [ ] Wholesale is on (`agents.wholesale`) and the partner's margin is set.
- [ ] Global `business.api` enabled by the owner; each key enabled by the owner.
- [ ] Partner documentation (Arabic and French or English) with error codes and the
      signature recipe, without internal hostnames.
- [ ] Rollback: switch `business.api` off; keys and history stay.

## Verify this skill worked
No partner can spend more than their prepaid balance or daily cap, retries never create a
second order, a stolen database does not reveal a usable key, and no response or webhook
shows cost or supplier data, each proven by a test.
