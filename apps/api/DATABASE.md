# Patron — Database Layer (v1.0, for review)

## Files
| File | Purpose |
|---|---|
| `prisma/schema.prisma` | Full data model — 24 models, 12 enums |
| `prisma/migrations/20260720000000_init/migration.sql` | Initial DDL incl. CHECK constraints and partial indexes |
| `prisma/seed.ts` | Idempotent seed: permissions, roles, super admin, catalog, providers, settings |

## Running it

```bash
npm i -D prisma ts-node typescript @types/node
npm i @prisma/client bcryptjs

cp .env.example .env        # fill DATABASE_URL, ENCRYPTION_KEY, SEED_ADMIN_PASSWORD
npx prisma migrate dev      # applies the init migration
npx prisma generate
npx prisma db seed
```

`ENCRYPTION_KEY` must be 64 hex chars: `openssl rand -hex 32`

> The migration SQL here was hand-written. Before committing, verify it matches the
> schema exactly: `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url $SHADOW_DB` — it should report no drift.

## Model inventory

**Identity & access (9)** — User, Role, Permission, UserRole, RolePermission, RefreshToken, VerificationToken, LoginAttempt, DeviceToken
**Catalog (5)** — Category, Game, Product, ProductCode, Banner
**Providers (3)** — Provider, ProductProvider, ProviderCall
**Orders (4)** — Order, OrderItem, OrderInput, OrderResult
**Money (4)** — Payment, Refund, WalletTransaction, Coupon
**System (4)** — Notification, AuditLog, Setting

## Decisions worth reviewing before I scaffold NestJS

1. **Price snapshots on `OrderItem`** — `unitPrice`, `unitCost` and product names are copied at checkout. Catalog edits never rewrite order history. Non-negotiable for accounting; flagging so you know the duplication is deliberate.

2. **`OrderStatus` vs `OrderItemStatus`** — separate enums. A multi-item order can be `PARTIALLY_COMPLETED` when one item is `DELIVERED` and another `FAILED`. The order status is derived from its items.

3. **Provider failover via `ProductProvider.priority`** — a product can map to both FazerCards and FoxReload. The engine walks them by priority, skipping unhealthy providers. `@@unique([providerId, providerSku])` prevents mapping the same provider SKU twice.

4. **`ProviderCall` logs every attempt**, not just failures — including `attemptNo` and `idempotencyKey`. Provider billing disputes are unwinnable without this. Secrets are redacted before persisting `requestBody`. The row carrying `openOrder=true` is the item's one live supplier order (intent written before the send); the partial unique index `provider_calls_one_open_per_item` allows only one per item; `tracked=true` marks rows written or adopted by that engine (the older-row fallback ignores them). `watchUntil` keeps a closed supplier order under hourly lookup (72 h) when nothing proved the supplier did not execute it. `responseBody` never holds delivered codes. Supplier codes that arrive after the item was settled another way are kept encrypted in `supplier_held_results`, never attached to the order.

5. **Wallet is a ledger, not a counter** — `WalletTransaction` records `balanceBefore`/`balanceAfter`, with a CHECK enforcing `balanceAfter = balanceBefore + amount`. `User.walletBalance` is a cached projection; the ledger is the truth. All wallet writes must run in a transaction with `SELECT ... FOR UPDATE` on the user row.

6. **Encryption boundary** — `codeEnc`, `serialEnc`, `valueEnc` (delivered codes), `apiKeyEnc`/`apiSecretEnc`, `twoFaSecretEnc` are AES-256-GCM ciphertext. `OrderInput.value` is encrypted only when `isSensitive`. Card PAN/CVV are never stored, only `cardBrand` + `cardLast4`.

7. **Soft delete on `deletedAt`** applies to User, Category, Game, Product only. Orders, payments and logs are never deleted — regulatory.

8. **`Order.idempotencyKey`** is unique — protects against the double-tap that mobile clients reliably produce on flaky networks.

9. **CHECK constraints live in SQL, not Prisma** (Prisma has no CHECK support). If you later regenerate migrations from scratch, they'll be lost — keep this migration file.

## Open questions for you

- **Multi-currency?** Right now every table carries a `currency` column but the platform assumes SAR end-to-end. If you'll sell in USD/AED too, we need an `FxRate` table and a decision on whether prices are per-currency rows or converted at checkout. Cheaper to decide now than to retrofit.
- **VAT** — Saudi 15% VAT isn't modelled. Is Patron the merchant of record? If yes, `Order` needs `vatAmount` + `vatRate` and invoices need sequential numbering (ZATCA e-invoicing). This is the single biggest thing that could force a schema change later.
- **`ProductCode` stock** — `Product.stockQty` is `0` for CODE_POOL products in the seed. Should stock be derived from the code table (a count query) instead of stored? Derived is correct but slower; stored needs a trigger to stay in sync.
- **Provider webhooks** — do FazerCards/FoxReload push async delivery callbacks? If so we need a `ProviderWebhook` table for replay protection.

## مخرج طوارئ المالك: رمز إعادة تعيين كلمة المرور من طرفية الخادم

إن فقد المالك الدخول (نسي كلمة المرور، وصفحة «رموز التحقق» لا يراها غيره)، يصدر رمز
إعادة تعيين لحسابه هو (super_admin) من طرفية الخادم نفسه:

```bash
node dist/owner-reset-runner.js            # داخل الحاوية (لا npm فيها)
npm run owner:reset-password               # من apps/api بعد npm run build
node dist/owner-reset-runner.js owner@mail # إن كان للمتجر أكثر من مالك: بريده أو رقمه
```

- إن كانت خدمة البريد مفعّلة وللمالك بريد: يُرسل الرمز إلى بريده، ولا يُطبع شيء سرّي.
- إن كان للمالك رقم ومزوّد رسائل آلي: يُرسل برسالة، ولا يُطبع شيء سرّي.
- وإلا يُطبع **الرمز وحده** على stdout (الشرح على stderr). صالح 15 دقيقة (30 لرمز قناة
  «المالك يرسل بنفسه») ولمرة واحدة.
- ثم: صفحة «نسيت كلمة المرور» في المتجر بالرقم، أو مباشرة من الطرفية نفسها (والبريد معطّل):
  `curl -X POST "$API/auth/reset-password" -H 'content-type: application/json' -d '{"identifier":"<بريد المالك>","code":"<الرمز>","newPassword":"<كلمة جديدة>"}'`
  (ابدأ السطر بمسافة كي لا يُحفظ في سجل الطرفية).
- لا يضع الأمر كلمة مرور ولا يطبعها؛ إعادة التعيين تنهي كل الجلسات وتحذف البصمات، وتُسجَّل
  في سجل التدقيق `auth.owner_break_glass` بلا الرمز.

## النسخ الاحتياطي: ما يُحفظ (ديسمبر 2026)

- **النسخة الكاملة** (الإصدار 4، `backup.service.ts`): الزبائن والمحافظ بكل حركاتها، الطلبات والمدفوعات
  والاسترجاعات، الكتالوج والأكواد (مشفّرة كما هي)، المندوبون والعمولات، طلبات USDT، إشعارات البنك،
  الأسواق ومركز الذكاء، و**سجل العمليات** (`audit_logs`: من فعل ماذا ومتى). ملفات الإصدارين 2 و3 ما زالت
  تُستعاد. قيم الحقول السرية في سجل العمليات تُحجب عند الكتابة (`audit.service.ts`: `passwordHash`
  و`*Enc` و`tokenHash` و`codeHash`، والحقول المسمّاة بالضبط `password` و`code` و`token` و`apiKey`/`api_key`
  و`secret` و`otp` وجموعها، وما ينتهي بـ `Password`/`Secret`/`Token`/`Otp`)، ولا يُحجب `couponCode` ولا
  `orderNumber` ولا القيم الرقمية أو المنطقية.
- **استعادة الإيصالات** لا تقبل إلا ملفًا مشفّرًا، وترفض (وتعدّ في الملخص) كل صف نوعه خارج القائمة
  المسموحة أو حجمه لا يطابق بياناته أو يتجاوز 4MB أو بياناته ليست صورة من نوع `mime` المسجّل،
  وتُبقي الإيصالات والإثباتات خاصة.
- **نسخة الإيصالات والصور** (`uploads-backup.ts`): ملف ثانٍ فيه جدول `uploads` كاملًا بصوره (إيصالات
  الدفع، إثباتات USDT، الشعارات) بمعرّفاتها، فتعود مرتبطة بدفعاتها وطلباتها. تُؤخذ مع كل نسخة مجدولة إلى
  Google Drive، وتُنزَّل مشفّرة من اللوحة، وتُستعاد بعد النسخة الكاملة دون الكتابة فوق أي صورة موجودة.
- عمود `backup_runs.kind` (`main` أو `uploads`) يفرّق بين النوعين في سجل النسخ والجدولة.
- ما يبقى خارج النسخ عمدًا: كلمات المرور وأسرار 2FA والجلسات ورموز التحقق، مفاتيح المزوّدين، الإشعارات،
  سجل النسخ نفسه، طوابير الأحداث، والإعدادات السرية. التفاصيل وخطوات الاستعادة في
  `docs/DISASTER_RECOVERY.md`.
