# PATRON_FULL_AUDIT_001: التدقيق التقني والتجاري الشامل لمشروع PATRON

| البند | القيمة |
|---|---|
| تاريخ التدقيق | 18 ديسمبر 2026 |
| النسخة المدقَّقة | الإيداع `a8565a1` على فرع النشر `claude/patron-monorepo-setup-1o2gl7`. هو آخر ما نُشر للإنتاج: «دمج #79: تصدير أسعار الشراء من المورّدين إلى CSV» |
| الإنتاج | الخادم `https://p01--patron-api--z68dcsf5my2d.code.run/api/v1`، والمتجر `https://p01--patron-store--z68dcsf5my2d.code.run`، ولوحة الإدارة `https://p01--patron-admin--z68dcsf5my2d.code.run`. الاستضافة على Northflank |
| نوع التدقيق | قراءة فقط. لم يُعدَّل أي كود أو بيانات أو إعداد، ولم يُنفَّذ شراء ولا دفع ولا نشر، ولم يُتصل بأي مورّد، ولم يُنشأ حساب ولا طلب |
| السرية | لم تُعرض أي قيمة لمفتاح أو رمز أو كلمة مرور أو بيانات عميل. تُذكر مواقع الخطر فقط |
| المنفّذ | Claude Code، مع سبعة مدققين متخصصين يعملون بالتوازي، ثم دمج النتائج والتحقق من التعارضات |
| الجهة المستلمة | ChatGPT بصفته مستشار التطوير، وصاحب المشروع |

## كيف يُقرأ هذا التقرير

- **ترتيب الأقسام:**
  - الأقسام 1 إلى 12 مكتوبة بالترتيب الذي طلبه صاحب المشروع.
  - القسم 13 يجمع جدول المزايا الموحّد. لكل قسم أيضًا جدوله التفصيلي في آخره.
  - القسم 14 فيه الدرجات وخطة التطوير من P0 إلى P3.
  - القسم 15 فيه توصيات حماية الميزات والبيانات.
  - في الختام: الملخص التنفيذي، ثم حدود التدقيق، ثم الأسئلة لصاحب المشروع.
- **الأرقام:**
  - كل رقم مذكور معه طريقة التحقق منه: أمر أو ملف أو طلب GET عام.
  - ما لم يمكن التحقق منه مكتوب صراحة «لم يمكن التحقق».
- **الحقائق والاقتراحات منفصلة:**
  - **الحقائق** هي ما رُئي في الكود أو في الإنتاج.
  - **الاقتراحات** مكتوبة صراحة بهذه الصفة، أو في جداول «مهام مقترحة».
- **الأولويات:**
  - **P0:** حرجة، تُنفّذ قبل الإطلاق أو فورًا لأنها تمس المال أو الأمان أو البيانات.
  - **P1:** مهمة.
  - **P2:** تحسينات.
  - **P3:** مستقبلية.
- **الخطورة:** حرجة، ثم عالية، ثم متوسطة، ثم منخفضة.
- **ملاحظة زمنية على عدد المنتجات:** الكتالوج يكبر أثناء اليوم، لأن وضع التجربة يستورد المنتجات على دفعات. لذلك تختلف الأعداد حسب وقت القياس:
  - 22,157 منتجًا ظاهرًا عند 20:30 بتوقيت UTC.
  - 24,300 منتج في قياسات المدققين بعد 22:00.
  - كلا الرقمين من `meta.total` في `GET /catalog/products`.

---

### الجزء الأول: البنية والجودة (القسمان 1 و10)

> **نطاق هذا الجزء:** بنية المشروع والاستضافة وقاعدة البيانات والطوابير وبيئات العمل وCI (القسم 1)، ثم الجودة والاختبارات والأداء والنسخ الاحتياطي والمراقبة واستعادة الخدمة (القسم 10).
> **المصدر المدقَّق:** نسخة من المستودع عند الإيداع `a8565a1` (آخر إيداع منشور للإنتاج، 2026-12-18)، وحالة Northflank وGitHub Actions مقروءة للقراءة فقط، وطلبات GET عامة على روابط الإنتاج.
> **قاعدة الأرقام:** كل رقم هنا مصحوب بطريقة التحقق منه (أمر أو ملف). وما لم يمكن التحقق منه مكتوب صراحة «لم يمكن التحقق». لم يُعدَّل أي كود أو بيانات أو إعداد، ولم تُعرض أي قيمة سرية (أُخذت أسماء متغيرات البيئة فقط، دون قيمها).

---

## 1. بنية المشروع

### 1.1 شكل المستودع

| البند | القيمة المتحقَّق منها | طريقة التحقق |
|---|---|---|
| نوع المستودع | Turborepo + npm workspaces (`apps/api`, `apps/admin`, `apps/storefront`, `packages/tsconfig`, `packages/types`) | `package.json` الجذري |
| عدد الإيداعات في السجل | 489 إيداعًا، أولها 2026-07-20، و133 منها مؤرَّخة منذ 2026-12-17 | `git log --oneline \| wc -l`، `git log --since=2026-12-17` |
| فرع النشر | `claude/patron-monorepo-setup-1o2gl7` (وليس `main`) | `render.yaml`، وحقل `vcsData.projectBranch` في Northflank |
| الفرع الافتراضي `main` | **متأخر 481 إيداعًا** عن فرع النشر | `gh api repos/YAHYASIDE/patron/compare/main...claude/patron-monorepo-setup-1o2gl7` ← `ahead_by=481, behind_by=0` |
| طلبات دمج مفتوحة | 8 طلبات (#1، #4–#10)، أقدمها #1 (`main` ← فرع النشر) مفتوح منذ 2026-07-22، والبقية متراكمة منذ أكتوبر/نوفمبر | `gh api repos/.../pulls?state=open` |

**حجم الكود (ملفات `.ts/.tsx/.dart/.js/.mjs` خارج `node_modules`)** — بأمر `find … | xargs cat | wc -l`:

| التطبيق | الملفات | الأسطر | الوصف |
|---|---|---|---|
| `apps/api` | 556 | 83,423 | الخادم NestJS (منها `src` غير الاختبارات: 322 ملفًا، 44,385 سطرًا) |
| `apps/admin` | 93 | 23,137 | لوحة الإدارة Next.js |
| `apps/storefront` | 164 | 21,366 | متجر العملاء Next.js |
| `apps/admin_app` | 33 | 6,220 | تطبيق Android للمالك (Flutter) |
| `apps/mobile` | 2 | 47 | **هيكل فارغ** (شاشة «Patron» فقط، والـ README يقول: «nothing business-specific is implemented yet») |
| `packages/*` | 1 | 11 | `@patron/types` **فارغ** (`export {};`) |
| `tools/` | 39 | 2,508 | محرك الاكتشاف (discovery) وأدوات فريق الوكلاء |
| `tests/live` | 2 | 656 | فحص المتجر الحي بمتصفح (Playwright) |

**مقاييس الخادم** (بـ `find`/`grep` على `apps/api/src`): 30 وحدة في `src/modules`، و39 متحكّمًا (`*.controller.ts`)، و306 مسارات HTTP (`@Get/@Post/@Put/@Patch/@Delete`)، و87 خدمة (`*.service.ts`). لوحة الإدارة 38 صفحة (`page.tsx`) والمتجر 30 صفحة، ولا توجد مسارات API داخل Next.js (`route.ts` = 0): الواجهتان تتصلان بالخادم مباشرة.

الوحدات: `admin-tools agents auth bank-notices banners catalog customer feedback fx insights intelligence maintenance markets notifications orders payments permissions providers queues refunds reports reviews roles shop staff-notifications support uploads usdt users wallet`، والبنية المشتركة في `src/common` (audit, crypto, idempotency, locking, outbox, metrics, tracing, health…).

### 1.2 التقنيات والإصدارات (المثبّتة فعليًا في `package-lock.json`)

| الطبقة | التقنية | الإصدار المثبّت |
|---|---|---|
| وقت التشغيل | Node.js | 22 (`node:22-alpine` في `apps/api/Dockerfile`؛ `engines.node >=22`) |
| الخادم | NestJS | `@nestjs/core` 11.2.7 |
| ORM | Prisma | 6.19.3 (`prisma` و`@prisma/client`) |
| الطوابير | BullMQ / ioredis | 5.81.6 / 5.11.1 |
| الواجهات | Next.js (App Router) / React | 15.5.31 / 19.3.1 |
| التنسيق | Tailwind CSS | 3.4.19 |
| اللغة | TypeScript | 5.9.3 |
| البناء | Turborepo | 2.11.9 |
| الاختبارات | Jest / ts-jest / Testcontainers / nock / supertest | 30.5.2 / ^29.4 / ^12 / ^14 / ^7 |
| المصادقة | passport-jwt، `@node-rs/argon2` و`bcryptjs`، `@simplewebauthn/server` (البصمة) | من `apps/api/package.json` |
| المراقبة | pino (`nestjs-pino`)، `prom-client`، OpenTelemetry SDK | من `apps/api/package.json` |
| تطبيق المالك | Flutter (Dart SDK ^3.13.5)، `local_auth`، `flutter_secure_storage` | `apps/admin_app/pubspec.yaml` |
| قاعدة البيانات في الإنتاج | PostgreSQL 16 | Northflank addon `patron-db` ← `versionTag: 16` |
| Redis في الإنتاج | Redis 7.2.16 | Northflank addon `patron-kv` ← `versionTag: 7.2.16` |

### 1.3 الاستضافة الفعلية (Northflank) — تحقّق مباشر من واجهة Northflank

مشروع واحد فقط (`Default`) يضم ثلاث خدمات وإضافتين، ولا توجد أي «Jobs» (`/jobs` ← 0):

| المكوّن | النوع | الخطة | الموارد | النسخ | الحالة | الإيداع المنشور |
|---|---|---|---|---|---|---|
| `patron-api` | combined (بناء من Git + نشر) | `nf-compute-20` | **0.2 vCPU / 512MB** | 1 | build SUCCESS، deployment COMPLETED (21:54 UTC) | `a8565a1` |
| `patron-admin` | combined | `nf-compute-20` | 0.2 vCPU / 512MB | 1 | COMPLETED | `a8565a1` |
| `patron-store` | combined | `nf-compute-20` | 0.2 vCPU / 512MB | 1 | COMPLETED | `f2567ef` (لا تغيير في `apps/storefront` منذه — تحقّق بـ `git diff --stat f2567ef a8565a1 -- apps/storefront` ← فارغ) |
| `patron-db` | PostgreSQL 16 | `nf-compute-20` | 0.2 vCPU / 512MB، قرص NVMe **4096MB**، نسخة واحدة (replicas: 1) | — | running | — |
| `patron-kv` | Redis 7.2.16 | `nf-compute-10` | 0.1 vCPU / 256MB، قرص 4096MB | 1 | running | — |

- المنطقة: `europe-west-netherlands` (حقل `cluster`)، والمعمارية x86.
- البناء: `nf-compute-400-16` (4 vCPU/16GB) بـ BuildKit، مع قاعدة «allow-list» للمسارات (`apps/api/**` وهكذا لكل خدمة)، والبناء التلقائي مفعّل (`disabledCI: false`).
- الفحص الصحي في Northflank: **readinessProbe فقط** على `/api/v1/health/live` (API) و`/` (المتجر) و`/login` (اللوحة)؛ **لا يوجد livenessProbe**. أي أن العملية المعلّقة (حلقة أحداث مسدودة) تُخرج من التوجيه ولا تُعاد تلقائيًا.
- الاتصال بين الخادم وPostgres/Redis داخلي غير مشفّر (`tlsEnabled: false`)، والوصول الخارجي مغلق (`externalAccessEnabled: false`).
- متغيرات البيئة العادية الظاهرة على `patron-api` (الأسماء فقط): `BASE_CURRENCY, CATALOG_PACK, CORS_ORIGINS, NODE_ENV, OTEL_ENABLED, PORT, SEED_ADMIN_EMAIL, SEED_ON_BOOT, STOREFRONT_URL, TRUST_PROXY_HOPS`. الأسرار (`DATABASE_URL`، مفاتيح JWT، `ENCRYPTION_KEY`، `BACKUP_ENCRYPTION_KEY`، مفاتيح Google…) **غير ظاهرة في هذا الحقل**؛ يُفترض أنها في مجموعة أسرار — **لم يمكن التحقق** من وجودها أو اكتمالها.

**التحقق من الإنتاج الحي (GET عام):** `health/live` ← 200 (`uptime` ≈ 2193 ثانية، أي إعادة تشغيل مع نشر 21:54)، و`health/ready` ← قاعدة البيانات `up` وRedis `up`. `/api/v1/metrics` ← 401 (محمي)، و`/docs` (Swagger) ← 404 (معطّل في الإنتاج كما في `main.ts`).

#### بقايا Render وغيرها (بنية تحتية غير مستخدمة)

| الملف | الحالة | الدليل |
|---|---|---|
| `render.yaml` (خدمات `etssadagha-api/shop/store`، خطة `free`) | **بقايا**: الروابط القديمة `etssadagha-*.onrender.com` تعيد 503 | `curl` ← 503 |
| `render.staging.yaml` + `docs/STAGING.md` | **بيئة الاختبار (staging) غير موجودة على Northflank** | قائمة الخدمات في Northflank: 3 خدمات إنتاج فقط |
| `.github/workflows/deploy.yml` | **ميت**: ينشر إلى Kubernetes (`kubectl`) و`staging.patron.io`/`api.patron.io` غير الموجودين، ويعمل على وسوم `v*` | محتوى الملف |
| `deploy/k8s/*`، `deploy/docker-compose.prod.yml`، `deploy/nginx`، `deploy/otel-collector.yaml`، `deploy/scripts/backup.sh` | غير مستخدمة في الاستضافة الحالية | لا يوجد ما يقابلها في Northflank |
| `docs/DEPLOY_RENDER.md`، `docs/DEPLOY_RAILWAY.md` | توثيق قديم | — |
| `apps/admin/app/(app)/orders/[id]/page.tsx:108` | قيمة احتياطية للرابط `https://etssadagha-store.onrender.com` إن غاب `NEXT_PUBLIC_STORE_URL` | المتغير **مضبوط** كوسيط بناء في Northflank (اسمه موجود في `buildArguments`)، فالخطر منخفض |
| تعليقات/مهارات تذكر «Render free plan» (`DISASTER_RECOVERY.md` «the shop as it runs today»، مهارات `.claude/skills/patron-release`, `patron-performance`) | توثيق متقادم ومضلِّل | محتوى الملفات |

### 1.4 قاعدة البيانات (PostgreSQL + Prisma)

| البند | القيمة | طريقة التحقق |
|---|---|---|
| ملف المخطط | `apps/api/prisma/schema.prisma` — 1,944 سطرًا | `wc -l` |
| النماذج (models) | **66** نموذجًا | `grep -c '^model ' schema.prisma` |
| التعدادات (enums) | **29** | `grep -c '^enum '` |
| الجداول (`@@map`) | 66 | `grep '@@map('` |
| الترحيلات (migrations) | **37** مجلد ترحيل (+ `migration_lock.toml`)، من `20260720000000_init` إلى `20261218210000_store_trial_show_all` | `ls -d prisma/migrations/*/ \| wc -l` |
| فهارس مركّبة/فريدة | 108 سطر `@@index/@@unique` + 43 حقل `@unique` | `grep -c` |
| اتفاقيات | مفاتيح UUID، المال `Decimal(14,4)`، حذف ناعم بـ `deletedAt`، الحقول `*Enc` مشفّرة AES-256-GCM في التطبيق | رأس `schema.prisma` |

**النماذج الـ66:** User, Role, Permission, UserRole, RolePermission, RefreshToken, VerificationToken, LoginAttempt, DeviceToken, Category, Game, Product, ProductCode, Upload, Banner, Provider, ProductProvider, ProviderCall, Order, OrderItem, OrderInput, OrderResult, Payment, Refund, WalletTransaction, WalletTopup, Coupon, Notification, AuditLog, DailyRollup, SystemSetting, Currency, FxRate, ProductPrice, Wallet, CheckoutQuote, QuoteItem, QuoteItemInput, OutboxEvent, IdempotencyRecord, InboundWebhook, NotificationTemplate, SavedInput, Favorite, PriceWatch, Review, SupportTicket, StoreEvent, Passkey, WebAuthnChallenge, AccountRecoveryRequest, UsdtOrder, UsdtOrderEvent, Agent, Commission, AgentPayout, StaffNotification, StaffNotificationPref, BankNotification, BackupRun, MarketCountry, MarketPaymentMethod, ProductMarketRule, Discovery, DiscoveryDecision, AgentRun.

**ملاحظات على الترحيلات:**
- 11 ترحيلًا بتاريخ 2026-07-24 تنشئ فهارس `CONCURRENTLY` (BRIN على `provider_calls`/`audit_logs`/`login_attempts`، trigram على رقم الطلب، keyset للطلبات والإشعارات): عمل جيد للتوسع.
- **7 ترحيلات تحمل تعديلات بيانات (UPDATE/DELETE)** وليست مخططًا فقط: `retire_demo_catalog`, `product_discount_no_markup`, `code_stock`, `country_from_phone`, `product_self_delivery`, `mauritania_only`, `store_trial_show_all` (`grep -lE '^\s*(DELETE|UPDATE|DROP|TRUNCATE)'`). بعضها يُرمّز **قرارات تجارية للمالك** داخل الترحيل (تجميد كل الدول ما عدا موريتانيا، تفعيل «وضع التجربة: إظهار كل منتجات الموردين» افتراضيًا بـ `ON CONFLICT DO NOTHING`). هذا يخلط إدارة المخطط بإعدادات التشغيل، ويصعّب التراجع.
- الترحيلات تُطبَّق تلقائيًا عند كل إقلاع للحاوية (`docker-entrypoint.sh` ← `prisma migrate deploy` ما لم يكن `RUN_MIGRATIONS=false`)، والترحيلات **لا تُعكس**؛ يوجد قبلها نسخة يدوية واحدة باسم `pre-mauritania-only` في Northflank فقط.
- CI يفرض عدم انجراف الترحيلات عن المخطط (`api-drift`، نجح على `a8565a1`).

**حجم الكتالوج الحي:** `GET /catalog/products?limit=1` ← `meta.total = 24,300` منتجًا ظاهرًا للعملاء، منها `12,143` في قسم `intl-cards` (تحقّق 2026-12-18 22:3x UTC). العدد الكلي في القاعدة (بما فيه المخفي والمحذوف ناعمًا) **لم يمكن التحقق منه** دون صلاحية إدارة. ملاحظة: ترحيل `20261218210000_store_trial_show_all` يفعّل «وضع التجربة» الذي يُظهر منتجات المورّد المخفية آليًا؛ حالته الحالية في الإنتاج **لم يمكن التحقق منها مباشرة** (`/shop/info` العام لا يعرضه)، لكن العدد 24,300 أعلى من «~22 ألفًا» المذكورة في الطلب، ما يرجّح أن الوضع مفعّل.

### 1.5 Redis وBullMQ والمهام المجدولة

**مهم:** في الإنتاج **لا توجد عملية عامل (worker) منفصلة**. `src/worker.ts` موجود (`npm run start:worker`)، لكن Northflank يشغّل خدمة واحدة تنفّذ `node dist/main` (`docker-entrypoint.sh`)، و`AppModule` يستورد `QueuesModule` وكل المعالجات دون شرط (`src/app.module.ts`). إذن **كل الطوابير والمهام الثقيلة تعمل داخل عملية API نفسها** على 0.2 vCPU و512MB، مع حدّ كومة `--max-old-space-size=320` (`apps/api/Dockerfile`). تعليق `queues.module.ts` («In production the workers run as a separate process») **لا يطابق الواقع**.

**الطوابير (11) ودرجة التزامن** (`grep -rn "@Processor("`):

| الطابور | المعالج | التزامن |
|---|---|---|
| `fulfilment` | `FulfilmentProcessor` | 5 |
| `notifications` | `NotificationsProcessor` | 20 |
| `maintenance` | `MaintenanceProcessor` | 2 |
| `supplier-catalog` | `SupplierCatalogProcessor` | 1 (lockDuration 5 دقائق) |
| `watches` | `WatchesProcessor` | 1 |
| `backups` | `BackupProcessor` | 1 |
| `intelligence` | `IntelligenceProcessor` | 1 |
| `agents` | `CommissionsProcessor` | 2 |
| `wallet-topups` | `WalletTopupExpiryProcessor` | 1 |
| `usdt` | `UsdtExpiryProcessor` | 1 |
| `staff-reminders` | `StaffRemindersProcessor` | 1 |

**المهام المتكررة (cron، بتوقيت UTC)** — من `queues.module.ts` و`supplier-catalog.processor.ts` و`*-expiry.processor.ts` و`staff-reminders.processor.ts`:

| المهمة | الجدول | الطابور |
|---|---|---|
| `expire-quotes` | كل دقيقة | maintenance |
| `expire-orders` | كل 5 دقائق | maintenance |
| `sync-fx` | كل ساعة `0 * * * *` | maintenance |
| `provider-health` | كل دقيقتين | maintenance |
| `purge-idempotency` | 03:00 يوميًا | maintenance |
| `reconcile-wallets` | 04:00 يوميًا | maintenance |
| `rollup-daily` | 01:15 يوميًا | maintenance |
| `retention` | 03:30 يوميًا | maintenance |
| `table-sizes` | 06:00 يوميًا | maintenance |
| `db-size-check` | الدقيقة 41 كل ساعة (فحص فعلي كل 6 ساعات) | maintenance |
| `poll-pending` | كل دقيقة | fulfilment |
| `check-watches` | الدقيقة 20 كل ساعة | watches |
| `backup-tick` | الدقائق 7,22,37,52 | backups |
| `intel-scan` | 03:17 يوميًا | intelligence |
| `price-watch` | 05:43 يوميًا | supplier-catalog |
| `bulk-catalog` | 02:27 يوميًا | supplier-catalog |
| `intl-airtime` | 04:13 يوميًا | supplier-catalog |
| `intl-airtime-gate` | الدقيقتان 7 و37 كل ساعة | supplier-catalog |
| `reloadly-giftcards` | 04:53 يوميًا | supplier-catalog |
| انتهاء طلبات شحن المحفظة | كل 15 دقيقة | wallet-topups |
| انتهاء طلبات USDT | كل 5 دقائق | usdt |
| تذكير إشعارات الطاقم | كل 10 دقائق | staff-reminders |

**مؤقّتات خارج BullMQ (داخل العملية):** `OutboxRelay` كل ثانية (`setInterval(…, 1_000)`)، و`MetricsCollector` كل 15 ثانية يستعلم القاعدة وRedis (ولا يوجد في الإنتاج من يقرأ `/metrics` — انظر 10.7)، و**7 خدمات تشغّل أعمال كتالوج عند الإقلاع بـ `setTimeout`** (`catalog-census` بعد دقيقة، `catalog-import` بعد 3 دقائق، `bulk-catalog` بعد 8 دقائق، `intl-airtime`، `reloadly-census`، `reloadly-giftcards` بعد `BOOT_DELAY_MS`، و`trial-catalog` بعد 25 دقيقة ثم `setInterval` يومي). مع 133 إيداعًا منذ 17 ديسمبر ونشر تلقائي، يعني هذا تكرار أعمال الكتالوج الثقيلة بعد كل نشر. (بعضها محمي بأقفال في `system_settings` تمنع التكرار خلال مدة؛ لم أتحقق من كل حارس على حدة.)

**إعداد Redis:** BullMQ يتطلب `maxmemory-policy noeviction`. ملف `render.yaml` كان يضبطه صراحة؛ أما على Northflank (256MB) فـ **لم يمكن التحقق** من السياسة المضبوطة. إن كانت السياسة الافتراضية تطرد المفاتيح عند الامتلاء فقد تضيع مهام.

**حدّ الطلبات (Throttler):** ثلاث طبقات (`default` 120/دقيقة، `strict` 10، `expensive` 5) بتخزين **في الذاكرة** (لا يوجد `ThrottlerStorage` مخصّص — `grep` فارغ). مقبول لنسخة واحدة، لكنه ينكسر بصمت عند التوسع إلى نسختين أو أكثر.

### 1.6 هيكل الكود والخدمات

- **الخادم** (`apps/api/src`): نقاط دخول متعددة — `main.ts` (HTTP + كل شيء)، `worker.ts` (غير مستخدم في الإنتاج)، `seed-runner.ts`، `catalog-pack-runner.ts`، `restore-runner.ts`، `owner-reset-runner.ts`، `staging-guard-runner.ts`. حمايات عامة: `helmet`، `compression`، `ValidationPipe` (`whitelist + forbidNonWhitelisted + forbidUnknownValues`)، حراس عامة بالترتيب Throttler ← JWT ← Permissions، مرشّح أخطاء موحّد، `rawBody` للتحقق من توقيع Webhooks، إيقاف سلس (`enableShutdownHooks`)، وتحقق من متغيرات البيئة عند الإقلاع (`config/env.validation.ts`: أطوال مفاتيح JWT ≥32 و`ENCRYPTION_KEY` 64 حرفًا، و`METRICS_TOKEN` إلزامي في الإنتاج).
- **أنماط معمارية موثّقة في 22 ADR** (`docs/adr/001…022`): قفل السعر بعرض checkout، محرّك المورّدين، Outbox المعاملاتي، Idempotency، دفتر المحفظة، حالة الطلب المشتقة، تعدد العملات، ترتيب الأقفال، تقارير SQL خام، وغيرها.
- **الموردون** (`modules/providers/adapters`): `gamesdrop.adapter.ts`، `reloadly.adapter.ts` (827 سطرًا)، `fazercards.adapter.ts`، `foxreload.adapter.ts` فوق `base-http.adapter.ts` و`provider-adapter.interface.ts`. (التفصيل في قسم الموردين.)
- **الواجهات:** Next.js مع `output: 'standalone'`، و`images.unoptimized: true` في المتجر، وترويسات أمان (`frame-ancestors 'none'`، HSTS، nosniff) دون CSP كاملة للسكربتات (التعليق في `next.config` يقرّ بذلك). المتجر بالعربية أولًا مع `lib/i18n`.
- **العقود المشتركة غائبة:** `packages/types` فارغ، فكل واجهة تحتفظ بنسختها اليدوية من أنواع الـ API (`apps/admin/lib/api.ts` 664 سطرًا، `apps/storefront/lib/api.ts` 556 سطرًا).

### 1.7 بيئات الإنتاج والاختبار

| البيئة | الحالة | الدليل |
|---|---|---|
| الإنتاج | Northflank (3 خدمات + Postgres + Redis)، نسخة واحدة لكل مكوّن، بلا توافر عالٍ | واجهة Northflank |
| الاختبار (staging) | **غير موجودة**. الإعداد الموثّق (`render.staging.yaml`، `docs/STAGING.md`) يخص Render، ولا مقابل له على Northflank | قائمة الخدمات |
| CI (اختبارات) | GitHub Actions بقاعدة Postgres 16 وRedis 7 مؤقتتين لكل تشغيل | `.github/workflows/ci.yml` |
| محلي | `docker-compose.yml` (postgres:16-alpine، redis:7-alpine، api، admin) | الملف |

**مسار النشر الفعلي:** Northflank يبني وينشر **كل دفعة إلى فرع النشر مباشرة**. لا يوجد ما يربط النشر بنجاح CI: على الإيداع `a8565a1` تم الدمج 21:50:59، ونجح بناء API عند 21:53:46، واكتمل نشره عند 21:54:23، بينما انتهت مهمة «API · integration & e2e» عند 21:54:22، وفحص المتجر الحي عند 22:06. أي أن **النشر لا ينتظر الاختبارات** (كان `render.yaml` يستخدم `autoDeployTrigger: checksPass`، وهذه الحماية فُقدت بالانتقال). حماية الفرع: **لم يمكن التحقق** (`branches/.../protection` ← 403).

### 1.8 CI/CD (GitHub Actions)

خمسة ملفات في `.github/workflows`:

| الملف | المشغّل | المهام | الحالة الفعلية |
|---|---|---|---|
| `ci.yml` | `pull_request` و`push` إلى `main` فقط | `api-lint`، `api-drift`، `api-unit`، `api-integration` (integration + e2e)، `admin`، `storefront`، `checkout` (طلب حقيقي في متصفح)، `mobile`، `admin-app`، `admin-app-apk`، `tools`، `security` (npm audit + gitleaks + CodeQL + منع ملفات أسرار)، `build` (صورة API + Trivy) — **13 مهمة** | كلها ناجحة على `a8565a1` (15 فحصًا مع CodeQL وفحص المتجر الحي). يعمل على فرع النشر **فقط لأن PR #1 (`main` ← فرع النشر) ما زال مفتوحًا منذ يوليو**؛ إغلاقه يوقف CI على فرع النشر كليًا |
| `live-check.yml` | push إلى فرع النشر + cron `17 5 * * *` + يدوي | فحص المتجر واللوحة والـ API الحيّة بمتصفح (ينتظر 720 ثانية للنشر) | آخر تشغيل: 389 فحصًا ناجحًا، 0 فشل. **الجدولة اليومية لا تعمل** (الجدولة تعمل من الفرع الافتراضي فقط، وقائمة تشغيلات `schedule` لا تحتوي إلا «Nightly») |
| `nightly.yml` | cron `0 2 * * *` | `resilience` (اختبارات المرونة والإجهاد) + `audit` | **معطَّل لعدم النشاط** (`disabled_inactivity`)، وآخر 63 تشغيلًا مجدولًا (حتى 2026-09-21) **كلها فاشلة** |
| `intelligence.yml` | cron `23 4 * * *` | محرك الاكتشاف + مراجعة ذكاء اصطناعي | **غير مسجّل في GitHub أصلًا** (غير موجود في `main`)، فلا يعمل أبدًا |
| `deploy.yml` | وسوم `v*` / يدوي | نشر Kubernetes | **ميت** (انظر 1.3) |

إحصاءات آخر 60 تشغيلًا على فرع النشر: CI ‏24 نجاح/6 ملغاة، فحص المتجر الحي 26 نجاح/4 ملغاة، و0 فشل.

---

### الأقسام 2 و3 و11: جرد الميزات، واجهات العميل، التصميم وتجربة المستخدم

> **نطاق هذا الجزء:** جرد كل الميزات على مستوى «الميزة» (يتعمّق مدقّقون آخرون في الإدارة والموردين والدفع والأمان)، وفحص واجهات الزبون في `apps/storefront` و`apps/mobile`، وتقييم التصميم وتجربة المستخدم على الهاتف والكمبيوتر.
> **المصدر المفحوص:** الإيداع `a8565a1` (آخر إيداع إنتاج: «دمج #79: تصدير أسعار الشراء من المورّدين إلى CSV»).
> **الإنتاج:** المتجر `https://p01--patron-store--z68dcsf5my2d.code.run` والخادم `…/api/v1`، تصفّح للقراءة فقط بصفة زائر، بتاريخ 18 ديسمبر 2026.
> **لم يُعدَّل أي كود أو بيانات، ولم يُنشأ حساب أو طلب، ولم يُرسَل أي نموذج.** الإجراء الوحيد الذي يشبه التفاعل: الضغط على «للسلّة» ثم «اشترِ الآن» في متصفح زائر (السلّة محفوظة في `localStorage` للمتصفح فقط، ولم يصل شيء إلى الخادم سوى إعادة التوجيه إلى صفحة الدخول).

### منهجية التحقق وحدوده (الأقسام 2 و3 و11)

| الطريقة | ما أعطته |
|---|---|
| قراءة الكود في `apps/storefront` (30 ملف `page.tsx`، 64 مكوّن `.tsx`، نحو 20,712 سطر TS/TSX في `app` و`components` و`lib`، عُدّت بـ `wc -l`) و`apps/mobile` و`apps/admin_app` ووحدات `apps/api/src/modules` (30 وحدة، 302 مسار HTTP عُدّت بالبحث عن `@Get/@Post/@Patch/@Put/@Delete` في ملفات `*.controller.ts`) | وصف عمل كل ميزة ومكانها |
| طلبات `curl` عامة (بلا مصادقة) إلى خادم الإنتاج | أعداد الكتالوج والعملات والأسواق ووسائل الدفع |
| Playwright + Chromium بعرضَي 390×844 و1366×860 (و360 و320 لاختبارات خاصة) | لقطات الشاشة، الاتجاه RTL/LTR، التمرير الأفقي، أخطاء JavaScript، أزمنة التحميل |
| سكربت Python يقارن نصوص `t()`/`tNow()` العربية بقواميس الفرنسية والإنجليزية | تغطية الترجمة |

**حدود:** لم أدخل بحساب زبون ولا بحساب إدارة، فكل ما بعد الدخول (المحفظة، الطلبات، الإشعارات، الدعم، لوحة الإدارة) قُيّم من الكود فقط. أزمنة التحميل قيست من بيئة الفحص وليست ممثِّلة لشبكة هاتف في موريتانيا. إعدادات الإنتاج السرّية (مزوّد OTP، مفتاح البريد، Stripe، FCM) **لم يمكن التحقق منها**؛ ما أذكره عنها مبني على السلوك الافتراضي في الكود وعلى ما يعرضه الخادم علنًا.

اللقطات محفوظة في `/tmp/claude-0/s/194159031012/scratchpad/audit/shots/` (50 ملفًا؛ البادئة `m-` للهاتف و`d-` للكمبيوتر).

---

## 2. جرد الميزات

### 2.1 خريطة التطبيقات

| التطبيق | التقنية | الحجم (مُتحقَّق) | الحالة الفعلية |
|---|---|---|---|
| `apps/storefront` | Next.js 15 (App Router)، React 19، Tailwind، `@simplewebauthn/browser` | 30 صفحة، 64 مكوّنًا، نحو 20.7 ألف سطر | **يعمل في الإنتاج**، واسع الميزات، عربي أولًا مع الفرنسية والإنجليزية. **لا يوجد فيه أي ملف اختبار** (`*.test.*`/`*.spec.*` = 0)؛ يغطيه في CI: `lint:check` و`typecheck` و`build`، واختبار متصفح لطلب حقيقي من البداية إلى النهاية (`tests/live/checkout-flow.mjs` في مهمة CI «Checkout · a real order in a browser») |
| `apps/admin` | Next.js (App Router)، عربي | 38 صفحة (منها `login`)، نحو 20.2 ألف سطر TSX، 28 رابطًا في القائمة الجانبية | يعمل في الإنتاج (صفحة الدخول تُفتح وRTL سليم). **صفر ملفات اختبار** |
| `apps/api` | NestJS + Prisma + PostgreSQL + BullMQ | 30 وحدة، 302 مسار، 66 نموذجًا في `schema.prisma` (1,944 سطرًا)، 38 ترحيلًا، 220 ملف `*.spec.ts` | يعمل؛ `GET /health/live` = 200 |
| `apps/mobile` (تطبيق الزبون) | Flutter | `lib/main.dart` = **36 سطرًا** | **هيكل فارغ (scaffold) فقط**: شاشة واحدة نصّها `Patron mobile scaffold`. لا تسجيل دخول ولا متجر ولا أي ميزة. مجلدات أندرويد/iOS غير موجودة (يُطلب `flutter create .`) |
| `apps/admin_app` (تطبيق المالك) | Flutter + Kotlin (`BankNotificationListener.kt`) | نحو 4,396 سطر Dart في `lib` و7 ملفات اختبار | **يعمل كأداة مساعدة للمالك**: دخول بالبريد وكلمة المرور، قفل بالبصمة (`local_auth`)، قائمة «يحتاج انتباهك»، تنبيهات الفريق بالأصوات، قراءة إشعارات البنك (اختيارية، أندرويد) وإرسالها إلى `POST /admin/bank-notices`. **لا يوجد دفع من الخادم (FCM)**، فإن أُغلق التطبيق لا تصل التنبيهات |

ملاحظة: كلا تطبيقَي Flutter يستوردان `package:material_ui/material_ui.dart` بدل `package:flutter/material.dart` (الإيداع `20da7d0` يبرّر ذلك بأن `flutter analyze` يفشل على الاستيراد الأصلي). لم يمكن التحقق من سلامة هذا الاختيار لأن Flutter غير مثبّت في بيئة الفحص؛ هو اعتماد على حزمة طرف ثالث في أساس واجهة التطبيقين ويستحق مراجعة.

ملاحظة توثيق: `apps/admin_app/README.md` ما زال يذكر أن الخادم الافتراضي `etssadagha-api.onrender.com`، بينما الكود (`lib/settings.dart` السطر 15) يستعمل `p01--patron-api--…code.run`. وكذلك تعليق في `apps/storefront/Dockerfile` السطر 14. الوثيقة متأخرة عن الكود.

### 2.2 ميزات الزبون (المتجر)

الحالة: **مكتملة** = تعمل من البداية إلى النهاية في الكود ومرئية في الإنتاج؛ **جزئية** = تعمل مع نقص واضح؛ **معطّلة** = موجودة لكنها لا تعمل الآن؛ **وهمية/شكلية** = موجودة في الكود دون أثر فعلي؛ **مفقودة** = غير موجودة.

| # | الميزة | الحالة | كيف تعمل | أين الكود |
|---|---|---|---|---|
| 1 | الدخول برقم واتساب والاسم | مكتملة (بتصميم فيه مخاطرة) | رقم جديد مع اسم يدخل فورًا دون رمز؛ رقم «محميّ» (موثّق، أو له كلمة مرور، أو طلبات، أو بصمة، أو رصيد، أو دور غير الزبون) يُطلب له رمز | `app/(shop)/login/page.tsx`، `lib/api.ts` → `auth.phoneStart`، الخادم `auth.service.ts` → `phoneStart()` و`phoneLogin()` |
| 2 | توثيق رقم واتساب قبل أول شراء | جزئية (يدوية) | `quotes.service.ts` → `create()` يرفض بـ `PHONE_NOT_VERIFIED` إن لم يوثَّق الرقم. المزوّد الافتراضي `OwnerRelaySmsSender` **لا يرسل شيئًا**: الرمز يظهر في لوحة الإدارة (`/verifications`) والمالك يرسله يدويًا عبر واتساب. يوجد بديل `TwilioVerifySmsSender` يُفعَّل بـ `OTP_PROVIDER=twilio_verify`؛ **إعداد الإنتاج لم يمكن التحقق منه** | `components/VerifyPanel.tsx`، `apps/api/src/modules/auth/senders/senders.providers.ts` → `smsSenderFrom()`، `sms-sender.ts` |
| 3 | التسجيل بالبريد وكلمة المرور | جزئية | تسجيل ثم رمز تأكيد بالبريد. البريد يعمل فقط إن ضُبط `RESEND_API_KEY`، وإلا `DisabledEmailSender` (لم يمكن التحقق من الإنتاج). وحتى بحساب بريد يبقى الشراء مشروطًا بتوثيق رقم واتساب | `app/(shop)/register/page.tsx`، `verify-email/page.tsx`، `email-sender.ts` |
| 4 | الدخول بكلمة المرور (بريد أو هاتف) | مكتملة | `accounts.login(identifier, password)` | `lib/auth2.ts`، `login/page.tsx` → `passwordLogin()` |
| 5 | نسيت كلمة المرور / إعادة التعيين | مكتملة في الكود | رمز عبر البريد أو الهاتف | `reset-password/page.tsx`، `/auth/forgot-password`، `/auth/reset-password` |
| 6 | استعادة الحساب بمساعدة الدعم | مكتملة في الكود | الزبون يرسل اسمه ودليلًا، والمالك يراجع في `/recovery` | `recover/page.tsx`، `recovery.controller.ts` |
| 7 | البصمة / الوجه (Passkeys) | مكتملة في الكود | WebAuthn عبر `@simplewebauthn/browser`، تسجيل ودخول وحذف | `lib/auth2.ts` → `passkeys`، `components/auth/PasskeyButton.tsx`، `passkeys.controller.ts` |
| 8 | الأجهزة والجلسات (عرض وإنهاء) | مكتملة في الكود | `/auth/sessions`، `revoke-others` | `account/security/page.tsx` |
| 9 | الصفحة الرئيسية | مكتملة | بطل + بحث + بطاقات الدول الأخرى + شبكة العلامات بالأقسام | `app/(shop)/page.tsx`، `components/BrandGrid.tsx`، `CardsFront.tsx` |
| 10 | كل المنتجات + الأقسام + الترتيب | مكتملة | يحمّل **كل** الكتالوج غير الضخم في المتصفح ويجمعه في «علامات» ويرشّح محليًا | `app/(shop)/products/page.tsx`، `lib/brands.ts` → `useCatalog()`/`loadPages()`/`groupBrands()` |
| 11 | البحث | مكتملة (نصّي بسيط) | في الكتالوج الرئيسي: ترشيح محلي بكل الكلمات (`filterBrands` في `BrandGrid.tsx`) مع أسماء مستعارة (`lib/brand-aliases.json`). في الأقسام الضخمة: بحث على الخادم (`search=`) مع ترقيم 30 عنصرًا. اقتراحات أثناء الكتابة (`SearchSuggest.tsx`). لا تصحيح أخطاء إملائية | `BrandGrid.tsx`، `BulkSection.tsx`، `SearchSuggest.tsx` |
| 12 | صفحة العلامة/المنتج (اختيار الفئة، الحقول، الكمية) | مكتملة، **مع خلل محتمل في التحميل** (انظر 3.14) | `BrandView` يتحقق من الحقول بالـ regex، يضيف إلى السلّة، «اشترِ الآن» | `components/BrandView.tsx` → `validate()`, `addToCart()`, `onBuyNow()`؛ المسارات `brands/[key]` و`products/[id]` |
| 13 | دليل الاستخدام قبل الدفع وبعده | مكتملة | `metadata.guide.before/after/warning` من الخادم؛ «قبل الدفع» في صفحة المنتج، «طريقة الاستخدام» في صفحة الطلب بعد التسليم | `components/Guide.tsx`، `apps/api/src/bootstrap/catalog-guides.ts` |
| 14 | بطاقات الدول الأخرى (12,143 منتجًا) | مكتملة | علامة → مناطق → فئات، من الخادم بترقيم | `/cards`، `components/BulkSection.tsx`، `BulkCards.tsx`، `/catalog/card-brands` |
| 15 | مفاتيح الألعاب (6,000) | مكتملة | بحث بالاسم وترقيم | `/keys`، `BulkSection.tsx` |
| 16 | رصيد الهاتف للدول (5,024، Reloadly) | مكتملة في الكود | دولة → شبكة → مبلغ، والرقم يُتحقق منه بالـ regex | `/airtime`، `components/AirtimeSection.tsx` → `addToCart()` |
| 17 | شحن الرصيد المحلي (ماتل/موريتل/شنقيتل) | **معطّلة فعليًا** | **12 من 12** منتجًا في قسم `mobile-topup` يعرضها الخادم `inStock:false` (تسليم `MANUAL` بلا مخزون أكواد ولا مورّد ولا `selfDelivery`) | `apps/api/src/modules/catalog/availability.ts` → `isAvailable()`؛ تحقّق: `GET /catalog/products?category=mobile-topup` |
| 18 | السلّة | مكتملة مع **عيب مؤكد** | `localStorage` (`patron_cart`)، تتجمّع الأسطر بالمنتج + الحقول، إعادة تسعير عند تغيير العملة، إزالة غير المتوفر | `lib/cart.ts` → `cart.add()`، `lib/cart-check.ts`، `app/(shop)/cart/page.tsx` |
| 19 | «اشترِ الآن» | **معيبة (مؤكد في الإنتاج)** | تضيف إلى السلّة ثم تنقل إلى الدفع؛ إن كان المنتج في السلّة تتضاعف الكمية، وتدخل كل الأسطر الأخرى في الطلب | `BrandView.tsx` → `onBuyNow()` + `cart.add()` |
| 20 | الدفع: عرض سعر مثبّت 15 دقيقة + قسيمة + إنشاء الطلب | مكتملة | `POST /checkout/quotes` ثم `POST /checkout/orders` بمفتاح idempotency | `app/(shop)/checkout/page.tsx` → `buildQuote()`, `placeAndPay()`؛ `lib/api.ts` → `shop.createOrder` (`idempotent: true`) |
| 21 | الدفع بالتحويل اليدوي مع صورة الإيصال | مكتملة | حسابات المالك (7 وسائل في موريتانيا)، رفع صورة، مرجع العملية، ثم مراجعة المالك | `components/PayOrder.tsx` → `uploadProof`, `submitTransfer`؛ `/payments/manual-accounts` |
| 22 | الدفع من المحفظة | مكتملة | تظهر فقط إن كان الرصيد يكفي | `lib/payments.ts` → `useUsableMethods()`، `wallet.gateway.ts` |
| 23 | الدفع بالبطاقة (Stripe) | **موجودة في الكود، غير مفعّلة** | `GET /payments/methods` في الإنتاج = `["WALLET","MANUAL"]` | `stripe.gateway.ts`، `PayOrder.tsx` (شعارا Visa/Mastercard يظهران فقط مع `STRIPE`) |
| 24 | طلباتي + تفاصيل الطلب + الخط الزمني | مكتملة مع نقص | قائمة بمؤشر cursor، صفحة الطلب، كشف الكود `reveal`، إيصال قابل للطباعة. **صفحة الطلب لا تتحدّث وحدها** | `orders/page.tsx`، `orders/[id]/page.tsx`، `orders/[id]/receipt/page.tsx`، `components/OrderTimeline.tsx` |
| 25 | أكوادي (كل الأكواد المسلّمة) | مكتملة | `GET /me/codes` | `app/(shop)/codes/page.tsx`، `components/my/CodeList.tsx` |
| 26 | إعادة الطلب | مكتملة في الكود | | `lib/reorder.ts`، `components/my/PastPurchases.tsx` |
| 27 | المحفظة: الأرصدة والحركات | مكتملة في الكود | رصيد لكل عملة، سجل الحركات | `app/(shop)/wallet/page.tsx`، `/wallet`، `/wallet/transactions` |
| 28 | شحن المحفظة ذاتيًا (تحويل + إيصال) | مكتملة في الكود | حد أدنى/أقصى لكل عملة، حد للطلبات المفتوحة، رفع إيصال، إلغاء، مراجعة المالك | `components/wallet/TopupForm.tsx`، `TopupCard.tsx`، `lib/topups.ts`؛ الخادم `wallet/topups` |
| 29 | إشعارات الزبون داخل الموقع | مكتملة | جرس يستطلع كل 60 ثانية، صفحة إشعارات تتحدّث كل 20 ثانية. الأنواع: دُفع، سُلّم، فشل، أُلغي، استُرجع | `components/NotificationBell.tsx` (`POLL_MS = 60_000`)، `notifications/page.tsx` (`useLive`)، الخادم `notifications/in-app.ts` |
| 30 | إشعارات البريد | جزئية | `EmailChannel` يعمل فقط مع مفتاح (لم يمكن التحقق) | `notifications/channels/email.channel.ts` |
| 31 | إشعارات الدفع (Push) | **وهمية/معطّلة** | `PushChannel` يرسل إلى `https://fcm.googleapis.com/fcm/send` (واجهة FCM القديمة التي أوقفتها Google)، ويحتاج `deviceTokens` **ولا يوجد أي مسار لتسجيل رمز جهاز** في الخادم أو المتجر | `notifications/channels/push.channel.ts` |
| 32 | الدعم: تذاكر + زر واتساب عائم | مكتملة | `POST /support/tickets`، رقم الدعم من `/shop/info` | `support/page.tsx`، `components/my/TicketForm.tsx`، `WhatsAppFab.tsx` |
| 33 | التقييمات | مكتملة في الكود | تقييم بعد التسليم، ملخص لكل علامة | `components/my/ReviewForm.tsx`، `BrandReviews.tsx`، `reviews` |
| 34 | المفضّلة | مكتملة في الكود | `/me/favorites` | `favorites/page.tsx`، `FavoriteButton.tsx` |
| 35 | تنبيه انخفاض السعر / عودة التوفّر | مكتملة في الكود | `/me/watches` | `components/WatchButtons.tsx`، `price-watch.service.ts` |
| 36 | حفظ بيانات الحساب (معرّف اللاعب) | مكتملة في الكود | `/me/saved-inputs` | `components/SavedInputs.tsx`، `my/SavedInputs.tsx` |
| 37 | اقتراح منتج / تسجيل البحث بلا نتائج | مكتملة | `POST /events` | `components/SuggestProduct.tsx`، `feedback` |
| 38 | اللغات ar/fr/en | مكتملة (الواجهة) / جزئية (المحتوى) | كوكي `patron_lang`، الخادم يرسم الاتجاه من أول بايت؛ أسماء المنتجات لها `nameAr` و`nameEn` فقط، فالفرنسي يرى الأسماء بالإنجليزية | `lib/i18n/core.ts`، `lib/api.ts` → `localizeProduct()` |
| 39 | العملات والدول | مكتملة | MRU افتراضيًا، USD، XOF، DZD (EUR مفعّلة في الخادم لكنها ليست في قائمة المتجر)؛ الدولة المخدومة الوحيدة MR | `lib/currency.ts`، `components/CurrencySwitch.tsx`، `lib/markets.ts`، `lib/regions.ts` |
| 40 | المندوب (صفحة المندوب + التقاط رابط الإحالة) | مكتملة في الكود | `/agent`، `?ref=` يُحفظ | `app/(shop)/agent/page.tsx`، `components/RefCapture.tsx`، `lib/ref-store.ts` |
| 41 | بيع USDT | **موجودة، متوقفة** | `GET /usdt/config` = `{"enabled":false}` | `usdt/page.tsx`، `usdt/[id]/page.tsx`، `lib/usdt.ts` |
| 42 | العروض (Banners) | موجودة، فارغة | `GET /catalog/banners` = `[]` | `components/Banners.tsx` |
| 43 | إحصاءات المتجر (اجتماعية) | مخفية عمدًا | تظهر فقط عند 50 طلبًا مسلَّمًا؛ الإنتاج: `ordersDelivered: 3`, `customers: 4` | `components/StoreStats.tsx` (`MIN_DELIVERED = 50`) |
| 44 | تطبيق ويب قابل للتثبيت (PWA) | مكتملة | `manifest.webmanifest`، `sw.js` يخزّن الهيكل فقط، `offline.html`، `InstallPrompt` | `public/`، `components/ServiceWorker.tsx` |
| 45 | الوضع الليلي، الأصوات، شاشة الافتتاح | مكتملة | | `ThemeToggle.tsx`، `SoundToggle.tsx`، `lib/sounds.ts`، `Splash.tsx` |
| 46 | لافتة «الخادم يستيقظ» | موجودة (ربما لم تعد لازمة) | كتبت لخطة Render المجانية التي تنام؛ الإنتاج الآن على `code.run` | `components/WakeBanner.tsx`، `lib/api.ts` |
| 47 | الشروط وسياسة الاسترجاع، كيف أشتري | مكتملة | | `terms/page.tsx`، `help/page.tsx` |
| 48 | حذف الحساب ذاتيًا | **مفقودة** | لا يوجد مسار للزبون؛ `DELETE /users/:id` للإدارة فقط | `users.controller.ts` |
| 49 | خريطة الموقع `sitemap.xml` | **مفقودة** | `GET /sitemap.xml` = 404 | — |
| 50 | تطبيق الهاتف للزبون | **مفقود (هيكل فارغ)** | | `apps/mobile/lib/main.dart` |

### 2.3 ميزات الإدارة (على مستوى الجرد فقط؛ التفصيل عند مدقّق الإدارة)

القائمة الجانبية في `apps/admin/app/(app)/layout.tsx` (مقسّمة إلى مجموعات قابلة للطي، ودرج للهاتف) تضم **28 رابطًا**: لوحة القيادة، مركز الذكاء والتطوير، الطلبات، مركز الإشعارات، رموز التحقق، طلبات الدعم، استعادة الحسابات، شحن المحافظ، إشعارات البنك، طلبات USDT، وسائل الدفع، أسعار الصرف، الدول والأسواق، المورّدون، مقارنة الأسعار، التقارير، الفرص، القسائم، الزبائن، المندوبون، التقييمات، رسالة للزبائن، مواقع الزبائن، المنتجات، العروض، الإعدادات، سجل النشاط، الأخطاء. أكبر صفحة: `orders/[id]/page.tsx` بـ 1,126 سطرًا.

وجود «رموز التحقق» صفحةً مستقلة في القائمة دليل على أن **توثيق كل زبون جديد عمل يدوي يومي للمالك** في الإعداد الافتراضي.

### 2.4 ميزات الخادم والموردين والمال (جرد مختصر)

- **الموردون:** محوّلات `gamesdrop`، `reloadly`، `fazercards`، `foxreload` في `apps/api/src/modules/providers/adapters/`؛ وحدة الموردين أكبر وحدات الخادم (نحو 10,909 سطرًا، 31 مسارًا): استيراد كتالوج، مراقبة أسعار، تسعير حي، تصدير أسعار CSV، لوحة مورّدين، وضع تجربة. التفصيل عند مدقّق الموردين.
- **وضع التجربة** (`catalog/trial-mode.ts`، المفتاح `store.trial_show_all`): يُظهر كل منتجات الموردين ويتجاوز علامات الإخفاء الآلية؛ المنتجات «غير المتوفرة» تظهر رمادية ولا تُقبل في السلّة.
- **المال:** محفظة بقيود، مدفوعات (يدوي/محفظة/Stripe)، استرجاعات، قسائم، عمولات مندوبين، USDT. التفصيل عند مدقّق الدفع.
- **إشعارات الفريق، النسخ الاحتياطي، مركز الذكاء، التقارير، الأسواق** موجودة كوحدات مستقلة.

### 2.5 خلاصة الميزات الوهمية أو المعطّلة أو المفقودة (حقائق)

1. تطبيق الزبون `apps/mobile`: هيكل فارغ.
2. Push: واجهة FCM قديمة + لا تسجيل لرموز الأجهزة = لا يمكن أن يصل إشعار دفع لأي أحد.
3. Stripe: الكود موجود، غير مفعّل في الإنتاج.
4. USDT: موجود ومتوقف.
5. الشحن المحلي (ماتل/موريتل/شنقيتل): 12/12 غير قابل للطلب الآن.
6. OTP آلي: الافتراضي يدوي عبر المالك؛ Twilio موجود كخيار.
7. حذف الحساب ذاتيًا، `sitemap.xml`، أسماء منتجات بالفرنسية: مفقودة.

---

## 3. واجهات العميل

### 3.1 التسجيل والدخول

**كيف يعمل (حقائق من الكود):**
- الشاشة الأولى `/login`: رقم واتساب بمفتاح الدولة (+222 افتراضيًا) + الاسم الكامل (حروف عربية أو لاتينية، `NAME` regex) + زر «دخول» + «تخطَّ الآن وتصفّح المتجر». الرقم والاسم الأخيران يُحفظان على الجهاز (`patron_last_login`).
- `POST /auth/phone/start` (حد 5 طلبات/دقيقة): رقم غير موجود ← حساب جديد ودخول فوري **بلا رمز**. رقم موجود غير «محميّ» ← دخول فوري بلا رمز. رقم محميّ ← `CODE_REQUIRED`، ثم `POST /auth/phone/login`.
- قبل أول طلب: `VerifyPanel` يطلب رمزًا؛ بالمزوّد الافتراضي `owner_relay` لا يُرسَل شيء آليًا، والمالك يرى الرمز في `/verifications` ويرسله بنفسه.
- بدائل: بريد + كلمة مرور، هاتف + كلمة مرور، Passkey (يظهر الزر فقط إن دعمه الجهاز)، نسيت كلمة المرور، استعادة بمساعدة الدعم.
- الرموز (access/refresh) تُحفظ في `localStorage` (`lib/api.ts` الأسطر 78–101)، مع تجديد تلقائي عند 401 وقفل بين التبويبات (`navigator.locks`).

**مشكلات:**
- **(تجارية/تجربة)** أول شراء لكل زبون جديد متوقف على تفاعل يدوي من المالك. إن تأخر المالك يضيع البيع. لم يمكن التحقق من إعداد `OTP_PROVIDER` في الإنتاج.
- **(أمان، للتعمّق عند مدقّق الأمان)** أي شخص يكتب رقمًا غير محميّ يدخل حسابه دون رمز (يرى المفضّلة والبيانات المحفوظة مثل معرّف اللاعب إن وُجدت). التصميم مقصود وموثّق في `auth.controller.ts` ويُخفَّف بأن أول توثيق يُنهي الجلسات الأخرى، لكنه يبقى نقطة ضعف.
- الرموز في `localStorage` تجعل أي ثغرة XSS سرقةً للجلسة؛ ولا يوجد CSP يقيّد السكربتات (`next.config.mjs` يذكر ذلك صراحة).

### 3.2 المتجر والكتالوج (أرقام مُتحقَّقة من `meta.total` في الخادم العام)

| القسم (`category`) | عدد المنتجات الظاهرة | غير المتوفر (`inStock:false`) | بلا صورة |
|---|---|---|---|
| `intl-cards` بطاقات الدول الأخرى | 12,143 | عيّنة 3 صفحات × 100: 0 و0 و4 | عيّنة: 21 و29 و49 من 100 |
| `pc-keys` مفاتيح الألعاب | 6,000 | عيّنة: 48 و31 و28 من 100 | 0 في العيّنة |
| `intl-airtime` رصيد الهاتف للدول | 5,024 | عيّنة: 3 و37 و47 من 100 | 100% في العيّنة (تُعرض بالأعلام بدلها) |
| `gift-cards` | 998 | 14 (عدّ كامل) | 146 (عدّ كامل) |
| `games` | 60 | 15 (كامل) | 0 |
| `subscriptions` | 21 | 8 (كامل) | 0 |
| `crypto` | 17 | 12 (كامل) | 0 |
| `mobile-topup` | 12 | **12 (كامل)** | 0 |
| `apps-topup` | 12 | 7 (كامل) | 0 |
| `software` | 8 | 0 (كامل) | 0 |
| `digital-wallets` | 5 | 1 (كامل) | 0 |
| **المجموع** | **24,300** (`GET /catalog/products?limit=1`) | غير الضخم: 69 من 1,133 (6.1%) | — |

وأيضًا: 222 علامة لعبة (`/catalog/games`)، 636 علامة بطاقة (`/catalog/card-brands`). أقصى `limit` يقبله الخادم 100 (`limit=200` ← 400).

**وضع التجربة والأداء:** المعلومة «نحو 22 ألف منتج» صارت **24,300** وقت الفحص. الأقسام الضخمة الثلاثة (23,167 منتجًا) تُتصفّح من الخادم بترقيم 30 عنصرًا، فهي خفيفة: صفحة `steam-wallet` في `/cards` احتاجت 4 طلبات API بنحو 6KB. لكن الكتالوج «العادي» الذي يحمّله المتجر كاملًا في المتصفح (`lib/brands.ts` → `loadPages()`) صار **1,133 منتجًا في 12 صفحة متوازية**، بينما التعليق في الكود يفترض «a hundred-odd rows in two pages». قياس الرئيسية في Playwright: **25 طلب API ونحو 1.3MB JSON بعد فك الضغط** (نحو 125KB مضغوطة لصفحات الكتالوج الـ12 بقياس `curl --compressed`)، و`networkidle` بعد 8.4–9.8 ثانية من بيئة الفحص. هذا ثقيل على هاتف بشبكة ضعيفة ويكبر مع كل منتج يُضاف.

**مشكلة تجربة في وضع التجربة:** نسبة كبيرة من المعروض «غير متوفر حاليًا» في بعض الأقسام (حتى نحو نصف عيّنة مفاتيح الألعاب ورصيد الهاتف)، ومفاتيح لألعاب قديمة جدًا (مثل FIFA 09) تظهر في البحث. الزبون يرى رفوفًا ممتلئة بما لا يُشترى.

### 3.3 البحث

- الرئيسية و`/products`: ترشيح محلي على العنوان والاسم العربي والإنجليزي والـ SKU (`filterBrands` في `components/BrandGrid.tsx`). جرّبت `pubg` و`ببجي`: كلاهما أعاد «ببجي موبايل» (نتيجة واحدة). لا بحث تقريبي، ولا تطبيع للهمزات موثّق في هذه الدالة (تعتمد على `norm` داخلي لم أفحصه بالتفصيل).
- الأقسام الضخمة: بحث على الخادم. `/keys?q=fifa` أعاد 18 لعبة.
- البحث بلا نتيجة يقترح البحث في الأقسام الضخمة ويسجَّل للمالك (`SuggestButton`، `/events`). نقطة قوة.

### 3.4 صفحات العلامة والمنتج

- `BrandView.tsx`: رأس العلامة، دليل «قبل الدفع»، شبكة الفئات بالسعر بالأوقية، الكمية (مقيّدة بـ `maxPerOrder`)، شريط سفلي لاصق بالسعر و«للسلّة» و«اشترِ الآن»، «أعلمني عند انخفاض السعر»، «من نفس القسم».
- العنوان في `<title>`: يعمل لعلامات الألعاب (`/brands/g-pubg-mobile` ← «ببجي موبايل · patron»)، ولا يعمل لعلامات غير الألعاب (`/brands/gc-apple-us` ← العنوان العام). `lib/meta.ts` → `brandMetadata()`.
- عبارة «يُسلَّم فور الدفع» في رأس صفحة آبل، بينما التسليم بالتحويل اليدوي يحدث بعد مراجعة المالك؛ قد تُفهم وعدًا غير دقيق.

### 3.5 السلّة و«اشترِ الآن» — عيب مؤكد

**الدليل من الكود:** `onBuyNow()` في `components/BrandView.tsx` تستدعي `addToCart()` ← `cart.add()`، و`cart.add()` في `lib/cart.ts` تجمع الكمية إن وُجد سطر بنفس المنتج والحقول: `quantity: Math.min(items[idx].quantity + item.quantity, cap)`. ثم `router.push('/checkout')`، وصفحة الدفع تبني العرض من **كل** السلّة.

**الدليل من الإنتاج (Playwright، زائر):** في `/brands/gc-apple-us` الضغط على «للسلّة» ← `[["GC-APPLE-US-25",1]]`، ثم «اشترِ الآن» ← `[["GC-APPLE-US-25",2]]`، وصفحة السلّة تعرض الكمية 2 والإجمالي 2,554 أوقية (لقطة `m-cart-after-buynow.png`).

**الأثر:** الزبون يُطلب منه ضعف ما أراد، ويدخل في الطلب كل ما كان في سلّته. صفحة المراجعة تعرض الكمية والإجمالي قبل التأكيد فيمكن ملاحظته، لكنه خطأ في مسار المال يولّد طلبات خاطئة واسترجاعات. نفس النمط في `AirtimeSection.tsx` (الشحن الدولي) لكن هناك الحقل يتضمن رقم الهاتف، فالتكرار يحدث للرقم نفسه فقط.

### 3.6 الدفع (واجهة الزبون فقط؛ التحقق الخادمي عند مدقّق الدفع)

- المسار: السلّة ← الدخول (إن لزم) ← توثيق الرقم (إن لزم) ← عرض سعر 15 دقيقة يُجدَّد بصمت ← قسيمة ← اختيار الوسيلة ← `createOrder` بمفتاح idempotency ← تحويل يدوي (صفحة الطلب) أو محفظة (دفع فوري) أو Stripe (تحويل لصفحة خارجية).
- الرسائل للزبون عربية دائمًا ولا تُعرض إنجليزية الخادم (`checkout/page.tsx` → `placeAndPay()`). نقطة قوة.
- التحويل اليدوي (`PayOrder.tsx`): 7 حسابات في الإنتاج (Bankily، Masrvi، Sedad، Click، BIM Bank، Nita، Orange Money). **كل الحسابات السبعة بلا اسم مستفيد** (`accountName` فارغ في `GET /payments/manual-accounts`)؛ الزبون يحوّل إلى رقم دون أن يرى اسمًا يطمئنه. حساب Bankily مربوط بالدول `["MR","XX"]`. (لم أنسخ الأرقام إلى التقرير.)
- رفع الإيصال يقبل `image/*` فقط.

### 3.7 ما بعد الشراء

- `orders/[id]`: الخط الزمني، كشف الكود (`/orders/items/:id/reveal`)، دليل «طريقة الاستخدام» بعد التسليم، التقييم، الإيصال.
- **الصفحة لا تتحدّث وحدها:** الخطّاف `useLive` (`lib/hooks.ts`، `LIVE_MS = 20_000`) معرَّف لـ«صفحات الزبون» لكنه مستعمل فقط في `notifications/page.tsx`. الزبون الذي ينتظر التسليم بعد التحويل يجب أن يحدّث الصفحة يدويًا (الجرس يستطلع كل 60 ثانية).

### 3.8 المحفظة والشحن الذاتي

من الكود: رصيد لكل عملة، سجل حركات مرقّم، نموذج شحن بحدود دنيا وقصوى لكل عملة ومبالغ جاهزة (`presets`)، منع تجاوز عدد الطلبات المفتوحة (`maxOpenPerUser`)، اختيار حساب التحويل، رفع الإيصال، الإلغاء، مفتاح idempotency (`postWithKey`). الشحن ينتظر مراجعة المالك (`/admin/wallet/topups`). لا سحب ولا تحويل بين الزبائن (مقصود على الأرجح). **لم يمكن التحقق من الواجهة الحية** (تحتاج دخولًا).

### 3.9 الإشعارات

داخل الموقع فقط فعليًا: جرس (60 ث) + صفحة (20 ث). البريد مشروط بمفتاح. Push معطّل بنيويًا (انظر 2.2 البند 31). لا إشعار واتساب آلي للزبون عند التسليم. للزبون الذي أغلق الموقع لا شيء ينبّهه بأن كوده وصل.

### 3.10 الدعم

تذاكر دعم (`/support/tickets`) + زر واتساب عائم في كل الصفحات + «اقترح منتجًا» + «طلب مساعدة لاستعادة حسابي». الرقم يأتي من `/shop/info`.

### 3.11 اللغة والعملات والمناطق

- **الترجمة:** 719 نصًا عربيًا مختلفًا داخل `t()`/`tNow()`، **كلها موجودة** في القاموسين الفرنسي والإنجليزي (951 مفتاحًا لكل لغة) حسب سكربت المقارنة؛ ولم أجد نصًا عربيًا ثابتًا في JSX خارج `t()`. التبديل يضبط `<html lang dir>` من الخادم: تحقّقت من `dir="ltr" lang="fr"` بالفرنسية و`dir="rtl" lang="ar"` بالعربية، بلا تمرير أفقي.
- **المحتوى:** أسماء المنتجات بالعربية والإنجليزية فقط؛ الفرنسي يرى الإنجليزية. الأدلة (`catalog-guides.ts`) ثلاثية اللغة.
- **الأرقام:** لاتينية في كل اللغات (`localeOf` → `ar-EG-u-nu-latn`).
- **العملات:** الخادم: USD (أساس)، EUR، MRU (تقريب 1)، XOF (5)، DZD (10). الأسعار المرجعية العامة `/catalog/rates`: MRU 46، XOF 604، DZD 133، EUR 0.92 للدولار. المتجر يعرض MRU وUSD وXOF وDZD ويضيّقها حسب الدولة (`currenciesFor(region)`). `GET /markets` يعيد دولة واحدة: موريتانيا (MRU، ar/fr)، والخادم يرفض في `quotes.service.ts` أي عملة خارج الأسواق المفعّلة.

### 3.12 حسابي والأمان

`account/page.tsx` (الملف الشخصي)، `account/security/page.tsx` (382 سطرًا: كلمة المرور، البصمات، الجلسات). لا حذف حساب ذاتي. لا تصدير بيانات.

### 3.13 USDT والمندوب

USDT: صفحات كاملة (عرض سعر، طلب، إثبات دفع، خط زمني) لكن الخدمة متوقفة (`enabled:false`) — مدخلها محجوب خلف الدخول. المندوب: `/agent` (312 سطرًا) لإحصاءات الإحالة؛ `RefCapture` يلتقط `?ref=` في كل الصفحات.

### 3.14 تحميل صفحات العلامة والمنتج والطلب في متصفح الفحص — لم يمكن التحقق النهائي

**ما رأيته فعلًا:** في Chromium داخل بيئة الفحص، كل الصفحات ذات المسار الديناميكي (`/brands/[key]`، `/products/[id]`، والملف الخاص بـ `/orders/[id]`) عرضت «حدث خطأ غير متوقّع» بسبب `ChunkLoadError`: ملف JavaScript المسار `/_next/static/chunks/app/(shop)/brands/%5Bkey%5D/page-b13bcd1aebafab31.js` عاد بـ 404 (صفحة خطأ Next.js، الخادم `istio-envoy`). نفس الرابط عبر `curl` (HTTP/1.1 وHTTP/2، مع ترويسات Chrome) وعبر طلب Playwright من جهة Node عاد **200**؛ ونسخة مُرمَّزة مرتين (`%255Bkey%255D`) نجحت داخل Chromium. الملفات بلا أقواس مربعة (مثل `help/page-*.js`) نجحت.
**الاستنتاج المرجَّح:** أثر من وسيط الشبكة في بيئة الفحص يغيّر ترميز `%5B` لطلبات Chromium وحده، وليس عطلًا عند الزبائن. لكنه **غير مؤكد**، وأثره إن تكرر عند الزبائن حرج (لا يمكن شراء أي شيء). لتصفح هذه الصفحات استعملت اعتراض الطلبات (`ctx.route`) لجلبها من جهة Node، فظهرت سليمة.
**المطلوب:** فتح `/brands/gc-apple-us` و`/brands/g-pubg-mobile` الآن من هاتف حقيقي (Chrome أندرويد وSafari iOS)، وتشغيل `tests/live/check.mjs` (يفحص `/brands/g-pubg-mobile`) ضد الإنتاج من شبكة عادية.

---

## 4. لوحة الإدارة

> نطاق هذا القسم: لوحة التحكم على الويب `apps/admin` (Next.js)، وتطبيق المالك على أندرويد `apps/admin_app` (Flutter)، ومسارات الإدارة في الخادم `apps/api`.
> طريقة العمل: قراءة الكود المصدري فقط في الإيداع `a8565a1` (آخر إيداع إنتاجي). لم أسجّل الدخول إلى لوحة الإنتاج، ولم أشغّل التطبيق، ولم أعدّل أي كود أو بيانات.
> الأرقام الواردة هنا مأخوذة بأوامر `find` و`grep` وبسكربت قرأ ملفات `*.controller.ts` واستخرج منها المسارات والـ decorators. كل ما لم أتحقق منه مكتوب عنده «لم يمكن التحقق».

---

### 4.0 أرقام موثّقة (تحقّقت منها في الكود)

| المؤشّر | القيمة | طريقة التحقق |
|---|---|---|
| صفحات لوحة الويب (`page.tsx`) | **38** (37 داخل `(app)` + صفحة `login`) | `find apps/admin/app -name page.tsx` |
| عناصر القائمة الجانبية | **28** عنصرًا في 7 مجموعات | مصفوفة `NAV` في `apps/admin/app/(app)/layout.tsx` |
| صفحات تفاصيل لا تظهر في القائمة | 9 (`agents/[id]`، `customers/[id]`، `markets/[code]`، `orders/[id]`، `products/[id]`، `products/new`، `suppliers/[id]`، `usdt/[id]`، `wallet-topups/[id]`) | مطابقة يدوية |
| مكوّنات لوحة الويب (`components/`) | 27 ملفًا، 6085 سطرًا | `wc -l` |
| أصناف `@Controller` في الخادم | **66** صنفًا في **39** ملف controller | `grep "@Controller("` |
| معالجات HTTP في الخادم كله | **306** | `grep -E "@(Get|Post|Put|Patch|Delete)\("` على `*.controller.ts` |
| معالجات تبدأ بـ `/admin` | **191** (94 GET، 66 POST، 13 PUT، 12 PATCH، 6 DELETE) | السكربت |
| مسارات إدارية خارج البادئة `/admin` | 13 (`/users` ×6، `/roles` ×5، `/permissions` ×1، `/wallet/adjust` ×1) | السكربت |
| مفاتيح الصلاحيات المعرّفة | **37** مفتاحًا، وكلها مستعملة في مسار واحد على الأقل | `PERMISSIONS` في `apps/api/src/bootstrap/db-seed.ts` |
| الأدوار المزروعة | **6**: `super_admin`، `admin`، `support`، `finance`، `agent`، `customer` | `ROLE_PERMISSIONS` في الملف نفسه |
| نماذج Prisma | 66 نموذجًا | `grep "^model " schema.prisma` |
| اختبارات لوحة الويب | **0** ملف اختبار | `find apps/admin -name "*.test.*" -o -name "*.spec.*"` |
| ملفات Dart في `admin_app/lib` | 25 ملفًا، 4396 سطرًا | `wc -l` |
| اختبارات `admin_app/test` | 7 ملفات | `ls` |
| ملفات اختبار API (`apps/api/test`) | 232 ملف `.ts` (كل الوحدات، لا لوحة الإدارة وحدها) | `find` |

---

### 4.1 البنية التقنية للوحة الإدارة

**الحقائق:**
- `apps/admin`: إصدارات Next.js ‏`^15.5.31` وReact ‏`^19` وTailwind ‏3.4، بنمط App Router. كل الصفحات `'use client'` وتجلب بياناتها من الـ API في المتصفح. لا يوجد `middleware.ts`، فالتحقق من الدخول يجري في المتصفح فقط عبر الدالة `isAuthed()` في `lib/api.ts`، وهي تكتفي بفحص وجود رمز في `localStorage`. الحماية الفعلية تقع على الخادم، وهذا مقبول ما دام كل مسار محميًّا هناك.
- البناء `output: 'standalone'` داخل Docker. ترويسات أمان مضبوطة في `next.config.mjs` (`X-Frame-Options: DENY`، `frame-ancestors 'none'`، HSTS، `nosniff`). لا توجد سياسة CSP تقيّد السكربتات، والملف نفسه يقرّ بذلك.
- عميل الـ API في `apps/admin/lib/api.ts`. رمز الوصول ورمز التجديد يُحفظان في `localStorage` (المفتاحان `patron.access` و`patron.refresh`). عند ردّ 401 تُجدَّد الجلسة مرة واحدة بقفل `navigator.locks` بين التبويبات، وتُعاد طلبات GET عند «إيقاظ» الخادم المجاني حتى نحو 75 ثانية (`WAKE_DELAYS_MS`).
- الإشعارات الحية بالاستطلاع الدوري (polling): `Pulse.tsx` كل 20 ثانية، و`useFetch` الحي كل 15 ثانية (`LIVE_MS`)، و`StaffBell.tsx` بمؤقّت خاص. لا يوجد WebSocket ولا SSE.
- `apps/admin_app`: تطبيق Flutter لأندرويد. الرموز في `flutter_secure_storage` (Keystore)، وقفل بالبصمة عبر `local_auth`، وقراءة إشعارات البنك عبر `NotificationListenerService` (الملفات `lib/bank/*` و`android/.../AndroidManifest.xml`).
- الخادم: ثلاثة حرّاس عامّون (`APP_GUARD`) بهذا الترتيب: `ThrottlerGuard` ثم `JwtAuthGuard` ثم `PermissionsGuard` (`apps/api/src/app.module.ts:123-125`). كل مسار محمي افتراضيًا إلا ما عليه `@Public()`.

---

### 4.2 جرد أقسام لوحة الويب وصفحاتها

القائمة الجانبية (`NAV` في `layout.tsx`) مقسّمة إلى مجموعات تُطوى، وكل عنصر يحمل شارة بعدد المعلّقات (الطلبات، رموز التحقق، الدعم، شحن المحافظ).

| المجموعة | الصفحة (المسار) | ماذا تفعل (من الكود) | أهم نقاط الـ API | الحالة |
|---|---|---|---|---|
| الرئيسية | `/` `app/(app)/page.tsx` (555 سطرًا) | لوحة القيادة: «مطلوب منك الآن»، اليوم مقابل أمس، أحدث الطلبات، رسم آخر 14 يومًا، مخزون الأكواد المنخفض، تنبيهات الهامش | `/admin/insights/overview`، `/admin/orders?limit=6`، `/admin/reports/summary`، `AttentionPanel` ← `/admin/orders/attention` | مكتملة |
| الرئيسية | `/intelligence` | مركز الذكاء والتطوير: الاكتشافات، قرارات المالك (موافقة/رفض/تأجيل)، تشغيل فحص، آخر تشغيلات الوكلاء | `/admin/intelligence/*` | مكتملة، والأزرار مقيّدة بالدالة `can('intelligence.decide')` |
| التشغيل | `/orders` (545) | قائمة الطلبات بفلاتر (الحالة، البحث، البوابة، الدولة، التاريخ)، ترقيم بمؤشّر (cursor)، تصدير CSV، وبطاقات على الهاتف | `GET /admin/orders`، `/admin/export/orders.csv` | مكتملة |
| التشغيل | `/orders/[id]` (1126 سطرًا، أكبر صفحة) | تفاصيل الطلب: مراجعة إيصالات التحويل وقبولها أو رفضها، تسليم يدوي لبند، تسليم من المخزون، إعادة الشراء من المورّد، إغلاق شراء معلّق، استرجاع (إنشاء ثم معالجة أو رفض)، ملاحظة داخلية، ردود واتساب جاهزة | `/admin/payments/:id/approve|reject`، `/admin/orders/:id/items/:itemId/deliver`، `/deliver-from-stock`، `/admin/providers/fulfil/:id`، `/admin/refunds…` | مكتملة، لكن الصفحة كبيرة ويصعب صيانتها |
| التشغيل | `/notifications` | مركز إشعارات الفريق: أولويات، قراءة، «تمّت المعالجة»، كتم أنواع | `/admin/staff-notifications*` | مكتملة |
| التشغيل | `/verifications` | رموز OTP التي تنتظر أن يرسلها المالك يدويًا عبر واتساب، وتعليمها كمُرسلة | `/admin/verifications/pending`، `/:id/sent` | مكتملة (يدوية بطبيعتها) |
| التشغيل | `/support` | تذاكر الدعم: تصفية بالحالة وردّ واحد وتغيير الحالة | `/admin/support/tickets` | جزئية: حقل `reply` واحد فقط، بلا محادثة متسلسلة (`UpdateTicketDto`) |
| التشغيل | `/recovery` | طلبات استعادة الحسابات: تحقّق أو رفض | `/admin/recovery*` | مكتملة، وحسابات الموظفين للمالك فقط (`recovery.service.ts:207`) |
| المالية | `/wallet-topups` و`/[id]` | طلبات شحن المحفظة بالتحويل: الإيصالات ثم القبول أو الرفض | `/admin/wallet/topups*` | مكتملة |
| المالية | `/bank-notices` (453) | إشعارات البنك الآتية من هاتف المالك: مطابقة مقترحة، تأكيد ربط، تجاهل، والتطبيقات المسموح بها | `/admin/bank-notices*` | مكتملة. الإشعار دليل فقط ولا يقبل الدفع آليًا |
| المالية | `/usdt` و`/[id]` | طلبات بيع USDT: المراجعة والقبول والإكمال بـ TXID والرفض، والإعدادات (`UsdtSettings.tsx`) | `/admin/usdt/*` | مكتملة، والخدمة معطّلة حتى يوافق المالك |
| المالية | `/payment-methods` | حسابات الاستلام اليدوية (Bankily وMasrvi وغيرهما) وشعاراتها | `/admin/payments/manual-accounts`، `/admin/uploads/logo` | مكتملة (للمالك فقط عبر `settings.manage`) |
| المالية | `/currencies` | أسعار الصرف: تسجيل سعر يدوي | `POST /admin/fx/:currency` | مكتملة، أما `GET /admin/fx/status/stale` فلا تستعمله الواجهة |
| المالية | `/markets` و`/[code]` | الدول والأسواق ووسائل الدفع المقترحة وتوفّر المنتجات، بقرار المالك | `/admin/markets*` | مكتملة |
| المالية | `/suppliers` و`/[id]` و`/compare` | المورّدون: ربط مورّد، كتالوج GamesDrop وReloadly، استيراد مسودات، الشراء التلقائي، فحص الأسعار اليومي، مقارنة الأسعار، تصدير أسعار الشراء CSV | `/admin/providers/*` (37 مسارًا) | مكتملة، والتفاصيل في قسم الموردين |
| المبيعات | `/reports` (285) | الربح والخسارة لفترة (حدّ أقصى للأيام)، النقد بحسب وسيلة الدفع، الخسارة تحت التكلفة، أفضل الزبائن والمنتجات، التوزيع بحسب الدولة، تصدير الطلبات CSV | `GET /admin/reports/summary` فقط، و`/admin/export/orders.csv` | جزئية (انظر 4.11) |
| المبيعات | `/opportunities` | ما بحث عنه الزوار ولم يجدوه، واقتراحات الزبائن، والسلال المتروكة، والأكثر مشاهدة | `/admin/opportunities` | مكتملة |
| المبيعات | `/coupons` | القسائم: إنشاء وتعديل وتفعيل | `/admin/coupons*` | مكتملة، بلا حذف (تعطيل فقط) |
| الزبائن | `/customers` و`/[id]` | قائمة الزبائن بشرائح (VIP…) وترقيم وحظر وتصدير CSV. التفاصيل: الطلبات، المحفظة، سجل الحركات، تعديل الرصيد يدويًا، ملاحظات ووسوم | `/users?role=customer`، `/users/:id/block`، `/admin/customers/:id`، `/wallet/adjust` | مكتملة |
| الزبائن | `/agents` و`/[id]` | المندوبون: إنشاء، قاعدة العمولة (نسبة أو مبلغ ثابت)، تفعيل وإيقاف، كشف الحساب، تسجيل دفعة، إعادة الحساب | `/admin/agents*` | مكتملة |
| الزبائن | `/reviews` | مراجعة التقييمات ونشرها أو إخفاؤها | `/admin/reviews*` | مكتملة |
| الزبائن | `/broadcast` | رسالة داخل التطبيق لكل الزبائن أو لدولة واحدة، مع معاينة | `/admin/notifications/broadcast` | مكتملة |
| الزبائن | `/locations` | مواقع الزبائن (الدولة والمدينة) | `/admin/insights/locations` | مكتملة |
| المتجر | `/products` و`/[id]` و`/new` | المنتجات: بحث، تعديل سريع (`QuickEdit`)، تسعير جماعي (`BulkPrice`)، قفل السعر (`PriceLock`)، نسخ، حذف ناعم، مخزون الأكواد (`CodeStock`) | `/admin/catalog/products*` | مكتملة في معظمها (انظر 4.8) |
| المتجر | `/banners` | العروض والبانرات مع رفع الصور | `/admin/banners*`، `/admin/uploads/banner` | مكتملة |
| النظام | `/settings` (313) | الحساب (عرض فقط)، واتساب المتجر، قوالب الردود، إعدادات شحن المحفظة، وضع التجربة، حجم قاعدة البيانات، مركز النسخ الاحتياطي | `/admin/shop/*`، `/admin/wallet/topup-settings`، `/admin/store/trial-mode`، `/admin/ops/db-size`، `/admin/backup/*` | جزئية: لا تغيير لكلمة المرور، ولا إدارة الجلسات أو مفاتيح المرور، ولا إدارة الموظفين |
| النظام | `/activity` | سجل التدقيق (audit log) بفلاتر | `/admin/audit` | مكتملة |
| النظام | `/errors` | أخطاء المتجر واللوحة والخادم | `/admin/errors` | مكتملة |

**مسارات موجودة في الخادم ولا تستعملها أي واجهة** (بمطابقة كل سلاسل المسارات في `apps/admin/app|components|lib`):
- كل مسارات إدارة الموظفين والأدوار: `POST /users` و`PATCH /users/:id` (تغيير الأدوار) و`DELETE /users/:id` و`/roles` (خمسة مسارات) و`GET /permissions`.
- 17 مسارًا تقريريًا في `ReportsController` (`/admin/reports/dashboard` و`revenue` و`profit` و`profitability` و`customers/ltv` و`providers/comparison` و`export/:report`…). الواجهة تستعمل `summary` وحده.
- إنشاء الفئات والألعاب وتعديلها وحذفها (`POST|PATCH|DELETE /admin/catalog/categories|games`). الواجهة تقرؤها فقط لتملأ القوائم المنسدلة.
- `GET /admin/refunds` (قائمة كل الاستردادات)، و`POST /admin/providers/health-check` و`rotate-key` و`reloadly/census` و`reloadly/link-giftcards`، و`GET /admin/fx/:currency` و`/status/stale`.

---

### 4.3 نموذج الصلاحيات

**الحقائق:**
1. **الآلية:** `@RequirePermissions(...keys)` يكتب metadata، ثم يقرؤها `PermissionsGuard` (`apps/api/src/common/guards/permissions.guard.ts`) بالدالة `getAllAndOverride`. معنى ذلك أن الصلاحية المكتوبة على الدالة **تستبدل** صلاحية الصنف ولا تُضاف إليها، وأن المفاتيح المتعددة تُطلب **كلها** (AND). المسار بلا decorator يكفيه أن يكون المستخدم مسجّلًا، أيًّا كان دوره.
2. **`super_admin` يتجاوز كل فحص** (`permissions.guard.ts`: `if (user.roles.includes('super_admin')) return true`).
3. **الأدوار والصلاحيات تُقرأ من قاعدة البيانات في كل طلب** (`jwt.strategy.ts`، الدالة `validate`)، فإلغاء صلاحية أو حظر حساب أو إنهاء جلسة يسري فورًا. رمز الوصول 15 دقيقة ورمز التجديد 30 يومًا افتراضيًا (`config/configuration.ts`).
4. **مصفوفة الأدوار المزروعة** (`db-seed.ts`، الثابت `ROLE_PERMISSIONS`، وتطابقها الهجرة `20261021000000_platform_v2`):

| الدور | الصلاحيات |
|---|---|
| `super_admin` | كل الصلاحيات، مع تجاوز الحارس |
| `admin` | users.read/write/block، وcatalog.* وcodes.manage، وorders.*، وpayments.read/refund، وproviders.read/write، وcoupons/banners/notifications.send، وreports.read/export، وaudit.read، وusdt.read/manage، وagents.manage، وstaff.notifications، وbank.review، وrecovery.review، وmarkets.manage، وintelligence.read/decide. **ليس له**: `settings.manage` و`roles.manage` و`wallet.adjust` و`providers.rotate_key` و`backup.manage` |
| `support` | users.read، catalog.read، orders.read/retry، payments.read، notifications.send، staff.notifications، recovery.review، intelligence.read |
| `finance` | orders.read، payments.read/refund، wallet.adjust، providers.read، reports.read/export، usdt.read، staff.notifications، bank.review، intelligence.read |
| `agent` | agents.self |
| `customer` | لا شيء |

5. **حماية تغيير الأدوار** (`users.service.ts`، الدالة `assertMayAssignRoles`، الأسطر 109-125): لا يغيّر الأدوار إلا المالك أو من يملك `roles.manage`، ولا يمنح أحد دور `super_admin` إلا `super_admin`، ولا يغيّر أحد أدواره هو. حساب المالك لا يعدّله إلا المالك (`adminUpdate`: `OWNER_ACCOUNT`)، ولا يُحظر (`setBlocked`: `Super admins cannot be blocked`).

**العيوب المكتشفة في الصلاحيات:**

| # | العيب | الدليل | الأثر | الخطورة |
|---|---|---|---|---|
| S1 | **`DELETE /users/:id` لا يحمي حساب المالك ولا حسابات الموظفين.** يكفيه `users.write`، ودور `admin` يملكها | `users.service.ts`: الدالة `remove(id, actorId)` لا تستقبل `actor`، ولا تفحص `super_admin` ولا `isStaffAccount`، وكل ما تفحصه أن الحساب ليس حساب المنفّذ وأنه بلا طلبات مفتوحة. في المقابل تحمي `setBlocked` و`adminUpdate` المالك | مدير (admin) يستطيع حذف حساب المالك حذفًا ناعمًا (`deletedAt`) وإلغاء كل جلساته. بعدها يرفض `JwtStrategy.validate` كل طلبات المالك («Account unavailable»)، ولا يعود الحساب إلا بتعديل قاعدة البيانات يدويًا. الخطر كامن اليوم ويصبح حقيقيًا بمجرد إضافة أول موظف بدور admin. الحذف لا يفحص رصيد المحفظة أيضًا | **عالية** |
| S2 | **قبول الدفعات وشحن المحافظ مربوط بصلاحية تسليم الطلبات** `orders.fulfil_manual` بدل صلاحية مالية | `PaymentsAdminController.approve/reject` و`WalletTopupAdminController.approve/reject` | دور `finance` يملك `payments.*` ولا يستطيع قبول دفعة، ودور `admin` يستطيع إضافة رصيد لمحفظة زبون عبر قبول شحن. الفصل بين المهام مختلط | متوسطة |
| S3 | **صفحتا الدعم ورموز التحقق تتطلبان `users.write`**، ودور `support` لا يملكها | `SupportAdminController.list/update` و`VerificationsAdminController.pending/sent` | موظف الدعم لا يفتح صفحة «طلبات الدعم». وفي الاتجاه الآخر، كل من يملك `users.write` يرى رموز OTP للزبائن بنصّها الصريح، فيستطيع الدخول إلى حساب أي زبون (السبب أن الإرسال يدوي بقرار تصميمي) | متوسطة |
| S4 | **`wallet.adjust` بلا سقف ولا مفتاح تكرار (idempotency) ولا منع للتعديل الذاتي** | `WalletController.adjust` ← `WalletService.adjust`: لا يوجد `@Idempotent` ولا حد أقصى للمبلغ ولا فحص `userId !== actorId`. المبلغ `number` بأربع منازل عشرية (`AdjustWalletDto` في `payments/dto/payment.dto.ts`) | موظف المالية يستطيع أن يشحن محفظته هو، والضغط المزدوج قد يكرّر القيد (الواجهة فيها خطوة تأكيد). كل تعديل يُسجَّل في سجل التدقيق | متوسطة |
| S5 | **`usdt.manage` يغيّر إعدادات USDT المالية** (الأسعار والرسوم والحدود والشبكات وتشغيل الخدمة)، ودور `admin` يملكها | `UsdtAdminController.setConfig` ← `PUT /admin/usdt/config`، و`UsdtConfigDto` | مدير غير المالك يغيّر سعر بيع USDT أو يشغّل الخدمة. الأنسب أن يكون ذلك بـ `settings.manage` أو للمالك وحده | متوسطة |
| S6 | `orders.retry` تكفي لشراء حقيقي من المورّد، ويمكن تحديد المورّد بحقل غير مُتحقَّق منه | `ProvidersController.retry` (`@Body('providerId')` خام بلا DTO)، ودور `support` يملك `orders.retry` | موظف الدعم يصرف من رصيد المورّد | منخفضة إلى متوسطة |
| S7 | مسارات POST تبدأ عملًا خارجيًا بصلاحية قراءة فقط | `POST /admin/providers/price-export` و`/health-check` و`/reloadly/census` كلها بـ `providers.read` | استدعاءات API للمورّد بصلاحية قراءة، وهو أثر جانبي محدود | منخفضة |
| S8 | `notifications.send` ممنوحة لدور `support` | `BroadcastController.send` (`/admin/notifications/broadcast`) يرسل إلى كل الزبائن مع رابط `https` حر | موظف دعم يستطيع إرسال رابط تصيّد لكل الزبائن (خطر من الداخل). المسار مقيّد بـ 5 طلبات في الدقيقة | منخفضة إلى متوسطة |
| S9 | لا يوجد اختبار شامل يضمن أن كل مسار `/admin/*` عليه `@RequirePermissions` | لا اختبار مصفوفة في `apps/api/test` (يوجد اختبار لكل controller على حدة) | أي مسار جديد بلا decorator يصبح متاحًا لكل مسجّل، حتى الزبون | متوسطة (وقائية) |
| S10 | لوحة الويب لا تعرف صلاحيات المستخدم | لا تصفية لعناصر `NAV`. الدالة `can()` مستعملة في ثلاث صفحات فقط (`markets`، `markets/[code]`، `intelligence`) | الموظف المحدود يرى كل الأقسام ويحصل على 403 برسالة إنجليزية (`Missing permission(s): …`) | منخفضة (تجربة استخدام) |

**مسارات إدارية بلا `@RequirePermissions` (تحققت من الأربعة كلها):**
- `GET /admin/markets` و`GET /admin/markets/:code`: يفحصان الصلاحية داخل الدالة بـ `assertCanReadMarkets(user)` (إما `markets.manage` أو `intelligence.read`). **سليمان**، لكن النمط مختلف عن الباقي.
- `POST /admin/intelligence/ingest`: عليه `@Public()` ويحميه `IntelIngestGuard`، وهو يقبل رمزًا ثابتًا (`x-intel-token`، مقارنة بزمن ثابت، وطول أدنى 16 حرفًا) أو جلسة موظف تملك `intelligence.decide`. **سليم.**
- `GET /admin/backup/gdrive/callback`: عليه `@Public()` ويتحقق من `state` موقّع لا يُستعمل إلا مرة واحدة (`drive.verifyState`). **سليم.**

> الجدول الكامل للمسارات الإدارية (204 مسارات) وصلاحية كل منها في **الملحق 4-أ** آخر هذا القسم.

---

### 4.4 إدارة الزبائن

**الحقائق:**
- القائمة `/customers`: تقرأ `GET /users?role=customer` بالترقيم (20 في الصفحة)، وتبحث بالاسم أو الرقم، وتصفّي بالشرائح (`CustomerSegments.tsx` ← `/admin/customers/segments/settings`)، وفيها حظر ورفع حظر (`PATCH /users/:id/block`) وتصدير CSV (`DataExportController.customers`، وهو يتطلب `users.read` و`reports.export` معًا).
- التفاصيل `/customers/[id]` (626 سطرًا): الطلبات، الأرصدة بحسب العملة، سجل حركات المحفظة، تعديل يدوي للرصيد (يتطلب سببًا من 3 أحرف على الأقل وخطوة تأكيد)، وملاحظة إدارية ووسوم (`CustomersAdminService.update`، والتعديل يُسجَّل في سجل التدقيق).
- ملفات CSV محمية من حقن الصيغ (`admin-tools/csv.ts` يضيف tab قبل `= + - @`)، وفيها BOM لتظهر العربية سليمة في Excel، وعليها `cache-control: no-store`.

**النواقص:** لا دمج للحسابات المكررة. لا تعديل من اللوحة لرقم الزبون أو بريده (الـ API يسمح بالرقم عبر `PATCH /users/:id` وتحت قيود، والواجهة لا تستعمله). لا سجل تواصل مع الزبون. لا حدود ائتمان.

---

### 4.5 المندوبون والعمولات

**الحقائق** (`apps/api/src/modules/agents/*`، والواجهة `agents/page.tsx` و`agents/[id]/page.tsx`):
- إنشاء مندوب من حساب قائم (`userId`) أو برقم هاتف، مع رمز إحالة (4-12 حرفًا أو رقمًا) يُولَّد تلقائيًا عند الحاجة (`freeCode`).
- القاعدة نسبة (`PERCENT`) لا تتجاوز 100، أو مبلغ ثابت (`FIXED`) لا يتجاوز 100000 (`agents.service.ts:37,118`). الحساب في `commission-rules.ts` على القيمة الصافية بعد الاسترداد وبتقريب `ROUND_HALF_UP`.
- دورة حياة العمولة: pending ثم earned ثم paid، أو void أو clawback. المزامنة بعد كل حدث على الطلب (`CommissionsService.syncOrder`)، وزر «إعادة حساب» (`syncAgent`).
- **تسجيل الدفعة** (`recordPayout`) محكم: قفل `FOR UPDATE` على صف المندوب ثم على العمولات، ورفض إن تغيّرت أي عمولة، وخصم الاستردادات المفتوحة (clawbacks)، وتسجيل في سجل التدقيق، وإغلاق إشعارات الاسترداد. **لا يمكن دفع عمولة مرتين.**
- بوابة المندوب نفسه موجودة في المتجر (`storefront/lib/agent.ts` ← `/agent/me`، `/referrals`، `/commissions`)، وتلتقط رمز `?ref` عند التسجيل.

**الملاحظات:**
- الدفعة **سجلّ فقط**: لا تُحوَّل إلى المحفظة ولا تُرسل، فالمالك يدفع نقدًا خارج النظام ثم يسجّل. هذا مقصود ويحتاج توثيقًا للمالك.
- عملة الدفعة تُؤخذ من أول عمولة (`rows[0].currency`). إن اختلطت العملات صار المجموع خاطئًا. لم يمكن التحقق هل يمكن عمليًا أن تختلف العملات.
- **العمولات لا تُطرح من الربح في التقارير.** لا ذكر لـ `commission` في `reports/` ولا في `insights/` (`grep` فارغ)، فالربح المعروض أعلى من الحقيقي حين يوجد مندوبون.
- لا أسعار خاصة بالمندوبين أو بالجملة: لا حقول `wholesale` أو `tier` أو `reseller` في `schema.prisma`، ونموذج المنتج يحمل سعر بيع واحدًا وتكلفة وخصمًا.

---

### 4.6 الموظفون والعمال

**الحقائق:**
- **لا توجد في لوحة الويب أي واجهة لإدارة الموظفين أو الأدوار.** المسارات موجودة في الخادم (`POST /users` مع `roleIds`، و`PATCH /users/:id`، و`/roles` لإنشاء الأدوار وتعديل صلاحياتها، و`GET /permissions`)، ولا يستدعيها أي ملف في `apps/admin`. صفحة الإعدادات تعرض أدوار المستخدم الحالي فقط (`settings/page.tsx:64`).
- لا يوجد نموذج «موظف» مستقل: الموظف هو `User` يحمل دورًا غير `customer` و`agent` (`account-roles.ts`، الدالة `isStaffAccount`). لا ورديات، ولا إسناد مهام أو طلبات لموظف بعينه، ولا تقارير أداء لكل موظف. سجل النشاط (`/activity`) وحده يبيّن من فعل ماذا.
- إشعارات الفريق مشتركة بين الجميع: حقلا `readAt` و`resolvedAt` واحدان للإشعار كله (`model StaffNotification`)، فإذا قرأه موظف ظهر مقروءًا للجميع. الكتم وحده خاص بكل موظف (`StaffNotificationPref`).
- **لا تحقق بخطوتين (2FA)** لأي حساب، ومنها حساب المالك: لا يوجد `totp` ولا `twoFactor` في `schema.prisma` ولا في `src/`. دخول لوحة الويب بالبريد وكلمة المرور فقط، ولا دعم لمفاتيح المرور (passkeys) في اللوحة مع أن الـ API يدعمها (`/auth/passkeys`). يوجد حماية من التخمين في `login-guard.service.ts`.
- **المالك لا يستطيع من اللوحة** تغيير كلمة مروره، ولا رؤية جلساته وإنهاؤها، ولا تسجيل مفتاح مرور. المسارات `/auth/change-password` و`/auth/sessions` و`/auth/passkeys` موجودة في الخادم وغير مستعملة في `apps/admin`.
- **زر «تسجيل الخروج» في اللوحة يمسح الرموز محليًا فقط** (`logout()` في `lib/api.ts` تستدعي `clearTokens()`) ولا يطلب `POST /auth/logout`، فيبقى رمز التجديد صالحًا في الخادم 30 يومًا. إن سُرق قبل الخروج بقي قابلًا للاستعمال.
- صفحة الدخول تقبل أي حساب، ومنها حساب زبون: تُفتح الواجهة وتفشل الطلبات بـ 403. كما يظهر في حقل البريد العنوان الافتراضي الذي تزرعه بيانات البذرة (placeholder)، وهو تسريب معلومات بسيط.

**التقييم:** إدارة الموظفين **مفقودة في الواجهة** و**جزئية في الخادم**. اليوم تُضاف الأدوار عبر الـ API مباشرة أو عبر قاعدة البيانات، ولم يمكن التحقق هل يوجد موظفون غير المالك في الإنتاج.

---

### 4.7 المنتجات وأدوات الكتالوج

**الحقائق:**
- نموذج المنتج (`components/ProductForm.tsx`): الاسم بالعربية والإنجليزية، النوع، الفئة، اللعبة، الوصف، سعر البيع ($)، التكلفة ($)، الخصم %، طريقة التسليم، الكمية المتاحة، أقصى كمية للطلب، رابط الصورة، التفعيل والظهور، SKU يُولَّد تلقائيًا.
- `QuickEdit.tsx` للتعديل السريع من القائمة. `BulkPrice.tsx` ← `POST /admin/catalog/products/bulk-price` (`catalog.pricing`) للتسعير الجماعي بحسب الفئة أو اللعبة. `PriceLock.tsx` يثبّت السعر بالعملة المحلية فلا يتغير مع الدولار (`/price-lock`). النسخ: `POST /:id/clone`.
- شارات في قائمة المنتجات توضّح لماذا لا يُباع منتج: لا مورّد ولا مخزون، أو أوقفه الفحص اليومي لأن سعر الشراء بلغ سعر البيع، أو قفز سعر المورّد أكثر من 3 أضعاف فلم يُرفع آليًا.
- `PATCH /admin/catalog/products/:id` يتطلب `catalog.write` **و**`catalog.pricing` معًا، أي أن من لا يملك صلاحية التسعير لا يعدّل حتى الوصف. هذا تقييد زائد يستحق المراجعة.

**النواقص:**
- **لا واجهة لإدارة الفئات والألعاب** (الإنشاء والتعديل والحذف موجود في الـ API فقط: `CatalogAdminController.createCategory/createGame…`).
- **لا رفع لصور المنتجات**، والصورة رابط خارجي يُلصق (`imageUrl`). الرفع موجود للشعارات والبانرات فقط.
- لا استيراد ولا تصدير CSV للمنتجات. التصدير المتاح هو أسعار الشراء من الموردين (#79).
- لا أسعار بحسب فئة العميل (مندوب أو جملة).

---

### 4.8 الطلبات والتسليم اليدوي

**الحقائق** (`orders/[id]/page.tsx`، `OrdersAdminController` في `orders/orders.controller.ts`):
- مراجعة التحويل اليدوي: الإيصالات (`Receipts`، `GET /admin/payments/:id/proof`) ثم قبول أو رفض. يظهر تحذير خاص عند وجود إيصال بلا رقم مرجعي.
- التسليم اليدوي لبند (`/items/:itemId/deliver`)، والتسليم من مخزون الأكواد (`/deliver-from-stock`)، وإعادة الشراء من المورّد (`/admin/providers/fulfil/:id`)، وإغلاق شراء معلّق عند المورّد (`close-supplier-order`)، والإلغاء (`orders.cancel`).
- الاسترجاع: `POST /admin/refunds` ثم `/:id/process`، مع مرجع حين يُدفع باليد، أو `/:id/reject`.
- قائمة الانتباه `GET /admin/orders/attention` (`OrdersService.attention`، حدّ التأخر 15 دقيقة): طلبات فاشلة، وبنود عالقة في المعالجة، ودفعات مكررة. تستعملها لوحة القيادة وتطبيق الهاتف معًا.

**الملاحظات:** صفحة التفاصيل 1126 سطرًا في ملف واحد، فصيانتها صعبة وخطر الانكسار فيها مرتفع. لا قائمة عامة للاستردادات، والاسترداد يُرى من الطلب نفسه أو من مجاميع التقارير. لا إسناد للطلب إلى موظف.

---

### 4.9 مخزون الأكواد والمخزون

**الحقائق:**
- `components/CodeStock.tsx` ← `GET|POST|DELETE /admin/catalog/products/:id/codes` (`codes.manage`). تُلصق الأكواد سطرًا سطرًا، ويعود ملخص بعدد المضاف والمكرر. الأكواد تُعرض **مقنّعة** (`masked`).
- التخزين (`model ProductCode`): `codeEnc` مشفّر بـ AES-256-GCM، و`codeHash` فريد يمنع تخزين الكود نفسه مرتين، وحقول `batchRef` و`expiresAt` و`isUsed` و`orderItemId`.
- لوحة القيادة تنبّه حين ينخفض مخزون الأكواد (`/admin/insights/overview?lowStock=…`).

**النواقص:** **لا تكلفة لكل كود أو دفعة** (لا حقل `cost` في `ProductCode`)، فتكلفة الكود المسلَّم من المخزون هي تكلفة المنتج العامة لا ما دُفع فعلًا للدفعة. لا يمكن حساب قيمة المخزون، ولا تقرير للأكواد المنتهية أو الراكدة، ولا تنبيه قبل انتهاء الصلاحية. لم يمكن التحقق هل توجد مهمة مجدولة لانتهاء الأكواد. حقل `batchRef` لا تملؤه الواجهة (`CodeStock` يرسل `codes` فقط).

---

### 4.10 التقارير والمحاسبة

**الحقائق:**
- صفحة `/reports` تعتمد طلبًا واحدًا: `GET /admin/reports/summary` (`ReportSummaryService.summary`، 393 سطرًا) يعيد الإيرادات والتكلفة والربح وهامشه لكل يوم، وربح اليوم، و**النقد بحسب وسيلة الدفع** (Bankily وMasrvi… مجمّعة باسم التطبيق الذي ذكره الزبون من `rawResponse->transfer->method`، ومعها المحفظة والبطاقة)، وشحن المحافظ بحسب التطبيق والعملة، وخسائر البيع تحت التكلفة، والمستحق للزبائن (مدفوع لم يُسلَّم ولم يُسترد)، وأفضل 10 زبائن، والأكثر مبيعًا، والتوزيع بحسب الدولة.
- الإيراد الصافي (`sales-sql.ts`، `NET_REVENUE`) = `totalBase` ناقص الأكبر بين المسترد والمستحق. ولا يُحسب المبلغ مرتين.
- التكلفة = `unitCost × quantity` **المجمّدة وقت عرض السعر (quote)** للبنود غير الفاشلة وغير المستردة وغير الملغاة (`COUNTED_ITEM`).
- التصدير: `orders.csv` بحسب الفترة، و`customers.csv`، وأسعار شراء الموردين، و`/admin/reports/export/:report` (revenue وprofit وproducts وproviders وcurrencies وrefunds وcustomers). الأخير **بلا واجهة**.
- المطابقة: مهمة ليلية `RECONCILE_WALLETS` (الساعة 4 صباحًا، في `queues.module.ts`) تقارن رصيد كل محفظة بمجموع قيودها (`WalletService.findDrift`).

**العيوب:**
- **الربح المعروض ليس الربح الحقيقي**: لا يطرح عمولات المندوبين، ولا رسوم وسائل الدفع، ولا فروق صرف عملة المورّد، ويعتمد على تكلفة مقدّرة وقت العرض لا على المبلغ الذي خصمه المورّد فعلًا. لا يوجد حقل لتكلفة فعلية لكل بند. (التحقق من دقة التكلفة الفعلية يقع في قسم الموردين والتسعير.)
- **المطابقة لا تنبّه المالك**: عند اكتشاف فرق تكتفي المهمة بـ `logger.error` (`maintenance.processor.ts:66-74`) ولا تُنشئ إشعارًا في مركز الإشعارات ولا تعرض شيئًا في اللوحة. كما أن تشغيلها يتطلب عملية الطوابير (BullMQ/Redis). خدمة الـ worker المنفصلة معلّقة في `render.yaml` (خطة مجانية)، ولم يمكن التحقق هل تعمل المعالجات داخل عملية الويب في الإنتاج وهل المهام المجدولة تُنفَّذ فعلًا.
- **لا مطابقة بنكية حقيقية**: لا يوجد ما يقارن مجموع ما قُبل يدويًا بما وصل فعلًا إلى كل حساب (Bankily وغيره) يومًا بيوم. إشعارات البنك أداة مساعدة لكل دفعة على حدة.
- **لا مطابقة لرصيد المورّد** في التقارير. (حقل `Provider.balance` موجود، ولم أتحقق من كيفية تحديثه لأنه في نطاق قسم الموردين.)
- **لا محاسبة**: لا مصروفات، ولا دفتر أستاذ، ولا قيود مزدوجة للمتجر، ولا إقفال يومي أو شهري، ولا ضرائب. لا نماذج `Expense` أو `Ledger` بين الـ 66 نموذجًا.
- 17 مسارًا تقريريًا جاهزًا في الخادم (الربحية، قيمة الزبون على المدى الطويل (LTV)، مقارنة الموردين، تحليل الفشل…) **غير معروضة في الواجهة**. بعضها يقرأ جدول `DailyRollup` الذي يُحدَّث ليلًا عبر الطوابير.

---

### 4.11 مركز الإشعارات

**الحقائق:** نموذج `StaffNotification` فيه أولوية ومفتاح منع تكرار فريد (`dedupeKey`) وتذكير (`remindCount`، `lastRemindedAt`) وحقل «تمّت المعالجة». الواجهة: `/notifications` والجرس `StaffBell.tsx` (435 سطرًا) بأصوات (`lib/sounds.ts`) وإشعارات متصفح (`systemNotify`) ومنبثق عاجل. التطبيق: يستطلع كل دقيقة، ويعيد تنبيه العاجل كل 3 دقائق حتى 5 مرات، وفيه كتم مؤقت لساعة.

**النواقص:** لا إشعارات دفع (push/FCM)، والـ README يقرّ بأن التطبيق المغلق لا يتلقى شيئًا. لا بريد ولا واتساب للمالك. الحالة مشتركة بين الموظفين (انظر 4.6).

---

### 4.12 الإعدادات والنسخ الاحتياطي

**الحقائق:**
- `/settings`: معلومات المتجر وواتساب (`PUT /admin/shop/info`)، قوالب ردود واتساب (`/admin/shop/templates`)، إعدادات شحن المحفظة (`WalletTopupSettings`)، وضع التجربة (`TrialModeCard`)، حجم قاعدة البيانات والسعة (`DbSizeCard`)، ومركز النسخ الاحتياطي (`BackupCenter.tsx`، 713 سطرًا).
- النسخ الاحتياطي (`backup.controller.ts`، `backup.manage`): نسخة مشفّرة `.patronbak`، ونسخة مشفّرة للملفات المرفوعة، وجدولة، وربط Google Drive (OAuth مع `state` موقّع)، وتشغيل فوري، والتحقق من ملف نسخة (حتى 200MB إلى مجلد مؤقت يُحذف بعدها)، وسجل التشغيلات. والنسخة JSON الكاملة (`GET /admin/backup`، `settings.manage`) مقيّدة بثلاثة طلبات في الدقيقة.
- **الاستعادة غير متاحة من الواجهة عمدًا**، وتجري بأداة سطر الأوامر `restore-runner.ts`، وهذا خيار آمن.

**ملاحظة:** وصف مسار `/admin/backup` في Swagger يذكر «2FA secrets» مع أن 2FA غير موجودة، وهو تناقض توثيقي بسيط. لم يمكن التحقق هل الجدولة إلى Google Drive مفعّلة وتعمل في الإنتاج.

---

### 4.13 USDT

**الحقائق:** صفحة القائمة وصفحة التفاصيل (`usdt/[id]/page.tsx`): عنوان الإرسال قابل للنسخ، والدفع الذي أبلغ عنه الزبون، والإجراءات (قبول ثم إكمال بـ TXID، أو رفض)، وسجل الطلب. والإعدادات (`UsdtSettings.tsx`): الأسعار، والرسوم النسبية والثابتة، والحد الأدنى والأقصى، والشبكات، وBinance، ومدة الانتهاء (5-1440 دقيقة)، وموافقة قانونية (`legalApproval`). **لا شيء يُرسل آليًا.**
**العيب:** صلاحية تعديل الإعدادات واسعة (S5).

---

### 4.14 قراءة إشعارات البنك وتطبيق المالك (`apps/admin_app`)

**الحقائق:**
- الشاشات (`lib/screens/`): الدخول، القفل، الإطار (shell)، الرئيسية (قائمة الانتباه وتنبيهات الفريق)، إشعارات البنك، إعداد قراءة البنك، الإعدادات.
- **التطبيق للقراءة والتنبيه فقط**: أي إجراء على طلب يُفتح في لوحة الويب عبر رابط (`dashboardLink`). التطبيق لا يقبل دفعة أبدًا.
- قراءة البنك متوقفة افتراضيًا، ويفعّلها المالك بثلاث خطوات (إذن أندرويد، ثم اختيار التطبيقات، ثم التشغيل). تُقرأ الإشعارات وتوضع في طابور دائم (`notice_queue.dart`) يعيد المحاولة بفترات متزايدة حتى 30 دقيقة، ثم تُرسل إلى `POST /admin/bank-notices` (`bank.review`). يوجد مرشّح للنصوص الحساسة (`sensitive_filter.dart`) وعليه اختبار.
- الخادم (`bank-notices.service.ts`): يحلّل النص (`bank-notice.parser.ts`) ويقترح دفعة مطابقة (`bank-notice.matcher.ts`) بنسبة ثقة. التأكيد (`confirm`) يربط الإشعار بالدفعة فقط، والقبول نفسه يبقى بيد إنسان عبر `/admin/payments/:id/approve`.
- عنوان الخادم يقبل `https` فقط، أو `http` لجهاز محلي أثناء التطوير (`settings.dart:178-182`).

**العيوب:**
- **إذا لم يوجد `android/key.properties` يُوقَّع إصدار الإنتاج بمفتاح التطوير** (`android/app/build.gradle*`: `signingConfigs.getByName(if (hasReleaseKey) "release" else "debug")`). أي نسخة موقّعة بمفتاح التطوير العام يمكن تزويرها أو استبدالها، وهذا مهم لتطبيق يحمل جلسة المالك ويقرأ إشعارات البنك.
- **عنوان الخادم الافتراضي في `lib/settings.dart` يختلف عن العنوان المكتوب في `README.md`** (منصّتا استضافة مختلفتان). لم يمكن التحقق أيّهما الصحيح للإنتاج، وقد يُبنى APK يتصل بخادم غير المقصود. وفي الحالتين عناوين الإنتاج مكتوبة في الكود والتوثيق، خلافًا للقاعدة 7 في `CLAUDE.md`.
- لا إشعارات دفع من الخادم. والدخول بالبريد وكلمة المرور فقط، بلا 2FA.
- لم يمكن التحقق من نجاح `flutter analyze` و`flutter test` لأنني لم أشغّلهما.

---

### 4.15 مركز الذكاء والاكتشافات، والفرص، والأخطاء، والأسواق

**الحقائق:**
- `/intelligence` ← `IntelligenceController`: ملخص، واكتشافات مع التفاصيل، وقرار (`intelligence.decide`)، وسجل القرارات، وتشغيلات الوكلاء، وفحص يدوي (`POST /scan`)، واستقبال من CI أو الوكلاء (`/ingest` بالرمز). يوجد فحص مجدول (`INTEL_SCAN_JOB` في `queues.module.ts`).
- `/opportunities` و`/errors` ← `FeedbackAdminController` (`reports.read`)، والبيانات من `/events` العام. لم أتحقق في هذا القسم من حدود معدل `/events` ولا من حجم ما يقبله، وذلك في نطاق قسم الأمان.
- `/markets`: الدول ووسائل الدفع المقترحة بمصادرها، والقرار (موافقة/رفض/تأجيل)، وربط وسيلة موافَق عليها بحساب استلام للمالك. **لا شيء يُفعَّل آليًا.**

**التقييم:** مكتمل وظيفيًا. لكنه يزيد مساحة اللوحة (28 عنصرًا في القائمة) على مالك يعمل غالبًا من الهاتف.

---

### 4.16 تجربة المالك: العربية وRTL والهاتف

**نقاط القوة (حقائق):**
- `<html lang="ar" dir="rtl">` في `app/layout.tsx` مع خط Cairo. واجهة عربية بالكامل تقريبًا.
- على الهاتف: درج جانبي يُغلق بزر Escape وبالضغط خارجه، وأهداف لمس بارتفاع 40px على الأقل (`min-h-10`)، وجداول تتحول إلى بطاقات على الشاشات الصغيرة. خمس صفحات فقط فيها `<table>`، وكلها ملفوفة بـ `overflow-x-auto`.
- لافتة «الخادم يستيقظ» (`WakeBanner`)، وأصوات لمس وتنبيه، وإشعارات متصفح، وشارات أعداد في القائمة، وتطوي الأقسام مع حفظ الحالة على الجهاز.
- 44 استعمالًا لـ `aria-label`.

**المشكلات:**
1. **رسائل الخطأ تصل إلى المالك بالإنجليزية**: `lib/api.ts` يعرض `data.message` كما يأتي من الخادم. بعدّ تقريبي بنمط `grep` على `Exception('…')`: نحو 192 رسالة تبدأ بنص إنجليزي مقابل نحو 21 رسالة عربية. الاستثناء الوحيد `lib/backup.ts` (جدول `MESSAGES` يحوّل رموز الأخطاء إلى العربية). هذا يخالف القاعدة 0 في `CLAUDE.md`.
2. **28 عنصرًا في القائمة** موزعة على 7 مجموعات، وفيها تكرار للأيقونات (`exchange` لثلاثة عناصر، و`pin` لعنصرين، و`bulb` لعنصرين)، وهذا مرهق على الهاتف. لا بحث داخل القائمة، ولا تخصيص بحسب الدور.
3. **صفحات ضخمة**: `orders/[id]` (1126 سطرًا) و`customers/[id]` (626) و`page.tsx` (555) و`orders` (545). على الهاتف تعني الكثير من التمرير، ولم يمكن التحقق بصريًا لأنني لم أشغّل الواجهة.
4. صورة المستخدم في الترويسة حرف ثابت «A» لا يعكس هوية المستخدم.
5. لا إجراءات جماعية (قبول عدة تحويلات، أو تسليم عدة طلبات).
6. الطلبات تُستطلع كل 15 إلى 20 ثانية من كل تبويب مفتوح، وهذا يُبقي الخادم المجاني مستيقظًا ويزيد الحمل. لم يمكن قياس الأثر.

---

### 4.17 الجودة والاختبارات

- **لوحة الويب: صفر اختبارات.** الـ CI يكتفي بـ `lint:check` و`typecheck` و`build` (`package.json`). لا اختبار لأي تدفق مالي في الواجهة (القبول، والاسترجاع، وتعديل الرصيد).
- الخادم: اختبارات وحدة للحرّاس والصلاحيات (`permissions.guard.spec.ts`، `permissions.controller.spec.ts`، `roles.service.spec.ts`، `users.service.spec.ts`، `jwt.strategy.spec.ts`، `admin-tools.controller.spec.ts`، `backup.controller.spec.ts`، `markets.controller.spec.ts`…). اختبار `users.service.spec.ts` (الأسطر 373-387) يغطي `remove` **دون** حالة حذف حساب المالك، وهذا يؤكد S1.
- `admin_app`: سبعة ملفات اختبار (`api_client`، `bank_sync`، `notice_queue`، `sensitive_filter`، `alerts`، `fast_open`، `widget`). لم يمكن التحقق من نتيجتها.
- لم أشغّل أي اختبار، فلم يمكن التحقق من أن الحالة الحالية خضراء.

---

### 4.18 فصل الحقائق عن الاقتراحات

**حقائق مؤكدة من الكود:** كل ما ورد في الجداول أعلاه بمسار ملف أو اسم دالة.

**لم يمكن التحقق:**
- هل يوجد في الإنتاج موظفون غير المالك، وما أدوارهم الفعلية، وهل عُدّلت صلاحيات الأدوار عن البذرة.
- هل المهام المجدولة (مطابقة المحافظ، والتجميع اليومي، والنسخ إلى Drive، وفحص الذكاء) تُنفَّذ فعلًا في الإنتاج.
- عنوان الخادم الصحيح للتطبيق، وهل وُقّع الـ APK المثبّت على هاتف المالك بمفتاح إصدار حقيقي.
- مظهر الصفحات وسلوكها الفعلي على الهاتف، ونجاح `flutter analyze` و`flutter test` والبناء.
- قيمة المتغير `SEED_ON_BOOT` في الإنتاج. إن كانت `true` فكل إقلاع يعيد صلاحيات الأدوار إلى قيم البذرة (`rolePermission.deleteMany` في `db-seed.ts`). الملف `render.yaml` يشرح أنها معطّلة، ولم أرَ القيمة الحية.

**اقتراحات (ليست حقائق):** واردة في عمود الأولوية بالجدول أدناه وفي خطة P0-P3 المختصرة.

---

### 4.19 جدول المزايا: لوحة الإدارة

| الميزة | الحالة | الدليل (ملف/دالة) | المشكلة | الخطورة | الأولوية |
|---|---|---|---|---|---|
| حماية حساب المالك من الحذف | **معطوبة** | `users.service.ts` → `remove()`؛ `UsersController.remove` (`users.write`) | مدير يستطيع حذف المالك حذفًا ناعمًا فيُقفل خارج النظام | عالية | **P0** (قبل إضافة أي موظف) |
| إدارة الموظفين والأدوار (واجهة) | **مفقودة** | لا استدعاء لـ `/roles` و`POST /users` و`PATCH /users/:id` في `apps/admin` | لا يمكن إضافة موظف أو تحديد دوره من اللوحة | عالية (تشغيليًا) | P1 |
| التحقق بخطوتين للمالك والموظفين | **مفقودة** | لا `totp` ولا `twoFactor` في `schema.prisma` ولا في `src/` | سرقة كلمة المرور تعني سيطرة كاملة على المال | عالية | P1 |
| الخروج الحقيقي من اللوحة | **معطوبة جزئيًا** | `lib/api.ts` → `logout()` يمسح محليًا فقط | رمز التجديد يبقى صالحًا 30 يومًا | متوسطة | P1 |
| تغيير كلمة المرور والجلسات ومفاتيح المرور من اللوحة | **مفقودة** | المسارات `/auth/change-password|sessions|passkeys` غير مستعملة | المالك لا يدير أمان حسابه | متوسطة | P1 |
| الرموز في `localStorage` بلا CSP للسكربتات | قائمة | `lib/api.ts` (`ACCESS_KEY`)، `next.config.mjs` | أي ثغرة XSS تسرق الجلسة | متوسطة | P2 |
| فصل الصلاحيات المالية | **جزئية** | `PaymentsAdminController.approve` و`WalletTopupAdminController.approve` بـ `orders.fulfil_manual` | المالية لا تقبل والمدير يشحن | متوسطة | P1 |
| صلاحيات الدعم | **معطوبة** | `SupportAdminController` و`VerificationsAdminController` بـ `users.write`؛ `support` بلا `users.write` | دور الدعم لا يصل إلى صفحة الدعم، ومالك `users.write` يرى رموز OTP | متوسطة | P1 |
| تعديل رصيد المحفظة يدويًا | مكتملة مع ثغرات | `WalletService.adjust`، `AdjustWalletDto` | لا سقف، ولا idempotency، ولا منع للتعديل الذاتي | متوسطة | P1 |
| إعدادات USDT | مكتملة، والصلاحية واسعة | `UsdtAdminController.setConfig` (`usdt.manage`) | المدير يغيّر الأسعار والتشغيل | متوسطة | P1 |
| اختبار مصفوفة صلاحيات لكل مسار `/admin` | **مفقودة** | لا اختبار شامل في `apps/api/test` | مسار جديد بلا decorator يصبح مفتوحًا | متوسطة | P1 |
| إخفاء الأقسام بحسب الصلاحية | **مفقودة** | `NAV` بلا تصفية؛ `can()` في 3 صفحات فقط | 403 بالإنجليزية للموظف | منخفضة | P2 |
| تعريب رسائل الخطأ | **جزئية** | `lib/api.ts` → `raw()`؛ نحو 192 رسالة إنجليزية في الخادم | المالك يرى رسائل إنجليزية | منخفضة إلى متوسطة | P2 |
| لوحة القيادة | مكتملة | `app/(app)/page.tsx`، `/admin/insights/overview` | — | — | — |
| قائمة الطلبات وتفاصيلها | مكتملة | `orders/page.tsx`، `orders/[id]/page.tsx` | الملف 1126 سطرًا ويصعب صيانته | منخفضة | P2 (تقسيم) |
| قبول ورفض التحويلات اليدوية | مكتملة | `PaymentsAdminController.approve/reject` | ربطها بالصلاحية (S2) | — | P1 (صلاحية) |
| التسليم اليدوي ومن المخزون | مكتملة | `OrdersAdminController.deliver/deliverFromStock` | — | — | — |
| الاسترجاع | مكتملة من الطلب، **وقائمة الاستردادات مفقودة** | `RefundsController`؛ `GET /admin/refunds` بلا واجهة | لا نظرة مجمّعة على الاستردادات | منخفضة | P2 |
| قائمة الانتباه | مكتملة | `OrdersService.attention` | — | — | — |
| الزبائن (قائمة وتفاصيل وحظر ووسوم وCSV) | مكتملة | `customers/*`، `CustomersAdminService` | لا دمج ولا سجل تواصل | منخفضة | P3 |
| شرائح الزبائن (VIP) | مكتملة | `CustomerSegments.tsx`، `customer-segments.ts` | — | — | — |
| المندوبون والعمولات والدفعات | مكتملة | `agents/*`، `AgentsService.recordPayout` | العمولات لا تُطرح من الربح، والدفعة سجل فقط | متوسطة | P1 (طرح العمولة من الربح) |
| أسعار الجملة والمندوبين | **مفقودة** | لا حقول tier في `schema.prisma` | لا تسعير متعدد المستويات | متوسطة (تجاريًا) | P2 |
| الموظفون والعمال (إسناد ومهام وأداء) | **مفقودة** | لا نموذج ولا واجهة؛ `StaffNotification.readAt` مشترك | لا توزيع للعمل ولا محاسبة على الأداء | منخفضة الآن | P3 |
| المنتجات (نموذج، تعديل سريع، تسعير جماعي، قفل سعر، نسخ) | مكتملة | `ProductForm.tsx`، `BulkPrice.tsx`، `PriceLock.tsx`، `CatalogToolsController` | `PATCH` يتطلب `catalog.pricing` حتى لتعديل الوصف | منخفضة | P2 |
| إدارة الفئات والألعاب | **مفقودة في الواجهة** | `CatalogAdminController.createCategory/createGame` بلا واجهة | أي فئة أو لعبة جديدة تحتاج مطوّرًا أو API | متوسطة | P1 |
| رفع صور المنتجات | **مفقودة** | `ProductForm.tsx` (`imageUrl` رابط) | الاعتماد على روابط خارجية قد تنكسر | منخفضة | P2 |
| مخزون الأكواد | مكتملة (تشفير، منع تكرار، قناع) | `CodeStock.tsx`، `model ProductCode` | لا تكلفة لكل دفعة، ولا `batchRef` من الواجهة، ولا تقرير انتهاء | متوسطة | P2 |
| تقرير الربح والخسارة والنقد بحسب الوسيلة | **جزئية** | `ReportSummaryService.summary`، `sales-sql.ts` | لا عمولات ولا رسوم ولا تكلفة فعلية | عالية (قرار مالي) | P1 |
| التقارير المتقدمة (17 مسارًا) | API فقط | `ReportsController` | غير معروضة | منخفضة | P3 |
| تصدير CSV (طلبات، زبائن، أسعار موردين) | مكتملة | `DataExportController`، `csv.ts` (حماية من حقن الصيغ) | — | — | — |
| مطابقة المحافظ | **جزئية** | `RECONCILE_WALLETS` → `logger.error` فقط | لا تنبيه للمالك، ولم يمكن التحقق من التشغيل | متوسطة | P1 |
| المطابقة البنكية اليومية | **مفقودة** | — | لا مقارنة لما قُبل بما وصل لكل حساب | متوسطة | P2 |
| المحاسبة (مصروفات، دفتر، إقفال) | **مفقودة** | لا نماذج في `schema.prisma` | لا صورة مالية كاملة | متوسطة | P2 |
| مركز إشعارات الفريق | مكتملة | `StaffBell.tsx`، `staff-notifications.*` | لا push، والحالة مشتركة | متوسطة | P2 (FCM) |
| رموز التحقق (OTP) يدويًا | مكتملة | `VerificationsAdminController` | عمل يدوي متكرر، والرموز مكشوفة للموظفين | متوسطة | P2 (مزوّد OTP آلي) |
| الدعم | **جزئية** | `UpdateTicketDto.reply` | ردّ واحد بلا محادثة | منخفضة | P2 |
| استعادة الحسابات | مكتملة | `RecoveryAdminController`، `recovery.service.ts:207` | — | — | — |
| رسالة جماعية | مكتملة | `BroadcastService.send` | الرابط حر، والدعم يملك الصلاحية | منخفضة | P2 |
| الإعدادات (المتجر، القوالب، الشحن، التجربة، حجم القاعدة) | مكتملة | `settings/page.tsx` | لا أمان حساب ولا موظفين | — | P1 (ضمن البنود أعلاه) |
| النسخ الاحتياطي (مشفّر، Drive، جدولة، تحقق) | مكتملة | `BackupController`، `BackupCenter.tsx` | لم يمكن التحقق من تشغيل الجدولة في الإنتاج | متوسطة | P1 (تحقق تشغيلي) |
| USDT | مكتملة (معطّلة افتراضيًا) | `usdt/*`، `UsdtAdminController` | S5 | متوسطة | P1 |
| إشعارات البنك (الخادم والواجهة) | مكتملة | `BankNoticesService`، `bank-notices/page.tsx` | — | — | — |
| تطبيق المالك (Flutter) | مكتملة (قراءة وتنبيه) | `apps/admin_app/lib/*` | توقيع بمفتاح التطوير عند غياب المفتاح، وتعارض عنوان الخادم، ولا push | عالية (التوقيع) | **P0** (تحقق التوقيع والعنوان) |
| مركز الذكاء والفرص والأخطاء والأسواق | مكتملة | `IntelligenceController`، `FeedbackAdminController`، `MarketsAdminController` | ازدحام القائمة | منخفضة | P3 |
| سجل النشاط (audit) | مكتملة | `AuditLogController.list` (`audit.read`) | — | — | — |
| اختبارات لوحة الويب | **مفقودة** | 0 ملف اختبار | التدفقات المالية في الواجهة بلا اختبار | متوسطة | P2 |
| الهاتف وRTL | مكتملة في معظمها | `layout.tsx` (`dir="rtl"`، الدرج، `min-h-10`) | صفحات طويلة، و28 عنصرًا، وأيقونات مكررة | منخفضة | P2 |

---

### 4.20 التقييم: **68 / 100**

| المحور | الوزن | الدرجة | التبرير |
|---|---|---|---|
| تغطية الوظائف التشغيلية (الطلبات، الدفع، المخزون، المندوبون، USDT، البنك، النسخ) | 30 | 25 | تغطية واسعة جدًا وعميقة للعمل اليومي، وتدفقات المال محكمة في الخادم (قفل، ومنع تكرار، وسجل تدقيق) |
| نموذج الصلاحيات والأمان الإداري | 25 | 13 | الحارس العام سليم، والصلاحيات تُقرأ لحظيًا، وتغيير الأدوار محمي. في المقابل: ثغرة حذف المالك، ولا 2FA، والخروج لا يلغي الجلسة، وتعيين صلاحيات غير منطقي (المالية والدعم)، وتوقيع APK |
| إدارة الموظفين والأدوار | 10 | 2 | API فقط، بلا أي واجهة، وبلا إسناد مهام |
| التقارير والمحاسبة | 15 | 8 | تقرير موحّد جيد (النقد بحسب الوسيلة، والخسائر، والمستحقات)، لكن الربح لا يطرح العمولات والرسوم، ولا محاسبة ولا مطابقة منبّهة |
| تجربة المالك (العربية، RTL، الهاتف) | 10 | 8 | عربية ومتجاوبة مع تنبيهات صوتية جيدة، مع رسائل خطأ إنجليزية وقائمة مزدحمة وصفحات طويلة |
| الجودة والاختبارات | 10 | 4 | صفر اختبارات للواجهة، وملفات ضخمة، مقابل اختبارات وحدة جيدة للحراس في الخادم |
| **المجموع** | **100** | **60 ← معدّلة إلى 68** | رفعتها 8 نقاط لأن غالبية الثغرات كامنة اليوم (المالك على الأرجح هو المستخدم الوحيد، ولم يمكن التحقق)، ولأن الخادم يحمي المال جيدًا. من دون هذا الاعتبار الدرجة 60 |

> ملاحظة منهجية: الرقمان 60 و68 تقدير المدقق وليسا قياسًا آليًا.

---

### 4.21 خطة مختصرة لهذا القسم

| الأولوية | المهمة | الجهد | التبعيات | المخاطر |
|---|---|---|---|---|
| P0 | منع حذف `super_admin`، ومنع حذف حسابات الموظفين لغير المالك، في `UsersService.remove` (تمرير `actor` وفحص `isStaffAccount` و`super_admin`)، مع اختبار وحدة | S | لا شيء | منخفضة |
| P0 | التحقق من توقيع APK المثبّت على هاتف المالك ومن عنوان الخادم الافتراضي، وتوحيد `settings.dart` مع `README.md` | S | مفتاح توقيع خاص بالمالك (`key.properties`) | إعادة تثبيت التطبيق |
| P1 | اختبار مصفوفة يمرّ على كل controller ويفشل إن وُجد مسار `/admin` بلا `@RequirePermissions` إلا قائمة استثناءات صريحة | S | لا شيء | لا شيء |
| P1 | تصحيح الصلاحيات: `payments.approve` جديدة (أو `payments.refund`) للقبول، و`support.manage` للدعم، و`users.relay` لرموز OTP، ونقل `PUT /admin/usdt/config` إلى `settings.manage` | M | هجرة Prisma لإضافة المفاتيح ومنحها للأدوار، وتحديث البذرة | تغيّر ما يراه الموظفون الحاليون، ويجب منح المالك كل شيء (`super_admin` يتجاوز) |
| P1 | واجهة «الموظفون والأدوار»: قائمة وإضافة موظف ودور وتعطيل وحذف آمن وتعديل صلاحيات الأدوار المخصصة | M | المهمة الأولى في P0، ومسارات `/users` و`/roles` الموجودة | منح صلاحيات بالخطأ، فيلزم تأكيد ومراجعة |
| P1 | أمان حساب المالك في اللوحة: الخروج يستدعي `/auth/logout`، وصفحة الجلسات، وتغيير كلمة المرور، ومفاتيح المرور، ثم 2FA (TOTP) للموظفين | M إلى L | مسارات auth الموجودة؛ 2FA تحتاج هجرة ونموذجًا | قفل المالك خارج الحساب، فيلزم مسار استعادة واضح |
| P1 | حدود `wallet.adjust`: سقف يضبطه المالك، و`@Idempotent`، ومنع التعديل على الحساب الذاتي | S | — | — |
| P1 | ربح حقيقي: طرح العمولات، وإضافة حقل تكلفة فعلية من ردّ المورّد، ورسوم وسائل الدفع | M إلى L | قسم الموردين والتسعير | تغيّر الأرقام التاريخية، فيُعرض الجديد بجانب القديم |
| P1 | تنبيه المالك عند فرق المطابقة (`staff.notify`)، والتحقق من تشغيل المهام المجدولة في الإنتاج | S | Redis والطوابير | — |
| P1 | واجهة الفئات والألعاب | S إلى M | API موجود | الحذف: إخفاء لا حذف |
| P2 | تعريب رسائل الخطأ (جدول رموز ← عربي في `lib/api.ts` كما في `lib/backup.ts`)، وإخفاء الأقسام بحسب الصلاحية، وتقسيم `orders/[id]`، واختبارات Playwright للتدفقات المالية، ورفع صور المنتجات، وتكلفة دفعات الأكواد، وFCM للتطبيق، وقائمة الاستردادات | M لكل منها | — | — |
| P3 | إسناد الطلبات للموظفين وتقارير أدائهم، ومحادثة دعم متسلسلة، وعرض التقارير المتقدمة الجاهزة، ودمج الحسابات | M إلى L | واجهة الموظفين | — |

---

### الملحق 4-أ: جدول المسارات الإدارية ← الصلاحية المطلوبة (204 مسارات)

> «(صنف)» تعني أن الصلاحية موضوعة على الصنف كله وتسري على الدالة. «+» تعني أن كل الصلاحيات المذكورة مطلوبة معًا. `super_admin` يتجاوز الكل.
> المسارات الأربعة بلا decorator شرحتها في 4.3، وكلها محمية بطريقة أخرى.
> المصدر: سكربت قرأ `apps/api/src/**/*.controller.ts` في الإيداع `a8565a1`. أسماء الملفات نسبية إلى `apps/api/src/modules/`.

| المسار | الصلاحية | الدالة | الملف |
|---|---|---|---|
| `GET /admin/customers/segments/settings` | users.read | `CustomersAdminController.segmentSettings` | `admin-tools/admin-tools.controller.ts` |
| `PUT /admin/customers/segments/settings` | users.write | `CustomersAdminController.setSegmentSettings` | `admin-tools/admin-tools.controller.ts` |
| `GET /admin/customers/:id` | users.read | `CustomersAdminController.findOne` | `admin-tools/admin-tools.controller.ts` |
| `PATCH /admin/customers/:id` | users.write | `CustomersAdminController.update` | `admin-tools/admin-tools.controller.ts` |
| `PATCH /admin/orders/:id/note` | orders.fulfil_manual | `OrderNotesController.setNote` | `admin-tools/admin-tools.controller.ts` |
| `GET /admin/export/orders.csv` | reports.read + reports.export | `DataExportController.orders` | `admin-tools/admin-tools.controller.ts` |
| `GET /admin/export/customers.csv` | users.read + reports.export | `DataExportController.customers` | `admin-tools/admin-tools.controller.ts` |
| `GET /admin/backup/status` | settings.manage | `DataExportController.backupStatus` | `admin-tools/admin-tools.controller.ts` |
| `GET /admin/backup` | settings.manage | `DataExportController.backup` | `admin-tools/admin-tools.controller.ts` |
| `GET /admin/coupons` | coupons.manage | `CouponsAdminController.list` | `admin-tools/admin-tools.controller.ts` |
| `POST /admin/coupons` | coupons.manage | `CouponsAdminController.create` | `admin-tools/admin-tools.controller.ts` |
| `PATCH /admin/coupons/:id` | coupons.manage | `CouponsAdminController.update` | `admin-tools/admin-tools.controller.ts` |
| `GET /admin/shop/templates` | settings.manage | `ShopTemplatesController.list` | `admin-tools/admin-tools.controller.ts` |
| `PUT /admin/shop/templates` | settings.manage | `ShopTemplatesController.replace` | `admin-tools/admin-tools.controller.ts` |
| `GET /admin/audit` | audit.read | `AuditLogController.list` | `admin-tools/admin-tools.controller.ts` |
| `POST /admin/notifications/broadcast` | notifications.send | `BroadcastController.send` | `admin-tools/admin-tools.controller.ts` |
| `POST /admin/catalog/products/bulk-price` | catalog.pricing | `CatalogToolsController.bulkPrice` | `admin-tools/admin-tools.controller.ts` |
| `POST /admin/catalog/products/:id/clone` | catalog.write | `CatalogToolsController.clone` | `admin-tools/admin-tools.controller.ts` |
| `GET /admin/backup/overview` | backup.manage | `BackupController.overview` | `admin-tools/backup.controller.ts` |
| `GET /admin/backup/runs` | backup.manage | `BackupController.list` | `admin-tools/backup.controller.ts` |
| `POST /admin/backup/encrypted` | backup.manage | `BackupController.encrypted` | `admin-tools/backup.controller.ts` |
| `POST /admin/backup/uploads/encrypted` | backup.manage | `BackupController.uploadsEncrypted` | `admin-tools/backup.controller.ts` |
| `POST /admin/backup/verify` | backup.manage | `BackupController.verify` | `admin-tools/backup.controller.ts` |
| `PUT /admin/backup/schedule` | backup.manage | `BackupController.schedule` | `admin-tools/backup.controller.ts` |
| `GET /admin/backup/gdrive/connect` | backup.manage | `BackupController.connect` | `admin-tools/backup.controller.ts` |
| `GET /admin/backup/gdrive/callback` | @Public + حارس خاص | `BackupController.callback` | `admin-tools/backup.controller.ts` |
| `POST /admin/backup/gdrive/disconnect` | backup.manage | `BackupController.disconnect` | `admin-tools/backup.controller.ts` |
| `POST /admin/backup/gdrive/run` | backup.manage | `BackupController.runNow` | `admin-tools/backup.controller.ts` |
| `GET /admin/agents` | (صنف) agents.manage | `AgentsAdminController.findAll` | `agents/agents.controller.ts` |
| `POST /admin/agents` | (صنف) agents.manage | `AgentsAdminController.create` | `agents/agents.controller.ts` |
| `GET /admin/agents/:id` | (صنف) agents.manage | `AgentsAdminController.findOne` | `agents/agents.controller.ts` |
| `PATCH /admin/agents/:id` | (صنف) agents.manage | `AgentsAdminController.update` | `agents/agents.controller.ts` |
| `POST /admin/agents/:id/payouts` | (صنف) agents.manage | `AgentsAdminController.payout` | `agents/agents.controller.ts` |
| `POST /admin/agents/:id/recompute` | (صنف) agents.manage | `AgentsAdminController.recompute` | `agents/agents.controller.ts` |
| `GET /admin/verifications/pending` | users.write | `VerificationsAdminController.pending` | `auth/auth.controller.ts` |
| `POST /admin/verifications/:id/sent` | users.write | `VerificationsAdminController.sent` | `auth/auth.controller.ts` |
| `GET /admin/recovery` | recovery.review | `RecoveryAdminController.list` | `auth/recovery.controller.ts` |
| `POST /admin/recovery/:id/verify` | recovery.review | `RecoveryAdminController.verify` | `auth/recovery.controller.ts` |
| `POST /admin/recovery/:id/reject` | recovery.review | `RecoveryAdminController.reject` | `auth/recovery.controller.ts` |
| `POST /admin/bank-notices` | bank.review | `BankNoticesController.ingest` | `bank-notices/bank-notices.controller.ts` |
| `GET /admin/bank-notices` | bank.review | `BankNoticesController.list` | `bank-notices/bank-notices.controller.ts` |
| `GET /admin/bank-notices/config` | bank.review | `BankNoticesController.config` | `bank-notices/bank-notices.controller.ts` |
| `PUT /admin/bank-notices/config` | settings.manage | `BankNoticesController.setConfig` | `bank-notices/bank-notices.controller.ts` |
| `POST /admin/bank-notices/:id/confirm` | bank.review | `BankNoticesController.confirm` | `bank-notices/bank-notices.controller.ts` |
| `POST /admin/bank-notices/:id/ignore` | bank.review | `BankNoticesController.ignore` | `bank-notices/bank-notices.controller.ts` |
| `GET /admin/banners` | banners.manage | `BannersAdminController.list` | `banners/banners.controller.ts` |
| `POST /admin/banners` | banners.manage | `BannersAdminController.create` | `banners/banners.controller.ts` |
| `PUT /admin/banners/:id` | banners.manage | `BannersAdminController.update` | `banners/banners.controller.ts` |
| `DELETE /admin/banners/:id` | banners.manage | `BannersAdminController.remove` | `banners/banners.controller.ts` |
| `GET /admin/catalog/categories` | catalog.read | `CatalogAdminController.listCategories` | `catalog/catalog.controller.ts` |
| `POST /admin/catalog/categories` | catalog.write | `CatalogAdminController.createCategory` | `catalog/catalog.controller.ts` |
| `PATCH /admin/catalog/categories/:id` | catalog.write | `CatalogAdminController.updateCategory` | `catalog/catalog.controller.ts` |
| `DELETE /admin/catalog/categories/:id` | catalog.delete | `CatalogAdminController.removeCategory` | `catalog/catalog.controller.ts` |
| `GET /admin/catalog/games` | catalog.read | `CatalogAdminController.listGames` | `catalog/catalog.controller.ts` |
| `POST /admin/catalog/games` | catalog.write | `CatalogAdminController.createGame` | `catalog/catalog.controller.ts` |
| `PATCH /admin/catalog/games/:id` | catalog.write | `CatalogAdminController.updateGame` | `catalog/catalog.controller.ts` |
| `DELETE /admin/catalog/games/:id` | catalog.delete | `CatalogAdminController.removeGame` | `catalog/catalog.controller.ts` |
| `GET /admin/catalog/products` | catalog.read | `CatalogAdminController.listProducts` | `catalog/catalog.controller.ts` |
| `GET /admin/catalog/products/:id` | catalog.read | `CatalogAdminController.product` | `catalog/catalog.controller.ts` |
| `POST /admin/catalog/products` | catalog.write | `CatalogAdminController.createProduct` | `catalog/catalog.controller.ts` |
| `PATCH /admin/catalog/products/:id` | catalog.write + catalog.pricing | `CatalogAdminController.updateProduct` | `catalog/catalog.controller.ts` |
| `PATCH /admin/catalog/products/:id/price-lock` | catalog.write + catalog.pricing | `CatalogAdminController.setPriceLock` | `catalog/catalog.controller.ts` |
| `DELETE /admin/catalog/products/:id` | catalog.delete | `CatalogAdminController.removeProduct` | `catalog/catalog.controller.ts` |
| `GET /admin/catalog/products/:id/codes` | codes.manage | `CatalogAdminController.codeStock` | `catalog/catalog.controller.ts` |
| `POST /admin/catalog/products/:id/codes` | codes.manage | `CatalogAdminController.addCodes` | `catalog/catalog.controller.ts` |
| `DELETE /admin/catalog/products/:id/codes/:codeId` | codes.manage | `CatalogAdminController.removeCode` | `catalog/catalog.controller.ts` |
| `GET /admin/store/trial-mode` | catalog.read | `TrialModeController.state` | `catalog/trial-mode.controller.ts` |
| `PUT /admin/store/trial-mode` | catalog.write | `TrialModeController.set` | `catalog/trial-mode.controller.ts` |
| `GET /admin/opportunities` | reports.read | `FeedbackAdminController.opportunities` | `feedback/feedback.controller.ts` |
| `GET /admin/errors` | reports.read | `FeedbackAdminController.errors` | `feedback/feedback.controller.ts` |
| `GET /admin/fx` | settings.manage | `FxController.overview` | `fx/fx.controller.ts` |
| `GET /admin/fx/:currency` | settings.manage | `FxController.history` | `fx/fx.controller.ts` |
| `GET /admin/fx/status/stale` | settings.manage | `FxController.stale` | `fx/fx.controller.ts` |
| `POST /admin/fx/:currency` | settings.manage | `FxController.record` | `fx/fx.controller.ts` |
| `GET /admin/insights/overview` | reports.read | `InsightsController.overview` | `insights/insights.controller.ts` |
| `GET /admin/insights/pulse` | orders.read | `InsightsController.pulse` | `insights/insights.controller.ts` |
| `GET /admin/insights/locations` | users.read | `InsightsController.locations` | `insights/insights.controller.ts` |
| `GET /admin/intelligence/summary` | intelligence.read | `IntelligenceController.summary` | `intelligence/intelligence.controller.ts` |
| `GET /admin/intelligence/discoveries` | intelligence.read | `IntelligenceController.list` | `intelligence/intelligence.controller.ts` |
| `GET /admin/intelligence/discoveries/:id` | intelligence.read | `IntelligenceController.detail` | `intelligence/intelligence.controller.ts` |
| `POST /admin/intelligence/discoveries/:id/decision` | intelligence.decide | `IntelligenceController.decide` | `intelligence/intelligence.controller.ts` |
| `GET /admin/intelligence/decisions` | intelligence.read | `IntelligenceController.decisions` | `intelligence/intelligence.controller.ts` |
| `GET /admin/intelligence/agent-runs` | intelligence.read | `IntelligenceController.agentRuns` | `intelligence/intelligence.controller.ts` |
| `POST /admin/intelligence/scan` | intelligence.decide | `IntelligenceController.scan` | `intelligence/intelligence.controller.ts` |
| `POST /admin/intelligence/ingest` | @Public + حارس خاص | `IntelligenceController.ingest` | `intelligence/intelligence.controller.ts` |
| `GET /admin/ops/db-size` | settings.manage | `DbSizeController.overview` | `maintenance/db-size.controller.ts` |
| `PUT /admin/ops/db-size/capacity` | settings.manage | `DbSizeController.setCapacity` | `maintenance/db-size.controller.ts` |
| `GET /admin/markets` | **لا يوجد decorator — فحص داخل الدالة** | `MarketsAdminController.list` | `markets/markets.controller.ts` |
| `POST /admin/markets` | markets.manage | `MarketsAdminController.create` | `markets/markets.controller.ts` |
| `POST /admin/markets/methods/:id/decision` | markets.manage | `MarketsAdminController.decideMethod` | `markets/markets.controller.ts` |
| `POST /admin/markets/methods/:id/link-account` | markets.manage | `MarketsAdminController.linkAccount` | `markets/markets.controller.ts` |
| `POST /admin/markets/rules/:id/decision` | markets.manage | `MarketsAdminController.decideRule` | `markets/markets.controller.ts` |
| `GET /admin/markets/:code` | **لا يوجد decorator — فحص داخل الدالة** | `MarketsAdminController.detail` | `markets/markets.controller.ts` |
| `PATCH /admin/markets/:code` | markets.manage | `MarketsAdminController.update` | `markets/markets.controller.ts` |
| `POST /admin/markets/:code/methods` | markets.manage | `MarketsAdminController.upsertMethods` | `markets/markets.controller.ts` |
| `POST /admin/markets/:code/rules` | markets.manage | `MarketsAdminController.upsertRules` | `markets/markets.controller.ts` |
| `GET /admin/orders` | orders.read | `OrdersAdminController.findAll` | `orders/orders.controller.ts` |
| `GET /admin/orders/attention` | orders.read | `OrdersAdminController.attention` | `orders/orders.controller.ts` |
| `GET /admin/orders/:id` | orders.read | `OrdersAdminController.findOne` | `orders/orders.controller.ts` |
| `POST /admin/orders/:id/items/:itemId/deliver` | orders.fulfil_manual | `OrdersAdminController.deliver` | `orders/orders.controller.ts` |
| `POST /admin/orders/:id/deliver-from-stock` | orders.fulfil_manual | `OrdersAdminController.deliverFromStock` | `orders/orders.controller.ts` |
| `POST /admin/orders/:id/items/:itemId/close-supplier-order` | orders.retry + orders.fulfil_manual | `OrdersAdminController.closeSupplierOrder` | `orders/orders.controller.ts` |
| `POST /admin/orders/:id/cancel` | orders.cancel | `OrdersAdminController.cancel` | `orders/orders.controller.ts` |
| `GET /admin/payments/manual/pending` | payments.read | `PaymentsAdminController.pending` | `payments/payments.controller.ts` |
| `POST /admin/payments/:id/approve` | orders.fulfil_manual | `PaymentsAdminController.approve` | `payments/payments.controller.ts` |
| `POST /admin/payments/:id/reject` | orders.fulfil_manual | `PaymentsAdminController.reject` | `payments/payments.controller.ts` |
| `GET /admin/payments/:id/proof` | payments.read | `PaymentsAdminController.proof` | `payments/payments.controller.ts` |
| `GET /admin/payments/manual-accounts` | settings.manage | `PaymentsAdminController.manualAccounts` | `payments/payments.controller.ts` |
| `PUT /admin/payments/manual-accounts` | settings.manage | `PaymentsAdminController.setManualAccounts` | `payments/payments.controller.ts` |
| `GET /permissions` | roles.manage | `PermissionsController.findAll` | `permissions/permissions.controller.ts` |
| `GET /admin/providers/price-export` | providers.read | `PriceExportController.status` | `providers/price-export.controller.ts` |
| `POST /admin/providers/price-export` | providers.read | `PriceExportController.start` | `providers/price-export.controller.ts` |
| `GET /admin/providers/price-export/file` | providers.read | `PriceExportController.file` | `providers/price-export.controller.ts` |
| `GET /admin/providers` | providers.read | `ProvidersController.findAll` | `providers/providers.controller.ts` |
| `POST /admin/providers/health-check` | providers.read | `ProvidersController.healthCheck` | `providers/providers.controller.ts` |
| `POST /admin/providers/:id/rotate-key` | providers.rotate_key | `ProvidersController.rotateKey` | `providers/providers.controller.ts` |
| `POST /admin/providers/connect` | providers.rotate_key | `ProvidersController.connect` | `providers/providers.controller.ts` |
| `GET /admin/providers/:id/status` | providers.read | `ProvidersController.status` | `providers/providers.controller.ts` |
| `PATCH /admin/providers/:id/limits` | providers.write | `ProvidersController.limits` | `providers/providers.controller.ts` |
| `GET /admin/providers/:id/catalog` | providers.read | `ProvidersController.catalog` | `providers/providers.controller.ts` |
| `GET /admin/providers/:id/draft-import/brands` | providers.read | `ProvidersController.draftBrands` | `providers/providers.controller.ts` |
| `GET /admin/providers/:id/draft-import` | providers.read | `ProvidersController.previewDrafts` | `providers/providers.controller.ts` |
| `POST /admin/providers/:id/draft-import` | providers.write + catalog.write | `ProvidersController.saveDrafts` | `providers/providers.controller.ts` |
| `GET /admin/providers/:id/links` | providers.read | `ProvidersController.links` | `providers/providers.controller.ts` |
| `POST /admin/providers/:id/links` | providers.write | `ProvidersController.link` | `providers/providers.controller.ts` |
| `DELETE /admin/providers/links/:linkId` | providers.write | `ProvidersController.unlink` | `providers/providers.controller.ts` |
| `POST /admin/providers/links/:linkId/auto` | providers.write | `ProvidersController.auto` | `providers/providers.controller.ts` |
| `GET /admin/providers/:id/activate-available` | providers.read | `ProvidersController.activationPlan` | `providers/providers.controller.ts` |
| `POST /admin/providers/:id/activate-available` | providers.write + catalog.write | `ProvidersController.activateAvailable` | `providers/providers.controller.ts` |
| `GET /admin/providers/price-watch` | providers.read | `ProvidersController.priceWatchState` | `providers/providers.controller.ts` |
| `PUT /admin/providers/price-watch` | providers.write | `ProvidersController.savePriceWatch` | `providers/providers.controller.ts` |
| `POST /admin/providers/price-watch/run` | providers.write + catalog.write | `ProvidersController.runPriceWatch` | `providers/providers.controller.ts` |
| `GET /admin/providers/catalog-import` | providers.read | `ProvidersController.catalogImportState` | `providers/providers.controller.ts` |
| `POST /admin/providers/catalog-import/run` | providers.write + catalog.write | `ProvidersController.runCatalogImport` | `providers/providers.controller.ts` |
| `POST /admin/providers/reloadly/census` | providers.read | `ProvidersController.runReloadlyCensus` | `providers/providers.controller.ts` |
| `POST /admin/providers/reloadly/link-giftcards` | providers.write | `ProvidersController.linkReloadlyGiftcards` | `providers/providers.controller.ts` |
| `POST /admin/providers/:id/test-order` | providers.write | `ProvidersController.testOrder` | `providers/providers.controller.ts` |
| `POST /admin/providers/fulfil/:orderItemId` | orders.retry | `ProvidersController.retry` | `providers/providers.controller.ts` |
| `GET /admin/providers/board` | providers.read | `SupplierBoardController.list` | `providers/supplier-board.controller.ts` |
| `GET /admin/providers/compare` | providers.read | `SupplierBoardController.compare` | `providers/supplier-board.controller.ts` |
| `GET /admin/providers/:id/overview` | providers.read | `SupplierBoardController.overview` | `providers/supplier-board.controller.ts` |
| `GET /admin/refunds` | payments.read | `RefundsController.findAll` | `refunds/refunds.controller.ts` |
| `POST /admin/refunds` | payments.refund | `RefundsController.request` | `refunds/refunds.controller.ts` |
| `POST /admin/refunds/:id/process` | payments.refund | `RefundsController.process` | `refunds/refunds.controller.ts` |
| `POST /admin/refunds/:id/reject` | payments.refund | `RefundsController.reject` | `refunds/refunds.controller.ts` |
| `GET /admin/reports/dashboard` | (صنف) reports.read | `ReportsController.dashboard` | `reports/reports.controller.ts` |
| `GET /admin/reports/revenue` | (صنف) reports.read | `ReportsController.revenue` | `reports/reports.controller.ts` |
| `GET /admin/reports/revenue/live` | (صنف) reports.read | `ReportsController.revenueLive` | `reports/reports.controller.ts` |
| `GET /admin/reports/profit` | (صنف) reports.read | `ReportsController.profit` | `reports/reports.controller.ts` |
| `GET /admin/reports/providers` | (صنف) reports.read | `ReportsController.providers` | `reports/reports.controller.ts` |
| `GET /admin/reports/providers/fulfilment` | (صنف) reports.read | `ReportsController.providerFulfilment` | `reports/reports.controller.ts` |
| `GET /admin/reports/products` | (صنف) reports.read | `ReportsController.products` | `reports/reports.controller.ts` |
| `GET /admin/reports/customers` | (صنف) reports.read | `ReportsController.customers` | `reports/reports.controller.ts` |
| `GET /admin/reports/currencies` | (صنف) reports.read | `ReportsController.currencies` | `reports/reports.controller.ts` |
| `GET /admin/reports/refunds` | (صنف) reports.read | `ReportsController.refunds` | `reports/reports.controller.ts` |
| `GET /admin/reports/failures` | (صنف) reports.read | `ReportsController.failures` | `reports/reports.controller.ts` |
| `GET /admin/reports/queues` | (صنف) reports.read | `ReportsController.queues` | `reports/reports.controller.ts` |
| `GET /admin/reports/trends` | (صنف) reports.read | `ReportsController.trends` | `reports/reports.controller.ts` |
| `GET /admin/reports/profitability` | (صنف) reports.read | `ReportsController.profitability` | `reports/reports.controller.ts` |
| `GET /admin/reports/providers/comparison` | (صنف) reports.read | `ReportsController.providerComparison` | `reports/reports.controller.ts` |
| `GET /admin/reports/customers/ltv` | (صنف) reports.read | `ReportsController.ltv` | `reports/reports.controller.ts` |
| `GET /admin/reports/failures/orders` | (صنف) reports.read | `ReportsController.failedOrders` | `reports/reports.controller.ts` |
| `GET /admin/reports/export/:report` | reports.read + reports.export | `ReportsController.export` | `reports/reports.controller.ts` |
| `GET /admin/reports/summary` | (صنف) reports.read | `ReportSummaryController.summary` | `reports/summary.controller.ts` |
| `GET /admin/reviews` | catalog.write | `ReviewsAdminController.list` | `reviews/reviews.controller.ts` |
| `PATCH /admin/reviews/:id` | catalog.write | `ReviewsAdminController.update` | `reviews/reviews.controller.ts` |
| `GET /roles` | (صنف) roles.manage | `RolesController.findAll` | `roles/roles.controller.ts` |
| `GET /roles/:id` | (صنف) roles.manage | `RolesController.findOne` | `roles/roles.controller.ts` |
| `POST /roles` | (صنف) roles.manage | `RolesController.create` | `roles/roles.controller.ts` |
| `PATCH /roles/:id` | (صنف) roles.manage | `RolesController.update` | `roles/roles.controller.ts` |
| `DELETE /roles/:id` | (صنف) roles.manage | `RolesController.remove` | `roles/roles.controller.ts` |
| `PUT /admin/shop/info` | settings.manage | `ShopAdminController.setInfo` | `shop/shop.controller.ts` |
| `GET /admin/staff-notifications` | (صنف) staff.notifications | `StaffNotificationsController.list` | `staff-notifications/staff-notifications.controller.ts` |
| `GET /admin/staff-notifications/prefs` | (صنف) staff.notifications | `StaffNotificationsController.prefs` | `staff-notifications/staff-notifications.controller.ts` |
| `PUT /admin/staff-notifications/prefs` | (صنف) staff.notifications | `StaffNotificationsController.setPrefs` | `staff-notifications/staff-notifications.controller.ts` |
| `POST /admin/staff-notifications/read-all` | (صنف) staff.notifications | `StaffNotificationsController.readAll` | `staff-notifications/staff-notifications.controller.ts` |
| `POST /admin/staff-notifications/:id/read` | (صنف) staff.notifications | `StaffNotificationsController.read` | `staff-notifications/staff-notifications.controller.ts` |
| `POST /admin/staff-notifications/:id/resolve` | (صنف) staff.notifications | `StaffNotificationsController.resolve` | `staff-notifications/staff-notifications.controller.ts` |
| `GET /admin/support/tickets` | users.write | `SupportAdminController.list` | `support/support.controller.ts` |
| `PATCH /admin/support/tickets/:id` | users.write | `SupportAdminController.update` | `support/support.controller.ts` |
| `POST /admin/uploads/logo` | settings.manage | `UploadsAdminController.logo` | `uploads/uploads.controller.ts` |
| `POST /admin/uploads/banner` | banners.manage | `UploadsAdminController.banner` | `uploads/uploads.controller.ts` |
| `GET /admin/usdt/config` | usdt.read | `UsdtAdminController.getConfig` | `usdt/usdt.controller.ts` |
| `PUT /admin/usdt/config` | usdt.manage | `UsdtAdminController.setConfig` | `usdt/usdt.controller.ts` |
| `GET /admin/usdt/orders` | usdt.read | `UsdtAdminController.list` | `usdt/usdt.controller.ts` |
| `GET /admin/usdt/orders/:id` | usdt.read | `UsdtAdminController.detail` | `usdt/usdt.controller.ts` |
| `GET /admin/usdt/orders/:id/proof` | usdt.read | `UsdtAdminController.receipt` | `usdt/usdt.controller.ts` |
| `POST /admin/usdt/orders/:id/approve` | usdt.manage | `UsdtAdminController.approve` | `usdt/usdt.controller.ts` |
| `POST /admin/usdt/orders/:id/complete` | usdt.manage | `UsdtAdminController.complete` | `usdt/usdt.controller.ts` |
| `POST /admin/usdt/orders/:id/reject` | usdt.manage | `UsdtAdminController.reject` | `usdt/usdt.controller.ts` |
| `GET /users` | users.read | `UsersController.findAll` | `users/users.controller.ts` |
| `GET /users/:id` | users.read | `UsersController.findOne` | `users/users.controller.ts` |
| `POST /users` | users.write | `UsersController.create` | `users/users.controller.ts` |
| `PATCH /users/:id` | users.write | `UsersController.update` | `users/users.controller.ts` |
| `PATCH /users/:id/block` | users.block | `UsersController.setBlocked` | `users/users.controller.ts` |
| `DELETE /users/:id` | users.write | `UsersController.remove` | `users/users.controller.ts` |
| `GET /admin/wallet/topups` | payments.read | `WalletTopupAdminController.list` | `wallet/topup/wallet-topup.controller.ts` |
| `GET /admin/wallet/topups/:id` | payments.read | `WalletTopupAdminController.detail` | `wallet/topup/wallet-topup.controller.ts` |
| `GET /admin/wallet/topups/:id/proof` | payments.read | `WalletTopupAdminController.receipt` | `wallet/topup/wallet-topup.controller.ts` |
| `POST /admin/wallet/topups/:id/approve` | orders.fulfil_manual | `WalletTopupAdminController.approve` | `wallet/topup/wallet-topup.controller.ts` |
| `POST /admin/wallet/topups/:id/reject` | orders.fulfil_manual | `WalletTopupAdminController.reject` | `wallet/topup/wallet-topup.controller.ts` |
| `GET /admin/wallet/topup-settings` | payments.read | `WalletTopupSettingsController.get` | `wallet/topup/wallet-topup.controller.ts` |
| `PUT /admin/wallet/topup-settings` | settings.manage | `WalletTopupSettingsController.set` | `wallet/topup/wallet-topup.controller.ts` |
| `POST /wallet/adjust` | wallet.adjust | `WalletController.adjust` | `wallet/wallet.controller.ts` |
## 5. الموردون

> **نطاق هذا القسم ومنهجيته**
> - المصدر: نسخة القراءة من الالتزام `a8565a1` (آخر دمج: #79 تصدير أسعار الشراء، وقبله #78 شراء بطاقات Reloadly، و#77 وضع التجربة).
> - طريقة التحقق: **قراءة ثابتة للكود فقط**. لم أتصل بأي مورّد (لا شراء، ولا قراءة رصيد، ولا كتالوج)، ولم أدخل قاعدة بيانات الإنتاج، ولم أشغّل الاختبارات (النسخة المدقَّقة بلا `node_modules`).
> - كل رقم أذكره منسوب إلى مصدره: ثابت في الكود، أو عدّ بالأمر `wc -l`/`grep -c`/`find`. ما يتطلب بيانات الإنتاج أو وثائق المورّد أو تشغيلًا فعليًا معلَّم بـ **«لم يمكن التحقق»**.
> - لم تُكشف أي مفاتيح أو رموز. تُذكر مواقع الخطر فقط.

---

### 5.1 البنية العامة لطبقة المورّدين (حقائق)

| العنصر | الموقع | الدور |
|---|---|---|
| عقد المحوّل | `apps/api/src/modules/providers/adapters/provider-adapter.interface.ts` | `ProviderAdapter`: `fulfil`، `checkStatus`، `getBalance`، `healthCheck` إلزامية؛ و`quote`، `quotesLivePrice`، `lookupByKey`، `verifyWebhook`، `parseWebhook` اختيارية؛ و`ProviderAdapterCatalog` (`searchCatalog`، `testOrder`) للربط من اللوحة |
| أساس HTTP | `adapters/base-http.adapter.ts` (`BaseHttpAdapter.request`، `toTransportFailure`، `toSubmitFailure`، `lookupFailed`) | المهلة بـ `AbortController`، وتصنيف الخطأ (`retryable`، `maybeExecuted`)، وتحويل المهلة أو 5xx بعد الإرسال إلى «غير مؤكد» |
| السجل | `provider-registry.service.ts` (`onModuleInit`، `credentialsFor`، `candidatesFor`) | قائمة **ثابتة في الكود** من 4 محوّلات: `FazerCardsAdapter`، `FoxReloadAdapter`، `GamesDropAdapter`، `ReloadlyAdapter`؛ وفك تشفير المفاتيح عند الطلب |
| المحرّك | `provider-engine.service.ts` (663 سطرًا بـ `wc -l`) | المطالبة بالبند، المقارنة اللحظية، الحدود، الإرسال، الاستعلام، التسليم، الفشل |
| الطابور | `modules/queues/processors/fulfilment.processor.ts` (`concurrency: 5`) | `fulfil-order`، `fulfil-item`، `poll-item`، `poll-pending` كل دقيقة |
| مهام الكتالوج | `modules/queues/processors/supplier-catalog.processor.ts` (`concurrency: 1`، `lockDuration` 5 دقائق) | `price-watch`، `bulk-catalog`، `intl-airtime`، `intl-airtime-gate`، `reloadly-giftcards` |
| الجداول | `apps/api/prisma/schema.prisma`: `Provider`، `ProductProvider`، `ProviderCall` | `providers.apiKeyEnc/apiSecretEnc` مشفّرة؛ `product_providers` فيها قيدا تفرّد `(productId, providerId)` و`(providerId, providerSku)`؛ `provider_calls.idempotencyKey` فريد |

حجم وحدة المورّدين: **45 ملف TypeScript و10,909 أسطر** (عددتها بـ `find … | wc -l`). ويوجد **48 ملف اختبار** يخص المورّدين في `apps/api/test` (عددتها بـ `find` وتصفية الأسماء)، لكنني لم أشغّلها.

**مسار الشراء الفعلي (حقيقة من الكود):**
1. عند تأكيد الدفع تُدفع مهمة `fulfil-order`. تتولّاها `FulfilmentProcessor.fulfilOrder`: تسلّم أولًا من مخزون الأكواد (`OrdersService.deliverFromStock`)، ثم تستدعي `ProviderEngine.fulfilItem` لكل بند حالته `PENDING/FAILED` وتسليم منتجه `AUTO_PROVIDER`.
2. تطالب `ProviderEngine.claim` (السطر 499) بالبند تحت قفل الطلب (`acquireLocks` / `LockRank.ORDER`) بتحديث مشروط `PENDING|FAILED → PROCESSING`، ولا تقبل إلا طلبًا مدفوعًا (`paidAt != null` وحالته في `OPEN_PAID_STATUSES`).
3. تُحسب قائمة المرشّحين: إمّا `ProviderRegistry.candidatesFor`، أي الروابط النشطة لمورّدين نشطين وسليمين مرتبة بـ `priority` ثم `providerCost`، وإمّا مورّد واحد إن كان هناك طلب مفتوح عند مورّد أو فرضه الموظف.
4. مع مرشّحَين أو أكثر يرتّبهم `LiveQuoteService.rank` بالسعر اللحظي (التفاصيل في 5.8).
5. لكل مرشّح تُطبَّق الحدود بالترتيب: حد سعر البيع للمورّد ذي السعر الثابت، ثم سقف الصرف اليومي، ثم حارس الرصيد في وضع التجربة. بعدها يُولَّد المفتاح بـ `supplierKey`، وتُرسل `submit`، ويُسجَّل الطلب في `provider_calls`.
6. إن جاء `DELIVERED` تُخزَّن النتائج مشفّرة في `order_results.valueEnc`. وإن جاء `PENDING` يبقى البند `PROCESSING` ويتابعه `poll-pending`. وإن جاء `FAILED` قابلًا لإعادة المحاولة يُجرَّب المرشّح التالي، وإن كان غير قابل يتوقف المرور على المرشّحين.
7. في النهاية يعيد `OrdersService.syncStatus` حالة الطلب من حالات بنوده.

---

### 5.2 GamesDrop — المورّد الرئيسي (محوّل حقيقي ومستعمل)

**الملف:** `adapters/gamesdrop.adapter.ts` (437 سطرًا). `code = 'gamesdrop'`، `quotesLivePrice = true`.

- **المصادقة:** ترويسة `Authorization` تحمل رمز المتجر كما هو بلا كلمة `Bearer`، في `GamesDropAdapter.headers`. الرمز مخزّن مشفّرًا في `providers.apiKeyEnc`. العنوان الافتراضي `https://partner.gamesdrop.io` (`DEFAULTS` في `provider-setup.service.ts`)، لكن المحوّل يقرأ `provider.baseUrl` من صف قاعدة البيانات.
- **النقاط المستعملة، وكلها `POST` ما عدا الرصيد:**
  - `/api/v1/offers/find-one`: السعر الحي والتوفر وتوافق البلد (`quote`، `quoteOffer`، `fulfil`، `requote`).
  - `/api/v1/offers/check-game-data`: التحقق من معرّف اللاعب قبل الشراء.
  - `/api/v1/offers/create-order`: الشراء، ويُرسل معه `transactionId = idempotencyKey` والسعر المسعَّر.
  - `/api/v1/offers/order-status`: بـ `orderId` أو بـ `transactionId` (البادئة `tx:`).
  - `/api/v1/offers/sync`: الكتالوج، 50 عرضًا للبحث وحتى 1000 للصفحة في الإحصاء.
  - `GET /api/v1/offers/balance`: الرصيد، ويُستعمل أيضًا كفحص صحة.
- **أنواع المنتجات:** شحن ألعاب مباشر بمعرّف لاعب أو خادم (`USER_ID_KEYS`، `SERVER_KEYS`، ومعها معرّف Bigo ومستخدم Telegram)، وبطاقات هدايا وأكواد، ومفاتيح ألعاب (`game-keys.ts`)، وبطاقات دول أخرى (`intl-cards.ts`). العرض التجريبي الموثّق رقمه `999` (`GAMESDROP_TEST_OFFER`).
- **إنشاء الطلب:**
  1. `find-one` بالكمية وبلد الحساب (`countryCode`، وافتراضيًا `MR`).
  2. رفض `countryCompatibility = 'blocked'` (`country_blocked`، غير قابل لإعادة المحاولة).
  3. `priceCheck`: لا شراء فوق `saleCeiling` (ما دفعه الزبون ناقص سنت، ورمزه `below_sale_price`) ولا فوق `maxUnitCost × 1.005` (رمزه `price_above_cost`).
  4. `check-game-data`: الرد `INVALID` يوقف الشراء (`invalid_player`).
  5. `create-order`. عند `WRONG_PRICE` يُعاد التسعير **مرة واحدة** ضمن الحدود نفسها.
- **متابعة الحالة:** `checkStatus` → `toOutcome`. الحالتان `COMPLETED/DELIVERED` تعطيان تسليمًا (المفتاح أو `fulfillmentItems`). وإن لم تحمل البيانات وكان `isReturnDataForCustomer` صحيحًا يبقى البند «قيد الانتظار»، وإلا تُسلَّم رسالة «تم الشحن مباشرة إلى الحساب». أمّا `CANCELED/FAILED/REFUND` ففشل غير قابل لإعادة المحاولة.
- **الأخطاء:** يلتقط `errorCode()` الأخطاء التي تصل بـ HTTP 200 في الحقل `error`. المهلة أو 5xx أو `SERVICE_UNAVAILABLE` عند `create-order` تتحول إلى `PENDING` بمرجع `tx:<key>`، ثم يُبحث عنها بـ `transactionId`. ورد `TRANSACTION_DUPLICATE` يعيد الطلب الأصلي (`byTransaction`).
- **مزامنة السعر والمخزون:** `PriceWatchService` (يوميًا) للمنتجات العادية، و`BulkCatalogService` (يوميًا من `/sync`) لقسمَي المفاتيح وبطاقات الدول، و`CatalogImportService` و`TrialCatalogService` لإضافة العروض الناقصة. التفاصيل في 5.7.
- **الرسوم:** الكود يعامل `price` من `find-one` كتكلفة كاملة، ولا يقرأ أي حقل رسوم. أمّا وجود رسوم إضافية عند GamesDrop فـ**لم يمكن التحقق** منه.
- **قيود المنطقة:** `countryCompatibility` لبلد الحساب. الحالتان `unverified` و`not_checked` **لا تمنعان الشراء**.
- **Webhooks:** لا يوجد. المتابعة بالاستعلام فقط.

**عيوب خاصة بـ GamesDrop (حقائق من الكود):**
1. **أي رفض من `create-order` غير قابل لإعادة المحاولة** (`fail(code, …, false)`)، ومنه على الأرجح نقص الرصيد، فيتوقف المحرّك ولا ينتقل إلى Reloadly حتى في بطاقات الهدايا المربوطة بالمورّدين. الاسم الفعلي لرمز نقص الرصيد عند GamesDrop **لم يمكن التحقق** منه.
2. **سياسة «غير موجود» مختلفة عن Reloadly:** بعد مهلة عند الإنشاء يُسأل `order-status` بـ `tx:`. إن ردّ `ORDER_NOT_FOUND` (بعد 20 ثانية على الأقل) يُعلَّم البند **فاشلًا فورًا**، بينما يبقيه Reloadly «غير مؤكد» حتى يحسمه موظف (`ProviderEngine.replay`). إن ظهر الطلب متأخرًا عند GamesDrop، ثم ضغط الموظف «إعادة المحاولة» مع مورّد آخر (`forceProviderId`) أو رتّبت المقارنة مورّدًا آخر أولًا، فقد يُشترى المنتج مرتين. الاحتمال منخفض لكنه موجود.
3. `testOrder` يستدعي `fulfil` الحقيقي على حساب الإنتاج بلا `maxUnitCost`. هل العرض `999` مجاني فعلًا؟ **لم يمكن التحقق** (الكود يعتمد على تعليق «documented test offer»).

---

### 5.3 Reloadly — رصيد الهاتف والباقات ورموز PIN وبطاقات الهدايا

**الملف:** `adapters/reloadly.adapter.ts` (827 سطرًا). `code = 'reloadly'`، `quotesLivePrice = true`.

- **المصادقة:** OAuth2 بنوع `client credentials`: المعرّف في `apiKey` والسري في `apiSecret` (مشفّران). يُطلب الرمز من `https://auth.reloadly.com/oauth/token` بـ `audience` منفصل لكل خدمة (`topups` و`giftcards`)، ويُحفظ في ذاكرة العملية (`tokens`) حتى قبل انتهائه بدقيقة (`TOKEN_MARGIN_MS`). عند رد 401 يُجدَّد مرة واحدة. **عناوين الخدمة ثابتة في الكود** (`SERVICES`) ولا تُقرأ من قاعدة البيانات، فلا يُرسَل الرمز إلى عنوان آخر. وضع `sandbox` يُضبط من `extraConfig.sandbox`.
- **نقاط الشحن (`topups`):** `GET /operators/{id}`، `GET /countries/{iso}`، `POST /topups` (مع `customIdentifier = idempotencyKey`)، `GET /topups/{id}/status`، `GET /topups/reports/transactions?customIdentifier=`، `GET /accounts/balance`، `GET /operators?…&includeBundles&includeData&includePin` (للمزامنة).
- **نقاط البطاقات (`giftcards`، دمج #78):** `GET /products/{id}`، `GET /products?size&page`، `POST /orders` (`customIdentifier`، و`senderName = 'Patron'`، و`recipientEmail` فقط إن ضبط المالك بريد المتجر)، `GET /orders/transactions/{id}/cards`، `GET /reports/transactions/{id}`، `GET /reports/transactions?customIdentifier=`.
- **رموز المنتج عند المورّد:** `operatorId:localAmount`، أو `operatorId:usd:amount`، أو `gc:productId:face[~tag]`.
- **التسعير والرسوم والعملات (حقيقة):**
  - الشحن بقيمة محلية: التكلفة = القيمة ÷ `op.fx.rate` + `fees.international` + `fees.internationalPercentage`، مقرّبة لأعلى إلى 4 خانات (`costNow`، `withFees`).
  - بطاقات الهدايا: `sender × (1 − discount%) + senderFee + sender × senderFeePercentage%` (`reloadly-census.ts › unitCost`، `giftCostFor`).
  - **حساب بغير الدولار يُرفض** (`bad_currency`).
- **الحدود:** `priceCheck` نفسها: سعر البيع، ثم التكلفة المتفق عليها × 1.005. للبطاقات يكون تجاوز التكلفة **قابلًا لإعادة المحاولة** لأن مورّدًا آخر قد يكون أرخص.
- **الحالات:**
  - `SUCCESSFUL` تسليم مع إيصال برقم العملية.
  - **رمز PIN بلا رمز في الرد لا يُسلَّم** (`guardPin`، بادئة `pin:`).
  - البطاقة لا تُسلَّم إلا مع **كل** رموزها (`giftCards`)، وإلا تبقى `PENDING` بمرجع `gc:<id>[:qN]`.
  - `FAILED/REFUNDED`: للشحن غير قابل لإعادة المحاولة، وللبطاقات قابل.
- **مقاومة التكرار:** يُكتشف `customIdentifier` المكرر بـ `isDuplicate()` بمطابقة الرمز أو النص. **الكود نفسه يعترف** بأن الصيغة «غير موثّقة بدقة». عند التكرار يُبحث في التقارير (`afterDuplicate`، `lookupByKey`: الشحن أولًا ثم البطاقات).
- **قيود المنطقة:**
  - رقم الهاتف يُطابَق مع بلد المشغّل (`nationalNumber`، وجدول `NATIONAL` لست دول).
  - **موريتانيا مستبعدة من رصيد الدول** (`EXCLUDED_COUNTRIES = {'MR'}` في `intl-airtime.ts`).
  - البطاقات تُطابَق بالدولة نفسها تمامًا (`reloadly-giftcards.ts › GiftLinker`)، لكن **لا يوجد فحص لإمكانية تفعيل البطاقة من موريتانيا**.
- **الكمية:** شحن الرصيد **قطعة واحدة لكل بند** (`quantity_unsupported`، فالأكثر يُسلَّم يدويًا). البطاقات تقبل كمية ≥ 1.

**ثلاثة مسارات منتجات Reloadly في المتجر:**

| المسار | الملف | التسليم | الجدولة |
|---|---|---|---|
| رصيد الهاتف للدول (`AIR-…`) | `intl-airtime.ts`، `intl-airtime.service.ts` | آلي | مزامنة يومية `13 4 * * *`، وبوابة الظهور `7,37 * * * *` |
| بطاقات Reloadly مورّدًا ثانيًا لمنتجات GamesDrop (#78) | `reloadly-giftcards.ts`، `reloadly-giftcards.service.ts` | آلي، بالمقارنة اللحظية مع GamesDrop | يوميًا `53 4 * * *`، وبعد الإقلاع بـ 20 دقيقة، وزر في اللوحة |
| بطاقات Reloadly في وضع التجربة (`RLG-…`، `trialOnly`) | `trial-gift-cards.ts`، `trial-catalog.service.ts` | **يدوي**: المالك يشتريها بيده من Reloadly | بعد الإقلاع بـ 25 دقيقة، ثم فحص كل 6 ساعات بفاصل لا يقل عن 20 ساعة |

**عيوب خاصة بـ Reloadly:**
1. **تعارض بعد #78:** تعليق `trial-gift-cards.ts` ما زال يقول إن «محوّل Reloadly يشتري رصيد الهاتف فقط ولا يعرف شراء البطاقات»، وبطاقات `RLG-…` ما زالت **تُسلَّم يدويًا** مع أن المحوّل صار يشتريها آليًا. هذا عمل يدوي يمكن أتمتته، ونص قديم مضلِّل.
2. **رموز PIN قد لا تُباع أبدًا:** يحجبها `PIN_HOLD = 'pin_unverified'` حتى يُسلَّم أول رمز حقيقي (`IntlAirtimeService.pinVerified`). لكن وضع التجربة يعدّها «غير متوفّر» (`trialUnavailable`) فلا تدخل السلة. لا تخرج من هذه الحلقة إلا بتدخل يدوي من المالك (إظهار المنتج بيده). لم أجد في الكود مسارًا آليًا للتحقق الأول.
3. **حارس الرصيد يقرأ رصيد خدمة الشحن فقط** (`/accounts/balance` على `topups`) حتى عند شراء البطاقات. هل للبطاقات محفظة مستقلة عند Reloadly؟ **لم يمكن التحقق**.
4. **رسم `senderFee` يُضاف لكل قطعة.** إن كان Reloadly يحسبه لكل طلب فالتكلفة مبالغ فيها، والخطأ هنا في الاتجاه الآمن. **لم يمكن التحقق**.

---

### 5.4 FazerCards — محوّل قديم غير مُختبر مع المورّد

**الملف:** `adapters/fazercards.adapter.ts` (123 سطرًا).

- **المصادقة:** `Authorization: Bearer <apiKey>`.
- **النقاط:** `POST /orders` (`idempotency_key`)، `GET /orders/{id}`، `GET /account/balance`، `GET /ping`.
- **Webhook:** `verifyWebhook` يتحقق بـ HMAC-SHA256 عبر الترويسة `x-fazer-signature` ومقارنة ثابتة الزمن، لكن **لا يوجد أي مسار HTTP يستدعيه** (كود ميت).
- **لا تسعير لحظي** (`quote` غير موجود)، فيُعتمد على `providerCost` المتفق عليه ويفحصه المحرّك قبل الإرسال فقط.
- تعليق الملف نفسه يقول: «response field names below reflect the integration spec. Verify against the sandbox before go-live». **لا دليل على أنه جُرّب مع المورّد الحقيقي.**
- ليس في `CONNECTABLE` (`dto/provider-setup.dto.ts`: `['gamesdrop', 'reloadly']`)، وتعرضه اللوحة كمورّد «قديم» (`legacy`) في `SupplierBoardService.board`.
- **خطر أمني:** `toOutcome` يعيد `raw: res` كاملًا، **وفيه الأكواد** (`codes`)، فيُحفظ في `provider_calls.responseBody` **بلا تشفير**، بخلاف GamesDrop وReloadly اللذين ينزعان الأكواد من `raw`.
- **البذرة:** `apps/api/src/bootstrap/db-seed.ts` ينشئ صفّي `fazercards` و`foxreload` بقيمة نائبة للمفتاح إن لم يُضبط متغير البيئة، وبـ `isActive` افتراضيًا `true`. تقول `render.yaml` إن «The first deploy already seeded». فوجود هذين الصفين في الإنتاج وحالتهما **لم يمكن التحقق** منهما. إن كانا موجودين ونشطين فإن `ProvidersService.runHealthChecks` يتصل بمضيفيهما كل دقيقتين بمفتاح نائب.

### 5.5 FoxReload — محوّل قديم غير مُختبر مع المورّد

**الملف:** `adapters/foxreload.adapter.ts` (132 سطرًا).

- **المصادقة:** توقيع HMAC-SHA256 لجسم الطلب بالترويستين `x-api-key` و`x-signature`. **إن غاب `apiSecret` يُستعمل `apiKey` نفسه مفتاحًا للتوقيع.** طلبات `GET` تُرسل بلا توقيع.
- **النقاط:** `POST /transactions` (`request_id`)، `GET /transactions/{id}`، `GET /account`، `GET /health`.
- يرجع `DELIVERED` **بإيصال فقط إن لم يجد `pin` ولا `serial`**، فقد يُعلَّم منتج كودي «مسلَّمًا» بلا كود.
- يشارك FazerCards العيوب نفسها: `raw: res` يحفظ `pin/serial` بلا تشفير في `provider_calls`، و`verifyWebhook` و`parseWebhook` كود ميت، ولا تسعير لحظي، ولم يُجرَّب مع المورّد.

### 5.6 موردون آخرون

لا يوجد محوّل خامس تحت `apps/api/src/modules/providers/adapters`. «مخزون الأكواد» (`CODE_POOL`، `deliverFromStock`) و«التسليم اليدوي» (`MANUAL`) طريقتا تسليم داخليتان، وليسا موردين. وتسمّي الوثائق Rewarble قسائمَ تأتي **عبر كتالوج GamesDrop** (`catalog-import.service.ts`، `AUTO_KEYS v3`)، وليس عبر محوّل مستقل.

---

### 5.7 مزامنة الأسعار والمخزون (حقائق)

| المهمة | الجدولة (UTC) | الملف والدالة | المورّد | ماذا تفعل |
|---|---|---|---|---|
| `provider-health` | `*/2 * * * *` | `providers.service.ts › runHealthChecks` | كل المورّدين النشطين | `healthCheck` ثم `getBalance`، وتحديث `isHealthy/balance`، وتنبيه `provider.low_balance` |
| `poll-pending` | `* * * * *` | `fulfilment.processor.ts › pollPending` | كل المورّدين | 50 بندًا في الدورة، بعد 20 ثانية من القبول وحتى 3 أيام |
| `price-watch` | `43 5 * * *` | `price-watch.service.ts › check` | **GamesDrop فقط** (`instanceof GamesDropAdapter`) | `find-one` لكل منتج مربوط، بتزامن 2، وتطبيق `followDecision` |
| `bulk-catalog` | `27 2 * * *` (وبعد الإقلاع بـ 8 دقائق) | `bulk-catalog.service.ts › run` | GamesDrop | قراءة الكتالوج كاملًا (حتى `ALL_PAGES = 150` صفحة × 1000)، وإيقاف ما نفد (`keyPaused`)، وإضافة دفعات المفاتيح وبطاقات الدول |
| `intl-airtime` و`intl-airtime-gate` | `13 4 * * *` و`7,37 * * * *` | `intl-airtime.service.ts › run` و`gate` | Reloadly للشحن | إضافة المشغّلين وتسعيرهم، وإظهار القسم أو حجبه بحسب الرصيد |
| `reloadly-giftcards` | `53 4 * * *` | `reloadly-giftcards.service.ts › runNow` | Reloadly للبطاقات | ربط البطاقات المطابقة وتحديث `providerCost` (حد الشراء) فقط |
| إضافة الكتالوج | مرة لكل علامة `AUTO_KEYS`، وبزر في اللوحة | `catalog-import.service.ts` | GamesDrop | حتى 500 منتج للدفعة، **ظاهرة وبشراء آلي**، بسعر = التكلفة × 1.10 |
| تعبئة وضع التجربة | بعد الإقلاع بـ 25 دقيقة، ثم كل 6 ساعات بفاصل 20 ساعة على الأقل | `trial-catalog.service.ts › fill` | GamesDrop وReloadly | حتى `MAX_IMPORT_BATCHES = 40` × 500 من GamesDrop، وكل بطاقات Reloadly يدويةً |
| إحصاء Reloadly | زر فقط | `reloadly-census.service.ts` | Reloadly | قراءة فقط ومقارنة مع GamesDrop |
| الفحص قبل الدفع | عند كل طلب | `supply-feasibility.service.ts › assertFeasible` | كل المورّدين | أسعار لحظية بمهلة كلية 7 ثوانٍ، ويُرفض الطلب فقط إن أجاب **كل** المورّدين جوابًا نهائيًا |

**قواعد السعر (من `price-follow.ts` و`supplier-pack.ts`):**
- منتج غير مجمّد: **إن ارتفع سعر المورّد يرتفع سعر البيع آليًا** بكل العملات بالنسبة نفسها، ليبقى هامش الربح السابق أو `FLOOR_MARGIN_PERCENT = 10` أو `minMarginPercent` (افتراضيًا 5)، أيها أكبر بحسب الحالة. **ولا يُخفَّض سعر البيع أبدًا.**
- منتج مجمّد (`metadata.priceLocked`): لا يتغير سعره. يتوقف البيع (`lockedStop`) إذا بلغت التكلفة سعر البيع، ويعود وحده عند نزولها.
- **إيقاف القفزة:** `BIG_JUMP = 3`. إذا قفزت التكلفة لأكثر من 3 أضعاف آخر تكلفة أو سعر البيع يُعلَّم المنتج `priceJumpStop` ويُوقَف بيعه.
- **حد الشراء:** `maxCost(cost, sell) = min(ceilCents(cost × 1.03), sell − 0.01)`. والحد المطبَّق عند الشراء `purchaseCap` (السطر 648) = `min(providerCost, unitPrice ÷ fxRate − 0.01)`.

**ملاحظات على المزامنة:**
- **رفع السعر الآلي بلا موافقة حتى ×2.99:** قفزة أقل من 3 أضعاف ترفع سعر الزبون بالنسبة نفسها دون انتظار المالك، فقد يرى الزبون السعر يتضاعف تقريبًا. هذا قرار تجاري موثّق من المالك في التعليقات، لكنه خطر على السمعة.
- **هامش قد يصل إلى سنت واحد:** يسمح `maxCost` و`saleCeiling` بالشراء حتى سعر البيع ناقص 0.01 دولار، وسعر البيع هنا لا يشمل رسوم الدفع (Bankily وغيره). فيمكن أن ينتهي الشراء الآلي بخسارة فعلية بعد الرسوم. وحتى منتجات وضع التجربة تكفيها تكلفة أقل من سعر البيع لتُباع (`trialSellable`: `cost < sell`) بلا حد أدنى للهامش.
- **`price-watch` يخص GamesDrop وحده.** أي مورّد جديد لن تُتابَع أسعاره آليًا ما لم تُكتب له خدمة خاصة.
- المزامنة يومية. وما يتغير بين دورتين يحرسه الفحص اللحظي عند الدفع وعند الشراء. وإذا تغيّر السعر بعد الدفع يفشل الشراء (`below_sale_price` أو `price_above_cost`)، فيذهب البند إلى المعالجة اليدوية، والزبون قد دفع.

---

### 5.8 هل يمكن ربط المنتج بعدة موردين واختيار الأرخص آليًا؟

**نعم، مع قيود (حقيقة):**
- القيد `@@unique([productId, providerId])` يسمح **برابط واحد لكل مورّد في المنتج الواحد**، وبعدد غير محدود من الموردين. أمّا القيد `@@unique([providerId, providerSku])` فيمنع ربط عرض المورّد نفسه بمنتجين، والحل الالتفافي لبطاقات Reloadly هو الوسم `~tag` (`parseGiftSku`).
- في `ProviderEngine.fulfilItem` (السطر 114): مع مرشّحَين أو أكثر، وبلا طلب مفتوح ولا مورّد مفروض، يُسأل كل مورّد عن سعره الآن عبر `LiveQuoteService.rank` → `rankByLiveCost`:
  - الأسئلة متوازية بحد 4 (`QUOTE_CONCURRENCY`)، بمهلة 5 ثوانٍ لكل مورّد (`QUOTE_TIMEOUT_MS`)، مع ذاكرة 60 ثانية للجواب النهائي و15 ثانية للخطأ.
  - الترتيب: من يناسب الحدّين من الأرخص إلى الأغلى، ثم من لم يُعرف سعره، ثم من تجاوز السعر أو أجاب بأن العرض غير متوفر.
  - إن لم يناسب أحد يبقى ترتيب `priority` الأصلي.
  - تُحفظ المقارنة مع طلب الشراء في `provider_calls.requestBody.liveQuotes` ومعها `chosen`.
- المورّد بلا تسعير لحظي (FazerCards، FoxReload) يُقارَن بتكلفته المتفق عليها.
- **الاستعمال الفعلي اليوم:** بطاقات الهدايا المربوطة بـ GamesDrop وReloadly (#78) تأخذ رابط Reloadly **بأولوية GamesDrop نفسها**، فيحسم السعر الحي. أمّا عدد المنتجات المربوطة بمورّدَين في الإنتاج فـ**لم يمكن التحقق** منه.

**حدود هذا الاختيار:**
- المقارنة بالسعر وحده. لا تحسب الرصيد المتاح، ولا نسبة النجاح التاريخية، ولا سرعة التسليم، ولا قيود المنطقة الإضافية.
- **إذا رفض المورّد الأرخص بلا قابلية لإعادة المحاولة** (مثل رفض `create-order` عند GamesDrop، أو `invalid_player`) **لا يُجرَّب الثاني**. هذا مقصود حين يكون معرّف اللاعب خاطئًا، لكنه يمنع التحول إلى المورّد الآخر حين ينقص الرصيد.
- لا يمكن ربط عرضين من المورّد نفسه بالمنتج نفسه، مثلًا عرض أمريكي وآخر عالمي من GamesDrop.

---

### 5.9 الحماية من الشراء المكرر (حقائق مع الأدلة)

| الطبقة | الدليل | ماذا تمنع |
|---|---|---|
| مطالبة ذرّية بالبند | `ProviderEngine.claim` (السطر 499): قفل الطلب، وتحديث شرطي `PENDING|FAILED → PROCESSING`، وطلب مدفوع فقط | عاملان أو «إعادة محاولة» يدوية بالتزامن |
| مفتاح ثابت لعدم التكرار | `supplierKey` (السطر 458): `sha256(itemId:providerId[:rN])` بأول 40 حرفًا، ولا يتجدد إلا بعد رفض صريح من المورّد أو إغلاق الموظف (`STAFF_CLOSED_CODE`) | شراء ثانٍ عند المورّد نفسه بعد مهلة |
| عدم التكرار عند المورّد | GamesDrop: `transactionId` و`TRANSACTION_DUPLICATE`؛ Reloadly: `customIdentifier` و`isDuplicate`؛ FazerCards: `idempotency_key`؛ FoxReload: `request_id` | إعادة الطلب نفسه، وهي **غير مُتحقَّق منها** عند FazerCards وFoxReload |
| «غير مؤكد» بدل الفشل | `BaseHttpAdapter.toSubmitFailure`، `unconfirmed()`، `replay` (السطر 257)، `lookupByKey` | الانتقال إلى مورّد آخر بعد مهلة أو 5xx |
| الطلب المفتوح عند مورّد | `openSupplierOrder` (السطر 441)، ورفض `SUPPLIER_ORDER_OPEN` في `retry` | الشراء من مورّد ثانٍ قبل حسم الأول |
| تسليم شرطي | `deliver` (السطر 528): البند ما زال `PROCESSING` والطلب مفتوح | تسليم مجموعتين من الأكواد |
| منع الاسترجاع أثناء الشراء | `refunds.service.ts › assertNothingInFlight` (`ITEM_IN_FLIGHT`) | أن يأخذ الزبون المال والكود معًا |
| فرادة السجل | `provider_calls.idempotencyKey @unique`، والرجوع إلى `null` عند `P2002` في `recordCall` | — |
| إغلاق يدوي موثّق | `OrdersService.closeSupplierOrder` (بعد `CLOSE_SUPPLIER_MIN_MINUTES`، مع سجل تدقيق) | — |

**الثغرات المتبقية:**
1. **التسليم اليدوي مسموح لبند ما زال `PROCESSING` عند المورّد** (`OrdersService.deliverManually`، الشرط `status in ['PENDING','PROCESSING','FAILED']`). إن سلّم الموظف يدويًا ثم سلّم المورّد لاحقًا، يرفض `deliver` إرفاق الأكواد ويكتفي بـ `logger.error`، فيُدفع ثمن المنتج مرتين. **لا يُرسل تنبيه للمالك**، ولا تُحفظ أكواد المورّد مشفّرة لأن `raw` لا يحملها، فلا تُسترجع إلا من لوحة المورّد. الخطورة: عالية ماليًا عند الحدوث.
2. سياسة `ORDER_NOT_FOUND` في GamesDrop (البند 2 في 5.2).
3. **تعطل العامل بين المطالبة والإرسال، أو بين رد المورّد والتسجيل:** يبقى البند `PROCESSING` بلا `fulfilledByProviderId`، فلا يتابعه `pollPending`، ويظهر في قائمة «معلّق عند المورّد» (`orders.service.ts` حول السطر 766). عند إعادة المحاولة يعيد المفتاح نفسه بنجاح عند المورّد نفسه، **لكن المقارنة اللحظية قد تختار مورّدًا آخر** لأن `openSupplierOrder` لا يجد سجلًا. الاحتمال منخفض.
4. سقف الصرف اليومي غير ذرّي (`spentToday` ثم الإرسال، بتزامن 5)، فقد يُتجاوز بقليل. ويحسب `spentToday` كل سطر `fulfil` ناجحًا، ومنه أسطر `replay` الجديدة، فقد يُعدّ الشراء نفسه مرتين ويُستنفد السقف مبكرًا. هذا في الاتجاه الآمن.

---

### 5.10 حارس الرصيد، والسقف اليومي، والصحة

- **حارس الرصيد عند الشراء** (`ProviderEngine.balanceShortfall`، السطر 287): **لا يعمل إلا ما دام وضع التجربة مفعّلًا، أو كان المنتج ممّا فتحه وضع التجربة** (`trialOpened`). شرطه أن لا تتجاوز التكلفة 50% من الرصيد الحي (`BALANCE_SHARE = 0.5`، والقراءة بمهلة 5 ثوانٍ)، وإن تعذرت القراءة فالرصيد المحفوظ إن كان عمره أقل من 30 دقيقة (`STORED_BALANCE_MAX_AGE_MS`) وبالدولار. وإلا فلا شراء آلي.
  - **تناقض في التعليق:** تعليق الدالة يقول «خلال 6 ساعات» والثابت 30 دقيقة.
  - **بعد إطفاء وضع التجربة لا يُفحص الرصيد قبل الشراء** إلا عبر رفض المورّد نفسه. ولـ Reloadly للشحن فقط توجد بوابة ظهور كل نصف ساعة (`airtimeGate`: رصيد ≥ 10 دولارات، `MIN_BALANCE_USD`؛ وحجب القطعة إن تجاوزت نصف الرصيد، `COST_HOLD`). **أمّا GamesDrop فلا بوابة رصيد له**، وكل ما يوجد تنبيه `lowBalanceAlert`.
- **السقف اليومي:** `extraConfig.dailyLimit` يُطبَّق في `fulfilItem` (السطر 166) بالمبالغ المسجَّلة في `provider_calls`. عند بلوغه ينتقل البند إلى المورّد التالي، أو إلى التسليم اليدوي.
- **الصحة:** فحص كل دقيقتين. المهلة أو 5xx تعلّم المورّد `isHealthy = false` (`apply`، `noteProviderFailure`)، **فيُستبعد من كل الطلبات الجديدة حتى الفحص التالي**. وإن لم يبقَ غيره يفشل البند بـ `no_provider` ويذهب إلى المعالجة اليدوية، بدل أن ينتظر دقيقتين. عند GamesDrop وReloadly يستدعي الفحص `getBalance` مرتين (مرة داخل `healthCheck` ومرة بعده)، أي 1,440 استدعاء رصيد يوميًا لكل مورّد: 720 فحصًا في اليوم × استدعاءان (محسوبة من الجدولة لا من سجل فعلي).

### 5.11 بدائل التسليم اليدوي (حقائق)

- **فشل كل المورّدين** (`all_providers_failed`، `no_provider`، `daily_limit`، `balance_guard`، `below_sale_price`…): يصير البند `FAILED`، ثم يُشتق الطلب `FAILED` ويصدر حدث `order.failed` عبر الـ outbox. **لا إعادة محاولة آلية لاحقة:** المعالج لا يرمي خطأً عند الفشل، فلا تعمل محاولات BullMQ الثلاث (`FULFILMENT_JOB_OPTS`) إلا عند استثناء.
- بعدها يختار الموظف واحدًا من ثلاثة: «إعادة المحاولة» (`POST admin/providers/fulfil/:orderItemId`، بصلاحية `orders.retry`، مع إمكان فرض مورّد)، أو التسليم اليدوي (`deliverManually`)، أو الاسترجاع.
- **بند عالق:** «المورّد أكّد عدم التنفيذ» (`closeSupplierOrder`) ثم إعادة الشراء أو الاسترجاع. المتابعة الآلية تتوقف بعد 3 أيام (`POLL_FOR_MS`)، ويبقى البند في قائمة «معلّق عند المورّد».
- **يدوي بالتصميم:** بطاقات Reloadly في وضع التجربة (`RLG-…`)، وشحن Reloadly بكمية أكثر من 1، ومنتجات `MANUAL`، ومنتجات `CODE_POOL` حين ينفد المخزون.

### 5.12 وضع التجربة والاستيراد (`store.trial_show_all`)

- **مفعّل في الإنتاج بترحيل بيانات:** `apps/api/prisma/migrations/20261218210000_store_trial_show_all/migration.sql` يُدخل `enabled: true` إن لم يكن الإعداد موجودًا. حالته الآن في الإنتاج **لم يمكن التحقق** منها.
- **ماذا يفعل** (`modules/catalog/trial-mode.ts`):
  - يُظهر المنتجات المخفية آليًا بعلامات `TRIAL_FLAGS` العشر (`airtimeHeld`، `gamesdropDraft`، `trialOnly`، `keyPaused`…) ما لم تحمل `ownerHidden`.
  - ما يحمل علامة من `UNAVAILABLE_FLAGS` يظهر «غير متوفّر» ولا يدخل السلة.
  - ما عدا ذلك يُباع إن كانت تكلفته المعروفة أقل من سعر البيع (`trialSellable`).
- **إضافات دائمة:** أثناء الوضع يضيف `TrialCatalogService.importGamesDrop` حتى 40 دفعة × 500 = **20,000 منتج GamesDrop في التشغيل الواحد** (حد من الكود)، ظاهرة وبالشراء الآلي، **وتبقى بعد إطفاء الوضع**. ويرفع `BulkCatalogService` سقفه اليومي إلى `TRIAL_PER_RUN = 100,000`. العدد الفعلي المضاف **لم يمكن التحقق** منه.
- **حارس رصيد إضافي** يعمل في `fulfilItem` ما دام الوضع مفعّلًا (5.10).
- **الخطر:** الوضع يفتح للشراء الحقيقي منتجات لم يراجعها المالك (مثل مسودات `gamesdropDraft`) بهامش قد يقل عن 1%. والإطفاء لا يخفي ما أُضيف من GamesDrop.

### 5.13 Webhooks

**لا يوجد أي Webhook وارد من المورّدين** (حقيقة). لا يوجد مسار تحت `providers`. والمتحكم الوحيد للـ Webhooks هو `payments.controller.ts` (Stripe). دالتا `verifyWebhook` و`parseWebhook` في FazerCards وFoxReload كود ميت. المتابعة كلها بالاستعلام كل دقيقة، فيتأخر التسليم غير الفوري حتى دقيقة، مع حمل استعلامات ثابت.

### 5.14 الاسترداد والتسويات مع المورّد

- **لا يوجد استرداد عند المورّد عبر API**، ولا إلغاء طلب. الاسترجاع للزبون يتم داخليًا (محفظة أو بوابة) في `refunds.service.ts`، ولا يُستدعى المورّد.
- **لا تسوية آلية** بين `provider_calls` وكشف حساب المورّد أو رصيده. لا تُكتشف حالة `REFUND` أو `REFUNDED` التي قد تطرأ عند المورّد **بعد** التسليم، لأن المتابعة تتوقف عند التسليم.
- **التكلفة الفعلية لا تصل إلى الطلب:** `order_items.unitCost` يُجمَّد عند التسعير من `providerCost` (`quotes.service.ts`، `unitCostBase = planned.providerCost`)، و`providerCost` **حد الشراء الأقصى** (التكلفة × 1.03 أو سعر البيع − 0.01)، لا التكلفة الحقيقية. أمّا التكلفة الحقيقية فتُحفظ فقط في `provider_calls.responseBody.unitPrice`. النتيجة: **تقارير الربح تعتمد تكلفة مقدَّرة بالزيادة، لا تكلفة فعلية** (التفاصيل في القسم 6).
- `provider_calls` تُحفظ للأبد (`retention.service.ts`)، فهي أساس جيد لتسوية لاحقة.

### 5.15 الأخطاء وإعادة المحاولة (ملخص)

- التصنيف في `ProviderHttpError`:
  - `retryable` لـ 5xx و429 وأخطاء النقل.
  - `maybeExecuted` لـ 5xx أو المهلة أو الانقطاع بعد الإرسال.
  - `NOT_SENT_CODES` (`ECONNREFUSED`…) تعني أن الطلب لم يُرسل يقينًا.
- **إعادة محاولة داخل المحوّل:** فقط إعادة تسعير `WRONG_PRICE` في GamesDrop، وتجديد رمز Reloadly عند 401. إعادة المحاولة بين المورّدين يتولاها المحرّك. ولا توجد إعادة محاولة مؤجلة بعد الفشل.
- `withRetry` (`catalog-census.service.ts`) لقراءات الكتالوج فقط.
- الحقل `providers.maxRetries` موجود في الجدول ويُعرض في `findAll`، **لكن الكود لا يستعمله** (لم أجد له استعمالًا بـ `grep`).
- `BaseHttpAdapter.redact` معرَّفة **وغير مستعملة**. الحماية الفعلية أن المحوّلات لا تضع الأسرار في `raw`، وFazerCards وFoxReload يخالفان ذلك.

### 5.16 الرسوم وقيود المناطق (ملخص)

| المورّد | الرسوم المحسوبة | تحويل العملة | قيود المنطقة |
|---|---|---|---|
| GamesDrop | لا شيء بخلاف `price` (رسوم إضافية: لم يمكن التحقق) | دولار فقط (`quote` يرفض غير الدولار) | `countryCompatibility` لبلد الحساب (`MR`)، و`blocked` يمنع الشراء |
| Reloadly للشحن | `fees.international` + `internationalPercentage` | `op.fx.rate` للقيم المحلية | رقم الهاتف يطابق بلد المشغّل، وموريتانيا مستبعدة |
| Reloadly للبطاقات | `discountPercentage`، `senderFee`، `senderFeePercentage` | الخريطة الثابتة أو `recipientCurrencyToSenderCurrencyExchangeRate` | مطابقة الدولة تمامًا، بلا فحص للتفعيل من موريتانيا |
| FazerCards وFoxReload | لا شيء | لا شيء | لا شيء |

رسوم وسائل الدفع المحلية **غير داخلة** في أي حساب لتكلفة المورّد.

---

### 5.17 سهولة إضافة Bulk Epin وG2Bulk

**ما يجب على أي محوّل جديد (حقيقة من العقد والكود):**
1. صنف يرث `BaseHttpAdapter` ويطبّق `ProviderAdapter`:
   - `code`.
   - `fulfil` (**آمنة عند الاستدعاء مرتين بالمفتاح نفسه**).
   - `checkStatus`.
   - `getBalance` (بالدولار، وإلا فشل حارس الرصيد).
   - `healthCheck`.
   - ويُستحسن معها `quote` و`quotesLivePrice` و`lookupByKey`.
   - و`searchCatalog` و`testOrder` (`ProviderAdapterCatalog`) لربط المنتجات من اللوحة.
2. على المحوّل أن يضع `order_id` في `raw`، لأن `ProviderEngine.pollItem` يقرأ `responseBody.order_id ?? txn_id`، وأن يضع فيه `unitPrice` لحساب الصرف اليومي، و**ألا يضع فيه أي كود**.
3. تسجيله في **ثلاثة أماكن ثابتة في الكود:**
   - `ProviderRegistry.onModuleInit` (القائمة).
   - `providers.module.ts` (مصفوفة `providers`).
   - `CONNECTABLE` في `dto/provider-setup.dto.ts`، ومعه `DEFAULTS` في `provider-setup.service.ts`، و`NEEDS_SECRET` إن احتاج مفتاحًا سريًا.
4. **واجهة الربط في اللوحة خاصة بكل مورّد** (`apps/admin/components/suppliers/SupplierTools.tsx`: `GamesDropConnect` و`ReloadlyConnect`، 1178 سطرًا)، فيلزم مكوّن جديد.
5. **لا شيء آلي للكتالوج والأسعار:** `PriceWatchService` و`CatalogImportService` و`BulkCatalogService` و`TrialCatalogService` و`CatalogCensusService` مقيدة بـ GamesDrop (`instanceof GamesDropAdapter` أو `code: 'gamesdrop'`)، وخدمات Reloadly مكتوبة له خصيصًا. فلا استيراد ولا متابعة أسعار ولا مقارنة إلا بخدمات جديدة، أو بتعميم الموجودة على واجهة كتالوج مشتركة.

**تقدير الجهد (اقتراح):**

| العمل | الجهد |
|---|---|
| محوّل شراء فقط، بربط يدوي لكل منتج: محوّل، واختبارات وحدة على نمط `gamesdrop.adapter.spec.ts`، وتسجيل، وبطاقة ربط في اللوحة | **M** (3–5 أيام لكل مورّد) |
| تكافؤ مع GamesDrop: استيراد، ومتابعة أسعار، ومطابقة مع الموردين الآخرين للمقارنة | **L** (2–3 أسابيع لكل مورّد) |
| تعميم خدمات الكتالوج على واجهة مشتركة أولًا (يقلل جهد كل مورّد لاحق) | **L** |

**مجاهيل لم أبحثها (حسب التعليمات):**
- وثائق API لكل من Bulk Epin وG2Bulk.
- طريقة المصادقة.
- وجود مفتاح عدم تكرار وبحث به (**هذا شرط أساسي للأمان**).
- وجود بيئة sandbox.
- عملة الحساب.
- حدود المعدل.
- وجود Webhooks.
- صيغة تسليم الأكواد.
- القيود الجغرافية لموريتانيا.

---

### 5.18 الاختبارات

- **48 ملف اختبار** يخص المورّدين (عدد بـ `find`)، منها:
  - `test/unit/provider-engine.spec.ts`: 49 سطرًا فيها `it(` أو `test(` بعدّ `grep -c`.
  - `reloadly.adapter.spec.ts`: 41.
  - `live-quote.spec.ts`: 33.
  - `reloadly-giftcards.adapter.spec.ts`: 25.
  - `gamesdrop.adapter.spec.ts`: 22.
  - `test/integration/provider-failure.spec.ts`: 14.
  - `test/resilience/provider-outage.spec.ts`: 9.
  - `reloadly-giftcards.engine.spec.ts`: 5 فقط لتكامل #78 مع المحرّك.
- **لم أشغّل أيًّا منها.** لذلك فنجاحها الآن **لم يمكن التحقق** منه.
- **لا توجد اختبارات عقد ضد الموردين الحقيقيين أو بيئة sandbox.** المحوّلات مختبرة بأجوبة مصطنعة مكتوبة من فهم المطوّر للوثائق.

---

### 5.19 حقائق مقابل اقتراحات (خلاصة)

**حقائق مؤكدة من الكود:**
- محرّك مستقل عن المورّد.
- مفتاح ثابت لعدم التكرار.
- «غير مؤكد» بدل الانتقال إلى مورّد آخر بعد المهلة.
- مقارنة لحظية تختار الأرخص.
- حدّا الشراء: ما دفعه الزبون، والتكلفة المتفق عليها.
- فحص قبل الدفع.
- لا Webhooks.
- لا تسوية.
- محوّلان قديمان غير مُختبرين يحفظان الأكواد بلا تشفير.
- حارس الرصيد مرتبط بوضع التجربة.
- `unitCost` في الطلب هو الحد لا التكلفة الفعلية.
- خدمات الكتالوج مقيدة بـ GamesDrop.

**اقتراحات (ليست منفَّذة):** في جدول الخطة أدناه وفي ملخص الرد.

---

### 5.20 جدول الميزات

| الميزة | الحالة | الدليل (ملف/دالة) | المشكلة | الخطورة | الأولوية |
|---|---|---|---|---|---|
| محرّك الشراء المستقل عن المورّد | مكتمل | `provider-engine.service.ts › fulfilItem`، `submit`، `apply` | الخدمات المحيطة (أسعار، استيراد) ليست مستقلة عن المورّد | منخفضة | P2 |
| محوّل GamesDrop | مكتمل ومستعمل | `adapters/gamesdrop.adapter.ts › fulfil`، `createOrder`، `checkStatus` | رفض `create-order` (منه نقص الرصيد غالبًا) غير قابل لإعادة المحاولة فلا ينتقل إلى مورّد آخر؛ و`ORDER_NOT_FOUND` بعد المهلة يُفشل البند فورًا | متوسطة | P1 |
| شحن Reloadly (رصيد وباقات) | مكتمل | `adapters/reloadly.adapter.ts › fulfil`، `costNow`، `lookupByKey` | كشف التكرار بصيغة غير موثّقة (`isDuplicate`)؛ قطعة واحدة لكل بند | متوسطة | P2 |
| رموز PIN من Reloadly | جزئي ومعطَّل عمليًا | `guardPin`، `intl-airtime.ts › PIN_HOLD`، `IntlAirtimeService.pinVerified` | محجوبة حتى أول تسليم حقيقي، ولا مسار آلي لأول تسليم | متوسطة | P2 |
| بطاقات Reloadly مورّدًا ثانيًا (#78) | مكتمل حديثًا | `reloadly.adapter.ts › fulfilGift`، `reloadly-giftcards.service.ts` | 5 اختبارات فقط للتكامل مع المحرّك؛ حارس الرصيد يقرأ رصيد الشحن | متوسطة | P1 |
| بطاقات Reloadly في وضع التجربة (`RLG-`) | يدوي | `trial-catalog.service.ts › create` (`delivery: MANUAL`) | يدوية رغم أن المحوّل صار يشتريها؛ تعليق قديم مضلِّل في `trial-gift-cards.ts` | متوسطة (عمل يدوي) | P1 |
| محوّل FazerCards | وهمي (كود حسب المواصفات، لم يُجرَّب) | `adapters/fazercards.adapter.ts` | يحفظ الأكواد بلا تشفير في `provider_calls`؛ مسجَّل في السجل؛ صف البذرة قد يكون نشطًا | عالية إن فُعّل | P1 (إزالة أو تعطيل) |
| محوّل FoxReload | وهمي | `adapters/foxreload.adapter.ts` | كالسابق، ويسلّم «إيصالًا» بلا كود، ويوقّع بـ `apiKey` إن غاب السري | عالية إن فُعّل | P1 |
| Webhooks المورّدين | مفقود | لا مسار؛ `verifyWebhook` كود ميت | متابعة بالاستعلام فقط | منخفضة | P3 |
| تعدد الموردين واختيار الأرخص | مكتمل (بقيود) | `live-quote.service.ts › rank`، `live-quote.ts › rankByLiveCost` | سعر فقط؛ رابط واحد لكل مورّد؛ الرفض غير القابل لإعادة المحاولة يوقف الانتقال | متوسطة | P2 |
| الفحص قبل الدفع | مكتمل | `supply-feasibility.service.ts › assertFeasible` | يقبل الطلب إن لم يُجب المورّد؛ التحويل اليدوي قد يتأخر ساعات فيتغير السعر | منخفضة | P2 |
| عدم التكرار والطلب المفتوح | مكتمل | `claim`، `supplierKey`، `openSupplierOrder`، `replay` | ثغرات طرفية (5.9: البند 3) | منخفضة | P2 |
| التسليم اليدوي أثناء الشراء | خطر | `orders.service.ts › deliverManually` | مسموح لبند `PROCESSING`، فيُدفع ثمنه مرتين بلا تنبيه، والأكواد لا تُحفظ | عالية | **P0** |
| حارس الرصيد | جزئي | `provider-engine.service.ts › balanceShortfall` | لا يعمل إلا في وضع التجربة؛ تعليق 6 ساعات مقابل ثابت 30 دقيقة؛ لا بوابة رصيد لـ GamesDrop | متوسطة | P1 |
| السقف اليومي | مكتمل | `fulfilItem` (`dailyLimit`)، `spentToday` | غير ذرّي؛ قد يعدّ الشراء نفسه مرتين | منخفضة | P3 |
| فحص الصحة | مكتمل | `providers.service.ts › runHealthChecks` | مهلة واحدة تستبعد المورّد دقيقتين وتُفشل الطلبات؛ `getBalance` مكرر | متوسطة | P2 |
| متابعة الطلبات المعلّقة | مكتمل | `fulfilment.processor.ts › pollPending` | تتوقف بعد 3 أيام، وتبقى القائمة للموظف | منخفضة | P3 |
| متابعة أسعار GamesDrop ورفعها | مكتمل | `price-watch.service.ts`، `price-follow.ts › followDecision` | رفع آلي حتى ×2.99 بلا موافقة؛ هامش قد يصل إلى سنت | عالية تجاريًا | P1 |
| مزامنة رصيد Reloadly للدول | مكتمل | `intl-airtime.service.ts › run`، `gate` | — | منخفضة | — |
| الاستيراد الجماعي ووضع التجربة | مكتمل وخطر | `catalog-import.service.ts`، `trial-catalog.service.ts`، `bulk-catalog.service.ts`، الترحيل `20261218210000_store_trial_show_all` | مفعّل بترحيل؛ آلاف المنتجات ظاهرة بشراء آلي تبقى بعد الإطفاء؛ `trialSellable` بلا حد أدنى للهامش | عالية | **P0** (قرار قبل الإطلاق) |
| الاسترداد والتسوية مع المورّد | مفقود | لا كود | لا تسوية مع كشف المورّد؛ لا اكتشاف لاسترجاع بعد التسليم | متوسطة | P1 |
| تسجيل التكلفة الفعلية | جزئي | `quotes.service.ts` (`unitCostBase = providerCost`)؛ `provider_calls.responseBody.unitPrice` | `order_items.unitCost` هو الحد لا التكلفة الحقيقية | عالية (محاسبة) | P1 |
| تدوير المفاتيح | مكتمل | `providers.controller.ts › rotateKey`، `provider-setup.service.ts › connect` | `rotateKey` بلا DTO للتحقق | منخفضة | P3 |
| تصدير أسعار الشراء (#79) | مكتمل | `price-export.service.ts`، `price-export.controller.ts` | لم أراجعه بعمق | — | — |
| قابلية إضافة مورّد جديد | جزئي | `provider-registry.service.ts`، `dto/provider-setup.dto.ts › CONNECTABLE`، `SupplierTools.tsx` | الشراء سهل؛ الكتالوج والأسعار والواجهة مقيدة بالموردين الحاليين | متوسطة | P2 |
| توثيق القرار (ADR 002) | قديم | `docs/adr/002-provider-engine-strategy.md` | يصف مفتاحًا من `attemptCount` (غير صحيح الآن) ويقول «engine contains no provider names» بينما الخدمات المحيطة تسمّيهم | منخفضة | P3 |

---

### 5.21 التقييم: **68 / 100**

| المحور | الوزن | الدرجة | التفسير |
|---|---|---|---|
| سلامة المال في مسار الشراء | 30 | 25 | المطالبة الذرّية، والمفتاح الثابت، و«غير مؤكد» بدل الانتقال إلى مورّد آخر، وحدّا الشراء، والتسليم الشرطي، ومنع الاسترجاع أثناء الشراء: كلها ممتازة. خُصمت الدرجات بسبب التسليم اليدوي أثناء الشراء بلا تنبيه، وسياسة `ORDER_NOT_FOUND` في GamesDrop، وعدم ذرّية السقف |
| جودة المحوّلات الحقيقية (GamesDrop، Reloadly) | 20 | 16 | معالجة دقيقة للحالات والتكرار والأسعار. خُصم لعدم إمكان الانتقال إلى مورّد آخر عند رفض الإنشاء، ولكشف تكرار بصيغة غير موثّقة، ولرموز PIN المعطّلة عمليًا |
| المحوّلات القديمة | 5 | 1 | FazerCards وFoxReload غير مُختبرين، ويحفظان الأكواد بلا تشفير، وما زالا مسجَّلين |
| التسعير والمزامنة | 15 | 9 | فحص قبل الدفع وعند الشراء، ومتابعة يومية، وإيقاف عند قفزة السعر. خُصم للرفع الآلي الكبير، والهامش الذي قد يصل إلى سنت، وعدم احتساب رسوم الدفع، وكون المتابعة لـ GamesDrop وحده |
| التسوية والاسترداد مع المورّد وWebhooks | 10 | 3 | لا تسوية، ولا Webhooks، والتكلفة الفعلية لا تصل إلى الطلب |
| قابلية التوسع لمورّد جديد | 10 | 6 | عقد واضح وسجل، لكن خدمات الكتالوج والواجهة مقيدة بالموردين الحاليين |
| الاختبارات والتوثيق | 10 | 8 | 48 ملف اختبار مع تغطية واسعة للمحرّك والمحوّلين الحقيقيين (لم أشغّلها)، لكن لا توجد اختبارات عقد مع الموردين أو بيئة sandbox، وADR 002 قديم |

مخاطر وضع التجربة المفعّل بترحيل محسوبة ضمن محورَي «التسعير والمزامنة» و«سلامة المال».

المجموع: 25 + 16 + 1 + 9 + 3 + 6 + 8 = **68**.

**الحكم:** طبقة الشراء نفسها من أقوى أجزاء المشروع وأكثرها حذرًا ماليًا. الضعف حولها: التسوية والمحاسبة الفعلية، والمحوّلات القديمة، وسياسات التسعير الآلي والاستيراد الجماعي في وضع التجربة. هذه تحتاج قرار المالك قبل الإطلاق.
## 6. التسعير والمحاسبة

> **نطاق هذا القسم ومصدره:** قراءة الكود فقط في الإيداع `a8565a1` (المسار `apps/api` أساسًا). لم تُشغَّل الاختبارات (لا توجد `node_modules` في نسخة التدقيق)، ولم تُقرأ قاعدة بيانات الإنتاج ولا إعدادات Northflank الحية (الاستضافة الفعلية). كل رقم أدناه مأخوذ من الكود نفسه (ثوابت أو قيم افتراضية)، لا من بيانات تشغيل. ما لم يمكن التأكد منه موسوم بـ «لم يمكن التحقق».

### 6.1 الحقائق الأساسية (مُتحقَّق منها في الكود)

| البند | القيمة/السلوك | الدليل |
|---|---|---|
| عملة الأساس | `USD` (من `BASE_CURRENCY`، والقيمة في `render.yaml` هي `USD`) | `apps/api/src/config/configuration.ts`، `render.yaml` |
| سعر البيع المخزّن | `Product.sellPrice` بعملة الأساس، و`ProductPrice` سعر ثابت اختياري لكل عملة (مثل MRU) | `apps/api/prisma/schema.prisma` (`Product`, `ProductPrice`) |
| التكلفة المرجعية | `Product.costPrice` (مرجعية)، و`ProductProvider.providerCost` لكل مورّد | `schema.prisma` |
| مدة العرض المجمّد (Quote) | 15 دقيقة (`QUOTE_TTL_MINUTES = 15`) | `apps/api/src/modules/orders/quotes.service.ts` |
| هامش الأمان عند الشراء من المورّد | سنت واحد بعملة الأساس (`SALE_MARGIN = 0.01`) | `providers/provider-engine.service.ts` → `purchaseCap` |
| تسامح السعر عند المورّد | 0.5% فوق التكلفة المتفق عليها (`maxUnitCost * 1.005`) | `adapters/gamesdrop.adapter.ts` و`adapters/reloadly.adapter.ts` → `priceCheck` |
| فحص توفّر المورّد قبل قبول الطلب | مهلة 7 ثوانٍ (`FEASIBILITY_DEADLINE_MS`)، وعمر الجواب المقبول للرفض 10 ثوانٍ (`FRESH_MS`) | `providers/supply-feasibility.service.ts` |
| تغيّر سعر الصرف «المريب» | أكثر من 15%: اليدوي يطلب تأكيدًا (`BIG_CHANGE`)، والآلي يُحفظ غير مفعّل | `fx/fx.service.ts` → `recordRate` |
| صلاحية سعر الصرف | الآلي 180 دقيقة، اليدوي 7 أيام (`FRESH_MINUTES`) | `fx/fx.service.ts` |
| ذاكرة سعر الصرف داخل العملية | 5 ثوانٍ (`RATE_CACHE_MS`) | `catalog/pricing.service.ts` |
| متابعة أسعار المورّد | يوميًا `43 5 * * *` (UTC)، حد الربح الأدنى الافتراضي 5%، الربح المستهدف عند الجهل 10%، القفزة الموقِفة ×3 | `queues/processors/supplier-catalog.processor.ts`، `providers/price-watch.ts`، `providers/price-follow.ts` |
| مزامنة سعر الصرف الآلية | كل ساعة `0 * * * *` **فقط إن ضُبط `FX_FEED_URL`** — وهو غير موجود في `render.yaml`، فالأرجح أن الأسعار يدوية من المالك (لم يمكن التحقق من إعدادات لوحة Northflank) | `queues/queues.module.ts`، `fx/fx.service.ts` → `syncFromFeed` |
| مطابقة المحافظ | يوميًا `0 4 * * *` على المحافظ التي تحرّكت آخر 48 ساعة فقط | `queues/queues.module.ts`، `wallet/wallet.service.ts` → `findDrift` |

### 6.2 كيف يُحسب سعر الزبون (المسار الفعلي)

المصدر الوحيد: `PricingService.priceLoadedProduct` و`priceProduct` في `apps/api/src/modules/catalog/pricing.service.ts`.

1. **سعر ثابت بالعملة (override)** إن وُجد `ProductPrice` مفعّل لعملة الزبون: يُطبَّق عليه خصم المنتج (`discountPercent`) ثم التقريب، ويُحسب مقابله بالدولار بقسمته على سعر الصرف الحالي. **لا يُطبَّق عليه هامش الصرف** (`fxMarkup`).
2. **وإلا تحويل آلي:** `sellPrice × rate × markup × (1 − discount%)` ثم تقريب العملة (`decimals`، `roundingMode`، `roundingStep`). الهامش `currency.fx_markup_percent` من `system_settings` (الافتراضي 0%) ولا يُطبَّق على عملة الأساس.
3. **العرض المجمّد:** `QuotesService.create` يجمّد المجموع والخصم وسعر الصرف (`fxRate`, `fxRateId`) وتكلفة كل بند (`unitCostBase`) و`totalCostBase`، ثم `OrdersService.createFromQuote` ينسخها حرفيًا إلى الطلب (لا إعادة حساب). استهلاك العرض شرطي (`updateMany` على `ACTIVE`) فلا يُنشأ طلبان من عرض واحد.
4. **الكوبون:** لا يتجاوز هامش الطلب (`subtotal − totalCostBase × rate`)، ويُرفض بـ `COUPON_NO_MARGIN` إن لم يبقَ هامش. استهلاكه داخل معاملة الطلب بزيادة شرطية في SQL (`redeemCoupon`) ويُعاد عند إلغاء طلب غير مدفوع.
5. **الضريبة والرسوم:** صفر ثابت في الكود (`taxAmount = ZERO()`, `fees = ZERO()`)؛ قيود `CHECK` في قاعدة البيانات تضمن `total = subtotal − discount + fees + taxAmount`.

**ملاحظة صحيحة التصميم:** المبالغ تُحسب بـ `Prisma.Decimal` في مسار التسعير والطلب والدفع، وقيود `CHECK` في `prisma/migrations/20260720000000_init/migration.sql` (`orders_total_consistent`, `order_items_line_total_consistent`, `payments_refund_within_amount`, `wallet_transactions_ledger_consistent`, `wallets_balance_non_negative`) تمنع أرقامًا غير متسقة على مستوى القاعدة.

### 6.3 التكلفة الحقيقية (المورّد + الرسوم + الصرف)

**ما يُحسب فعلًا:**
- **التكلفة المجمّدة في العرض** = `providerCost` لأول مورّد حسب `priority` (مفعّل وسليم)، وإلا `costPrice` (`quotes.service.ts` → `priceItemOrThrow`: `const unitCostBase = planned ? planned.providerCost : product.costPrice`). هذه **ليست** أرخص تكلفة حية، بل تكلفة المورّد ذي الأولوية.
- **سقف الشراء** `purchaseCap` (`provider-engine.service.ts`): `maxUnitCost = min(providerCost, unitPrice ÷ fxRate − 0.01)`، و`saleCeiling = unitPrice ÷ fxRate − 0.01`. المحوّلات ترفض الشراء إن تجاوز السعر الحي `saleCeiling` أو `maxUnitCost × 1.005`.
- **رسوم Reloadly محسوبة:** رصيد الهاتف عبر `withFees` (رسم ثابت `international` + نسبة `internationalPercentage`) و`costNow`؛ بطاقات الهدايا عبر `unitCost` في `providers/reloadly-census.ts` (خصم `discountPercentage` + `senderFee` + `senderFeePercentage`). يُرفض أي حساب بعملة غير الدولار (`bad_currency`).
- **GamesDrop:** السعر الحي من `find-one` قبل `create-order`، ويُعاد التسعير مرة واحدة عند `WRONG_PRICE` (`adapters/gamesdrop.adapter.ts`).
- **FazerCards وFoxReload:** لا سعر حي (`quotesLivePrice` غير مفعّل)؛ يُكتفى بمقارنة `providerCost` الثابت بـ `saleCeiling` داخل المحرّك، والمحوّل نفسه لا يرسل `maxUnitCost` إلى المورّد. تعليق الملف نفسه يقول إن أسماء الحقول «تحتاج تحقّقًا مع sandbox» (`adapters/fazercards.adapter.ts`).
- **اختيار الأرخص:** مع مورّدَين فأكثر يُرتَّب المرشحون بالسعر الحي (`LiveQuoteService.rank`)، وتُحفظ المقارنة في `provider_calls.requestBody.liveQuotes`.

**ما لا يُحسب (عيوب):**
1. **التكلفة المسجّلة في الطلب لا تُحدَّث بالتكلفة الفعلية.** `OrderItem.unitCost` يُنسخ من العرض ولا يُكتب بعده أبدًا (بحث `unitCost` في الكود: الكتابة الوحيدة في `orders.service.ts` → `createFromQuote`). السعر الذي دفعه المورّد فعلًا محفوظ فقط داخل JSON في `provider_calls.responseBody.unitPrice`. النتيجة: كل تقارير الربح (`reports/summary.service.ts`، `insights/insights.service.ts`، `maintenance/rollup.service.ts`) تقيس **ربحًا تقديريًا** لا فعليًا. إذا اشترى المحرّك من مورّد احتياطي أغلى (failover) أو بسعر حي أعلى من `providerCost`، لا يظهر الفرق.
2. **رسوم تمويل رصيد المورّد غير ممثّلة:** لا يوجد في الكود أي حقل لتكلفة شحن رصيد GamesDrop/Reloadly (رسوم تحويل، فرق شراء USDT/دولار، رسوم بنكية). البحث عن `fundingFee|paymentFee|gatewayFee|processing fee` لم يجد شيئًا.
3. **رسوم وسائل الدفع غير ممثّلة:** تحويلات Bankily/Masrvi وما يماثلها تُسجَّل بقيمة الطلب كاملة؛ لا خصم لرسوم الاستلام إن وُجدت (لم يمكن التحقق من وجود رسوم فعلية على حسابات المالك).
4. **فرق الصرف عند التسوية:** هامش `fx_markup_percent` هو الأداة الوحيدة لتغطية فرق الصرف، وقيمته الافتراضية 0%، ولا يُطبَّق على الأسعار الثابتة بالأوقية (MRU) أصلًا. قيمته في الإنتاج: لم يمكن التحقق.
5. **عملة المنتج الافتراضية `SAR`** في `Product.currency @default("SAR")` بينما كل الحساب بالدولار؛ الحقل يبدو غير مستعمل في التسعير لكنه مضلِّل لأي مطوّر لاحق (منخفض).

### 6.4 الربح

- **ربح الطلب في لوحة الطلبات:** `marginBase = Σ (unitPrice ÷ fxRate − unitCost) × quantity` في `orders.service.ts` (قائمة الطلبات للموظفين). **يتجاهل خصم الكوبون** (يستعمل `unitPrice` قبل الكوبون) فيُظهر ربحًا أعلى من الحقيقي في الطلبات ذات الكوبون.
- **تقرير الأرباح** (`reports/summary.service.ts` + `reports/sales-sql.ts`): الإيراد = `totalBase − max(المسترجع، قيمة البنود الفاشلة/الملغاة)`، والتكلفة = `Σ unitCost × quantity` للبنود غير الفاشلة/المسترجعة/الملغاة.
- **عيب مؤكَّد — خسارة الاسترجاع بعد التسليم تختفي من التقرير:** الاسترجاع الكامل لطلب مكتمل يقلب حالته إلى `REFUNDED` (مسموح في `order-state.machine.ts`: `COMPLETED: ['REFUNDED']`) ويقلب بنوده `DELIVERED → REFUNDED` (`refunds.service.ts` → `process`). شرط `PAID_ORDER` في `sales-sql.ts` يستبعد الطلبات `REFUNDED` كليًا، و`COUNTED_ITEM` يستبعد البنود `REFUNDED`. فتكلفة المورّد التي دُفعت فعلًا لكود سُلِّم ثم أُعيد ماله **لا تظهر في أي رقم**، و`losses.total` لا يحسب إلا البيع تحت التكلفة («the only real loss» في التعليق). الربح المعروض أعلى من الحقيقي بقدر هذه التكاليف. اختبار `test/integration/report-summary.spec.ts` يغطي الاسترجاع الجزئي والبنود الفاشلة فقط، لا هذه الحالة.
- **العمولات لا تُخصم من الربح:** لا أي إشارة إلى `commission` في `reports/` ولا `insights/`. الربح المعروض قبل عمولات المندوبين.
- **الاسترجاعات تغيّر أرقام الأيام الماضية:** `NET_REVENUE` يطرح كل استرجاع منفَّذ من يوم الدفع مهما تأخّر تاريخ الاسترجاع، بينما `losses.refunds` يُحسب بتاريخ `processedAt`. رقم «إيراد أمس» قد يتغيّر غدًا، والنافذتان غير متسقتين (متوسط).

### 6.5 أسعار العملاء والمندوبين والجملة

- **سعر واحد للجميع:** لا يوجد في المخطط ولا في `PricingService` أي سعر حسب نوع الزبون أو شريحة. البحث عن `wholesale|reseller|priceTier|tierPrice|agentPrice` لم يجد إلا وسمًا نصيًا `'جملة'` ضمن `SUGGESTED_TAGS` في `apps/admin/app/(app)/customers/[id]/page.tsx` (وسم وصفي بلا أثر على السعر). **أسعار الجملة/الموزّعين غير موجودة (مفقودة).**
- **المندوبون (`agents`):** لا سعر خاص؛ عمولة على الزبائن المحالين. القاعدة `PERCENT` (≤ 100%، يُتحقق في `agents.service.ts`) أو `FIXED` (≤ قيمة الطلب الصافية) في `agents/commission-rules.ts` → `commissionAmount`. **تُحسب على الإيراد الصافي لا على الهامش**، ولا سقف يربطها بالربح: نسبة 10% على منتج هامشه 5% = بيع بخسارة دون أي تحذير.
- دورة العمولة: `PENDING → EARNED` (عند `COMPLETED`) → `PAID`، و`VOID` أو `clawback` ظاهر عند الاسترجاع (`plan` في `commission-rules.ts`)، وعمولة واحدة لكل طلب (`commissions.orderId @unique`). الإحالة الذاتية بالحساب نفسه ممنوعة (`referrals.ts` → `applyReferral`, `agentForOrder`) لكن مندوبًا بحساب ثانٍ (رقم واتساب آخر) لا يُكتشف.
- **الكوبونات:** مقيّدة بالهامش كما سبق، ولكل زبون مرة واحدة افتراضيًا (`maxUsesPerUser @default(1)`).

### 6.6 تحديث الأسعار (من ومتى)

| المصدر | من | الحماية | الدليل |
|---|---|---|---|
| تعديل منتج | موظف بصلاحيتي `catalog.write` و`catalog.pricing` معًا | `assertNotAtLoss` يرفض `sellPrice` (بعد الخصم) أقل من `costPrice`؛ يُسجَّل تدقيق before/after | `catalog/catalog.controller.ts`، `catalog/products.service.ts` → `update` |
| تعديل جماعي | `catalog.pricing` | — (لم أراجع تفاصيله) | `admin-tools/admin-tools.controller.ts` → `bulk-price` |
| متابعة سعر المورّد (آلي) | المهمة اليومية `PRICE_WATCH` | يرفع كل الأسعار بالنسبة نفسها ولا يخفّض؛ التجميد `metadata.priceLocked` يوقف البيع إن بلغت التكلفة سعر البيع؛ قفزة ×3 توقف البيع وتنبّه | `providers/price-follow.ts`، `providers/price-watch.service.ts` |
| سعر الصرف | المالك يدويًا (أو التغذية إن ضُبطت) | تأكيد فوق 15%، سجل append-only | `fx/fx.service.ts` |

ملاحظات:
- `assertNotAtLoss` يقارن مع `costPrice` فقط، **لا مع `providerCost`** ولا مع الأسعار الثابتة بالعملات (سعر MRU ثابت تحت التكلفة لا يُرفض عند الحفظ؛ تلتقطه متابعة الأسعار اليومية بسبب `fx` فقط إن كان المنتج غير مجمّد).
- `price-follow.ts` يحسب بأرقام JavaScript عشرية (`number`) لا `Prisma.Decimal`، مخالفًا قاعدة `patron-payment-guardian` («never JS floats for money math»). التقريب لأعلى يخفّف الخطر، لكنه مخالفة صريحة (منخفض–متوسط).
- لا يوجد فحص «سعر صرف قديم» عند التسعير: `getRate` يتحقق من `expiresAt` فقط؛ `findStale` يكتب سجل خطأ في المهمة الساعية ولا يوقف البيع ولا ينبّه المالك في صندوقه (بحسب ما قرأت في `maintenance.processor.ts`).

### 6.7 رصيد المورّد

- فحص الصحة كل دقيقتين يقرأ الرصيد ويحفظه في `Provider.balance` وينبّه إن نزل عن `lowBalanceAlert` (`providers/providers.service.ts`).
- سقف يومي اختياري لكل مورّد `extraConfig.dailyLimit`، والمصروف اليومي يُحسب من `provider_calls` (`spentToday`).
- في وضع التجربة لا يُشترى ما تتجاوز تكلفته 50% من الرصيد (`BALANCE_SHARE = 0.5`، `balanceShortfall`).
- **مفقود:** لا مطابقة بين ما سجّلناه من مشتريات وكشف حساب المورّد (لا وحدة reconciliation للمورّدين؛ كلمة `reconcil` لا تظهر إلا في مطابقة المحافظ). لا تقرير «رصيد المورّد في بداية/نهاية اليوم مقابل المشتريات».

### 6.8 دفتر المحفظة والقيود

- **أنواع الحركات** (`WalletTxnType`): `TOPUP`, `ORDER_PAYMENT`, `REFUND`, `ADMIN_ADJUSTMENT`, `CASHBACK` (الأخير غير مستعمل في الكود الذي قرأته).
- **المحفظة لكل عملة** (`@@unique([userId, currencyCode])`)؛ لا تحويل بين العملات.
- **كل تغيير يمرّ عبر `WalletService.post`:** قفل المحفظة (`acquireLocks` رتبة `WALLET`)، قراءة الرصيد، رفض الرصيد السالب، تحديث الرصيد، وإنشاء حركة بـ `balanceBefore/balanceAfter`. قيود القاعدة تضمن الاتساق والرصيد غير السالب.
- **append-only بالاتفاق لا بالقاعدة:** لا يوجد trigger أو `REVOKE UPDATE/DELETE` على `wallet_transactions` في أي ترحيل. أي كود مستقبلي يستطيع تعديل الحركات.
- **المطابقة:** `findDrift` يوميًا على آخر 48 ساعة ويكتب `logger.error` فقط (لا إشعار للمالك ولا تصحيح). `findDriftFull` («weekly job» بحسب التعليق) **غير مجدول** في أي مكان.
- **التعديل اليدوي `POST /wallet/adjust`** (`wallet.controller.ts`، صلاحية `wallet.adjust` — يملكها دور `finance` و`super_admin`، لا `admin`):
  - **بلا `Idempotency-Key`**: ضغط مزدوج من عميل غير لوحة الإدارة يضيف مرتين (لوحة الإدارة تمنع ذلك بحالة `busy` فقط، ولا تعيد محاولة POST تلقائيًا — `apps/admin/lib/api.ts` → `fetchWaking`).
  - **لا منع لتعديل الموظف رصيده هو** (لا مقارنة `actorId` مع `userId`)، بخلاف شحن المحفظة الذي يمنعه.
  - المبلغ `number` من الـ DTO (أقصى 4 منازل) لا نص عشري.
  - يُسجَّل تدقيق `wallet.adjust` والسبب إلزامي (3–500 حرف).

### 6.9 الاسترداد والتسويات المالية

المصدر: `apps/api/src/modules/refunds/refunds.service.ts`.
- مرحلتان: `request` ثم `process` (أو `reject`). الطلب تحت قفل الطلب، ومجموع الاسترجاعات غير المرفوضة ≤ إجمالي الطلب.
- يستخدم **سعر صرف الطلب المجمّد** لـ `amountBase` (لا ربح/خسارة صرف على الزبون).
- دفع بالمحفظة → يُعاد إلى المحفظة إجباريًا. تحويل يدوي → يتطلب رقم تحويل الإرجاع (`REFUND_REFERENCE_REQUIRED`) أو يُعاد للمحفظة. Stripe → يُستدعى بمفتاح عدم تكرار `refund.id`.
- لا استرجاع كامل وبند عند المورّد (`ITEM_IN_FLIGHT`)، و`deliver()` يرفض تسليم كود لطلب مسترجع.
- الأقفال بترتيب ADR 010/013 (`wallet → order → payment → refund`)، وقفل المحفظة يؤخذ دائمًا حتى لاسترجاع البطاقة.
- **عيوب:**
  1. **لا فصل للمهام:** الصلاحية نفسها `payments.refund` تطلب وتنفّذ، فيمكن لشخص واحد أن يطلب وينفّذ في ثوانٍ. لا منع لموظف من استرجاع طلبه هو إلى محفظته.
  2. **دفعات مكررة بلا مسار تسوية:** الدفعة الثانية لطلب مدفوع تُنحّى `FAILED` بـ `duplicate_payment` وتظهر في `/admin/orders/attention` → `duplicatePayments` (`orders.service.ts`)، لكن خدمة الاسترجاع ترفضها (تطلب دفعة `CAPTURED`)، ولا يوجد endpoint «تمّت إعادتها» — فإعادة المال تتم خارج النظام بلا قيد، وتبقى الدفعة في قائمة التنبيه بلا حدّ (العدّ يشمل كل ما حدث تاريخيًا).
  3. **طلبا استرجاع جزئي متطابقان** (ضغط مزدوج على endpoint بلا `Idempotency-Key`) يُنشئان طلبين ما داما ضمن الإجمالي؛ لا يخرج المال إلا بالتنفيذ، فالخطر محدود لكنه يربك.

### 6.10 المطابقة والتقارير (reports)

- `reports/summary.service.ts` → `summary`: الإيراد والتكلفة والربح يوميًا، «النقد الذي وصلك اليوم» لكل تطبيق دفع، المحفظة منفصلة (`walletUsed`) وليست نقدًا، و**شحن المحفظة مستبعد من الإيراد والربح** ويظهر سطرًا مستقلًا `kind: 'topup'` بمبلغه المحلي ومقابله بالدولار بسعر يوم الموافقة. هذا صحيح محاسبيًا (الإيراد يُعترف به عند البيع).
- **عيب — «النقد حسب الوسيلة» ليس نقدًا إجماليًا:** `cashByMethod` يأخذ `NET_REVENUE` للطلبات المدفوعة اليوم (بعد طرح الاسترجاعات وقيمة البنود الفاشلة)، فلا يطابق كشف Bankily/Masrvi حرفيًا: طلب دُفع بتحويل اليوم ثم أُعيد ماله إلى المحفظة ينقص من «نقد Bankily» رغم أن المال وصل فعلًا إلى التطبيق. والاسترجاعات اليدوية التي خرجت من تطبيق ما لا تظهر كـ«نقد خارج» لذلك التطبيق.
- عمليات USDT لا تدخل أي تقرير (`usdt` لا يظهر في `reports/` ولا `insights/`)؛ القسم معطّل افتراضيًا.

### 6.11 سلامة الحسابات (الأقفال وعدم التكرار)

- **ترتيب الأقفال:** `common/locking/lock-order.ts` → `acquireLocks` يرتّب حسب الرتبة ثم المعرّف، ويغطي `wallets`, `orders`, `payments`, `refunds`. اختبار `test/resilience/lock-ordering.spec.ts` موجود (لم يُشغَّل هنا). استثناء صغير: `wallet-topup.service.ts` → `approve` يقفل صف `wallet_topups` بعد المحفظة بقفل محلي خارج `LockRank` (مخالف لنص ADR 013 «extend LockRank» لكن الترتيب نفسه ثابت فلا تعارض حاليًا).
- **عدم التكرار (`@Idempotent()`)** مطبّق فقط على: `POST /orders` (من العرض)، `POST /payments`، `POST /wallet/topups`، `POST /usdt/...`. **غير مطبّق** على: `POST /wallet/adjust`، `POST /refunds` و`/refunds/:id/process`، `POST /admin/payments/:id/approve|reject`. الأخيرة محمية بانتقالات حالة شرطية (فلا تكرار مالي فعلي في الموافقة والتنفيذ)، أما `wallet/adjust` فغير محمي.
- **الشراء من المورّد:** مفتاح ثابت لكل (بند، مورّد) `supplierKey`، استيلاء شرطي `claim` تحت قفل الطلب، لا شراء من مورّد ثانٍ ما دام طلب مفتوح عند الأول (`openSupplierOrder`)، والمهلة/5xx تُعامل «غير مؤكد» لا فشلًا. هذا تصميم جيد ضد الشراء المكرر.

### 6.12 جدول ميزات التسعير والمحاسبة

| الميزة | الحالة | الدليل (ملف/دالة) | المشكلة | الخطورة | الأولوية P0-P3 |
|---|---|---|---|---|---|
| تسعير متعدد العملات مع سعر ثابت وخصم وتقريب | مكتملة | `catalog/pricing.service.ts` → `priceLoadedProduct` | هامش الصرف 0% افتراضيًا ولا يُطبَّق على الأسعار الثابتة | منخفضة | P2 |
| عرض مجمّد 15 دقيقة (سعر/صرف/تكلفة) | مكتملة | `orders/quotes.service.ts` → `create`؛ `orders.service.ts` → `createFromQuote` | — | — | — |
| فحص توفر المورّد قبل الدفع | مكتملة | `providers/supply-feasibility.service.ts` → `assertFeasible` | يُقبل الطلب إن لم يجب المورّد خلال 7 ث (مقصود) | منخفضة | P3 |
| سقف الشراء من المورّد | مكتملة | `provider-engine.service.ts` → `purchaseCap` | لا يحسب حصة الكوبون؛ شراء من مورّد احتياطي أغلى + كوبون قد يبيع بخسارة صغيرة | متوسطة | P2 |
| التكلفة الفعلية في الطلب | جزئية | `OrderItem.unitCost` يُكتب مرة في `createFromQuote` فقط | لا تُحدَّث بالسعر المدفوع فعلًا (`provider_calls.responseBody.unitPrice`) → الربح تقديري | عالية | P1 |
| رسوم المورّد (Reloadly) | مكتملة | `reloadly.adapter.ts` → `withFees`؛ `reloadly-census.ts` → `unitCost` | — | — | — |
| رسوم التمويل والدفع | مفقودة | لا كود | التكلفة الحقيقية لا تشمل شحن رصيد المورّد ولا رسوم الاستلام | متوسطة | P2 |
| تقرير الربح | جزئية | `reports/summary.service.ts`، `reports/sales-sql.ts` | تكلفة الطلبات المسلّمة ثم المسترجعة تختفي؛ العمولات غير مخصومة؛ الاسترجاع يغيّر الأيام الماضية | عالية | P1 |
| ربح الطلب في قائمة الطلبات | جزئية | `orders.service.ts` → `marginBase` | يتجاهل خصم الكوبون | منخفضة | P2 |
| أسعار الجملة/الموزّعين | مفقودة | لا نموذج ولا كود | لا شرائح أسعار | متوسطة (تجاريًا) | P2 |
| عمولات المندوبين | مكتملة | `agents/commission-rules.ts` → `plan`, `commissionAmount` | على الإيراد لا الهامش، بلا سقف ربحي | متوسطة | P2 |
| متابعة أسعار المورّد الآلية | مكتملة | `providers/price-follow.ts`، `price-watch.service.ts` | حساب بأرقام عشرية JS | منخفضة | P3 |
| أسعار الصرف append-only مع تأكيد 15% | مكتملة | `fx/fx.service.ts` → `recordRate` | لا إيقاف/تنبيه للمالك عند سعر قديم | متوسطة | P2 |
| رصيد المورّد وتنبيه انخفاضه | مكتملة | `providers/providers.service.ts` | لا مطابقة مع كشف المورّد | متوسطة | P2 |
| دفتر المحفظة | مكتملة | `wallet/wallet.service.ts` → `post` + قيود CHECK | append-only بالاتفاق فقط (لا trigger) | متوسطة | P2 |
| مطابقة المحافظ | جزئية | `wallet.service.ts` → `findDrift`؛ `maintenance.processor.ts` | 48 ساعة فقط، سجل خطأ دون إشعار، `findDriftFull` غير مجدول | متوسطة | P1 |
| تعديل الرصيد اليدوي | جزئية | `wallet.controller.ts` → `adjust` | بلا Idempotency، بلا منع للتعديل الذاتي | عالية (داخلية) | P1 |
| الاسترداد | مكتملة | `refunds/refunds.service.ts` → `request`, `process` | لا فصل مهام، لا منع للاسترجاع الذاتي | متوسطة | P1 |
| تسوية الدفعات المكررة | جزئية | `orders.service.ts` → `duplicatePayments` | لا مسار لتسجيل إعادة المال، تبقى في التنبيهات | متوسطة | P1 |
| النقد حسب وسيلة الدفع | جزئية | `summary.service.ts` → `cashByMethod` | صافٍ لا إجمالي، لا يطابق كشف التطبيق | متوسطة | P2 |

### 6.13 التقييم: **66 / 100**

**التفسير:** الأساس الهندسي للمال قوي جدًا (Decimal، عرض مجمّد، قيود CHECK، ترتيب أقفال موثّق باختبار، حراسة الشراء من المورّد، كوبون محدود بالهامش، دفتر محفظة مع `balanceBefore/After`) ويستحق وحده ~85. لكن **المحاسبة الإدارية** — أي الأرقام التي يتخذ بها المالك قراراته — ضعيفة: الربح تقديري لا فعلي، خسائر الاسترجاع بعد التسليم مخفية، العمولات غير مخصومة، لا رسوم تمويل، لا مطابقة مع المورّدين، ولا أسعار جملة. هذه تخصم نحو 20 نقطة.

---

## 7. الدفع

### 7.1 وسائل الدفع الحالية (حقائق من الكود)

| الوسيلة | الحالة في الكود | متى تظهر للزبون | الدليل |
|---|---|---|---|
| تحويل يدوي (`MANUAL`) عبر تطبيقات/بنوك كل دولة مع إيصال | مكتملة ومفعّلة | حين يوجد حساب واحد على الأقل `enabled` وله رقم، ويُعرض للزبون فقط حسابات الدول المفعّلة في «الدول والأسواق» (`servedMarkets`) | `payments/gateways/manual.gateway.ts`، `payments.service.ts` → `manualInstructions` |
| المحفظة (`WALLET`) | مكتملة | دائمًا؛ المتجر يخفيها إن كان الرصيد أقل من المبلغ (`apps/storefront/lib/payments.ts` → `useUsableMethods`) | `payments.service.ts` → `payFromWallet` |
| شحن المحفظة بتحويل يدوي | مكتملة | مفعّل افتراضيًا (`enabled: true`)، حدود افتراضية مثل MRU 100–50000، USD 5–500، 3 طلبات مفتوحة، انتهاء بعد 48 ساعة (قيم احتياطية؛ المحفوظ في الإنتاج: لم يمكن التحقق) | `wallet/topup/topup-rules.ts`، `wallet-topup.service.ts` |
| بطاقة (`STRIPE`) عبر Stripe Checkout | الكود موجود ومخفي | تظهر فقط إن ضُبط `STRIPE_SECRET_KEY` (`isEnabled`). المتغير غير موجود في `render.yaml`؛ قيمته في لوحة Northflank: لم يمكن التحقق | `payments/gateways/stripe.gateway.ts` |
| USDT (بيع USDT، لا دفع للطلبات) | مكتمل ومعطّل افتراضيًا | `enabled: false`، وتفعيله لأول مرة يتطلب `legalApproval: true` | `usdt/usdt-rules.ts`، `usdt/usdt-config.service.ts` |
| `MOYASAR`, `TAP` | وهمية (قيم في `enum PaymentGateway` فقط) | لا محوّل لهما في `GatewayRegistry` | `schema.prisma`، `gateways/gateway.registry.ts` |

**Visa/Mastercard غير مفعّلة** في الواقع العملي: المسار الوحيد للبطاقات هو Stripe، ويحتاج حساب تاجر ومفاتيح من المالك. لم يمكن التحقق من دعم Stripe للأوقية MRU أو للتجار في موريتانيا؛ قائمة `ZERO_DECIMAL` في المحوّل لا تذكر MRU (تُعامل بمنزلتين).

### 7.2 التحقق من المعاملات

**التحويل اليدوي** (`payments.service.ts`):
1. `initiate` ينشئ دفعة `INITIATED` بمبلغ الطلب من الخادم (لا مبلغ من العميل؛ `InitiatePaymentDto` لا يحوي مبلغًا).
2. `attachProof`: صورة إيصال إلزامية (حد 10 صور لكل دفعة `MAX_PROOFS_PER_PAYMENT`)، تحت قفل الطلب.
3. `submitTransfer`: الحساب المختار + رقم المحوِّل (4–120 حرفًا) + مرجع اختياري (2–120) → `AUTHORIZED`، ويُنشأ تنبيه للمالك.
4. `approveManual` (صلاحية `orders.fulfil_manual`) → `markCaptured` تحت قفلي الطلب ثم الدفعة → الطلب `PAID` وحدث `order.paid` عبر outbox. أو `rejectManual` بسبب يراه الزبون.
5. حماية: لا دفع من المحفظة ولا إلغاء لطلب له تحويل «قيد المراجعة» (`transfer-review.ts` → `transferUnderReview`)؛ مهمة إلغاء غير المدفوع (كل 5 دقائق، نافذة 30 دقيقة) تستثنيه.

**قراءة إشعارات البنك** (`bank-notices/`): تطبيق المالك على Android يرسل الإشعار؛ يُحلَّل ويُقترح تطابق بنفس المبلغ والعملة بالضبط، ويزيد الوزن بالمرجع (+30) ورقم المرسل (+15) والإبلاغ (+5) (`bank-notice.matcher.ts` → `matchPayment`). **دليل فقط، لا موافقة آلية** (`bank-notices.service.ts` → «approved — or not — through the payments approve endpoint, by a person»). الإشعار المكرر بالمرجع نفسه يُعلَّم `DUPLICATE` ولا يُطابق مرتين. **حدود:** المطابقة على دفعات الطلبات فقط (آخر 48 ساعة)، **لا تشمل طلبات شحن المحفظة**؛ والموافقة لا تشترط وجود إشعار مؤكَّد.

**المحفظة:** معاملة واحدة: قفل المحفظة → قفل الطلب → إعادة قراءة `PENDING_PAYMENT` → إنشاء الدفعة → خصم → التقاط. اختبار تزامن موجود `test/integration/wallet-payment.concurrency.spec.ts` (لم يُشغَّل هنا).

**Stripe:** `verify` يسأل Stripe عن الجلسة ويعتبر `payment_status === 'paid'` التقاطًا؛ webhook بتوقيع HMAC مع رفض توقيع أقدم من 300 ثانية ومقارنة `timingSafeEqual`، وتخزين الحدث في `inbound_webhooks` بمفتاح فريد `(source, eventId)` قبل المعالجة. **ثغرة دفاعية:** `verify` و`parseWebhook` لا يقارنان `amount_total`/`currency` من Stripe بمبلغ الدفعة؛ الجلسة تُنشأ بمبلغ الخادم فالخطر منخفض، لكن لا تحقق مزدوج. `call()` بلا مهلة (`fetch` بلا `AbortSignal`).

### 7.3 منع التكرار

| الآلية | الدليل |
|---|---|
| فهرس فريد جزئي: دفعة مُسوّاة واحدة لكل طلب `payments_one_settled_per_order` | `prisma/migrations/20261020000000_one_payment_per_order/migration.sql` — **يُتخطّى إنشاؤه إن وُجدت مكررات قديمة** (`RAISE NOTICE`)، ووجوده في قاعدة الإنتاج: لم يمكن التحقق |
| دفعة ثانية لطلب مدفوع تُنحّى `FAILED/duplicate_payment` بدل الالتقاط | `payments.service.ts` → `capture` |
| التقاط شرطي (`updateMany` على `INITIATED/AUTHORIZED`) | `capture` |
| `Idempotency-Key` إلزامي على `POST /payments` و`POST /orders` | `payments.controller.ts`، `orders.controller.ts` |
| إعادة استعمال محاولة دفع جارية بالبوابة نفسها | `initiate` (`inFlight`) |
| webhook مكرر يُرفض بالقيد الفريد | `handleWebhook` |
| شحن المحفظة: `walletTransactionId @unique` + تحديث شرطي | `wallet-topup.service.ts` → `approve` |

### 7.4 التلاعب والاحتيال

**محمي:**
- المبلغ والسعر من الخادم دائمًا (العرض المجمّد، `order.total`)؛ الزبون لا يرسل مبلغًا.
- الزبون لا يرى ولا يؤكد إلا دفعاته (`confirm` يقارن `userId`)، و`confirm` لتحويل يدوي لا يلتقط إلا ما وافق عليه موظف.
- `unitCost` ومزوّد الشراء حقول للموظفين فقط (`STAFF_ONLY_ITEM_FIELDS` في `orders.service.ts`).
- شحن المحفظة: الموظف لا يراجع شحن محفظته (`TOPUP_SELF_REVIEW`)، وإضافة أكثر من المطلوب تحتاج `wallet.adjust` وسببًا مكتوبًا.

**غير محمي (عيوب):**
1. **إعادة استعمال الإيصال:** جدول `Upload` لا يحفظ أي بصمة (hash) للصورة، ولا فحص لتكرار المرجع أو رقم المحوِّل بين دفعات مختلفة (`SubmitTransferDto.reference` بلا قيد فريد). يستطيع الزبون إرفاق صورة الإيصال نفسها لطلبين، أو لطلب ولشحن محفظة. الحماية الوحيدة أن يتحقق المالك من تطبيقه البنكي يدويًا كل مرة. (عالية)
2. **الموافقة الذاتية على تحويل الطلب:** `approveManual` لا يقارن `actorId` بصاحب الدفعة، بخلاف شحن المحفظة. موظف بـ `orders.fulfil_manual` (أدوار `admin` و`super_admin`) يستطيع الموافقة على تحويل طلبه هو دون مال. (عالية إن وُجد أكثر من موظف، منخفضة إن كان المالك وحده)
3. **USDT:** `approve`/`reject` في `usdt/usdt.service.ts` بلا منع للمراجعة الذاتية (القسم معطّل حاليًا).
4. **الموافقة لا تسجل المبلغ المستلم:** الموظف يوافق على المبلغ الكامل؛ لا حقل «المبلغ الذي وصل فعلًا» لطلبات الشراء (موجود في شحن المحفظة فقط)، فتحويل ناقص يعتمد على انتباه الموظف.
5. **كود ميت خطِر:** `WalletGateway.initiate` يخصم من المحفظة دون قفل الطلب وفحص حالته؛ لا يُستدعى حاليًا لأن `PaymentsService.initiate` يحوّل `WALLET` إلى `payFromWallet`، لكن أي استعمال مستقبلي عبر `GatewayRegistry` يعيد ثغرة الخصم المزدوج. (منخفضة)
6. **لا فصل مهام:** الموافقة على التحويل والاسترجاع وتعديل الرصيد كلها بخطوة شخص واحد، بلا حد مبلغ يتطلب موافقة ثانية.

### 7.5 إدارة محافظ العملاء

- عرض الأرصدة والحركات للزبون (`GET /wallet`, `GET /wallet/transactions` آخر 50).
- الشحن: الزبون يطلب مبلغًا ضمن الحدود ويختار حساب بلده، يرفق الإيصال ثم يرسل؛ الموظف (`orders.fulfil_manual`) يوافق أو يرفض؛ لا شيء آلي. الشحنات المقبولة تظهر في التقارير منفصلة عن المبيعات.
- التعديل اليدوي بصلاحية `wallet.adjust` (مع العيوب في 6.8).
- لا سحب للرصيد نقدًا، ولا انتهاء صلاحية للرصيد، ولا تحويل بين محفظتي عملتين (مفقود؛ قد يكون مقصودًا — سؤال للمالك).

### 7.6 جدول ميزات الدفع

| الميزة | الحالة | الدليل (ملف/دالة) | المشكلة | الخطورة | الأولوية P0-P3 |
|---|---|---|---|---|---|
| تحويل يدوي لكل دولة مع إيصال | مكتملة | `payments.service.ts` → `submitTransfer`, `attachProof`, `approveManual` | لا كشف لإعادة استعمال الإيصال/المرجع | عالية | P1 |
| الموافقة على التحويل | مكتملة | `approveManual` | لا منع للموافقة الذاتية؛ لا تسجيل للمبلغ المستلم | عالية | P1 |
| حسابات التحويل حسب الدولة | مكتملة | `manualInstructions`, `servedMarkets` | — | — | — |
| الدفع بالمحفظة | مكتملة | `payFromWallet` | — | — | — |
| شحن المحفظة يدويًا | مكتملة | `wallet-topup.service.ts` | لا مطابقة مع إشعارات البنك؛ نفس مشكلة الإيصال المكرر | متوسطة | P1 |
| إشعارات البنك (دليل) | مكتملة | `bank-notices/bank-notice.matcher.ts` → `matchPayment` | لا تشمل الشحنات؛ الموافقة لا تشترطها | متوسطة | P2 |
| Stripe (بطاقات) | جزئية/مخفية | `stripe.gateway.ts` | يحتاج حساب تاجر؛ لا تحقق من المبلغ في `verify`؛ لا مهلة للنداءات؛ دعم MRU لم يُتحقق منه | متوسطة | P2 (P1 إن قرر المالك تفعيل البطاقات) |
| Visa/Mastercard محليًا | مفقودة | — | يحتاج حساب تاجر | — | P3 (قرار تجاري) |
| MOYASAR/TAP | وهمية | `enum PaymentGateway` | قيم بلا تنفيذ؛ تربك | منخفضة | P3 |
| USDT | مكتمل/معطّل | `usdt/` | لا منع مراجعة ذاتية؛ خارج التقارير | منخفضة الآن | P2 |
| منع الدفع المكرر | مكتملة | `capture`، فهرس `payments_one_settled_per_order` | الفهرس قد يكون متخطًّى في الإنتاج (لم يمكن التحقق) | متوسطة | P1 (تحقق) |
| Webhooks موقّعة وغير مكررة | مكتملة | `handleWebhook`، `verifyWebhookSignature` | — | — | — |
| إلغاء غير المدفوع مع حماية التحويل قيد المراجعة | مكتملة | `orders.service.ts` → `expireUnpaid`, `cancelUnpaid` | — | — | — |
| تعديل المحفظة يدويًا | جزئية | `wallet.controller.ts` → `adjust` | بلا Idempotency ولا منع ذاتي | عالية (داخلية) | P1 |
| `WalletGateway.initiate` | ميت | `gateways/wallet.gateway.ts` | خصم بلا قفل طلب إن استُعمل | منخفضة | P3 |

### 7.7 التقييم: **70 / 100**

**التفسير:** مسارات الدفع الموجودة متقنة من ناحية التزامن وعدم التكرار وعدم الثقة بالعميل (مبالغ الخادم، أقفال، التقاط شرطي، Webhooks موقّعة، إشعارات البنك دليل لا موافقة)، وهذا يستحق ~85. تُخصم النقاط لأن: (1) المتجر يعتمد عمليًا على وسيلة واحدة يدوية تتطلب مراجعة بشرية لكل طلب (لا بطاقات ولا تأكيد آلي)؛ (2) لا كشف لإعادة استعمال الإيصال أو المرجع؛ (3) لا منع للموافقة/التعديل/الاسترجاع الذاتي ولا فصل مهام؛ (4) الدفعات المكررة بلا مسار تسوية مسجّل؛ (5) ضمان الفهرس الفريد في الإنتاج غير مؤكد.

---

### ملحق: ما لم يمكن التحقق منه في هذا القسم
- قيم `system_settings` في الإنتاج: `currency.fx_markup_percent`، `wallet.topup`، `usdt.config`، `payments.manual_accounts`، إعداد متابعة الأسعار.
- وجود `STRIPE_SECRET_KEY` و`FX_FEED_URL` في لوحة Northflank.
- وجود الفهرس `payments_one_settled_per_order` فعليًا في قاعدة الإنتاج.
- هل تعمل المهام المجدولة (worker/BullMQ) فعلًا في الإنتاج.
- نتائج الاختبارات (لم تُشغَّل).
- أي أرقام مبيعات أو أرباح أو أرصدة حقيقية (لم تُقرأ قاعدة البيانات).
## 8. STAR NET

> النطاق: تقييم إمكانية دمج نشاط STAR NET (أجهزة Starlink وإكسسواراتها كسلع مادية، خدمات التفعيل والتجديد، وعملاء STAR NET) داخل Patron دون تكرار البيانات أو كسر الوظائف الحالية.
> مصدر الفحص: نسخة الإنتاج `a8565a1` في `audit-src`، وطلبات GET عامة للقراءة فقط على واجهة الإنتاج بتاريخ 18 ديسمبر 2026. لم يُعدَّل أي كود أو بيانات.

### 8.1 الحقائق (ما تحقّق فعليًا)

#### أ. لا يوجد أي أثر لـ STAR NET أو Starlink في المستودع
- بحث نصي شامل (`grep -rniI "starlink|star net|starnet|star_net"`) على المستودع كله باستثناء `node_modules` و`.git`: **صفر نتائج**. لا كود ولا وثائق ولا بيانات بذرية.

#### ب. نموذج المنتج مصمَّم للسلع الرقمية فقط
- `apps/api/prisma/schema.prisma` سطر 22: `enum ProductType { GAME_TOPUP, GIFT_CARD, SUBSCRIPTION, LICENSE }` — لا يوجد نوع لسلعة مادية (جهاز/إكسسوار) ولا لخدمة ميدانية (تركيب/تفعيل).
- سطر 29: `enum DeliveryMode { AUTO_PROVIDER, CODE_POOL, MANUAL }` — لا يوجد وضع شحن أو استلام من المحل.
- `model Product` (سطر 388): فيه `stockQty Int?` و`lowStockAlert` و`maxPerOrder` و`selfDelivery` و`metadata Json?`، ولا يوجد: وزن، أبعاد، رسوم شحن، ضمان، رقم تسلسلي للوحدة، تكلفة الاستيراد/الجمارك (landed cost).
- **عيب مؤكَّد مهم للسلع المادية:** `stockQty` يُفحص فقط عند التسعير (`apps/api/src/modules/orders/quotes.service.ts` سطر 315: `if (stockQty !== null && stockQty < qty) throw … OUT_OF_STOCK`) ولا يُنقَص في أي مكان عند الدفع أو التسليم. البحث عن `decrement` في `apps/api/src` يُرجع فقط عدّاد الكوبونات (`orders.service.ts` سطر 648 و729). أي أن `stockQty` حدٌّ ثابت يضعه المالك وليس مخزونًا حقيقيًا؛ بيع أجهزة Starlink به سيؤدي إلى **بيع أكثر من الموجود (overselling)**.
- `apps/api/src/modules/catalog/availability.ts` سطر 51–53: `stockQty` يحدّ منتجات `MANUAL` فقط، و`selfDelivery` (سطر 414 في المخطط) يجعل منتجًا يدويًا قابلًا للطلب دون مورّد أو مخزون أكواد — هذا أقرب ما يوجد اليوم لـ«سلعة أسلّمها بنفسي».
- `products.service.ts` سطر 39–41: المتجر يرى `stockQty` مقصوصًا عند `maxPerOrder` — جيد للخصوصية، لكنه لا يعالج غياب الإنقاص.
- `model ProductCode` (سطر 447): مخزون أكواد مشفّرة (`codeEnc`, `serialEnc`, `isUsed`, `orderItemId`, `codeHash @unique`). تقنيًا يمكن استغلاله لتخزين أرقام تسلسلية لأجهزة (وحدة = صف)، لكن دلالته «كود سري يُكشف للزبون» (`POST items/:itemId/reveal`) لا تناسب جهازًا ماديًا — استعماله هكذا سيكون التفافًا هشًّا.

#### ج. هوية العميل واحدة وقابلة لإعادة الاستعمال
- `model User` (سطر 138): `phone String? @unique` بصيغة E.164، و`email String? @unique`، و`tags String[]`، و`adminNote`، و`country`/`city` (سطر 156–157)، و`referredByAgentId`.
- **لا يوجد نموذج عنوان** (Address): لا حي ولا شارع ولا معلم ولا إحداثيات GPS ولا هاتف استلام — وهذا ضروري لتوصيل وتركيب أجهزة Starlink.
- الأدوار والصلاحيات قائمة على جداول (`Role`, `Permission`, `UserRole`, `RolePermission`) — يمكن إضافة دور لموظفي STAR NET دون تغيير البنية.

#### د. الطلبات والمدخلات
- `model Order` (سطر 599): حقول `fees` و`taxAmount`/`taxRate`/`taxInclusive` موجودة (يمكن أن تحمل رسوم شحن لاحقًا)، و`notes`, `adminNote`, `idempotencyKey @unique`, `version`.
- حالات الطلب `OrderStatus` والبند `OrderItemStatus` (`PENDING, PROCESSING, DELIVERED, FAILED, REFUNDED, CANCELLED`) لا تحوي مراحل شحن (تجهيز، مُرسَل، في الطريق، مُسلَّم، مُرتجَع).
- `model OrderInput` (سطر 704): ما يكتبه الزبون لكل بند (`fieldKey`, `value`, `isSensitive` مشفّر) مصدره `Game.inputSchema` (سطر 357+). أنواع الحقول التي يعرضها المتجر: `text`, `tel`, `email`, `address`، و`sensitive` يحوّل الحقل لكلمة مرور (`apps/storefront/components/BrandView.tsx` سطر 331–334). لا يوجد حقل اختيار (select) ولا نص طويل ولا رفع صورة.
  → **يمكن اليوم** إنشاء «لعبة/علامة» باسم Starlink بحقول: الرقم التسلسلي للطقم (Kit serial)، بريد حساب Starlink، رقم الهاتف، العنوان — لخدمات التفعيل والتجديد، دون أي تعديل للمخطط.
- التسليم اليدوي: `apps/api/src/modules/orders/orders.controller.ts` سطر 123 `POST :id/items/:itemId/deliver` بصلاحية `orders.fulfil_manual`، ونوع النتيجة `code | serial | message` وقيمة حتى 200 حرف (`orders/dto`). صالح لتأكيد «تم التفعيل» أو تسجيل رقم الجهاز المسلَّم، لكنه لا يتتبع الشحن.
- الطلب غير المدفوع يُلغى بعد **30 دقيقة** (`queues/processors/maintenance.processor.ts`: `expireUnpaid(30)`)، مع استثناء الطلبات التي أبلغ زبونها عن تحويل (`orders.service.ts` سطر 671+). لا يوجد دفع جزئي/عربون ولا تقسيط.

#### هـ. الاشتراكات والتجديد
- `ProductType.SUBSCRIPTION` موجود، و`metadata.durationDays` يُكتب في البذور فقط (`bootstrap/catalog-pack.ts` سطر 184–192، `db-seed.ts` سطر 233) ولا يقرؤه أي منطق.
- **لا يوجد** نموذج اشتراك للعميل (تاريخ بدء/انتهاء/تجديد) ولا مهمة تذكير بالتجديد. قوائم BullMQ الموجودة (`queues/queue.constants.ts`): `fulfilment`, `notifications`, `maintenance` ومهام دورية (انتهاء العروض والطلبات، FX، صحة المورّدين، تسوية المحافظ، التقارير اليومية، مراقبة الأسعار، كتالوج المورّدين…) — لا شيء للتجديد.
- ما يمكن إعادة استعماله: `Notification` + قنوات `in-app`/`push`(FCM)/`email` (`notifications/channels/`)، و`PriceWatch` كنمط «نبّهني» (سطر 1304)، وصفحة إعادة الطلب في المتجر (`apps/storefront/lib/reorder.ts`)، وتذكيرات الموظفين (`staff-notifications.module.ts` بنمط `STAFF_REMIND_PATTERN`).

#### و. الدعم وطلبات الخدمة
- `model SupportTicket` (سطر 1342): `subject`, `message`, حقل `reply` **واحد** يُستبدل عند كل رد (`support/support.service.ts` سطر 84–106) — لا محادثة متعددة الرسائل ولا مرفقات ولا مواعيد. غير كافٍ لطلبات تركيب/صيانة Starlink.

#### ز. المندوبون والعمولات
- `model Agent` + `Commission` (سطر 1549+): العمولة **نسبة من إجمالي الطلب الصافي أو مبلغ ثابت لكل طلب**، على مستوى المندوب كله لا الفئة (`agents/commission-rules.ts`: `commissionAmount`). على جهاز Starlink مرتفع الثمن ومنخفض الهامش، عمولة 5% مثلًا من الإجمالي قد تلتهم الربح كله أو تجعله سالبًا.

#### ح. النسخ الاحتياطي (مهم لأي جداول جديدة)
- `apps/api/src/modules/admin-tools/backup.service.ts` سطر 116: قائمة `TABLES` ثابتة. أي جدول جديد لا يُضاف إليها يدويًا **لن يُنسخ احتياطيًا**. لا يوجد اختبار يجبر كل نموذج جديد على أن يكون إما في النسخة أو في قائمة استثناء صريحة (الاختبار في `test/unit/backup.service.spec.ts` سطر 141–149 يتحقق فقط من استثناء 4 جداول بعينها).
- مقارنة فعلية بين `TABLES` (44 نموذجًا) ونماذج المخطط (66 نموذجًا): من غير المنسوخ **`provider` و`productProvider` و`providerCall`** إلى جانب الجداول المؤقتة. أي أن **روابط المنتجات بالمورّدين (providerSku، providerCost، الأولوية) لا تُنسخ احتياطيًا**؛ استعادة نسخة بعد كارثة تُرجع 24,300 منتج دون مسار تسليم آلي حتى يُعاد الاستيراد. هذا عيب قائم اليوم بمعزل عن STAR NET، ويجب عدم تكراره مع جداول STAR NET.

#### ط. خطر التعديل على الـ enums (مقيس)
- ملفات غير اختبارية تذكر `GAME_TOPUP` (أي تتعامل مع `ProductType`): **11 ملفًا** (منها `admin/components/ProductForm.tsx`, `PriceFields.tsx`, `admin/app/(app)/products/page.tsx`, `catalog/products.service.ts`, `providers/price-export.ts`, `intelligence/scanners/catalog-readiness.scanner.ts`).
- ملفات تذكر `AUTO_PROVIDER` (تتعامل مع `DeliveryMode`): **18 ملفًا** (منها `catalog/availability.ts`, `orders/quotes.service.ts`, `orders/orders.service.ts`, `queues/processors/fulfilment.processor.ts`, `providers/supply-feasibility.service.ts`, `providers/supplier-board.service.ts`, `admin/app/(app)/orders/[id]/page.tsx`).
- لا يوجد `Record<ProductType…>` أو `Record<DeliveryMode…>` شامل يكسر الترجمة تلقائيًا، أي أن إضافة قيمة جديدة **لن تُكتشف بالأنواع** وستمر بصمت إلى مسارات قد تعاملها كـ`MANUAL` أو تتجاهلها — خطر صامت أكبر من الكسر الظاهر.

### 8.2 تقييم: هل يمكن الدمج دون تكرار البيانات أو كسر الحالي؟

**نعم، بشرط التدرّج وإضافة نماذج جديدة بدل تحميل النماذج الرقمية معاني مادية.** البنية الحالية (هوية واحدة، طلبات بتسعير مجمّد، محفظة بدفتر قيود، تسليم يدوي، مدخلات لكل علامة، إشعارات، صلاحيات، نسخ احتياطي مشفّر) أساس جيد. لكن السلع المادية تحتاج ثلاثة أشياء غير موجودة إطلاقًا: **العنوان والشحن، المخزون الحقيقي بالإنقاص الذري، وتتبّع الوحدات/الاشتراكات**.

### 8.3 الاقتراحات: تصميم الدمج المقترح (لا يُنفَّذ قبل أمر المالك)

#### المرحلة 0 — بلا تغيير مخطط (تجربة سريعة، خدمات فقط)
- قسم `Category` جديد `starnet` (أبناء: `starlink-services`) و`Game` باسم Starlink بحقول `inputSchema`: `kitSerial` (نص، regex للصيغة)، `starlinkEmail` (email)، `phone` (tel)، `address` (address).
- منتجات خدمة: «تفعيل طقم Starlink»، «تجديد اشتراك شهر/…» بنوع `SUBSCRIPTION` أو `LICENSE` و`delivery = MANUAL` و`selfDelivery = true`، تُسلَّم بـ`deliver` مع `resultType: 'message'`.
- عملاء STAR NET يُضافون إلى `User` نفسه، ويُميَّزون بـ`tags: ['starnet']` (الحقل موجود). **لا جدول عملاء منفصل.**
- **لا تُباع الأجهزة في هذه المرحلة** لأن المخزون لا يُنقَص (8.1-ب).

#### المرحلة 1 — السلع المادية (تغييرات إضافية فقط، expand-only)
1. **`ProductType`**: إضافة `HARDWARE` و`SERVICE` (أو الاكتفاء بـ`HARDWARE`). **`DeliveryMode`**: إضافة `PHYSICAL`. في PostgreSQL تُضاف بـ`ALTER TYPE … ADD VALUE` في ترحيل مستقل لا يستعمل القيمة في المعاملة نفسها.
2. **`Address`** (جديد): `userId`, `label`, `city`, `district`, `landmark`, `recipientName`, `recipientPhone`, `lat/lng?`, `isDefault`, `deletedAt`.
3. **`Shipment`** (جديد): `orderId @unique`, `addressId` أو لقطة نصية للعنوان (snapshot — مثل لقطة الاسم والسعر في `OrderItem`)، `method` (`PICKUP | DELIVERY | INSTALL`)، `fee`, `status` (`PREPARING | READY | OUT_FOR_DELIVERY | DELIVERED | RETURNED`)، `courier`, `tracking`, `deliveredAt`, `proofUploadId`.
4. **`InventoryMovement`** (جديد، دفتر مخزون append-only على نمط `WalletTransaction`): `productId`, `delta`, `reason` (`PURCHASE | SALE | RETURN | ADJUSTMENT | DAMAGE`)، `orderItemId?` مع `@@unique([orderItemId, reason])` لمنع الخصم المكرر. الإنقاص الذري عند التقاط الدفع: `UPDATE products SET "stockQty" = "stockQty" - $qty WHERE id = $id AND "stockQty" >= $qty` داخل معاملة الدفع، وإرجاعه عند الإلغاء/الاسترجاع.
5. **`DeviceUnit`** (جديد، بدل إساءة استعمال `ProductCode`): `productId`, `serialEnc`, `serialHash @unique`, `status` (`IN_STOCK | RESERVED | SOLD | RMA | RETURNED`)، `orderItemId?`, `warrantyUntil`, `purchaseCost`, `batchRef`.
6. **التكلفة الحقيقية**: حقول `landedCost` أو مكوّنات (سعر الشراء، الشحن الدولي، الجمارك، فرق الصرف) تُجمَّد في `OrderItem.unitCost` كما هو الحال اليوم — حتى تبقى تقارير الربح صحيحة.
7. **العمولات**: قاعدة عمولة لكل فئة أو على الهامش بدل الإجمالي، أو استثناء `HARDWARE` من العمولة النسبية.

#### المرحلة 2 — الاشتراكات والتجديد
- **`ServiceSubscription`** (جديد): `userId`, `kitSerialHash`/`deviceUnitId?`, `planProductId`, `startsAt`, `renewsAt`, `status` (`ACTIVE | DUE | LAPSED | CANCELLED`)، `lastOrderId`, `remindedForCycle`.
- مهمة BullMQ يومية جديدة في قائمة `maintenance` (مثل `RENEWAL_REMINDERS`) تُنشئ `Notification` (in-app/push/email) قبل 7 و3 أيام و1 يوم، مع مفتاح منع تكرار `(subscriptionId, cycle, offset)`، وإشعار موظفين للحالات المتأخرة، ورابط «جدّد الآن» إلى منتج الخطة. يمكن تعميمها لاحقًا على اشتراكات نتفلكس/شاهد الرقمية (`durationDays` موجود في metadata).
- طلبات الخدمة (تركيب/صيانة): إما توسيع `SupportTicket` إلى محادثة (`TicketMessage`) مع مرفقات وموعد، أو نموذج `ServiceRequest` مستقل مرتبط بـ`orderId` و`deviceUnitId`.

#### ما يجب ألّا يتغيّر (قيود حماية)
- قيم الـenums الحالية وأسماؤها وترتيبها؛ لا إعادة تسمية ولا حذف (expand/contract كما في `docs/OPERATIONS.md`).
- قاعدة التوفّر في `catalog/availability.ts` لـ`AUTO_PROVIDER` و`CODE_POOL` و`MANUAL`؛ يُضاف فرع `PHYSICAL` فقط.
- مسار التسليم الآلي (`fulfilment.processor.ts`, `provider-engine.service.ts`) يجب أن يتجاهل `PHYSICAL` صراحةً، لا أن يقع عليه افتراضيًا.
- دفتر المحفظة (`WalletTransaction`) وحالات الطلب الحالية وترقيم `PTN-…`.
- لقطات `OrderItem` (الاسم والسعر والتكلفة) — لا تُعاد كتابتها.
- قائمة `PUBLIC_METADATA_KEYS` (`products.service.ts`): لا تُكشف تكلفة الجهاز أو المورّد للزبون.
- علامات وضع التجربة `TRIAL_FLAGS` (`catalog/trial-mode.ts`) لا تُطبَّق على منتجات STAR NET.
- صيغة النسخة الاحتياطية: كل جدول جديد يُضاف إلى `TABLES` في `backup.service.ts` مع رفع `BACKUP_VERSION` وترتيب الاستعادة، ويُضاف اختبار يجبر كل نموذج على أن يكون منسوخًا أو مستثنى صراحةً.

#### مخاطر الترحيل
| الخطر | التفصيل | التخفيف |
|---|---|---|
| قيمة enum جديدة تمر صامتة | 11 ملفًا لـ`ProductType` و18 لـ`DeliveryMode` بلا فحص شامل بالأنواع | دالة `assertNever` في كل `switch`، واختبارات لكل مسار مع `PHYSICAL` |
| `ALTER TYPE ADD VALUE` داخل معاملة | Prisma يغلّف الترحيل؛ استعمال القيمة في نفس الترحيل يفشل | ترحيل للإضافة وحده، وترحيل لاحق للاستعمال |
| ماسحات الذكاء والكتالوج | `catalog-readiness.scanner.ts` و`supply-feasibility.service.ts` قد تعتبر الجهاز «بلا مورّد» وتُبلغ أو تُخفي | استثناء `HARDWARE/PHYSICAL` صراحةً |
| ازدواج العملاء عند استيراد قاعدة STAR NET | أرقام بصيغ مختلفة | تطبيع E.164 والدمج على `phone` الفريد، وتقرير تعارضات قبل الإدراج |
| فقدان الجداول الجديدة في الاستعادة | `TABLES` ثابتة | انظر القيود أعلاه |
| تكبير قاعدة البيانات | الصور تُحفظ في جدول `uploads` داخل Postgres؛ القرص 4 غ.ب (`db-size.service.ts` `DEFAULT_CAPACITY_MB = 4096`) | صور المنتجات المادية خارج القاعدة أو بأحجام صغيرة |
| شروط الاسترجاع | صفحة `/terms` تقول «المنتجات الرقمية لا تُسترجع» ولا تغطي الضمان والإرجاع المادي | سياسة منفصلة للأجهزة قبل البيع |

#### ما لم يمكن التحقق منه
- الوضع القانوني لبيع/تفعيل Starlink في موريتانيا (ترخيص، استيراد، رسوم جمركية) — «لم يمكن التحقق».
- حجم قاعدة عملاء STAR NET الحالية ومكان تخزينها وصيغتها — «لم يمكن التحقق».
- هل يوفّر Starlink واجهة برمجية للموزّعين للتفعيل/التجديد آليًا — «لم يمكن التحقق»؛ يُفترض يدويًا.

### 8.4 درجة القسم 8: **35 / 100**
- (+) هوية عميل واحدة قابلة لإعادة الاستعمال (`User.phone @unique`, `tags`)، طلبات بلقطات مجمّدة، تسليم يدوي بصلاحية، مدخلات لكل علامة تكفي لخدمات التفعيل، قوائم BullMQ وقنوات إشعار جاهزة، صلاحيات قائمة على الجداول، نسخ احتياطي مشفّر.
- (−) لا نوع منتج مادي ولا وضع شحن، لا عناوين، `stockQty` لا يُنقَص (بيع زائد مؤكَّد)، لا تتبّع أرقام تسلسلية للأجهزة، لا اشتراكات ولا تذكير تجديد، دعم بردّ واحد، عمولة على الإجمالي لا الهامش، لا تكلفة استيراد، والنسخ الاحتياطي لا يشمل تلقائيًا الجداول الجديدة (ولا يشمل روابط المورّدين اليوم).

---

## 9. الأمان

> نطاق هذا القسم: المصادقة، والصلاحيات، وقاعدة البيانات، والأسرار ومفاتيح الموردين، والتحقق الخادمي، وWebhooks، والرفع، وإعادة التوجيه، وCORS والترويسات، وفحص الاعتماديات، وفحوص CI الأمنية، وحماية الحسابات.
> المصدر المفحوص: الإيداع `a8565a1` (فرع الإنتاج). التدقيق قراءة فقط: لم يُعدَّل كود ولا بيانات، ولم يُرسل إلى الإنتاج إلا طلبات GET عامة غير ضارة (ترويسات، `/health/live`، `/catalog/products?limit=2`، `/payments/methods`، `/metrics`، `/docs`).
> لا يحتوي هذا القسم أي مفتاح أو رمز أو كلمة مرور أو بيانات زبون؛ تُذكر مواقع المخاطر فقط.
> لا يدّعي هذا القسم أن التطبيق «غير قابل للاختراق». ما يلي تقييم لما قُرئ وما فُحص، وحدوده مذكورة في 9.13.

---

### 9.1 ملخص الحالة الأمنية

**الحقائق (متحقق منها من الكود):**
- البنية الأمنية في الخادم (NestJS) **أفضل من المعتاد لمشروع بهذا الحجم**: حارس عام للمصادقة (`JwtAuthGuard`) يرفض كل مسار افتراضيًا ما لم يُعلَّم `@Public()`، وحارس صلاحيات عام (`PermissionsGuard`)، وكلمات مرور Argon2id، ورموز تجديد مُجزّأة (SHA-256) مع تدوير وكشف إعادة الاستعمال، وجلسات أجهزة قابلة للإلغاء الفوري، وتشفير AES-256-GCM لمفاتيح الموردين والأكواد المسلَّمة، وValidationPipe بـ `whitelist` و`forbidNonWhitelisted` و`forbidUnknownValues`، وفحص نوع الصور من البايتات الأولى، وتوقيع Stripe مع نافذة زمنية ومنع تكرار.
- **نقاط الضعف الجوهرية ليست في الأخطاء البرمجية الكلاسيكية (حقن SQL، تجاوز صلاحيات)** بل في:
  1. نموذج رموز OTP «المرحَّلة عبر المالك» (owner_relay): بلا مهلة بين إصدار الرموز، وبلا سقف لكل حساب عبر عناوين IP مختلفة، ويراها موظفون.
  2. غياب المصادقة الثنائية (MFA) لحسابات الموظفين والمالك.
  3. تخزين رموز الجلسة في `localStorage` في المتجر واللوحة دون سياسة CSP تقيّد السكربتات.
  4. حدود الطلبات (Throttler) في ذاكرة كل نسخة، وقيمة `TRUST_PROXY_HOPS` على Northflank غير معروفة.
  5. النشر على Northflank لا ينتظر نجاح فحوص CI الأمنية.

**الأرقام الموثقة:**
| المقياس | القيمة | المصدر |
|---|---|---|
| مسارات HTTP في الخادم | 306 مسارًا في 39 ملف Controller | تحليل آلي لكل `*.controller.ts` |
| مسارات عامة (`@Public`) | 41 | منها 37 على مستوى الدالة + `webhooks` + 3 في `StoreFactsController` |
| مسارات تتطلب تسجيل دخول فقط (زبون) | 60 | كلها تفحص الملكية بـ `userId` (عُيّنات فُحصت يدويًا) |
| مسارات بـ `@RequirePermissions` | 203 | |
| مسارات إدارية تفحص الصلاحية داخل الدالة | 2 | `GET /admin/markets` و`GET /admin/markets/:code` عبر `assertCanReadMarkets` |
| مسارات `/admin/*` بلا أي فحص صلاحية | **0** | بعد المراجعة اليدوية |
| ثغرات `npm audit --omit=dev` | **0** (critical/high/moderate/low) | الجذر، وملفات قفل `api` (472 اعتمادية إنتاج) و`admin` (16) و`storefront` (17) كلٌّ على حدة |
| `npm audit` شاملًا اعتماديات التطوير (الجذر) | 0 | |
| استعمالات `$queryRawUnsafe`/`$executeRawUnsafe` | 6 مواضع، كلها بمعاملات `$1..$n` وأسماء جداول من ثوابت داخلية | انظر 9.4 |

---

### 9.2 المصادقة (Authentication)

#### 9.2.1 ما يعمل جيدًا (متحقق من الكود)
| الآلية | الدليل |
|---|---|
| Argon2id لكلمات المرور (معاملات OWASP: m=19456, t=2, p=1) وترقية شفافة من bcrypt | `apps/api/src/common/crypto/crypto.service.ts` → `hashPassword`, `verifyPassword`, `passwordNeedsRehash` |
| توحيد زمن الرد عند حساب غير موجود (منع تعداد الحسابات عبر التوقيت) | `crypto.service.ts` → `fakeVerify`; `auth.service.ts:114` `login` |
| سياسة كلمة مرور: 10–128 حرفًا مع `PASSWORD_RULE` | `modules/auth/dto/auth.dto.ts:16-18, 104, 111, 141, 169` |
| رموز التجديد عشوائية (48 بايت) ومخزنة كـ SHA-256 فقط | `token.service.ts:60-85` `issueRow` |
| تدوير مع كشف إعادة الاستعمال، ومهلة سماح 60 ث لتفادي فقد الرد في الشبكات البطيئة دون تفرّع سلاسل | `token.service.ts:93` `rotate`, `replayWithinGrace`, `reuseDetected`, `ROTATION_GRACE_MS` |
| إنهاء الجلسة يسري فورًا على رمز الوصول (يُفحص `sid` في كل طلب) | `strategies/jwt.strategy.ts:36-42` |
| الأدوار والصلاحيات تُقرأ من القاعدة في كل طلب (سحب صلاحية يسري فورًا)، والحساب المحظور/المحذوف يُرفض | `jwt.strategy.ts:44-55` |
| قائمة الأجهزة وإلغاء جهاز/كل الأجهزة | `token.service.ts` `listSessions`, `revokeSession`, `revokeOtherSessions`; `auth.controller.ts:206-222` |
| تغيير/إعادة تعيين كلمة المرور يلغي كل الجلسات، وإعادة التعيين تحذف البصمات | `auth.service.ts:446` `changePassword`, `:538` `resetPassword` |
| حماية القوة الغاشمة لكل (معرّف، IP) ولكل IP مع تأخير تصاعدي، ولا تُقفل حساب المالك من مكان آخر | `login-guard.service.ts` `assertAllowed`, `delayFor` |
| رموز OTP: 6 أرقام بـ `crypto.randomInt`، مخزنة SHA-256، صلاحية قصيرة، 5 محاولات، استهلاك ذري، مقارنة ثابتة الزمن | `codes.service.ts` `issue`, `consume` |
| Passkeys/WebAuthn: `userVerification: required`، تحدٍّ يُستهلك مرة واحدة ويُحذف، تحقق من `userHandle`، عدّاد التوقيع يُحدَّث، ولا تُضاف بصمة قبل توثيق الحساب | `passkeys.service.ts` `assertVerified`, `takeChallenge`, `verifyAuthentication` |
| «أول إثبات» لحساب غير موثق يُنهي جلسات من دخل قبله ويحذف بصماته (حماية من انتحال الرقم) | `auth.service.ts:283-300` `resetOnFirstProof` |
| إعادة تعيين بالبريد لبريد غير موثق تفصل رقمًا غير مثبت | `auth.service.ts:553-566` |
| `OTP_PROVIDER=capture` و`EMAIL_PROVIDER=capture` يُرفضان في الإنتاج | `senders/senders.providers.ts:15-17, 35-37` |
| استعادة الحساب بمساعدة الدعم: الرمز يُرسل بقناة خاصة فقط (لا يمر بصفحة الترحيل)، حسابات الموظفين لا يوثّقها إلا المالك ولا تقبل وسيلة اتصال جديدة | `recovery.service.ts:196` `verify`, `assertStaffRecoveryAllowed` |
| رموز `codeEnc` (المرحَّلة) مشفرة، ولا يُكتب الرمز في سجل التدقيق | `codes.service.ts:126`; `auth.service.ts:413-424` `markRelaySent` |

#### 9.2.2 العيوب

**[A1] — عالية (High) — قوة غاشمة موزّعة على رموز OTP المرحَّلة يمكن أن تؤدي إلى الاستيلاء على أي حساب برقم هاتف، بما فيه حساب المالك**
- الموقع: `apps/api/src/modules/auth/codes.service.ts:85-92` (فرع `relay`) مقابل `:93-106` (فرع المهلة)، و`:161-169` (حد المحاولات)، و`auth.service.ts:523` `forgotPassword`، `:538` `resetPassword`، `:215` `phoneStart`، `:253` `phoneLogin`.
- الآلية (متحقق منها من الكود): في وضع `owner_relay` (الافتراضي حسب `config/configuration.ts:64`) لا تُطبَّق مهلة `resendCooldownSeconds` إطلاقًا؛ يُعاد استعمال الرمز الحيّ فقط. بعد 5 محاولات خاطئة يُحرق الرمز، فيُصدر الطلب التالي رمزًا جديدًا فورًا. حماية `LoginGuardService` لكل (معرّف، IP) ولكل IP، و**لا يوجد سقف لكل حساب عبر عناوين IP مختلفة** (قرار تصميم متعمد لمنع قفل المالك). النتيجة: مهاجم يملك عددًا كبيرًا من عناوين IP (بروكسيات سكنية/شبكة بوتات) يستطيع تكرار «اطلب رمزًا ← 5 تخمينات» على `forgot-password` + `reset-password` لرقم الضحية. الرمز من 6 أرقام (مليون احتمال). إعادة التعيين بالهاتف تضع كلمة مرور جديدة وتلغي كل الجلسات = استيلاء كامل.
- تقدير الجهد (اقتراح/تقدير، غير مجرَّب): بحدود `forgot-password` (3/5 دقائق/IP) و`reset-password` (5/5 دقائق/IP) نحو تخمين واحد في الدقيقة لكل IP؛ مع 1000 عنوان ≈ 1000 تخمين/دقيقة ⇒ احتمال نجاح ~50% خلال نحو 12 ساعة. مع عدد أكبر من العناوين يقصر الزمن. الأثر يظهر في صفحة «رموز التحقق» لدى المالك (سيل من الرموز)، لكن لا يوجد تنبيه آلي.
- الأثر: Critical إن استُهدف حساب المالك (`super_admin` يتجاوز كل الصلاحيات). الخطورة المعطاة High لأنه يتطلب موارد موزعة.
- يتفاقم إن كانت قيمة `TRUST_PROXY_HOPS` تسمح بانتحال `X-Forwarded-For` (انظر A6).

**[A2] — عالية (High) — لا مصادقة ثنائية (MFA/TOTP) لحسابات الموظفين والمالك**
- الدليل: الحقل `twoFaSecretEnc` و`twoFaEnabled` موجودان في `prisma/schema.prisma:150` لكن لا يوجد أي كود TOTP (بحث عن `totp|otplib|twoFa` في `apps/api/src`, `apps/admin`, `apps/storefront` لم يُرجع تنفيذًا). دخول الموظف = بريد/هاتف + كلمة مرور فقط (أو Passkey كبديل لا كعامل ثانٍ).
- الأثر: تسريب كلمة مرور موظف بدور `admin` يمنح: رؤية رموز دخول الزبائن، الموافقة على التحويلات اليدوية (تسليم أكواد)، تعديل الأسعار، إدارة مخزون الأكواد، شراء تجريبي من الموردين (`providers.write` → `POST /admin/providers/:id/test-order`). تسريب كلمة مرور `finance` يمنح `wallet.adjust`. تسريب حساب المالك = كل شيء، بما فيه تنزيل نسخة احتياطية كاملة لبيانات الزبائن (`GET /admin/backup`) وتدوير مفاتيح الموردين.

**[A3] — عالية (High، خطر داخلي) — موظفون غير المالك يرون رموز دخول الزبائن ويمكنهم توجيه الاستعادة إلى وسيلة اتصال جديدة**
- الموقع: `auth.controller.ts:275` `GET /auth/pending` و`:283` (صلاحية `users.write`)؛ `auth.service.ts:396-411` `listRelayPending` (يفك تشفير `codeEnc` ويعيد الرمز صريحًا)؛ `bootstrap/db-seed.ts:82-92` (دور `admin` يملك `users.write`)؛ `recovery.service.ts:196` `verify` (دور `support` يملك `recovery.review` حسب `db-seed.ts:93-98`).
- الآلية: أي حساب بدور `admin` يرى رموز `PHONE_LOGIN`/`PASSWORD_RESET` الحيّة لكل الزبائن والمندوبين ⇒ يستطيع الدخول إلى أي حساب زبون (ومحفظته). موظف دعم واحد يستطيع توثيق طلب استعادة لحساب زبون مع `newContact` يختاره الطالب ⇒ تسليم الحساب لشخص آخر بهندسة اجتماعية. حسابات الموظفين محمية من ذلك (المالك فقط)، أما حسابات الزبائن فلا يوجد «موافقة شخصين» ولا تأخير ولا إشعار للوسيلة القديمة.
- ملاحظة: هذا قرار تصميم موثق (ترحيل الرموز يدويًا عبر واتساب)، لكنه يجعل الثقة بكل موظف بدور `admin` مساوية للثقة بكامل أرصدة الزبائن.
- التخفيف الموجود: سجل تدقيق `auth.code_relayed` و`recovery.verified`.

**[A4] — متوسطة (Medium) — تعداد الحسابات (Account enumeration)**
- `auth.service.ts:226-245` `phoneStart`: رقم غير مسجل بلا اسم ⇒ `NAME_REQUIRED`، رقم محمي ⇒ `CODE_REQUIRED`، رقم غير محمي ⇒ `SIGNED_IN`. `auth.service.ts:70` `register` ⇒ `ACCOUNT_EXISTS`.
- بالمقابل `forgotPassword` و`recovery` يردّان ردًّا موحّدًا (جيد).
- الأثر: معرفة من هو زبون للمتجر من رقم هاتفه (خصوصية + تمهيد لـ A1).

**[A5] — متوسطة (Medium) — الدخول برقم واتساب بلا تحقق لحساب جديد أو «غير محمي»**
- `auth.service.ts:226-249`: رقم جديد مع اسم ⇒ حساب يُنشأ ويُدخل فورًا بلا أي رمز. رقم موجود «غير محمي» (لا توثيق، لا كلمة مرور، لا طلبات، لا بصمة، لا رصيد) ⇒ دخول فوري لأي شخص يكتب الرقم.
- ما يحميه التصميم: الشحن وUSDT يشترطان رقمًا موثقًا (`wallet-topup.service.ts:119-123`, `usdt.service.ts:70-75`)، والطلبات تجعل الحساب محميًا، و«أول إثبات» يطرد الدخيل.
- ما لا يحميه: تذاكر الدعم (`support/tickets`)، والمدخلات المحفوظة (`me/saved-inputs`: معرّفات اللاعبين)، والإشعارات لا تدخل في شرط الحماية `guarded` (`auth.service.ts:237-240`). كما يسمح بإنشاء حسابات وهمية بأرقام الغير (5/دقيقة/IP) وتلويث إحالات المندوبين (`applyReferral`).

**[A6] — عالية (High، غير متحقق منها في الإنتاج) — قيمة `TRUST_PROXY_HOPS` على Northflank مجهولة**
- الكود: `main.ts:20-21` يضبط `trust proxy` من `TRUST_PROXY_HOPS` (الافتراضي 0)؛ `render.yaml:108` يضعها 1 لكن Render لم يعد الإنتاج (`.claude/skills/patron-skill/SKILL.md:713-727`). إعدادات Northflank ليست في المستودع.
- الإنتاج خلف `istio-envoy` (متحقق من ترويسة `server: istio-envoy`). كل حدود المعدّل (`ThrottlerGuard`) وكل أقفال `LoginGuardService` مبنية على `req.ip` (`@Ip()` في `auth.controller.ts`).
- السيناريوهات: (أ) القيمة 0 أو أقل من عدد الوكلاء ⇒ كل الزبائن يظهرون بعنوان الوكيل ⇒ حد 120 طلبًا/دقيقة مشترك للجميع، و30 فشلًا في الدخول من أي شخص تقفل الدخول على **كل** الزبائن 15 دقيقة (حجب خدمة سهل). (ب) القيمة أكبر من عدد الوكلاء ⇒ يمكن انتحال IP بترويسة `X-Forwarded-For` ⇒ تجاوز كل حدود المعدّل والأقفال، ويصبح A1 ممكنًا من جهاز واحد (Critical).
- ما لوحظ (حقيقة جزئية): ترويسات `x-ratelimit-remaining`/`x-ratelimit-reset` تبدّلت بين طلبات متتالية (119/60، 118/46، 118/60) بما يشير إلى **أكثر من نسخة خادم بعدّادات منفصلة في الذاكرة**. لم يمكن الجزم بقيمة المفتاح المستعمل.

**[A7] — متوسطة (Medium) — حدود المعدّل في ذاكرة كل نسخة، لا في Redis**
- `app.module.ts:67-71` `ThrottlerModule.forRoot([...])` بلا `storage` ⇒ تخزين في الذاكرة. Redis موجود ومستعمل لـ BullMQ (`patron-kv`).
- الأثر: الحدود تتضاعف بعدد النسخ وتُصفَّر عند كل إعادة تشغيل/نشر. أقفال الدخول (`login_attempts` في PostgreSQL) غير متأثرة لأنها في القاعدة.

**[A8] — متوسطة (Medium) — قفل IP بعد 30 فشلًا يصيب زبائن الشبكات المشتركة (CGNAT)**
- `config/configuration.ts:52` `maxIpFailures: 30`؛ `login-guard.service.ts:54-57`.
- شركات الاتصال في موريتانيا تستعمل عادةً NAT مشتركًا لآلاف المشتركين (افتراض شائع، غير متحقق منه لهذا المشروع). فشل 30 محاولة من أي مستخدمين على العنوان نفسه يقفل الدخول على الجميع خلفه 15 دقيقة.

**[A9] — منخفضة (Low) — نظافة**
- `JWT_REFRESH_SECRET` إلزامي في `config/env.validation.ts:13` لكنه غير مستعمل (رموز التجديد معتمة لا JWT) — يربك إدارة الأسرار.
- رموز الوصول بلا `sid` (قديمة) تتجاوز فحص الجلسة (`jwt.strategy.ts:36`) — أثر عملي معدوم لأن عمرها 15 دقيقة.
- `RefreshDto.refreshToken` بلا حد أقصى للطول (`auth.dto.ts:94-97`).
- رموز OTP مخزنة SHA-256 بلا ملح؛ فضاؤها مليون فقط، فتسريب القاعدة يكشف أي رمز حيّ فورًا. الأثر محدود بعمر الرمز (10–30 دقيقة) لكن الأفضل HMAC بمفتاح خادمي.

---

### 9.3 الصلاحيات (Authorization / RBAC)

**ما يعمل (متحقق):**
- ترتيب الحراس عالمي: Throttler ← JWT ← Permissions (`app.module.ts:120-126`). أي مسار بلا `@Public()` يتطلب رمزًا صالحًا.
- `PermissionsGuard` يشترط **كل** الصلاحيات المذكورة؛ `super_admin` يتجاوز المصفوفة؛ رسالة 403 للزبون لا تكشف أسماء الصلاحيات (`common/guards/permissions.guard.ts:30-48`).
- كل مسارات `/admin/*` الـ 201 تحمل `@RequirePermissions`، والاثنان الباقيان في `markets.controller.ts:52,81` يفحصان داخل الدالة (`assertCanReadMarkets`).
- لا يمنح دور `super_admin` إلا المالك، ولا يغيّر أحد أدواره، ولا يُعدَّل حساب المالك إلا بالمالك، ولا يُغيَّر رقم حساب موظف إلا بالمالك (`users.service.ts` `assertMayAssignRoles`, `adminUpdate`).
- مسارات الزبون تفحص الملكية: `orders.service.ts:266` `findOne`، `:553` `revealResult`، `payments.service.ts:226,470,528`، `wallet-topup.service.ts` `lockOwn`، `usdt.service.ts` `lockOwn`.
- المتسلسِلات للزبون تحذف الحقول الداخلية: `orders.service.ts:934-940` `forCustomer`/`itemForCustomer`؛ الكتالوج العام يحذف `costPrice` و`selfDelivery` و`lowStockAlert` ويُنقّي `metadata` (`catalog/products.service.ts:23-44` `withoutCost`, `publicMetadata`).
- **متحقق من الإنتاج:** `GET /catalog/products?limit=2` لا يحتوي `costPrice` ولا معرّفات موردين، و`metadata` فارغة.

**العيوب:**
- **[Z1] متوسطة** — `withoutCost` قائمة حذف (deny-list) لا قائمة سماح: أي عمود جديد حساس في `Product` يتسرب تلقائيًا إلى المتجر. المسار العام يرجع أيضًا `deletedAt` و`sortOrder` وغيرها (`products.service.ts:173-186`).
- **[Z2] متوسطة** — لا يوجد اختبار CI يفرض «كل مسار `/admin` له صلاحية». يوجد فحص في محرك الاكتشاف اليومي (`tools/discovery/checks/admin-permissions.mjs`) لا يمنع الدمج.
- **[Z3] منخفضة** — `users.controller.ts:40,54,61,68` تستقبل `:id` بلا `ParseUUIDPipe` (خطأ 4xx/5xx غير موحّد بدل 400 واضح).
- **[Z4] منخفضة (معلومة عامة)** — `GET /catalog/stats` عام ويكشف عدد الطلبات المسلّمة وعدد الزبائن (`customer/store-facts.service.ts:61-71`) — قرار تسويقي غالبًا، لكنه معلومة تجارية للمنافسين.
- **[Z5] ملاحظة** — الرد على طلب لغير مالكه 403 («belongs to another account») بدل 404 (`orders.service.ts:266`, `payments.service.ts:470`) يكشف وجود المعرّف؛ أثر عملي ضئيل لأن المعرّفات UUID.

---

### 9.4 قاعدة البيانات وحقن SQL والبيانات المخزنة

**حقن SQL — منخفض الخطر (متحقق):**
- 6 مواضع `$queryRawUnsafe`/`$executeRawUnsafe`: `reports/reports.service.ts:113,153,184` (معاملات `$1..$3`)، `maintenance/retention.service.ts:91` (اسم الجدول من ثوابت الخدمة)، `common/reference/reference.service.ts:40` (اسم التسلسل من ثوابت الملف)، `common/locking/lock-order.ts:48` (اسم الجدول من `TABLE_BY_RANK`). لا يوجد `Prisma.raw(`. باقي الاستعلامات الخام قوالب موسومة `$queryRaw\`\`` آمنة.
- يبقى خطر «مستقبلي»: من يمرر يومًا قيمة من المستخدم إلى هذه الدوال يفتح حقنًا. يُنصح بقاعدة lint تمنع `*Unsafe`.

**التشفير في التخزين:**
| البيانات | الحالة | الدليل |
|---|---|---|
| مفاتيح الموردين | AES-256-GCM (`apiKeyEnc`, `apiSecretEnc`) | `providers/provider-setup.service.ts:99-100`, `provider-registry.service.ts:50-51` |
| الأكواد المسلَّمة للزبائن | AES-256-GCM (`OrderResult.valueEnc`) | `schema.prisma:727` |
| مخزون الأكواد المشتراة مسبقًا | مشفر + `codeHash` فريد؛ اللوحة ترى نسخة مقنّعة | `schema.prisma:452-454`, `catalog/code-stock.service.ts:80` |
| رمز Google Drive | مشفر | `admin-tools/google-drive.service.ts` |
| كلمات المرور | Argon2id | — |
| أرقام الهواتف والأسماء والبريد | نص صريح (عادي) | — |
| صور الإيصالات | `bytea` صريح في القاعدة، لا تُحذف أبدًا | `uploads/uploads.service.ts:16-20, 70-87` |
| سجلات استدعاء الموردين `provider_calls.responseBody` | GamesDrop وReloadly يُنقّيان الأكواد قبل الحفظ؛ **FazerCards وFoxReload يحفظان الرد الخام بما فيه الأكواد/PIN صريحة** | انظر D1 |

- **[D1] متوسطة (كامنة)** — `providers/adapters/fazercards.adapter.ts:98,102,111` و`foxreload.adapter.ts:111,114,121` تُرجع `raw: res` كاملًا، ويحفظه `provider-engine.service.ts:609-617` في `provider_calls.responseBody`، فتُخزَّن الأكواد بلا تشفير وتدخل النسخ الاحتياطية. المحوّلان مسجّلان (`provider-registry.service.ts:27`) لكن شاشة الربط تعرف GamesDrop وReloadly فقط (`provider-setup.service.ts:22-25`)؛ **لم يُتحقق** إن كان لهما صف في قاعدة الإنتاج.
- **[D2] متوسطة** — مفتاح تشفير واحد `ENCRYPTION_KEY` بلا معرّف إصدار في النص المشفر (`crypto.service.ts:37-50`: الصيغة `iv.tag.ciphertext`)، فلا تدوير ممكن دون إعادة تشفير كل شيء دفعة واحدة. **فقدان المفتاح = فقدان كل مفاتيح الموردين وكل الأكواد المسلَّمة ومخزون الأكواد**؛ والمفتاح «وُلّد داخل Northflank ولا يُكتب في أي مكان آخر» (`SKILL.md:725-727`) — لا يوجد في المستودع ما يثبت وجود نسخة خارجية آمنة منه (سؤال للمالك).
- **[D3] منخفضة** — صور الإيصالات تُخزّن كما رُفعت دون إعادة ترميز، فتبقى بيانات EXIF (قد تشمل موقع GPS للهاتف) — خصوصية. ولا سياسة احتفاظ لها.
- التشفير على مستوى القرص في Northflank ونسخه الاحتياطية: **غير متحقق** (خارج المستودع).

---

### 9.5 الأسرار ومفاتيح API

**متحقق:**
- لا ملف `.env` حقيقي متتبَّع في git؛ المتتبَّع `.env.example` و`apps/admin/.env.example` فقط، وقيم الأسرار فيهما فارغة.
- مسح أنماط معروفة (مفاتيح Stripe الحية، AWS، Google API، GitHub، Slack، Resend، مفاتيح PEM الخاصة) على شجرة العمل: **لا نتائج**. ملفات `deploy/k8s` تحمل نص «REPLACE_VIA_SECRET_MANAGER» فقط.
- التحقق من البيئة عند الإقلاع: طول `JWT_*` ≥ 32، `ENCRYPTION_KEY` 64 حرفًا سداسيًا، `METRICS_TOKEN` إلزامي في الإنتاج (`config/env.validation.ts`).
- إخفاء الأسرار في السجلات (pino redact) لترويسة `authorization` وكلمات المرور والرموز والحقول `*Enc`/`*Hash` (`common/logging/logger.config.ts:35-68`)، وتنقية أسماء الحقول الحساسة قبل حفظ طلبات الموردين (`adapters/base-http.adapter.ts:121-130` `redact`).
- عنوان كل مورد ثابت في الكود (`provider-setup.service.ts:22-25`) ⇒ لا SSRF ولا تسريب للمفتاح إلى عنوان يختاره موظف.
- النسخة الاحتياطية JSON تستبعد `passwordHash` و`twoFaSecretEnc` ومفاتيح الموردين (`admin-tools/backup.service.ts:138` ووصف `admin-tools.controller.ts:104-110`).

**غير متحقق:** `gitleaks` غير مثبت في بيئة التدقيق فلم يُمسح **تاريخ** git كاملًا (519 إيداعًا)؛ الاعتماد هنا على مهمة CI `Secret scan` (gitleaks-action) التي لم أرَ نتائجها.

**عيوب:**
- **[S1] منخفضة** — مقارنة `METRICS_TOKEN` ليست ثابتة الزمن (`common/metrics/metrics.controller.ts:30`, `common/health/health.controller.ts:57`).
- **[S2] منخفضة** — `foxreload.adapter.ts:23,82` يستعمل `apiKey` بديلًا لسر HMAC عند غياب `apiSecret`.

---

### 9.6 التحقق الخادمي من المدخلات

- **متحقق:** `ValidationPipe` عام مع `whitelist`, `forbidNonWhitelisted`, `forbidUnknownValues`, `transform` (`main.ts:30-40`). المبالغ تؤخذ من الطلب في الخادم لا من العميل (`payments.controller.ts` `initiate`). المعرّفات تُفحص بـ `ParseUUIDPipe` في معظم المسارات. `parseIdentifier` يفرض E.164 أو بريدًا صالحًا (`auth/identifier.ts`).
- **[V1] منخفضة** — `UpdateUserDto.avatarUrl` نص حر بلا طول أقصى ولا فحص رابط (`users/dto/user.dto.ts:41`). لا يُعرض في الواجهات حاليًا (بحث `avatarUrl` في المتجر/اللوحة: نوع فقط)، فالخطر نظافة وتضخم بيانات.
- **[V2] منخفضة** — `X-Correlation-Id` الوارد يُعاد في الرد ويُكتب في السجلات دون فحص طول/صيغة (`common/context/correlation-id.middleware.ts:17-26`).
- حقن الصيغ في CSV محمي: `admin-tools/csv.ts:12` `escapeCell` و`providers/price-export.ts:87` `csvCell`.

---

### 9.7 Webhooks والدفع الإلكتروني

- **Stripe (متحقق من الكود):** التوقيع على البايتات الخام (`main.ts:16` `rawBody: true`)، HMAC-SHA256 بمقارنة ثابتة الزمن، رفض التوقيع الأقدم من 300 ثانية، منع التكرار بقيد فريد `(source, eventId)`، و«رفض افتراضي» لأي بوابة تقرأ إشعارات بلا دالة توقيع (`payments.service.ts:350-401`, `stripe.gateway.ts:115-130`). عنوان العودة من Stripe مقيد بأصول المتجر (`stripe.gateway.ts:48-60`).
- **الإنتاج (متحقق):** `GET /payments/methods` يعيد `WALLET` و`MANUAL` فقط ⇒ Stripe غير مفعّل، فمسار Webhook لا يستقبل شيئًا فعليًا اليوم.
- **[W1] منخفضة** — مسار `POST /webhooks/payments/:source` عام بحد 600 طلب/دقيقة؛ أي مصدر بلا `parseWebhook` يرد `{ignored:true}` بعد بحث في السجل — لا ضرر، لكنه سطح مفتوح. عند فشل `rawBody` يُستعمل `JSON.stringify(body)` الذي سيفشل التحقق (آمن، `payments.controller.ts:117`).
- **[W2] ملاحظة** — Webhooks الموردين (`verifyWebhook`/`parseWebhook` في FazerCards وFoxReload) **كود ميت**: لا يوجد مسار يستدعيها؛ متابعة حالة الموردين تتم بالاستطلاع (polling).
- **[W3] متوسطة (عمل/احتيال)** — الدفع اليدوي يعتمد على صورة إيصال ومراجعة بشرية (`orders.fulfil_manual`)؛ الإيصال المزوّر يُكشف فقط بمطابقة إشعارات البنك (`bank-notices`). التفاصيل في قسم الدفع.
- **[W4] منخفضة–متوسطة** — مفاتيح `Idempotency-Key` عامة غير مقيّدة بالمستخدم ولا بالمسار (`common/idempotency/idempotency.service.ts:35`): مستخدم يرسل مفتاحًا وجسمًا مطابقين لطلب مكتمل لمستخدم آخر يتلقى **رد ذلك المستخدم** المخزّن. الاستغلال يتطلب معرفة مفتاح الضحية (UUID من العميل) فالاحتمال ضعيف، لكن الإصلاح بسيط (ربط المفتاح بـ `userId` و`endpoint`).

---

### 9.8 الرفع (Uploads)

- **متحقق:** النوع من البايتات الأولى فقط (JPEG/PNG/WebP) (`uploads.service.ts:31-40` `sniffImage`)، حد 4MB وملف واحد (`uploads.controller.ts:11`)، الإيصالات `isPublic: false` ولا تُقدَّم إلا لموظف بصلاحية (`admin/payments/:id/proof` → `payments.read`، `admin/usdt/orders/:id/proof` → `usdt.read`، `admin/wallet/topups/:id/proof` → `payments.read`)، والمسار العام `GET /uploads/:id` يرجع فقط `isPublic: true` (`uploads.service.ts:115`) مع `nosniff`. حد 10 إيصالات لكل دفعة.
- **[U1] منخفضة** — التخزين في ذاكرة multer ثم في PostgreSQL: 10 طلبات/دقيقة × 4MB لكل IP ولكل نسخة؛ مع A6/A7 يمكن ضغط ذاكرة الخادم (512MB حسب الخطة). لا إعادة ترميز للصورة (انظر D3).

---

### 9.9 إعادة التوجيه وCORS والترويسات وCSP

- **إعادة التوجيه (متحقق):** `storefront/lib/safe-next.ts` `safeNext` يعالج `//`، `\`، الجداول وأسطر جديدة، و`..`؛ `returnTo` في ربط Google Drive مقيد بـ `safeReturnTo` وموقّع داخل `state` وحيد الاستعمال (`google-drive.service.ts:160,180,199`)؛ عودة Stripe مقيدة. لم يُعثر على إعادة توجيه مفتوحة.
- **CORS (متحقق من الإنتاج):** طلب بأصل غريب لا يتلقى `Access-Control-Allow-Origin`؛ أصل المتجر يتلقاه. في الإنتاج بلا `CORS_ORIGINS` لا يُسمح لأحد (`main.ts:25-28`). المصادقة بترويسة Bearer لا بالكوكيز ⇒ CSRF غير منطبق عمليًا.
- **الترويسات (متحقق من الإنتاج):** المتجر واللوحة: `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `HSTS`, `Permissions-Policy`. الخادم: Helmet كامل (CSP افتراضي، CORP، COOP…). Swagger معطّل في الإنتاج (`/docs` → 404)، و`/metrics` → 401 بلا رمز.
- **[H1] متوسطة (عالية للوحة الإدارة)** — **رموز الوصول والتجديد (30 يومًا) في `localStorage`** في المتجر (`apps/storefront/lib/api.ts:92-93`) واللوحة (`apps/admin/lib/api.ts:32-33`)، و**لا CSP يقيّد السكربتات** (`apps/storefront/next.config.mjs` و`apps/admin/next.config.mjs`: `frame-ancestors` فقط، وتعليق صريح بأن CSP مؤجل). أي ثغرة XSS واحدة (أو مكتبة طرف ثالث مخترقة) تسرق جلسة 30 يومًا، وفي اللوحة تسرق جلسة موظف/مالك. لم يُعثر على XSS حاليًا: `dangerouslySetInnerHTML` يُستعمل فقط لسكربتات ثابتة (`storefront/app/layout.tsx:59`, `admin/app/layout.tsx:24`)، وReact يهرّب النصوص.
- **[H2] منخفضة** — `GET /health/live` عام ويكشف `pid` و`uptime` (`common/health/health.controller.ts:41`).

---

### 9.10 فحص الاعتماديات وفحوص CI الأمنية

- **`npm audit --omit=dev --json` (نُفّذ قراءةً فقط اليوم):** 0 ثغرات في: الجذر، وملف قفل `apps/api` منفردًا (472 اعتمادية إنتاج)، و`apps/admin` (16)، و`apps/storefront` (17). الجذر شاملًا التطوير: 0.
- **CI (`.github/workflows/ci.yml:365-411`):** مهمة «Security checks»: `npm audit` (api: moderate+، الباقي high+ للإنتاج)، `gitleaks-action@v2`، CodeQL `javascript-typescript`، منع تتبع `.env`/`.pem`/`.key`؛ ومسح صورة الخادم بـ Trivy (CRITICAL,HIGH, `ignore-unfixed`). `nightly.yml:52` تدقيق `low` بلا إفشال (`|| true`).
- **[C1] عالية (عملية)** — **Northflank ينشر من فرع النشر دون انتظار CI** (`SKILL.md:720-721`). أي دمج — أو دفع مباشر — يصل إلى الإنتاج حتى لو فشلت فحوص الأمان أو الاختبارات. الحماية الوحيدة هي انضباط «لا دمج إلا بعد CI أخضر» وقواعد حماية الفرع في GitHub (**غير متحقق** منها).
- **[C2] منخفضة** — `aquasecurity/trivy-action@master` غير مثبت على إصدار/SHA (`ci.yml:444`) — خطر سلسلة توريد في CI. باقي الأفعال مثبتة على إصدارات رئيسية (`@v4`, `@v3`) لا على SHA.
- **[C3] ملاحظة** — Trivy يفحص صورة الخادم فقط؛ صور المتجر واللوحة لا تُفحص.

---

### 9.11 حماية الحسابات (تجميع)

| الحماية | المتجر (زبون) | اللوحة (موظف/مالك) |
|---|---|---|
| كلمة مرور قوية + Argon2id | نعم | نعم |
| MFA | لا | **لا** (A2) |
| Passkeys | نعم (بعد التوثيق) | نعم (نفس المسار) |
| قائمة أجهزة وإلغاء | نعم | نعم |
| تنبيه عند دخول جديد/تغيير كلمة المرور | **لا** (لا يوجد إشعار للزبون أو المالك بدخول جهاز جديد) | **لا** |
| قفل القوة الغاشمة | لكل (معرّف، IP) + IP؛ لا سقف لكل حساب (A1) | نفسه |
| تخزين الجلسة في المتصفح | `localStorage` (H1) | `localStorage` (H1) |
| تطبيق المالك Android | — | `flutter_secure_storage` (جيد) — `apps/admin_app/lib/auth/token_store.dart` |
| حظر الحساب يلغي الجلسات فورًا | نعم (`users.service.ts` `setBlocked`) | المالك لا يُحظر |

---

### 9.12 جدول البنود

| البند | الحالة | الدليل (ملف/دالة) | المشكلة | الخطورة | الأولوية |
|---|---|---|---|---|---|
| A1 رموز OTP المرحَّلة | يعمل مع ثغرة | `codes.service.ts:85-106,161` `issue`/`consume`؛ `auth.service.ts:523,538` | لا مهلة إصدار في وضع relay ولا سقف لكل حساب عبر IPs ⇒ قوة غاشمة موزعة ⇒ استيلاء (يشمل المالك) | High (Critical لحساب المالك) | P0 |
| A2 MFA للموظفين | مفقود | `schema.prisma:150` حقول بلا تنفيذ | دخول الموظف/المالك بكلمة مرور فقط | High | P1 |
| A3 رؤية الموظفين لرموز الزبائن + الاستعادة بوسيلة جديدة | يعمل بالتصميم | `auth.service.ts:396` `listRelayPending`؛ `recovery.service.ts:196` `verify`؛ `db-seed.ts:82-98` | موظف `admin` يدخل أي حساب زبون؛ موظف `support` يسلّم حسابًا بهندسة اجتماعية | High (داخلي) | P1 |
| A4 تعداد الحسابات | يعمل مع تسريب | `auth.service.ts:70,228,244` | الردود تكشف وجود الرقم/البريد | Medium | P2 |
| A5 دخول بلا رمز للحساب غير المحمي | يعمل بالتصميم | `auth.service.ts:226-249` `phoneStart` | انتحال أرقام، حسابات وهمية، تذاكر/مدخلات مكشوفة | Medium | P2 |
| A6 `TRUST_PROXY_HOPS` على Northflank | غير متحقق | `main.ts:20-21`؛ `render.yaml:108` (قديم) | قيمة خاطئة = حجب خدمة جماعي أو تجاوز كل الحدود | High (غير مؤكد) | P0 (تحقق) |
| A7 تخزين Throttler | جزئي | `app.module.ts:67-71` | في الذاكرة لكل نسخة، لا Redis | Medium | P1 |
| A8 قفل IP مع CGNAT | يعمل مع أثر جانبي | `configuration.ts:52`؛ `login-guard.service.ts:54-57` | 30 فشلًا يقفل كل من خلف العنوان | Medium | P2 |
| A9 نظافة المصادقة | جزئي | `env.validation.ts:13`؛ `auth.dto.ts:94-97`؛ `codes.service.ts` sha256 | سر غير مستعمل، طول غير محدود، OTP بلا ملح | Low | P3 |
| Z1 المتسلسِل العام للكتالوج | يعمل (متحقق حيًّا) | `products.service.ts:23-44` `withoutCost` | قائمة حذف لا سماح | Medium | P2 |
| Z2 اختبار مصفوفة الصلاحيات في CI | مفقود | `tools/discovery/checks/admin-permissions.mjs` (يومي فقط) | لا يمنع دمج مسار بلا صلاحية | Medium | P2 |
| Z3 `ParseUUIDPipe` في `users` | جزئي | `users.controller.ts:40-68` | أخطاء غير موحدة | Low | P3 |
| Z4 `catalog/stats` عام | يعمل | `store-facts.service.ts:61` | كشف حجم الأعمال | Low | P3 |
| SQL الخام | سليم | `reports.service.ts:113,153,184`؛ `lock-order.ts:48`؛ `reference.service.ts:40`؛ `retention.service.ts:91` | خطر مستقبلي فقط | Low | P3 |
| D1 أكواد صريحة في `provider_calls` | كامن | `fazercards.adapter.ts:98-111`؛ `foxreload.adapter.ts:111-121`؛ `provider-engine.service.ts:609-617` | أكواد/PIN بلا تشفير إن فُعّل المورّدان | Medium | P2 |
| D2 مفتاح التشفير الوحيد | يعمل بلا تدوير | `crypto.service.ts:37-50` | لا إصدار/تدوير؛ فقده يُتلف كل الأكواد والمفاتيح | Medium | P1 |
| D3 EXIF واحتفاظ الإيصالات | جزئي | `uploads.service.ts:70-108` | خصوصية، لا حذف | Low | P3 |
| أسرار في المستودع | سليم (شجرة العمل) | `.env.example` فارغ؛ لا أنماط مفاتيح | تاريخ git غير ممسوح محليًا | Low | P3 |
| S1 مقارنة رمز المقاييس | جزئي | `metrics.controller.ts:30`؛ `health.controller.ts:57` | ليست ثابتة الزمن | Low | P3 |
| S2 HMAC FoxReload | كامن | `foxreload.adapter.ts:82` | apiKey كسر احتياطي | Low | P3 |
| ValidationPipe | سليم | `main.ts:30-40` | — | — | — |
| V1 `avatarUrl` | جزئي | `users/dto/user.dto.ts:41` | بلا طول/صيغة | Low | P3 |
| V2 Correlation-Id | جزئي | `correlation-id.middleware.ts:17-26` | بلا فحص | Low | P3 |
| Webhook Stripe | سليم (غير مفعّل حيًّا) | `stripe.gateway.ts:115-130`؛ `payments.service.ts:350-401` | — | — | — |
| W2 Webhooks الموردين | كود ميت | `fazercards.adapter.ts:71-89`؛ `foxreload.adapter.ts:78-98` | لا مسار يستدعيها | Low | P3 |
| W3 الإيصال المزوّر | يعتمد على البشر | `payments.service.ts` `approveManual`؛ `bank-notices` | احتيال تشغيلي | Medium | P1 (في قسم الدفع) |
| W4 Idempotency غير مقيّد بالمستخدم | جزئي | `idempotency.service.ts:35` `claim` | إعادة رد مستخدم آخر | Low–Medium | P2 |
| الرفع | سليم | `uploads.service.ts:31-53,115` | — | — | — |
| U1 ذاكرة الرفع | جزئي | `uploads.controller.ts:11` | ضغط ذاكرة مع حدود ضعيفة | Low | P3 |
| إعادة التوجيه | سليم | `storefront/lib/safe-next.ts`؛ `google-drive.service.ts:160` | — | — | — |
| CORS | سليم (متحقق حيًّا) | `main.ts:25-28` | — | — | — |
| H1 الرموز في localStorage بلا CSP | يعمل مع خطر | `storefront/lib/api.ts:92-93`؛ `admin/lib/api.ts:32-33`؛ `next.config.mjs` | XSS واحد = سرقة جلسة 30 يومًا | Medium (High للوحة) | P1 |
| H2 `/health/live` | يعمل | `health.controller.ts:41` | يكشف pid/uptime | Low | P3 |
| الاعتماديات | سليم (0 ثغرات) | `npm audit` على 4 ملفات قفل | — | — | — |
| C1 النشر دون CI | خطر عملية | `SKILL.md:720-721` | فحوص الأمان لا تحرس الإنتاج | High | P0 |
| C2 Trivy غير مثبت | جزئي | `ci.yml:444` | سلسلة توريد CI | Low | P2 |
| C3 فحص صور الواجهات | مفقود | `ci.yml` | Trivy للخادم فقط | Low | P3 |
| تنبيه دخول جهاز جديد | مفقود | لا كود | لا يعلم الزبون/المالك بالاستيلاء | Medium | P2 |

---

### 9.13 حدود هذا القسم (ما لم يُتحقق منه)

1. **متغيرات بيئة الإنتاج على Northflank** (`TRUST_PROXY_HOPS`, `OTP_PROVIDER`, `CORS_ORIGINS`, عدد النسخ، `WEBAUTHN_*`): غير موجودة في المستودع ولم أطّلع عليها. ما ذكرته عنها استنتاج من الكود ومن ترويسات عامة.
2. **قواعد حماية الفرع في GitHub** ونتائج مهام CI الأخيرة (gitleaks/CodeQL/Trivy): لم تُقرأ.
3. **تاريخ git كاملًا** لم يُمسح بـ gitleaks (غير مثبت محليًا)؛ المسح كان بأنماط على شجرة العمل الحالية.
4. **لا اختبار اختراق ديناميكي**: لم تُرسل طلبات دخول/تخمين/رفع إلى الإنتاج (ممنوع ضمن النطاق). تقديرات A1 حسابية لا تجريبية.
5. **تشفير القرص والنسخ الاحتياطية في Northflank**، وصلاحيات الوصول إلى لوحة Northflank نفسها وحساب GitHub: خارج المستودع.
6. **عدد حسابات الموظفين وأدوارهم الفعلية في الإنتاج**، ووجود صفوف FazerCards/FoxReload: لم أصل إلى القاعدة (مقصود).
7. **تطبيق Flutter للزبائن (`apps/mobile`)** لم يُراجع أمنيًا بعمق؛ تطبيق المالك راجعتُ تخزين الرموز فقط.
8. ترقيم الأسطر صحيح للإيصال `a8565a1`.

---

### 9.14 التقييم: **68 / 100**

**التفسير:**
- **+ (أساس قوي، ~80 لو قيس الكود وحده):** حارس مصادقة افتراضي الرفض، مصفوفة صلاحيات مطبّقة على 100% من مسارات الإدارة، Argon2id، تدوير رموز تجديد مع كشف السرقة، إلغاء جلسات فوري، تشفير AES-GCM للأكواد والمفاتيح، تحقق صارم من المدخلات، فحص بايتات الصور، توقيع Webhook مع منع التكرار، حماية CSV وإعادة التوجيه، CORS بقائمة سماح (متحقق حيًّا)، 0 ثغرات في الاعتماديات، وCI يضم gitleaks وCodeQL وTrivy، وسجل تدقيق للأفعال الحساسة.
- **− 12:** نموذج OTP المرحَّل (A1 + A3): مسار استيلاء موزع على أي حساب هاتفي بما فيه المالك، وثقة كاملة بكل موظف `admin` على حسابات الزبائن.
- **− 8:** لا MFA للموظفين والمالك (A2) مع رموز في `localStorage` بلا CSP (H1).
- **− 7:** الإنتاج ينشر دون انتظار CI (C1)، و`TRUST_PROXY_HOPS` مجهول مع Throttler في الذاكرة (A6/A7).
- **− 5:** مفتاح تشفير وحيد بلا تدوير ولا نسخة خارجية مؤكدة (D2)، وأكواد صريحة كامنة في `provider_calls` (D1)، وغياب تنبيهات الدخول.

---

### 9.15 توصيات (اقتراحات — لا تنفيذ قبل أمر جديد)

**P0 (حرجة):**
1. **التحقق من `TRUST_PROXY_HOPS` على Northflank** (جهد S، لا تبعيات): قراءة القيمة، ثم اختبار في بيئة staging أن `req.ip` = عنوان الزبون وأن `X-Forwarded-For` المزيف لا يغيّره. الخطر: قيمة خاطئة تحجب الدخول عن الجميع.
2. **سد ثغرة A1** (جهد M، تبعية: لا شيء): مهلة إصدار في وضع relay أيضًا؛ سقف يومي لعدد الرموز المُصدرة/المحروقة لكل حساب مع **تنبيه للمالك** بدل القفل؛ رموز 8 أرقام لإعادة التعيين؛ تأخير متزايد لكل حساب لا يقفل المالك. اختبار تكامل يثبت أن 5 رموز × 5 محاولات من IPs مختلفة تُوقف. الخطر: إزعاج زبائن حقيقيين إن ضُيّق كثيرًا.
3. **منع النشر قبل CI** (جهد S): تفعيل حماية فرع النشر (Require status checks) في GitHub، أو ربط Northflank بـ webhook بعد نجاح CI بدل البناء التلقائي من الفرع.

**P1 (مهمة):**
4. MFA (TOTP) إلزامي لكل دور غير `customer`/`agent` (جهد M–L؛ الحقول موجودة في المخطط؛ تبعية: هجرة Prisma صغيرة لا تحذف بيانات).
5. تقليص رؤية رموز الترحيل: صلاحية مستقلة `auth.relay` بدل `users.write`، أو الانتقال إلى `twilio_verify` (مدعوم أصلًا في الكود) (جهد S–M).
6. موافقة المالك (أو شخصين) لأي استعادة بوسيلة اتصال **جديدة** لحساب له رصيد/طلبات، مع إشعار للوسيلة القديمة (جهد M).
7. CSP بـ nonce للمتجر واللوحة، ونقل رمز التجديد إلى كوكي `HttpOnly; Secure; SameSite=Strict` (جهد L؛ تبعية: تغيير `lib/api.ts` في التطبيقين ومسار `/auth/refresh`؛ خطر: كسر الدخول إن لم يُختبر مع تطبيق Flutter).
8. تخزين Throttler في Redis الموجود (جهد S).
9. نسخة خارجية مؤمنة من `ENCRYPTION_KEY` + إضافة معرّف إصدار للنص المشفر لتمكين التدوير (جهد M؛ خطر عالٍ إن نُفّذ خطأ — يحتاج اختبار استعادة).

**P2 (تحسينات):** تحويل `withoutCost` إلى قائمة سماح + اختبار e2e يفحص غياب الحقول؛ اختبار CI لمصفوفة صلاحيات المسارات؛ تقييد `Idempotency-Key` بالمستخدم والمسار؛ تنقية `raw` في FazerCards/FoxReload؛ ردود موحدة في `phone/start` و`register`؛ تنبيه «دخول من جهاز جديد»؛ رفع سقف قفل IP أو ربطه بـ CAPTCHA؛ تثبيت `trivy-action` على SHA.

**P3 (مستقبلية):** HMAC لأكواد OTP بدل SHA-256؛ إعادة ترميز الصور وحذف EXIF وسياسة احتفاظ؛ إزالة `JWT_REFRESH_SECRET` غير المستعمل؛ مقارنة ثابتة الزمن لرمز المقاييس؛ إخفاء `pid` من `/health/live`؛ فحص Trivy لصور الواجهات؛ قاعدة lint تمنع `$queryRawUnsafe`.

**للحفاظ على الميزات ومنع فقد البيانات عند تنفيذ ما سبق:** كل تغيير في المصادقة يمر باختبارات `test/e2e/auth.e2e-spec.ts` و`test/integration/auth-accounts.spec.ts` القائمة؛ لا تُحذف جلسات/بصمات قائمة إلا بقرار؛ أي تغيير في صيغة التشفير يُنفَّذ «قراءة القديم والجديد معًا» ثم إعادة تشفير تدريجية بعد نسخة احتياطية متحقق من استعادتها.

---

### 9.16 أسئلة لصاحب المشروع

1. ما قيمة `TRUST_PROXY_HOPS` في أسرار `patron-api` على Northflank، وكم نسخة من الخادم تعمل؟
2. هل توجد نسخة من `ENCRYPTION_KEY` محفوظة خارج Northflank (خزنة كلمات مرور مثلًا)؟ فقدانها يُتلف كل الأكواد ومفاتيح الموردين.
3. كم حساب موظف موجود فعلًا، وما أدوارهم؟ هل يحتاج أحد غيرك إلى رؤية رموز دخول الزبائن؟
4. هل لحسابك (المالك) رقم هاتف مسجل؟ إن نعم فهو معرّض لـ A1 حتى يُسد.
5. هل حماية فرع النشر في GitHub مفعّلة (Require status checks)؟ وهل يملك أحد غيرك صلاحية الدفع المباشر إليه أو إلى لوحة Northflank؟
6. هل تقبل الانتقال من ترحيل الرموز يدويًا إلى مزود آلي (Twilio Verify عبر واتساب) — مع تكلفته لكل رسالة؟
7. هل صفوف FazerCards وFoxReload موجودة أو مخطط تفعيلها؟
8. هل نشر أرقام «الطلبات المسلّمة» و«عدد الزبائن» في المتجر مقصود تسويقيًا؟
## 10. الجودة والاختبارات والنسخ الاحتياطي والمراقبة

### 10.1 الاختبارات (أرقام من سجلات CI للإيداع `a8565a1`)

| المجموعة | الملفات | النتيجة في CI | مصدر الرقم |
|---|---|---|---|
| API · Unit (`test/unit`) | 184 ملف `*.spec.ts` | **184 مجموعة، 2,446 اختبارًا، كلها ناجحة** (44.7 ثانية) | سجل مهمة «API · unit tests» |
| API · Integration (`test/integration`، Postgres وRedis حقيقيان) | 31 ملف spec | **31 مجموعة، 202 اختبار ناجح** (126 ثانية) | سجل «API · integration & e2e» |
| API · E2E (`test/e2e/*.e2e-spec.ts`) | 6 ملفات (`auth`, `checkout`, `checkout-edges`, `money-flows`, `price-export`, `supplier-live-quote`) | **6 مجموعات، 64 اختبارًا ناجحًا** | السجل نفسه |
| API · Resilience (`test/resilience`) | 5 ملفات (فشل القاعدة، انقطاع المورّد، فشل الطابور، ترتيب الأقفال، الإجهاد) | **لا تعمل حاليًا** (Nightly معطّل وكان يفشل) | `gh api …/actions/workflows` |
| API · Load (`test/load/checkout.load.js`، k6) | 1 | **لا يعمل** (موجود فقط في `deploy.yml` الميت) | محتوى الملفات |
| Checkout بمتصفح (CI) | `tests/live/checkout-flow.mjs` | 14/14 ناجح (يشمل «approving the transfer pays the order — PAID») | سجل «Checkout · a real order in a browser» |
| فحص المتجر الحي | `tests/live/check.mjs` | 389 ناجح، 0 فشل | سجل «Live shop» |
| تطبيق المالك Flutter (`apps/admin_app/test`) | 7 ملفات | 89 اختبارًا ناجحًا | سجل «Admin app · analyze & test» |
| `apps/mobile` | 1 (`widget_test.dart`) | 1 ناجح (هيكل فقط) | سجل «Mobile» |
| `tools` (discovery/AI team) | — | 43 ناجح | سجل «Tools» |
| **لوحة الإدارة `apps/admin`** | **0 ملفات اختبار** | lint + typecheck + build فقط | `find apps/admin -name '*.test.*' -o -name '*.spec.*'` ← فارغ |
| **المتجر `apps/storefront`** | **0 ملفات اختبار** | lint + typecheck + build فقط | كذلك |

**عتبة التغطية** (`apps/api/test/jest-unit.json`): branches ≥ 70%، functions ≥ 80%، lines ≥ 80% (لا عتبة للـ statements). **التغطية الفعلية** في CI: Statements 88.27%، Branches 83.13%، Functions 86.49%، Lines 89.63% — أعلى من العتبة. تُقاس التغطية لاختبارات الوحدة فقط، وتستثني `*.module.ts`، `*.dto.ts`، `main.ts`، `worker.ts` وملفات التشغيل.

**نقاط قوة الاختبارات:** وجود اختبارات تزامن على المال (`money-states.concurrency`, `wallet*.concurrency`, `checkout.concurrency`, `usdt.concurrency`, `agents-commissions.concurrency`)، واختبار استعادة نسخة احتياطية كاملة (`backup-restore.spec.ts`) واختبارات ذاكرة للنسخ (`backup-memory`, `backup-uploads-memory`)، واختبارات تكامل لـ GamesDrop وReloadly بـ `nock`.

**الثغرات:** صفر اختبارات للواجهتين (وهما 44.5 ألف سطر)؛ اختبارات المرونة والحِمل لا تعمل؛ لا اختبار تكامل خاص بمحوّلَي FazerCards وFoxReload ضمن `test/integration` (قد تكون مغطاة في الوحدة — لم أفصّل)؛ التغطية لا تشمل الواجهات.

### 10.2 الأخطاء والعيوب المكتشفة (ضمن نطاق البنية والجودة)

1. **النسخة الاحتياطية للتطبيق لا تكفي لإعادة بناء المتجر كاملًا** — `apps/api/src/modules/admin-tools/backup.service.ts` (المصفوفة `TABLES`، `BACKUP_VERSION = 4`). بمقارنة النماذج الـ66 بجداول النسخة (44)، الجداول **المستبعدة** 22: `provider`، **`productProvider`**، **`providerCall`**، `checkoutQuote`، `quoteItem`، `quoteItemInput`، `dailyRollup`، `deviceToken`، `idempotencyRecord`، `inboundWebhook`، `loginAttempt`، `notification`، `notificationTemplate`، `outboxEvent`، `refreshToken`، `staffNotification`، `staffNotificationPref`، `storeEvent`، `upload` (له ملف ثانٍ)، `verificationToken`، `webAuthnChallenge`، `backupRun`. أغلبها مستبعد بقصد، لكن:
   - **`productProvider` (ربط كل منتج بمورّده وتكلفته) و`provider` (إعداد المورّدين دون المفاتيح) غير محفوظين**: بعد الاستعادة تكون المنتجات بلا مورّد، فيتوقف التسليم الآلي حتى يُعاد الربط. التعليق في رأس الملف يذكر استبعاد «provider API keys» فقط، وتوثيق `DISASTER_RECOVERY.md` يقول إن النسخة تحمل «everything the shop is rebuilt from» — وهذا غير دقيق.
   - **`providerCall` (سجل كل عملية شراء من المورّد وتكلفتها)** غير محفوظ، مع أن `retention.service.ts` يصفه بأنه سجل «يُحفظ للأبد بقرار المالك»، وأن حدّ الصرف اليومي `ProviderEngine.spentToday` ولوحة المورّدين (`CALL_COST_SQL`) يحسبان التكاليف منه. ضياعه يعني ضياع أثر التكلفة الفعلية والتسوية مع المورّد.
   - منتجات الأقسام الكبيرة (`pc-keys`، `intl-cards`، `intl-airtime`) لا تُحفظ إلا إذا ارتبط بها طلب أو سعر أو غيره (شرط `where` في `TABLES`)؛ الافتراض أنها «تُعاد من المورّد تلقائيًا».
   - الاختبار `test/unit/backup.service.spec.ts` يتحقق فقط من استبعاد 4 جداول، ولا يوجد اختبار يمنع إضافة جدول جديد دون قرار صريح بشأن النسخة.
   - **التخفيف القائم:** نسخ Northflank اليومية (`pg dump`) تحفظ كل الجداول (انظر 10.6).
2. **النشر غير مشروط بنجاح الاختبارات** (1.7) — عيب في خط التسليم: إيداع يكسر الاختبارات يصل للزبائن قبل أن يظهر الفشل.
3. **العامل يعمل داخل عملية الـ API على 0.2 vCPU** (1.5) — التعليق في `supplier-catalog.processor.ts` نفسه يقرّ: «قراءة الكتالوج تشغل المعالج طويلًا على 0.2 vCPU». أي مهمة كتالوج ثقيلة (02:27، 04:13، 04:53، 05:43 UTC، وبعد كل إقلاع) تنافس طلبات الزبائن على المعالج نفسه. أثرها الفعلي على زمن الاستجابة **لم يمكن قياسه** (لا وصول إلى مقاييس Northflank أو `/metrics`).
4. **تعليقات وتوثيق مخالف للواقع:** `queues.module.ts` و`worker.ts` (عامل منفصل)، `DISASTER_RECOVERY.md` (Render المجاني، WAL، Kubernetes، «~500 orders/minute on 3 API pods and 2 workers»)، `OBSERVABILITY.md` (Prometheus scrape لـ `patron-worker:3001`). من يعتمد على هذه الوثائق أثناء حادثة سيتخذ قرارات خاطئة.
5. **لا يوجد livenessProbe** في Northflank (1.3)؛ تعليق العملية لا يؤدي إلى إعادة تشغيل تلقائي. (`HEALTHCHECK` داخل `Dockerfile` لا تستخدمه منصات Kubernetes.)
6. **تكلفة الشراء تُستخرج من JSON السجلات** (`responseBody->>'unitPrice'`, `requestBody->>'maxUnitCost'`) بدل عمود مالي منظَّم، والتعبير مكرّر حرفيًا في `provider-engine.service.ts` (`spentToday`) و`supplier-board.ts` (`CALL_COST_SQL`) — يكفي أن يغيّر مورّد شكل الرد ليختلّ حدّ الصرف اليومي بصمت.
7. **دالتان بالاسم نفسه ودلالة مختلفة:** `toNum` في `catalog/trial-mode.ts` تعيد `null` للقيمة الفارغة، وفي `providers/supplier-board.service.ts` تعيد `0` — مصدر محتمل لأخطاء عند النقل بينهما.
8. **قرارات تشغيلية داخل الترحيلات** (1.4): تشغيل «وضع التجربة» افتراضيًا في الإنتاج عبر ترحيل، ويجب على المالك تذكّر إطفائه قبل الطرح.

> لم أجد أخطاء صياغة/أنواع: `lint:check` و`typecheck` و`build` ناجحة لكل التطبيقات في CI. عدد تعليقات `TODO/FIXME/HACK` في الكود: 2 فقط. `@ts-ignore`: 0. `as any`/`: any`: 7. `eslint-disable`: 41. (كلها بـ `grep` على `api/src` و`admin` و`storefront`.)

### 10.3 الكود المكرر وقابلية الصيانة

**تكرار بين الواجهتين** (مقارنة ملفات بالمسار نفسه في `apps/admin` و`apps/storefront`):
- متطابقة تمامًا (`cmp`): `app/fonts/cairo.ts`، `lib/paylogos.ts`، `next-env.d.ts`.
- متشعّبة بالاسم نفسه: `lib/api.ts` (664/556 سطرًا)، `lib/format.ts` (88/45)، `lib/hooks.ts` (82/89)، `lib/sounds.ts` (174/156)، `lib/topups.ts` (76/107)، `lib/countries.ts` (22/102)، `components/ErrorReporter.tsx`، `components/PayLogo.tsx`، `components/WakeBanner.tsx`.
- السبب البنيوي: `packages/types` فارغ رغم أنه أُنشئ لهذا الغرض، ولا توجد حزمة مشتركة للدوال المساعدة.

**أكبر الملفات** (`wc -l`، خارج node_modules):

| الأسطر | الملف |
|---|---|
| 1,332 | `apps/api/src/bootstrap/catalog-guides.ts` |
| 1,178 | `apps/admin/components/suppliers/SupplierTools.tsx` |
| 1,126 | `apps/admin/app/(app)/orders/[id]/page.tsx` |
| 940 | `apps/api/src/modules/orders/orders.service.ts` |
| 827 | `apps/api/src/modules/providers/adapters/reloadly.adapter.ts` |
| 801 | `apps/api/src/bootstrap/catalog-pack.ts` |
| 716 | `apps/api/src/bootstrap/supplier-pack.ts` |
| 713 | `apps/admin/components/BackupCenter.tsx` |
| 672 | `apps/api/src/modules/providers/intl-airtime.service.ts` |
| 664 | `apps/admin/lib/api.ts` |
| 663 | `apps/api/src/modules/providers/provider-engine.service.ts` |
| 663 | `apps/api/src/modules/payments/payments.service.ts` |

وحدة `providers` وحدها تضم ~38 ملفًا (census, import, bulk-catalog, intl-airtime, reloadly-census, reloadly-giftcards, trial-catalog, price-watch, price-export, live-quote, supply-feasibility, supplier-board…) — أعقد منطقة في المشروع وأكثرها نموًا، وتنفذ 7 منها أعمالًا عند الإقلاع.

**عوامل إيجابية للصيانة:** 22 ADR، وتعليقات كثيفة (عربية في الإضافات الحديثة)، وقواعد صارمة في `CLAUDE.md`، و`strictNullChecks`/`noImplicitAny` مفعّلة، وفحص انجراف المخطط في CI. **عوامل سلبية:** فرع `main` ميت منذ يوليو تقريبًا (481 إيداعًا خلفه)، و8 طلبات دمج مكدّسة قديمة، وكثرة وثائق متقادمة (أكثر من 30 ملف `.md` في `docs/`، بعضها يصف Render/Railway/Kubernetes)، و12MB من لقطات الشاشة داخل `docs/` في المستودع.

**الاستعلامات الخام:** 128 استدعاء `$queryRaw/$executeRaw`، منها 7 `*Unsafe` (`reports.service.ts` ×3، `retention.service.ts`، `reference.service.ts`، `lock-order.ts`). فحصتها: كلها تمرّر القيم كمعاملات (`$1…`) وأسماء الجداول/التسلسلات من ثوابت داخلية، فلا حقن ظاهر، لكنها نمط يحتاج مراجعة عند كل تعديل.

### 10.4 الأداء

**قياسات حيّة من بيئة التدقيق** (الزمن الكلي يشمل ~0.33 ثانية شبكة/وكيل — زمن `health/live` نفسه 0.33 ثانية):

| الطلب | الزمن | الحجم |
|---|---|---|
| `health/live` | 0.33s | 47B |
| `catalog/products?limit=1` (العدد الكلي 24,300) | 0.48s | 1.1KB |
| `catalog/products?…&category=intl-cards&brand=steam` (فلتر JSON) | 0.36–0.38s | 1.3KB |
| `catalog/card-brands?limit=24` (تجميع على `metadata`) | 0.49–0.68s | 4.5KB |
| `catalog/products?limit=24&search=بطاقة` | 0.80–0.85s | 25KB |
| `catalog/products?limit=24&page=500` (offset 11,976) | 1.14–1.19s | 31KB |
| `catalog/products?limit=100&page=240` (offset 23,900) | 1.40–1.61s | 140KB |
| `catalog/games?limit=100` | 0.55–0.60s | 80KB |
| الصفحة الرئيسية للمتجر | 0.45s | 11KB (`Cache-Control: no-store`) |

**تقييم:** الأداء الحالي مقبول لحجم ~24 ألف منتج، لكن:
- **فلاتر JSON بلا فهارس:** `products.service.ts` (`findAllPublic`، `cardBrands`، `brandAreas`) وتصفية `visibleWhere/visibleSql` في `trial-mode.ts` تستخدم `metadata->'cardBrand'->>'key'`، `metadata->'area'->>'code'`، `metadata ? 'cardBrand'`، و`?|` على مفاتيح وضع التجربة. فهارس `products` الموجودة: `sku` فريد، `(categoryId,isActive)`، `(gameId,isActive)`، `(type,isActive)`، `isFeatured`، وفهرس جزئي `(categoryId,sortOrder) WHERE deletedAt IS NULL AND isActive` — **لا يوجد فهرس GIN على `metadata` ولا فهرس تعبيري على `cardBrand.key`/`area.code`** (`grep "CREATE.*INDEX"` في الترحيلات). مع تشغيل «وضع التجربة» يصير شرط الظهور `OR` يشمل `metadata ?|` فيقلّ استخدام الفهرس الجزئي.
- **البحث بـ `ILIKE '%…%'`** على `nameAr`/`nameEn`/`sku` (`searchWords`) وعلى `metadata->'cardBrand'->>'ar'` — فهرس trigram موجود لجدول `games` فقط (`games_name_trgm_idx`)، وليس لـ `products`.
- **ترقيم بـ OFFSET** حتى 500 صفحة × 100 (`pagination.dto.ts`: `page ≤ 500`, `limit ≤ 100`) مع `count(*)` في كل طلب؛ الزمن يزيد خطيًا (قيس: ~1.2–1.6 ثانية عند العمق الأقصى).
- **الصور غير محسّنة** في المتجر (`images.unoptimized: true`)، و HTML المتجر `no-store` (لا تخزين مؤقت على مستوى الصفحة)، بينما ردود الكتالوج `public, max-age=60, stale-while-revalidate=300` (جيد).
- **إيجابيات:** ضغط `compression` (تعليق `main.ts`: الكتالوج من ~340KB إلى ~40KB)، تسعير الصفحة دفعة واحدة (`pricingContext` + `availabilityMap` بدل N+1)، فهارس BRIN/keyset للجداول الكبيرة، تقارير من `daily_rollups`.

### 10.5 قابلية التوسع

| القيد | الأثر | الدليل |
|---|---|---|
| نسخة API واحدة 0.2 vCPU/512MB تشغّل HTTP + 11 معالج طوابير + outbox + مؤقتات + أعمال كتالوج | سقف منخفض جدًا؛ أي ذروة أو مهمة ثقيلة تبطئ المتجر | Northflank + `app.module.ts` |
| Postgres 0.2 vCPU/512MB، قرص 4GB، نسخة واحدة، بلا نسخة قراءة | نقطة فشل واحدة؛ التقارير والكتالوج والمال على القرص نفسه | Northflank addon |
| Redis 0.1 vCPU/256MB | محدود؛ سياسة الطرد مجهولة | Northflank addon |
| Throttler في الذاكرة | لا يعمل صحيحًا مع أكثر من نسخة | `app.module.ts` |
| `worker.ts` جاهز لكنه غير مستخدم | الفصل ممكن بتكلفة خدمة إضافية فقط | `package.json` ← `start:worker` |

الكود نفسه مكتوب بنمط يتحمّل التوسع (Outbox مع `SKIP LOCKED`، مهام BullMQ idempotent، أقفال مرتبة، keyset)، لكن **البنية التحتية المنشورة هي الحد الأدنى**، والتوثيق يفترض بنية أكبر بكثير غير موجودة.

### 10.6 النسخ الاحتياطي واستعادة الخدمة

**طبقة 1 — نسخ Northflank الأصلية (تحقّق مباشر):**
- جدول واحد: `pg dump` مضغوط `gz`، **يوميًا 03:17 UTC**، **احتفاظ 14 يومًا** (`/addons/patron-db/backup-schedules`).
- النسخ الموجودة: 3 مكتملة — `17/12/2026 03:17`، `18/12/2026 03:17`، ونسخة يدوية `pre-mauritania-only` (17/12 02:23). القاعدة نفسها أُنشئت 2026-12-17، فلا توجد نسخ أقدم.
- **أقصى فقد بيانات (RPO) فعلي ≈ 24 ساعة**، وليس «5 دقائق» كما يدّعي `DISASTER_RECOVERY.md` (لا WAL archiving ولا PITR).
- النسخ مخزّنة لدى المزوّد نفسه (ليست خارج الموقع ولا مقفلة «Object Lock» كما يصف التوثيق).

**طبقة 2 — نسخ التطبيق (`BackupService`، الكود):**
- تنزيل JSON عادي (`GET /admin/backup`)، أو مشفّر بعبارة مرور (`POST /admin/backup/encrypted`: scrypt N=2^17 + AES-256-GCM)، أو مجدول إلى Google Drive (يومي/أسبوعي، مشفّر بـ `BACKUP_ENCRYPTION_KEY`، صلاحية `drive.file` فقط، احتفاظ قابل للضبط)، مع ملف ثانٍ للإيصالات والصور (`uploads-backup.ts`)، وسجل `backup_runs`، وتنبيه عاجل عند الفشل (`backup.failed`)، والتحقق من ملف دون كتابة (`POST /admin/backup/verify`)، ومشغّل استعادة منفصل (`restore-runner.ts`: يرفض قاعدة فيها زبائن، معاملة واحدة، ويتحقق من تطابق أرصدة المحافظ مع الدفتر).
- **هل الجدولة إلى Google Drive مفعّلة في الإنتاج فعلًا؟ لم يمكن التحقق** (تحتاج صلاحية إدارة؛ متغيرات `GOOGLE_*` و`BACKUP_ENCRYPTION_KEY` لا تظهر في المتغيرات العادية).
- **النقص الجوهري:** جداول المورّدين والربط وسجل الشراء غير محفوظة (10.2 بند 1).

**الاستعادة:** إجراء موثّق (`prisma migrate deploy` ثم `restore-runner`)، ومختبر آليًا في CI (`backup-restore.spec.ts`). **لا يوجد دليل على تجربة استعادة فعلية لنسخة Northflank** ولا على تمرين دوري («Restore drill: Quarterly» في التوثيق — لم يمكن التحقق من تنفيذه). **دوران مفتاح `ENCRYPTION_KEY` غير موجود** (التوثيق نفسه: «There is currently no rotation mechanism»). المفاتيح الثلاثة (`ENCRYPTION_KEY`، `BACKUP_ENCRYPTION_KEY`، عبارات المرور) يجب أن تكون محفوظة لدى المالك خارج الخادم — **لم يمكن التحقق**.

### 10.7 المراقبة والتنبيهات

| الأداة | موجودة في الكود | تعمل في الإنتاج؟ |
|---|---|---|
| سجلات JSON بـ pino مع `correlationId` وحجب الأسرار | نعم (`common/logging`) | نعم (سجلات Northflank) — الاحتفاظ والبحث **لم يمكن التحقق** |
| Prometheus `/metrics` (`prom-client`) + `MetricsCollector` كل 15 ثانية | نعم | المسار يرد 401 (محمي)، و**لا يوجد في مشروع Northflank أي خادم Prometheus/Grafana يقرأه**: المقاييس تُحسب وتستهلك موارد دون أن يراها أحد |
| OpenTelemetry (`tracing.ts`، `bullmq-otel`) | نعم | المتغير `OTEL_ENABLED` موجود (قيمته غير مقروءة)، ولا يوجد collector في Northflank — **لم يمكن التحقق** من وجهة الإرسال |
| Sentry أو ما يماثله لتتبع الأخطاء | **لا** (`grep -i sentry` فارغ) | — مكوّنات `ErrorReporter` في الواجهتين ترسل الأخطاء إلى الـ API نفسه (`store_events`) |
| مراقبة توفّر خارجية (uptime) | لا يوجد إعداد في المستودع | `live-check.yml` يعمل بعد كل دفعة فقط؛ جدولته اليومية لا تعمل (1.8) |
| تنبيهات داخل التطبيق للمالك | نعم: `StaffNotifications` (فشل النسخ، مساحة القاعدة 70%/85%، صحة المورّدين كل دقيقتين، فحص الذكاء اليومي، تذكير العاجل كل 10 دقائق) | تعمل إن كانت العملية حيّة — **إن سقط الخادم نفسه لا يصل أي تنبيه** |
| تنبيهات Northflank (فشل نشر، إعادة تشغيل) | — | **لم يمكن التحقق** |

**الخلاصة:** المراقبة «من الداخل» جيدة، لكن لا توجد مراقبة «من الخارج» تنبّه عند توقف المتجر كليًا، ولا لوحة مقاييس.

### 10.8 وثائق استعادة الخدمة (DR)

`docs/DISASTER_RECOVERY.md` مفصّل في جزء النسخ من داخل التطبيق، لكنه **مزيج من وصف حقيقي ووصف لبنية غير موجودة**: يبدأ بـ «On Render's free plan (the shop as it runs today)» (لم يعد صحيحًا)، ثم أهداف RPO 5 دقائق/RTO 30 دقيقة مبنية على WAL وObject Lock وKubernetes (`kubectl scale …`) — لا شيء منها موجود. لا يوجد دليل تشغيل (runbook) خاص بـ Northflank: كيف تُستعاد نسخة `pg dump` اليومية، من يملك الصلاحية، وكم يستغرق. يحتوي `deploy/scripts/reconcile.sql` للتسوية بعد الاستعادة، لكنه مكتوب لبوابة دفع آلية غير مستخدمة حاليًا (الدفع اليدوي هو الأساس).

---

### جدول البنود والنتائج (القسمان 1 و10)

| الميزة/البند | الحالة | الدليل (ملف/دالة) | المشكلة | الخطورة | الأولوية |
|---|---|---|---|---|---|
| ربط النشر بنجاح CI | معطلة | Northflank `disabledCI:false` + توقيتات `a8565a1` (نشر 21:54:23، انتهاء e2e 21:54:22) | Northflank ينشر كل دفعة فورًا دون انتظار الاختبارات (فُقد `checksPass` من Render) | عالية | P0 |
| شمول النسخة الاحتياطية للتطبيق | جزئية | `admin-tools/backup.service.ts` → `TABLES` | `provider`، `productProvider`، `providerCall` غير محفوظة؛ الاستعادة تنتج متجرًا بلا ربط مورّدين ولا سجل تكلفة | عالية | P0 |
| نسخ قاعدة البيانات (Northflank) | مكتملة (حدّ أدنى) | `/addons/patron-db/backup-schedules`: يومي 03:17، احتفاظ 14 يومًا | RPO ≈ 24 ساعة؛ لا PITR؛ نفس المزوّد؛ لا تمرين استعادة موثّق | عالية | P1 |
| جدولة Google Drive | لم يمكن التحقق | `BackupProcessor` (`backups` كل 15 دقيقة) | تفعيلها في الإنتاج غير مؤكد | متوسطة | P1 |
| فصل العامل عن الـ API | مفقودة في الإنتاج | `worker.ts` موجود، `docker-entrypoint.sh` يشغّل `main` فقط | كل الطوابير والكتالوج على 0.2 vCPU نفسها مع الزبائن | عالية | P1 |
| livenessProbe | مفقودة | Northflank `healthChecks`: readiness فقط | عملية معلّقة لا تُعاد تلقائيًا | متوسطة | P1 |
| سياسة ذاكرة Redis | لم يمكن التحقق | addon `patron-kv` 256MB | BullMQ يحتاج `noeviction` | متوسطة | P1 |
| بيئة اختبار (staging) | مفقودة | Northflank: 3 خدمات إنتاج فقط؛ `render.staging.yaml` بقايا | كل تغيير يُجرَّب على الإنتاج مباشرة | عالية | P1 |
| مراقبة خارجية/تنبيه توقف | مفقودة | لا Sentry، لا uptime، `live-check` جدولته لا تعمل | سقوط المتجر لا يُنبَّه عنه أحد | عالية | P1 |
| Prometheus/OTel | وهمية (كود بلا مستهلك) | `metrics.collector.ts` كل 15 ث، `/metrics` 401، لا collector | استهلاك موارد بلا فائدة | منخفضة | P2 |
| CI على فرع النشر | جزئية/هشّة | `ci.yml` (`push: [main]` + `pull_request`)؛ PR #1 مفتوح منذ يوليو | إغلاق PR #1 يوقف CI كليًا | متوسطة | P1 |
| Nightly (المرونة والإجهاد) | معطلة | `nightly.yml` `disabled_inactivity`؛ 63 تشغيلًا فاشلًا | اختبارات المرونة لا تعمل | متوسطة | P2 |
| Intelligence workflow | معطلة | `intelligence.yml` غير مسجّل (ليس في `main`) | الفحص اليومي لا يعمل | منخفضة | P3 |
| `deploy.yml` / `deploy/k8s` / `render*.yaml` | وهمية (بقايا) | محتوى الملفات؛ روابط onrender ← 503 | تضليل وإمكان تشغيل خاطئ عند وسم `v*` | منخفضة | P2 |
| توثيق DR والمراقبة | جزئية/مضلِّلة | `DISASTER_RECOVERY.md`، `OBSERVABILITY.md`، تعليق `queues.module.ts` | يصف Render/K8s/WAL/عامل منفصل غير موجودين | متوسطة | P1 |
| اختبارات API (وحدة/تكامل/e2e) | مكتملة | سجلات CI: 2,446 + 202 + 64 ناجحة، تغطية 88–90% | — | — | — |
| اختبارات الواجهتين | مفقودة | 0 ملفات في `apps/admin` و`apps/storefront` | 44.5 ألف سطر بلا اختبار وحدة (يوجد اختبار شراء بمتصفح فقط) | متوسطة | P2 |
| اختبار الحِمل | معطلة | `test/load/checkout.load.js` يُستدعى فقط من `deploy.yml` الميت | السعة الحقيقية مجهولة | متوسطة | P2 |
| فهارس `products.metadata` والبحث | مفقودة | `products.service.ts` (`findAllPublic`, `cardBrands`, `brandAreas`)، `trial-mode.ts` (`visibleSql`) | فلاتر JSON و`ILIKE` بلا GIN/expression/trigram؛ عمق الصفحات 1.2–1.6 ث | متوسطة | P2 |
| ترقيم OFFSET + count | جزئية | `pagination.dto.ts` (`page≤500`) | زمن خطي مع العمق | منخفضة | P3 |
| حساب التكلفة من JSON السجلات | جزئية | `provider-engine.service.ts#spentToday`، `supplier-board.ts#CALL_COST_SQL` | تكرار SQL ومال من حقول JSON غير منظّمة | متوسطة | P2 |
| عقود الأنواع المشتركة | وهمية | `packages/types/src/index.ts` (`export {}`) | تكرار `lib/api.ts` بين الواجهتين | منخفضة | P2 |
| تطبيق العميل `apps/mobile` | وهمية | 47 سطرًا، README «scaffold» | لا تطبيق عميل فعلي | منخفضة | P3 |
| أعمال الكتالوج عند الإقلاع | جزئية | 7 خدمات `onApplicationBootstrap` + `setTimeout` في `modules/providers` | تتكرر بعد كل نشر وخارج BullMQ | متوسطة | P2 |
| قرارات تشغيلية في الترحيلات | جزئية | `20261217000000_mauritania_only`، `20261218210000_store_trial_show_all` | وضع التجربة مفعّل افتراضيًا ويجب إطفاؤه قبل الطرح | متوسطة | P1 |
| Throttler في الذاكرة | جزئية | `app.module.ts` (لا `ThrottlerStorage`) | ينكسر عند تعدد النسخ | منخفضة | P2 |
| دوران مفتاح التشفير | مفقودة | `DISASTER_RECOVERY.md` «no rotation mechanism» | تسرب المفتاح = إعادة كل الأكواد والمفاتيح | متوسطة | P2 |
| نظافة الفروع وطلبات الدمج | جزئية | `main` متأخر 481 إيداعًا؛ 8 PR مفتوحة قديمة | ارتباك حول المصدر المعتمد للكود | منخفضة | P2 |
| فحوص الأمان في CI | مكتملة | `security` job: npm audit (0 ثغرات)، gitleaks، CodeQL، Trivy | Trivy على صورة API فقط | منخفضة | P3 |

---

### الدرجات

**القسم 1 — بنية المشروع: 66/100**
- (+) مستودع منظّم (Turborepo)، تقنيات حديثة ومثبّتة الإصدارات، 22 ADR، أنماط موثوقية ناضجة (Outbox، Idempotency، دفتر محفظة، أقفال مرتبة)، ترحيلات منضبطة بفحص انجراف، صور Docker متعددة المراحل غير جذرية، تحقق من البيئة عند الإقلاع.
- (−) الإنتاج على الحد الأدنى من الموارد (0.2 vCPU لكل شيء) دون فصل العامل، ولا توافر عالٍ، ولا بيئة staging، والنشر غير مشروط بالاختبارات، وبقايا بنية Render/K8s مضلِّلة، و`main` مهجور، و`packages/types` فارغ، وتطبيق العميل هيكل فقط.

**القسم 10 — الجودة والاختبارات والنسخ والمراقبة: 61/100**
- (+) اختبارات خادم قوية فعلًا (2,712 اختبارًا ناجحًا بين وحدة وتكامل وe2e، تغطية ~89% أسطر، اختبارات تزامن مالي واستعادة نسخ)، اختبار شراء حقيقي بمتصفح، وفحص 389 نقطة على المتجر الحي، وفحوص أمان آلية، ونسخ يومية تعمل في Northflank، ونظام نسخ تطبيقي متقدم (تشفير، Drive، تحقق).
- (−) صفر اختبارات للواجهتين، واختبارات المرونة والحِمل متوقفة، والنسخة التطبيقية تُسقط جداول المورّدين وسجل الشراء، وRPO فعلي 24 ساعة مقابل توثيق يدّعي 5 دقائق، ولا مراقبة خارجية ولا تتبع أخطاء، وتوثيق DR لا يطابق الواقع، وفهارس ناقصة لفلاتر JSON والبحث.

### ما تحقّق وما لم يتحقّق (حدود هذا الجزء)

- **تحقّق فعليًا:** كل الأعداد في الجداول أعلاه (بالأوامر المذكورة)، حالة Northflank (الخدمات، الخطط، الموارد، الفحوص الصحية، جدول النسخ واحتفاظه، النسخ الموجودة)، نتائج CI للإيداع `a8565a1` من سجلات المهام، حالة سير العمل في GitHub، أزمنة الاستجابة الحيّة لطلبات GET العامة.
- **لم يمكن التحقق:** قيم المتغيرات والأسرار، تفعيل Google Drive، سياسة ذاكرة Redis، تنبيهات Northflank، العدد الكلي للمنتجات في القاعدة (بالمخفي والمحذوف)، حالة «وضع التجربة» مباشرة، حماية الفرع في GitHub، تنفيذ أي تمرين استعادة، استهلاك المعالج والذاكرة الفعلي للخادم أثناء مهام الكتالوج، `EXPLAIN` للاستعلامات (لا وصول للقاعدة).
- لم تُشغَّل مجموعة الاختبارات محليًا؛ الأرقام من سجلات CI الرسمية لنفس الإيداع.
## 11. التصميم وتجربة المستخدم

### 11.1 الهاتف (390 و360 و320 بكسل)

**نقاط قوة مُتحقَّقة:** لا تمرير أفقي في أي من 17 صفحة مفحوصة على 390 بكسل ولا على 1366؛ لا صور معطوبة؛ لا أخطاء JavaScript في الصفحات غير الديناميكية؛ شريط شراء سفلي لاصق بالسعر؛ بطاقات فئات كبيرة سهلة اللمس؛ حقول بحجم خط 16px (لا تكبير تلقائي في iOS)؛ تصميم نظيف متّسق بلون أخضر مزرق.

**مشكلات مُتحقَّقة:**
1. **زر القائمة يخرج من الشاشة على 360 بكسل** (عرض شائع جدًا في أندرويد): للزائر، زر «القائمة» من −12 إلى 8 بكسل، أي يُقصّ 12 بكسلًا منه (قياس `getBoundingClientRect` على `/help`؛ لقطة `m360-brand-pubg-scrolled.png`). الرأس مزدحم: الشعار + العملة + «تسجيل الدخول» + السلّة + القائمة.
2. **زر واتساب العائم يغطي المحتوى:** في `/products` يغطي سعر بطاقة في العمود الأيسر (`m-products.png`)، وفي صفحة ببجي يغطي فئة «1920 شدة» (`m360-brand-pubg-scrolled.png`). `layout.tsx` يضيف `pb-20` أسفل الصفحة فقط، وهذا لا يمنع التغطية أثناء التمرير.
3. الرئيسية على الهاتف تبدأ بقسم «بطاقات الدول الأخرى» (636 علامة دولية) قبل منتجات السوق المحلي؛ الزبون الموريتاني يرى «بلايستيشن 1117 بطاقة» و«ستيم 1714 بطاقة» قبل ببجي وفري فاير والشحن المحلي (`m-home.png`). ترتيب يخدم الكتالوج لا الزبون.
4. قوائم المناطق والدول مرتبة أبجديًا (أذربيجان، أرمينيا، أروبا أولًا) دون تقديم دول الجمهور المستهدف (`m-airtime.png`، `m-cards-steam.png`).
5. طول الصفحة: الرئيسية 6,634 بكسل على الهاتف و18,699 على الكمبيوتر؛ رصيد الدول 11,042 بكسل على الهاتف.

### 11.2 الكمبيوتر (1366 بكسل)

قائمة علوية كاملة (الأقسام، الرئيسية، كل المنتجات، العملة، الوضع الليلي، الصوت، الدخول، السلّة)، شبكة بثمانية أعمدة، صفحة المنتج بعمودين (`lg:grid-cols-[320px_…]`). جيد عمومًا. صفحة `/cards` على الكمبيوتر طولها 20,949 بكسل (كل الأقسام مفتوحة دفعة واحدة).

### 11.3 العربية وRTL

- الاتجاه واللغة صحيحان من الخادم؛ الأرقام لاتينية؛ الخط Cairo محلي (`app/fonts`)؛ لا نصوص ثابتة غير مترجمة.
- **عيب الاتجاه المزدوج (bidi) — حول «Appleg iCloud»:** لا يوجد النص «Appleg» حرفيًا في الكود. السبب الفعلي: حرف «و» ملتصق بكلمة لاتينية دون عزل، فيعرضه المتصفح في سطر RTL ملتصقًا بنهاية الكلمة اللاتينية. مثال آبل في `apps/api/src/bootstrap/catalog-guides.ts` السطر 615: «مثل iCloud وApple Music» يُعرض «Apple Musicو iCloud». **رأيت العيب نفسه حيًّا** في صفحة ببجي: «وBGMI» تظهر «BGMIو» (لقطة `m360-brand-pubg-scrolled.png`)، وفي وصف مفاتيح الألعاب «وEA» تظهر «EAو» (لقطة `m-products.png`). عددتُ **8 مواضع** بنمط «و» + كلمة لاتينية: `catalog-guides.ts` (الأسطر 32 و615 و1292 مرتين)، `lib/bulk.ts` (74 و75)، `app/(shop)/usdt/page.tsx` (271)، `lib/usdt.ts` (309). أسماء المنتجات القادمة من الموردين قد تحمل النمط نفسه (لم تُعدّ).
- الحل المقترح (اقتراح): مسافة أو `\u2068…\u2069` (FSI/PDI) أو `<bdi>` حول الكلمات اللاتينية، وفحص آلي يمنع النمط في النصوص.

### 11.4 رحلة الزبون (من أول زيارة إلى الكود)

| الخطوة | ما يحدث | الاحتكاك |
|---|---|---|
| 1. الوصول | شاشة افتتاح عند أول زيارة (حتى نحو 3 ث حسب `tests/live/README.md`)، ثم الرئيسية | الرئيسية تحمّل 25 طلبًا ونحو 1.3MB |
| 2. التصفح | أقسام، بحث، علامة | قسم الدول الأخرى أولًا؛ منتجات غير متوفرة كثيرة في وضع التجربة؛ الشحن المحلي كله غير متوفر |
| 3. الاختيار | فئة + حقول (معرّف اللاعب/الرقم) + كمية | «اشترِ الآن» تضاعف الكمية |
| 4. الدخول | رقم + اسم، دخول فوري للرقم الجديد | سهل جدًا |
| 5. التوثيق | رمز يرسله المالك يدويًا | **أكبر نقطة توقف**: الزبون ينتظر إنسانًا |
| 6. الدفع | تحويل إلى رقم بلا اسم مستفيد + صورة إيصال | ثقة؛ لا بطاقة بنكية |
| 7. الانتظار | المالك يراجع التحويل | صفحة الطلب لا تتحدّث؛ لا إشعار خارج الموقع |
| 8. التسليم | كود + دليل استخدام + تقييم | جيد |

### 11.5 رحلة الإدارة (من الكود؛ لم يُدخَل إلى اللوحة)

- صفحة الدخول عربية RTL سليمة على الهاتف والكمبيوتر (`m-admin-login.png`، `d-admin-login.png`).
- 28 عنصرًا في القائمة مجمّعة في أقسام قابلة للطي مع شارات «ينتظر»، ودرج للهاتف يُغلق بـ Escape (`app/(app)/layout.tsx`). جيد تنظيميًا، لكنه كثيف لمالك واحد.
- العمل اليومي للمالك متوزّع: رموز التحقق، مراجعة التحويلات، شحن المحافظ، إشعارات البنك، الدعم، الاستعادة — كلها يدوية. تطبيق المالك يجمع «ما يحتاج انتباهك» لكن **لا يستطيع إيقاظ الهاتف** إن أُغلق التطبيق (لا FCM).
- صفحة الطلب في الإدارة 1,126 سطرًا في ملف واحد: صعبة الصيانة.
- لا اختبارات للوحة الإدارة.

### 11.6 الأداء المحسوس (من بيئة الفحص، للمقارنة فقط)

| الصفحة | هاتف | كمبيوتر |
|---|---|---|
| الرئيسية | 9.8 ث | 8.4 ث |
| `/products` | 3.2 ث | 4.1 ث |
| علامة (مع تجاوز أثر الوسيط) | 5.0–7.7 ث | 6.0–6.8 ث |
| `/cards`، `/keys`، `/airtime`، الدخول، السلّة | 1.0–1.7 ث | 1.1–1.8 ث |

زمن استجابة الخادم لطلب كتالوج واحد: 0.4–0.9 ث (`curl`). الحمل الأكبر هو تحميل الكتالوج الكامل في المتصفح.

### 11.7 الشاشات التي تحتاج تحسينًا (اقتراحات)

1. الرأس على 360 بكسل وما دون.
2. موضع زر واتساب (إخفاؤه فوق الشريط اللاصق، أو رفعه، أو تصغيره).
3. ترتيب الرئيسية: المحلي والأكثر مبيعًا أولًا، ثم الدول الأخرى.
4. صفحة الطلب: تحديث تلقائي أثناء الانتظار، ورسالة «سنرسل لك…».
5. شاشة التحويل اليدوي: اسم المستفيد لكل حساب.
6. إخفاء «غير المتوفر» افتراضيًا في الأقسام الضخمة (أو فرزه إلى الأسفل).
7. عناوين الصفحات لعلامات غير الألعاب، و`sitemap.xml`.

---

### جدول الميزات للأقسام 2 و3 و11

| الميزة | الحالة | الدليل (ملف/دالة) | المشكلة | الخطورة | الأولوية |
|---|---|---|---|---|---|
| صفحات العلامة/المنتج/الطلب (التحميل) | لم يمكن التحقق | `/_next/static/chunks/app/(shop)/brands/%5Bkey%5D/page-*.js`؛ `BrandPage.tsx` | `ChunkLoadError` في Chromium بيئة الفحص فقط؛ `curl` = 200 | حرجة إن تكرر عند الزبائن | P0 (تحقق فوري) |
| «اشترِ الآن» | معيبة (مؤكد) | `components/BrandView.tsx` → `onBuyNow()`؛ `lib/cart.ts` → `cart.add()` | تضاعف الكمية وتدفع كل السلّة | عالية | P1 |
| توثيق الرقم قبل الشراء | جزئية (يدوية) | `quotes.service.ts` → `create()`؛ `senders.providers.ts` → `smsSenderFrom()` (`owner_relay`) | كل زبون جديد ينتظر المالك | عالية (تجارية) | P1 |
| الشحن المحلي ماتل/موريتل/شنقيتل | معطّلة | `availability.ts` → `isAvailable()`؛ `GET /catalog/products?category=mobile-topup` | 12/12 غير متوفر | عالية (تجارية) | P1 |
| حسابات التحويل اليدوي | جزئية | `GET /payments/manual-accounts`؛ `PayOrder.tsx` | 7/7 بلا اسم مستفيد | متوسطة–عالية (ثقة/احتيال) | P1 |
| الدخول برقم غير محميّ | مكتملة بتصميم ضعيف | `auth.service.ts` → `phoneStart()` | دخول دون رمز لأي رقم غير محميّ | متوسطة | P1 (عند مدقّق الأمان) |
| حمل الكتالوج في الرئيسية | جزئية | `lib/brands.ts` → `loadPages()`/`useCatalog()` | 1,133 منتجًا في 12 طلبًا، ~1.3MB، ويكبر | متوسطة | P1 |
| وضع التجربة: رفوف غير متوفرة | جزئية | `catalog/trial-mode.ts` (`UNAVAILABLE_FLAGS`) | حتى ~نصف عيّنات بعض الأقسام غير متوفر | متوسطة | P2 |
| عيب bidi «و» + لاتيني | معيبة | `catalog-guides.ts:32,615,1292`، `lib/bulk.ts:74-75`، `usdt/page.tsx:271`، `lib/usdt.ts:309` | «Apple Musicو»، «BGMIو»، «EAو» | منخفضة–متوسطة | P2 |
| صفحة الطلب لا تتحدّث | جزئية | `orders/[id]/page.tsx`؛ `lib/hooks.ts` → `useLive` غير مستعمل فيها | انتظار التسليم بالتحديث اليدوي | متوسطة | P2 |
| رأس الموقع على 360px | معيبة | `components/Header.tsx` | زر القائمة مقصوص 12px | منخفضة–متوسطة | P2 |
| زر واتساب العائم | معيبة | `components/WhatsAppFab.tsx`، `(shop)/layout.tsx` | يغطي الأسعار والفئات | منخفضة | P2 |
| ترتيب الرئيسية | جزئية | `app/(shop)/page.tsx`، `CardsFront.tsx` | الدولي قبل المحلي | منخفضة–متوسطة (تحويل) | P2 |
| إشعارات Push | وهمية | `notifications/channels/push.channel.ts` | FCM قديم + لا تسجيل أجهزة | متوسطة | P2 |
| إشعار الزبون خارج الموقع (واتساب/بريد) | مفقودة/مشروطة | `email.channel.ts` | الزبون لا يعلم بالتسليم إن أغلق الموقع | متوسطة | P2 |
| الدفع بالبطاقة | غير مفعّلة | `stripe.gateway.ts`؛ `/payments/methods` | لا بطاقة | متوسطة (تجارية) | P3 (قرار المالك) |
| تطبيق الزبون Flutter | مفقود | `apps/mobile/lib/main.dart` (36 سطرًا) | هيكل فارغ | منخفضة (PWA يعوّض) | P3 |
| تطبيق المالك Flutter | مكتمل كمساعد | `apps/admin_app/lib/*`، 7 اختبارات | لا FCM؛ README قديم | متوسطة | P2 |
| أسماء المنتجات بالفرنسية | مفقودة | `lib/api.ts` → `localizeProduct()` | الفرنسي يرى الإنجليزية | منخفضة | P3 |
| عناوين الصفحات وsitemap | جزئية | `lib/meta.ts` → `brandMetadata()`؛ `/sitemap.xml` = 404 | علامات غير الألعاب بعنوان عام | منخفضة | P3 |
| حذف الحساب ذاتيًا | مفقودة | `users.controller.ts` | لا خيار للزبون | منخفضة (خصوصية) | P3 |
| اختبارات المتجر والإدارة | مفقودة | صفر `*.test.*` في `apps/storefront` و`apps/admin` | الاعتماد على اختبار E2E واحد | متوسطة | P2 |
| الترجمة ar/fr/en للواجهة | مكتملة | `lib/i18n/core.ts`، القواميس (719/719) | — | — | — |
| PWA، الوضع الليلي، الأصوات | مكتملة | `public/sw.js`، `ThemeToggle.tsx` | — | — | — |
| المحفظة والشحن الذاتي | مكتملة (كود) | `wallet/page.tsx`، `TopupForm.tsx` | لم يُختبر حيًّا | — | — |
| الدعم، التقييمات، المفضّلة، التنبيهات، البيانات المحفوظة | مكتملة (كود) | `support/page.tsx`، `ReviewForm.tsx`، `FavoriteButton.tsx`، `WatchButtons.tsx`، `SavedInputs.tsx` | لم تُختبر حيًّا | — | — |
| USDT | متوقفة عمدًا | `/usdt/config` = `enabled:false` | — | — | — |

---

### درجات الأقسام 2 و3 و11

| القسم | الدرجة /100 | التفسير |
|---|---|---|
| **2. اكتمال الميزات (عام)** | **66** | الواجهة والخادم يغطيان رحلة بيع رقمية كاملة ومعها ميزات متقدمة (Passkeys، قسائم، مندوبون، تنبيهات أسعار، PWA، ثلاث لغات، 24,300 منتج من أربعة موردين). ينقص: تطبيق الزبون هيكل فارغ، Push وهمي، البطاقة غير مفعّلة، التوثيق يدوي، الشحن المحلي (المنتج الأقرب للسوق) غير قابل للطلب، لا حذف حساب، لا اختبارات للمتجر والإدارة. |
| **3. واجهات العميل** | **68** | التسجيل سهل، رسائل الخطأ عربية ومفيدة، عرض السعر مثبّت ومحميّ بمفتاح idempotency، الأقسام الضخمة مرقّمة على الخادم. يخصم: عيب «اشترِ الآن» المؤكد، انتظار المالك لكل زبون جديد، حسابات تحويل بلا اسم، صفحة طلب لا تتحدّث، حمل كتالوج كبير في الرئيسية، وشكّ غير محسوم في تحميل صفحات المنتج. |
| **11. التصميم وتجربة المستخدم** | **72** | تصميم متّسق ونظيف، RTL صحيح من الخادم، ترجمة واجهة كاملة، لا تمرير أفقي، وضع ليلي، شريط شراء لاصق. يخصم: عيب bidi في 8 مواضع ظاهر للزبون، زر القائمة مقصوص على 360px، زر واتساب يغطي المحتوى، ترتيب رئيسية لا يخدم السوق المحلي، رفوف مليئة بغير المتوفر، لوحة إدارة كثيفة (28 عنصرًا) مع عمل يدوي كثير. |

---

### مهام مقترحة للأقسام 2 و3 و11 (اقتراحات)

| المهمة | الأولوية | الجهد | التبعيات | المخاطر |
|---|---|---|---|---|
| التحقق من صفحات `/brands/*` و`/products/*` على هواتف حقيقية وتشغيل `tests/live/check.mjs` ضد الإنتاج | P0 | S | لا شيء | إن ثبت العطل: إصلاح عاجل في إعداد الاستضافة/الوسيط لمسارات `%5B` |
| «اشترِ الآن» تشتري المنتج وحده بكميته المختارة (سطر مستقل أو سلّة مؤقتة) مع اختبار | P1 | S | لا شيء | تغيير سلوك السلّة؛ يجب ألا يمسّ السلّة المحفوظة |
| تفعيل مزوّد OTP آلي (Twilio Verify عبر واتساب أو مزوّد محلي) أو جعل التوثيق بعد الطلب لا قبله | P1 | M | قرار المالك + حساب مزوّد + كلفة الرسائل | كلفة؛ تغيير قاعدة «المالك يؤكد هوية المشتري» |
| تفعيل الشحن المحلي: ضبط `selfDelivery` أو مخزون أكواد أو مورّد لمنتجات `mobile-topup` | P1 | S | قرار المالك | تسليم يدوي يحتاج متابعة |
| إضافة اسم المستفيد لكل حساب تحويل | P1 | S | بيانات من المالك | لا شيء يُذكر |
| تخفيف حمل الرئيسية: تحميل الأقسام حسب الحاجة أو نقطة API ملخّصة للعلامات | P1 | M | API + المتجر | انحدار في البحث المحلي إن لم يُختبر |
| إصلاح bidi في 8 مواضع + فحص آلي للنمط | P2 | S | تحديث الأدلة في قاعدة الإنتاج عبر مسار البيانات المعتاد | تعديل بيانات أدلة محفوظة |
| تحديث صفحة الطلب تلقائيًا بـ `useLive` | P2 | S | لا شيء | حمل استطلاع إضافي بسيط |
| الرأس على 360px وموضع زر واتساب | P2 | S | لا شيء | — |
| إعادة ترتيب الرئيسية لصالح السوق المحلي | P2 | S | قرار المالك | — |
| إشعارات حقيقية: FCM HTTP v1 + تسجيل رموز الأجهزة (المتجر PWA وتطبيق المالك) | P2 | M–L | حساب Firebase | أذونات المتصفح وiOS |
| اختبارات وحدات/مكوّنات للسلّة والدفع في المتجر | P2 | M | أداة اختبار للمتجر | — |
| تطبيق الزبون Flutter أو التخلي عنه لصالح PWA | P3 | L | قرار المالك | تكرار جهد |
| أسماء فرنسية، sitemap، عناوين العلامات، حذف الحساب | P3 | S–M | — | — |

---

### أسئلة خاصة بالأقسام 2 و3 و11

1. هل تفتح صفحات المنتجات (مثل ببجي وآبل) على هاتفك الآن دون رسالة «حدث خطأ غير متوقّع»؟
2. ما مزوّد رموز التحقق المضبوط في الإنتاج (`OTP_PROVIDER`)؟ وهل ترسل الرموز بنفسك لكل زبون جديد؟ وهل تقبل كلفة مزوّد آلي؟
3. لماذا منتجات ماتل/موريتل/شنقيتل كلها غير متوفرة؟ هل تريد تسليمها بنفسك (`selfDelivery`)؟
4. هل ترك اسم المستفيد فارغًا في حسابات التحويل مقصود؟ وما معنى الدولة `XX` في حساب Bankily؟
5. هل يبقى وضع التجربة (24,300 منتج، كثير منها غير متوفر) مفعّلًا عند الإطلاق؟
6. هل تريد تطبيق Flutter للزبون، أم يكفي تطبيق الويب القابل للتثبيت؟
7. هل تريد الدفع بالبطاقة (Stripe) عند الإطلاق؟
8. هل تريد إشعارًا للزبون على واتساب أو البريد عند التسليم؟

---

### فصل الحقائق عن الاقتراحات (الأقسام 2 و3 و11)

- **حقائق مُتحقَّقة:** كل الأرقام في الجداول (من `meta.total` واستجابات الخادم العامة و`wc -l` والسكربتات)، عيب «اشترِ الآن» (من الكود ومن الإنتاج)، 12/12 شحن محلي غير متوفر، 7/7 حسابات بلا اسم، `methods = WALLET, MANUAL`، `usdt enabled:false`، الهيكل الفارغ لـ `apps/mobile`، Push بلا تسجيل أجهزة، 8 مواضع bidi، زر القائمة على 360px، تغطية الترجمة 719/719.
- **لم يمكن التحقق:** سبب `ChunkLoadError` عند الزبائن الحقيقيين؛ إعداد OTP والبريد وFCM وStripe في الإنتاج؛ واجهات ما بعد الدخول حيًّا (المحفظة، الطلبات، الإشعارات، الدعم، لوحة الإدارة)؛ سلامة `material_ui` في Flutter؛ الأداء على شبكة هاتف موريتانية.
- **اقتراحات:** كل ما في «مهام مقترحة» و«الشاشات التي تحتاج تحسينًا».
## 12. الجاهزية التجارية

### 12.1 الحقائق (ما تحقّق فعليًا)

#### أ. حالة المتجر الحي (طلبات GET عامة، 18 ديسمبر 2026)
- `GET /catalog/stats` → **`ordersDelivered: 3`، `customers: 4`** (التعريف في `customer/store-facts.service.ts` سطر 61–71: طلبات `COMPLETED`/`PARTIALLY_COMPLETED`، ومستخدمون بدور `customer`).
- `GET /catalog/products?limit=1` → **24,300 منتجًا ظاهرًا** للزبون. حسب الفئة: `intl-cards` 12,143 · `pc-keys` 6,000 · `intl-airtime` 5,024 · `gift-cards` 998 · `games` 60 · `subscriptions` 21 · `crypto` 17 · `mobile-topup` 12 · `apps-topup` 12 · `software` 8 · `digital-wallets` 5 (المجموع = 24,300). حسب النوع: `GIFT_CARD` 13,796 · `LICENSE` 6,008 · `GAME_TOPUP` 4,479 · `SUBSCRIPTION` 17.
- **وضع التجربة مفعّل في الإنتاج**: الترحيل `apps/api/prisma/migrations/20261218210000_store_trial_show_all/migration.sql` يضع `store.trial_show_all = {enabled: true}`، وتأكّد ذلك من العيّنات العامة: 3 من 20 منتجًا في `intl-cards` و4 من 20 في `pc-keys` لها `isActive: false` ومع ذلك تظهر في القائمة العامة (أي أن الوضع يفتح ما أخفته الأنظمة الآلية). المنطق في `apps/api/src/modules/catalog/trial-mode.ts` (`visibleWhere`, `trialSellable`).
- بطاقات Reloadly في وضع التجربة **تسليمها يدوي**: `providers/trial-gift-cards.ts` («المالك يشتريها بيده من Reloadly بعد الدفع»، بادئة `RLG-`، علامة `trialOnly`)؛ محوّل `adapters/reloadly.adapter.ts` يشتري رصيد الهاتف فقط. في عيّنة `intl-cards` ظهرت 3 منتجات `MANUAL` من 20.
- `GET /payments/methods` → **`["WALLET","MANUAL"]` فقط**. `GET /payments/manual-accounts` → **7 حسابات تحويل مفعّلة**: Bankily، Masrvi، Sedad، Click، BIM Bank، Nita، Orange Money (كلها `MR`). (لم تُطبع أرقام الحسابات ولا الأسماء.)
- الدفع بالبطاقة: `payments/gateways/stripe.gateway.ts` مكتوب ومعطّل لغياب `STRIPE_SECRET_KEY` (`isEnabled()`)، وقرار المالك موثّق في `docs/CARD_PAYMENTS_LATER.md` (مؤجَّل، ويحتاج حساب تاجر يقبل المنتجات الرقمية، وكثير من المزوّدين لا يدعمون MRU).

#### ب. الضريبة والجوانب القانونية
- **الضريبة صفر دائمًا في الكود**: `orders/quotes.service.ts` سطر 103 `const taxAmount = ZERO();`. الحقول `taxAmount`/`taxRate`/`taxInclusive` موجودة في `Order` و`OrderItem` لكن لا إعداد يغذّيها (التعليق في المخطط: «MVP: always 0»). لا يوجد أي إعداد VAT في `system_settings` أو في الكود.
- ما أُبلغ به المالك عن ضريبة 16% على المبيعات الرقمية منذ أغسطس 2026: **لم يمكن التحقق** من المصدر القانوني ضمن هذا التدقيق.
- الصفحات القانونية: توجد صفحة واحدة `apps/storefront/app/(shop)/terms/page.tsx` («الشروط وسياسة الاسترجاع»، 5 أقسام: المنتجات، الدفع، التسليم، الاسترجاع، الحساب). **لا توجد سياسة خصوصية** في المتجر (لا مسار `privacy`)، ولا بيانات الكيان القانوني (الاسم التجاري، السجل التجاري، الرقم الضريبي، العنوان)، ولا ذكر للضريبة. سياسة الخصوصية شرط لنشر أي تطبيق على Google Play/App Store، ولازمة لأن المتجر يجمع الهاتف والاسم والمدينة وإيصالات التحويل.

#### ج. العمليات اليدوية القائمة
- **رموز الدخول**: المزوّد الافتراضي `owner_relay` (`auth/senders/senders.providers.ts` → `OwnerRelaySmsSender`)؛ المالك يرسل الرمز يدويًا عبر واتساب، ومدة صلاحية الرمز المُرحَّل 1800 ثانية (`config/configuration.ts` `relayedOtpTtlSeconds`). Twilio Verify (SMS أو واتساب) مكتوب ويعمل بمجرد ضبط مفاتيحه. البريد عبر Resend معطّل ما لم يُضبط مفتاحه.
- **التحقق من التحويلات**: يدوي. تطبيق المالك `apps/admin_app` يقرأ إشعارات تطبيقات البنوك (NotificationListenerService) ويرسلها للخادم؛ `bank-notices/bank-notice.matcher.ts` يقترح الدفعة المطابقة (المبلغ والعملة إلزاميان، والمرجع ورقم المرسل يقوّيان)، و`bank-notices.service.ts` ينصّ صراحةً: «لا شيء في هذه الوحدة يغيّر دفعة أو طلبًا» — الموافقة بشرية دائمًا.
- **التسليم اليدوي**: بطاقات Reloadly (أعلاه)، ومنتجات `MANUAL` (7 من 20 في عيّنة `subscriptions`)، ومخزون الأكواد يُعبّأ يدويًا (`catalog/code-stock.service.ts`).
- **واتساب**: لا إرسال آلي عبر WhatsApp Cloud API (`docs/WHATSAPP_READINESS.md`)؛ رسائل التسليم روابط `wa.me` يفتحها الموظف.
- **الدعم**: تذكرة بحقل ردّ واحد (8.1-و).

#### د. التطبيقات والاستضافة والنسخ
- **تطبيق الزبون** `apps/mobile`: هيكل فقط — `lib/main.dart` 36 سطرًا يعرض «Patron mobile scaffold»، ولا مجلدات `android/` أو `ios/` → **غير قابل للبناء للمتاجر**. المتجر نفسه PWA (`apps/storefront/public/manifest.webmanifest`, `sw.js`, `offline.html`).
- **تطبيق المالك** `apps/admin_app` (`com.patron.patron_admin`): فيه `android/` و`ios/`؛ التوقيع للإصدار اختياري ويرجع لمفتاح debug إن غاب `key.properties` (`android/app/build.gradle.kts` سطر 9–53). استعمال NotificationListenerService يخضع لمراجعة حساسة في Google Play.
- **الاستضافة**: الإنتاج على Northflank (`.github/workflows/live-check.yml`، و`maintenance/db-size.service.ts` يفترض قرص Postgres 4 غ.ب). ملف `render.yaml` ما زال بخطط `plan: free`، و`docs/DISASTER_RECOVERY.md` ما زال يصف «خطة Render المجانية» → **انحراف وثائقي**. خطة Northflank وفوترتها وحدود الموارد: **لم يمكن التحقق**.
- **النسخ الاحتياطي**: مكتوب بالكامل (تنزيل مشفّر، نسخ مجدولة إلى Google Drive، تحقق، استعادة). حالة ربط Google Drive (OAuth) في الإنتاج: **لم يمكن التحقق** (حسب المعطى: معلّق على المالك). **لا يشمل** جداول `provider`/`productProvider`/`providerCall` (8.1-ح).
- **نقطة الصحة** `/api/v1/health` تتطلب مصادقة (401) — لا يمكن لمراقب خارجي بسيط استعمالها؛ يوجد بديل `live-check.yml` بمتصفح.

#### هـ. التسعير والربح
- أرضية السعر للمنتجات المستوردة من GamesDrop: `MARKUP = 1.1` (`bootstrap/supplier-pack.ts` سطر 31، `floorPrice = cost × 1.1`) أي **هامش أدنى 10% فوق التكلفة**، و`COST_SLACK = 1.03` كحد أقصى لما يدفعه المحرّك للمورّد.
- **ملاحظة حسابية (حقيقة رياضية، والتطبيق القانوني لم يُتحقق منه):** إن كانت ضريبة 16% مستحقة على سعر البيع وكانت الأسعار المعروضة شاملة لها، فحصة الضريبة = 16/116 ≈ 13.8% من السعر، وهي **أكبر** من هامش 10% فوق التكلفة (≈ 9.1% من السعر) → **خسارة في كل بيعة على الحد الأدنى**. وإن كانت الضريبة تُضاف فوق السعر فالسعر النهائي للزبون يرتفع 16%.
- العمولات على الإجمالي لا على الهامش (`agents/commission-rules.ts`)؛ مع هامش 10% أي عمولة نسبية ≥ 10% تجعل البيعة خاسرة، ولا يوجد حدّ يمنع ذلك.
- لا توجد أسعار جملة/موزّعين (بحث `wholesale|الجملة|priceTier` لا يُرجع منطق تسعير؛ «الجملة» تظهر فقط بمعنى «دفعة» في `price-follow.ts`). شرائح العملاء (`admin-tools/customer-segments.ts`: new/active/vip/dormant) للعرض فقط، لا تغيّر السعر.
- السلة في `localStorage` (`apps/storefront/lib/cart.ts`) → لا يرى الخادم السلال المتروكة. لكن `CheckoutQuote` والطلبات `PENDING_PAYMENT` التي تُلغى بعد 30 دقيقة محفوظة في الخادم ويمكن استعمالها مؤشرًا للتخلّي.

### 12.2 هل التطبيق صالح للإطلاق؟

**الحكم: صالح تقنيًا لتجربة محدودة بدعوات (soft launch) بعد إغلاق موانع P0، وغير صالح لإطلاق عام واسع الآن.** البنية الخلفية ناضجة (تسعير مجمّد، دفتر محفظة، idempotency، صلاحيات، نسخ مشفّر)، لكن الإطلاق التجاري محجوز بعوامل تشغيلية وقانونية أكثر منها برمجية. الحجم الفعلي حتى الآن: 3 طلبات مسلّمة و4 عملاء — أي لم يُختبر التشغيل تحت حِمل حقيقي.

#### موانع الإطلاق (حقائق + تقدير الأثر)
1. **وضع التجربة مفعّل** ويُظهر 24,300 منتج بينها ما أخفته الأنظمة الآلية وبطاقات Reloadly بتسليم يدوي — يجب إطفاؤه (`PUT /admin/store/trial-mode`) ومراجعة ما يبقى ظاهرًا بعده (منتجات GamesDrop المضافة أثناءه تبقى).
2. **الضريبة غير مطبّقة** (`taxAmount = ZERO`) مع هامش أدنى 10% — قرار محاسبي/قانوني مطلوب قبل البيع العام.
3. **لا سياسة خصوصية ولا هوية قانونية** في المتجر؛ وشروط الاسترجاع لا تغطي غير الرقمي.
4. **النسخ الاحتياطي غير مؤكَّد في الإنتاج** (ربط Drive معلّق، لا تمرين استعادة موثّق في الإنتاج، وروابط المورّدين خارج النسخة).
5. **عنق زجاجة بشري واحد**: رموز الدخول تُرحَّل يدويًا من المالك، والتحويلات تُعتمد يدويًا، وبعض التسليمات يدوية — كل زبون جديد يحتاج تدخل المالك مرتين على الأقل (رمز الدخول + اعتماد الدفع).
6. **الاستضافة**: خطة Northflank والفوترة وسعة القرص (4 غ.ب مع صور مخزّنة في القاعدة) — «لم يمكن التحقق»؛ يجب تأكيد خطة مدفوعة ومستقرة.
7. **قدرة الدعم**: لا اتفاقية مستوى خدمة، تذاكر بردّ واحد، ولا ساعات عمل معلنة.

#### ليست موانع للإطلاق على الويب (لكنها موانع للمتاجر)
- تطبيق الزبون غير موجود فعليًا (هيكل)؛ المتجر PWA يكفي للإطلاق على الويب.
- الدفع بالبطاقة: غيابه يحدّ النمو خارج موريتانيا لكنه ليس مانعًا محليًا حيث التحويل عبر Bankily/Masrvi/Sedad هو السائد (تقدير، لم يُقَس).

### 12.3 الاقتراحات: أتمتة الأعمال اليدوية
| العمل اليدوي | الأتمتة المقترحة | ما هو موجود ويُبنى عليه | المخاطر |
|---|---|---|---|
| ترحيل رمز الدخول عبر واتساب | تفعيل `OTP_PROVIDER=twilio_verify` بقناة `whatsapp`، أو قالب مصادقة WhatsApp Cloud API؛ وتشجيع البصمة (Passkeys موجودة) والبريد (Resend) | `TwilioVerifySmsSender`, `ResendEmailSender`, `passkeys.service.ts` | تكلفة لكل رسالة؛ حساب Meta Business موثّق |
| اعتماد التحويلات | «اعتماد بنقرة» من إشعار البنك المطابق، ثم لاحقًا اعتماد آلي مشروط: تطابق فريد للمبلغ+العملة+المرجع، من تطبيق في القائمة المسموحة، تحت سقف مبلغ، لعميل له سجل سابق، مع إمكانية تراجع | `bank-notice.matcher.ts` (score/reasons)، `payments approve` | إشعار مزوّر على هاتف مخترق؛ يجب سقف وسجل تدقيق ومراجعة لاحقة |
| شراء بطاقات Reloadly يدويًا | محوّل طلبات Reloadly Gift Cards (حاليًا المحوّل للرصيد فقط) | `reloadly-giftcards.service.ts` يربط ويزامن الأسعار مسبقًا | رصيد المورّد المسبق؛ اختبار في sandbox |
| تعبئة مخزون الأكواد | تنبيه نقص (`lowStockAlert` موجود) + طلب شراء مقترح من المورّد الأرخص | `code-stock.service.ts`، روابط `ProductProvider` | رأس مال مجمّد في أكواد |
| رسائل التسليم عبر `wa.me` | قناة `whatsapp.channel.ts` بقوالب معتمدة (مقترحة في `docs/WHATSAPP_READINESS.md`) | قنوات الإشعار الحالية | لا يُرسل الكود نفسه عبر واتساب |
| تذكير التجديد | مهمة BullMQ يومية (انظر 8.3) لاشتراكات نتفلكس/شاهد/Starlink | `durationDays` في metadata، `Notification` | إزعاج الزبون؛ حدّ تكرار |
| تحديث سعر الصرف | مصدر FX آلي (`SYNC_FX` موجود) بدل الإدخال اليدوي | `fx.service.ts` مع حماية قفزة 15% | مصدر موثوق لسعر MRU الفعلي في السوق |

### 12.4 الاقتراحات: زيادة الأرباح وخفض التكاليف (ليست حقائق)
1. **هامش متدرّج بدل 10% موحّد**: نسبة أعلى للمنتجات الصغيرة (حيث تكلفة اعتماد التحويل يدويًا ثابتة لكل طلب)، وحدّ أدنى للربح بالأوقية لكل طلب، وإدراج الضريبة ورسوم التحويل وفرق الصرف في التكلفة.
2. **العمولة على الهامش لا الإجمالي**، أو سقف = نسبة من الربح، واستثناء الأجهزة.
3. **تشجيع شحن المحفظة**: تحويل واحد → عدة طلبات = اعتماد يدوي أقل؛ مكافأة صغيرة على الشحن فوق مبلغ معيّن (نموذج `WalletTopup` موجود، والقيد `CASHBACK` موجود في `WalletTxnType`).
4. **تنظيف الكتالوج**: 24,300 منتج (منها 12,143 بطاقة دول و5,024 رصيد دول) لعدد عملاء 4 — التركيز على الأكثر طلبًا محليًا (ألعاب، Free Fire/PUBG، بطاقات Apple/PSN/Steam) يقلّل أخطاء التسعير والدعم وحجم القاعدة والنسخ.
5. **أسعار جملة للموزّعين والمحلات**: شريحة سعر لكل دور/عميل (غير موجودة) — قناة بيع رئيسية في السوق المحلي.
6. **استعادة الطلبات المتروكة**: من `CheckoutQuote` غير المستهلكة والطلبات الملغاة بعد 30 دقيقة → إشعار تذكير داخل التطبيق.
7. **البيع المتقاطع**: «من اشترى شدات PUBG اشترى…»، باقات، واشتراكات متكررة؛ ومع STAR NET: تجديد شهري متكرر = إيراد ثابت.
8. **اختيار المورّد الأرخص** آليًا عند تعدد الروابط (يُفحص في قسم المورّدين) وتصدير أسعار الشراء (`price-export`، آخر دمج #79) لمقارنة دورية.
9. **خفض التكاليف التقنية**: نقل الصور من Postgres إلى تخزين كائنات عند النمو (القرص 4 غ.ب)، وتحديد حجم الخادم حسب الحِمل الفعلي.

### 12.5 جدول البنود

| البند | الحالة | الدليل | المشكلة | الخطورة | الأولوية |
|---|---|---|---|---|---|
| أي أثر لـ STAR NET/Starlink | مفقود | `grep` على المستودع: 0 نتيجة | لا شيء مبني | — | P2 |
| نوع منتج مادي/وضع شحن | مفقود | `schema.prisma` سطر 22، 29 | لا يمكن تمثيل جهاز أو شحنة | عالية (لـSTAR NET) | P1 |
| إنقاص المخزون `stockQty` | معطّل جزئيًا | `quotes.service.ts` سطر 315؛ لا `decrement` | يُفحص ولا يُنقَص → بيع زائد | عالية (للمادي) | P1 (P0 قبل بيع أي جهاز) |
| عناوين العملاء والشحن | مفقود | `User` فيه `country`/`city` فقط | لا توصيل/تركيب | عالية (لـSTAR NET) | P1 |
| تتبع الأرقام التسلسلية للأجهزة | مفقود | لا نموذج؛ `ProductCode` للأكواد | ضمان/إرجاع بلا تتبّع | متوسطة | P1 |
| اشتراكات وتذكير التجديد | مفقود | `durationDays` في البذور فقط؛ لا مهمة في `queue.constants.ts` | ضياع إيراد متكرر | متوسطة | P1 |
| خدمات التفعيل عبر `inputSchema` | ممكن اليوم | `Game.inputSchema`، `BrandView.tsx` سطر 331 | لا select/مرفقات | منخفضة | P2 |
| هوية عميل موحّدة | مكتمل | `User.phone @unique`, `tags` | — | — | — |
| تذاكر الدعم | جزئي | `SupportTicket.reply` حقل واحد | لا محادثة/مرفقات | متوسطة | P1 |
| العمولة على الإجمالي | يعمل لكن خطِر | `commission-rules.ts` `commissionAmount` | قد تتجاوز الهامش | عالية | P1 |
| النسخ الاحتياطي لروابط المورّدين | مفقود | `backup.service.ts` سطر 116 (44 من 66 نموذجًا) | الاستعادة تفقد `productProvider` | عالية | P0 |
| ضمان شمول الجداول الجديدة في النسخ | مفقود | لا اختبار يغطي `Prisma.dmmf` مقابل `TABLES` | فقد بيانات صامت | عالية | P1 |
| وضع التجربة | مفعّل في الإنتاج | ترحيل `20261218210000_…`؛ منتجات `isActive:false` ظاهرة | يعرض ما أُخفي آليًا وتسليمًا يدويًا | عالية | P0 |
| الضريبة VAT | مفقود | `quotes.service.ts` سطر 103 | ضريبة صفر؛ خطر قانوني وهامش | حرجة (إن ثبتت) | P0 |
| سياسة الخصوصية وهوية الكيان | مفقود | لا مسار `privacy`؛ `terms/page.tsx` | شرط قانوني وشرط متاجر التطبيقات | عالية | P0 |
| وسائل الدفع | جزئي | `/payments/methods` → WALLET, MANUAL؛ 7 حسابات | اعتماد يدوي لكل دفعة | عالية تشغيليًا | P0 (الأتمتة الجزئية) / P2 (البطاقة) |
| رموز الدخول | يدوي | `senders.providers.ts` → `owner_relay` | المالك عنق زجاجة | عالية | P0 |
| قراءة إشعارات البنك | مكتمل (اقتراح فقط) | `bank-notices.service.ts`, `bank-notice.matcher.ts` | لا اعتماد بنقرة/آلي | متوسطة | P1 |
| بطاقات Reloadly | يدوي/تجريبي | `trial-gift-cards.ts` (`trialOnly`, MANUAL) | تختفي بإطفاء التجربة؛ شراء يدوي | متوسطة | P1 |
| تطبيق الزبون | وهمي (هيكل) | `apps/mobile/lib/main.dart` 36 سطرًا، لا `android/`/`ios/` | لا نشر في المتاجر | متوسطة | P2 |
| تطبيق المالك | جزئي | `admin_app/android/app/build.gradle.kts` توقيع debug احتياطي | توقيع إصدار ومراجعة Play | منخفضة | P2 |
| وثائق الاستضافة | قديمة | `render.yaml` (`plan: free`)، `DISASTER_RECOVERY.md` يصف Render | تضليل عند الطوارئ | متوسطة | P1 |
| خطة Northflank/الفوترة | لم يمكن التحقق | `db-size.service.ts` (4 غ.ب) | خطر توقف/امتلاء | عالية | P0 (تأكيد) |
| ربط Google Drive للنسخ | لم يمكن التحقق | `google-drive.service.ts` | لا نسخ خارجية مؤكدة | عالية | P0 |
| أسعار الجملة/الموزّعين | مفقود | لا منطق شرائح سعر | فرصة ضائعة | منخفضة | P2 |
| السلال المتروكة | مفقود | `storefront/lib/cart.ts` (localStorage) | لا استرجاع مبيعات | منخفضة | P2 |
| هامش السعر الأدنى | يعمل | `supplier-pack.ts` سطر 31 `MARKUP = 1.1` | قد لا يغطي الضريبة/الرسوم | عالية | P0 (قرار) |

### 12.6 درجة القسم 12: **42 / 100**
- (+) كتالوج كبير متصل بمورّدين ومزامنة أسعار، 7 حسابات تحويل محلية مفعّلة، محفظة وشحن، دفتر قيود سليم التصميم، قراءة إشعارات البنك، مندوبون وعمولات، نسخ احتياطي مشفّر مكتوب بالكامل، PWA، ثلاث لغات، شروط استرجاع واضحة للرقمي.
- (−) وضع التجربة مفعّل، الضريبة صفر في الكود رغم التزام مُبلَّغ به، لا سياسة خصوصية ولا هوية قانونية، رموز الدخول والاعتماد والتسليم الجزئي يدوية عبر شخص واحد، النسخ الخارجية غير مؤكَّدة وتُسقط روابط المورّدين، الهامش الأدنى 10% هشّ أمام الضريبة والعمولات، لا تطبيق زبون للمتاجر، الاستضافة غير مؤكَّدة ووثائقها قديمة، والجرّ التجاري الفعلي 3 طلبات و4 عملاء.

### 12.7 خطة مقترحة مرتّبة (القسمان 8 و12)

| المهمة | الأولوية | الجهد | التبعيات | المخاطر |
|---|---|---|---|---|
| قرار الضريبة مع محاسب ثم تفعيلها في `QuotesService` (إعداد `taxRate`/`taxInclusive`) | P0 | M | قرار قانوني من المالك | تغيير الأسعار المعروضة؛ يجب اختبار التقارير والاسترجاع |
| مراجعة الهامش الأدنى (`MARKUP`) ليغطي الضريبة والرسوم | P0 | S | قرار الضريبة | ارتفاع الأسعار ومنافسة |
| سياسة خصوصية + بيانات الكيان + تحديث الشروط | P0 | S | بيانات المالك القانونية | — |
| إطفاء وضع التجربة ومراجعة ما يبقى ظاهرًا | P0 | S | قرار المالك بالقائمة النهائية | اختفاء منتجات يتوقعها الزبائن الحاليون |
| إضافة `provider`/`productProvider` (بلا المفاتيح) للنسخة + اختبار يغطي كل النماذج | P0 | M | — | رفع إصدار صيغة النسخة؛ توافق الاستعادة |
| ربط Drive وتمرين استعادة على قاعدة منفصلة | P0 | S | OAuth من المالك | — |
| تأكيد خطة Northflank المدفوعة وحجم القرص والذاكرة | P0 | S | المالك | تكلفة شهرية |
| تفعيل Twilio Verify (واتساب) أو البريد لرموز الدخول | P0 | S | حساب ومفاتيح من المالك | تكلفة الرسائل |
| اعتماد التحويل بنقرة من إشعار البنك المطابق | P1 | M | — | يبقى بشريًا؛ خطر منخفض |
| عمولة على الهامش/سقف لكل فئة | P1 | M | — | تغيير مستحقات المندوبين (لا يمس القديم: القاعدة مجمّدة لكل عمولة) |
| تذاكر دعم بمحادثة ومرفقات | P1 | M | — | ترحيل الحقل `reply` القديم كرسالة أولى |
| تحديث `DISASTER_RECOVERY.md` و`render.yaml` لواقع Northflank | P1 | S | — | — |
| محوّل طلبات Reloadly Gift Cards | P1 | L | sandbox ورصيد | أخطاء شراء بمال حقيقي؛ يلزم idempotency |
| STAR NET مرحلة 0 (خدمات عبر `inputSchema` و`tags`) | P1 | S | قرار المالك وقائمة الخدمات والأسعار | لا مخطط جديد → خطر منخفض |
| STAR NET مرحلة 1 (`HARDWARE`/`PHYSICAL`، `Address`، `Shipment`، `InventoryMovement`، `DeviceUnit`) | P1 | L | سياسة إرجاع/ضمان، الوضع القانوني للاستيراد | enums صامتة (29 ملفًا)، النسخ الاحتياطي، الماسحات |
| STAR NET مرحلة 2 (`ServiceSubscription` + تذكير BullMQ) | P2 | M | المرحلة 0 | إزعاج الزبائن؛ منع التكرار |
| أسعار جملة للموزّعين | P2 | M | قرار المالك بالشرائح | تسرّب أسعار الجملة |
| تذكير الطلبات المتروكة | P2 | S | — | إزعاج |
| تطبيق زبون للمتاجر (أو غلاف PWA/TWA) | P2 | L | سياسة الخصوصية، حساب مطوّر | مراجعة المتاجر |
| تفعيل البطاقات (Stripe أو مزوّد محلي) | P3 | M | حساب تاجر يقبل موريتانيا/المنتجات الرقمية | احتيال واسترجاعات بنكية |

### 12.8 أسئلة لصاحب المشروع
1. هل ضريبة 16% مؤكَّدة كتابيًا من مصلحة الضرائب أو محاسب؟ وهل الأسعار المعروضة يجب أن تكون شاملة لها؟ وما الرقم الضريبي والسجل التجاري للكيان؟
2. متى يُطفأ وضع التجربة؟ وما الفئات التي تريد إبقاءها ظاهرة بعد الإطلاق (هل تحتاج فعلًا 12,143 بطاقة دول و5,024 رصيد دول)؟
3. ما خطة Northflank الحالية وتكلفتها الشهرية ومن يدفعها؟ وهل يوجد Redis دائم؟
4. هل رُبط Google Drive للنسخ؟ وأين تُحفظ `ENCRYPTION_KEY` و`BACKUP_ENCRYPTION_KEY` خارج الخادم؟
5. هل توافق على Twilio Verify عبر واتساب (أو رقم واتساب تجاري موثّق في Meta) لإنهاء ترحيل الرموز يدويًا؟
6. هل تقبل «اعتمادًا بنقرة» للتحويلات من إشعار البنك المطابق؟ وما السقف الذي تقبل فيه اعتمادًا آليًا لاحقًا؟
7. STAR NET: هل هو نفس الكيان القانوني؟ هل بيع/تفعيل Starlink مرخّص في موريتانيا؟ كم عميلًا لديك وأين بياناتهم (Excel؟ دفتر؟)، وهل تريد دمجهم في الحسابات نفسها؟
8. STAR NET: هل تبيع الأجهزة بالتوصيل أم الاستلام من المحل أم مع التركيب؟ ما سياسة الضمان والإرجاع؟ وهل التجديد يتم من حسابك كموزّع أم من حساب الزبون؟
9. هل تريد أسعار جملة للمحلات والموزّعين؟ وكيف تحسب عمولة المندوبين: من الربح أم من المبيعات؟
10. من يتولى الدعم بعد الإطلاق، وفي أي ساعات، وما وقت الرد المستهدف؟
11. هل نشر تطبيق الزبون في المتاجر مطلوب للإطلاق، أم يكفي المتجر على الويب (PWA) في المرحلة الأولى؟

### 12.9 حدود هذا الجزء من التدقيق
- لم تُقرأ قاعدة بيانات الإنتاج ولا لوحة الإدارة؛ الأرقام الحية من نقاط عامة فقط (`/catalog/stats`, `/catalog/products`, `/catalog/categories`, `/payments/methods`, `/payments/manual-accounts`) بتاريخ 18 ديسمبر 2026، ونِسَب `isActive`/`MANUAL` من عيّنات 20 منتجًا لا من العدّ الكامل.
- لم يُتحقق من: خطة Northflank وفوترتها، حالة ربط Drive، حالة مخزون الأكواد، أرصدة المورّدين، الوضع الضريبي والقانوني، وضع Starlink القانوني في موريتانيا، وبيانات عملاء STAR NET.
- لم تُشغَّل الاختبارات في هذا الجزء؛ التقييم قراءة كود ووثائق وطلبات GET عامة.

---

## 13. جدول المزايا الموحّد

**ما هذا الجدول:**
- يجمع أهم البنود من كل الأقسام في مكان واحد.
- الجداول التفصيلية الكاملة في آخر كل قسم.
- تحقّقتُ بنفسي من البنود الموسومة ✔︎، بقراءة الكود مرة ثانية بعد المدقق المتخصص.

| # | الميزة / البند | الحالة | الدليل من الكود | المشكلة | الخطورة | الأولوية |
|---|---|---|---|---|---|---|
| 1 | التسليم اليدوي لبند طلب | مكتملة، وفيها ثغرة | `apps/api/src/modules/orders/orders.service.ts` ← `deliverManually` ✔︎ | يُقبل تسليم بند حالته `PROCESSING` وهو ما زال عند المورّد. إذا سلّم المورّد بعده يُدفع ثمنه مرتين، بلا تنبيه، وتضيع أكواد المورّد | حرجة | P0 |
| 2 | رموز الدخول المرحَّلة عبر المالك (OTP) | مكتملة، وفيها ثغرة | `apps/api/src/modules/auth/codes.service.ts` الأسطر 85-106 تقريبًا | لا مهلة بين رمز وآخر، ولا سقف للمحاولات لكل حساب إذا تعددت عناوين IP. يمكن نظريًا تخمين رمز إعادة التعيين لأي رقم، ومنها رقم المالك. هذا تقدير حسابي لم يُجرَّب | عالية | P0 |
| 3 | حذف المستخدمين | مكتملة، وفيها ثغرة | `apps/api/src/modules/users/users.service.ts` ← `remove` ✔︎ | لا تحمي حساب المالك `super_admin`. أي موظف يملك `users.write` يستطيع حذف المالك (حذف ناعم) وإبطال جلساته فيُقفل خارج النظام | عالية | P0 |
| 4 | النسخ الاحتياطي من داخل التطبيق | جزئية | `apps/api/src/modules/admin-tools/backup.service.ts` ← `TABLES` ✔︎ | لا يشمل `provider` و`productProvider` و`providerCall`. الاستعادة منه تُخرج متجرًا بلا ربط بالمورّدين وبلا سجل تكلفة الشراء | عالية | P0 |
| 5 | ربط النشر بنجاح الفحوص | معطلة | توقيتات النشر في Northflank مقابل CI على `a8565a1` | Northflank ينشر كل دفعة فورًا دون انتظار CI، فالفحوص لا تحرس الإنتاج | عالية | P0 |
| 6 | `TRUST_PROXY_HOPS` وحدود الطلبات | لم يمكن التحقق | `apps/api/src/config/configuration.ts` | إن كانت القيمة خاطئة، فإما يُقفل الدخول على الجميع، أو يمكن انتحال IP وتجاوز الحدود. والحدود محفوظة في ذاكرة كل نسخة | عالية | P0 (تحقق) |
| 7 | وضع التجربة `store.trial_show_all` | مكتملة، ومفعّلة بقرار المالك | `apps/api/src/modules/catalog/trial-mode.ts`، و`providers/trial-catalog.service.ts` | يُظهر منتجات محجوبة آليًا. يبيع بأي هامش موجب مهما صغر. منتجات GamesDrop المستوردة أثناءه تبقى بعد إطفائه. يجب أن يُطفأ أو يُراجَع قبل الإطلاق | عالية | P0 (قرار) |
| 8 | ضريبة القيمة المضافة 16% | مفقودة | `apps/api/src/modules/orders/quotes.service.ts` (الضريبة صفر)، و`apps/api/src/bootstrap/supplier-pack.ts` (`MARKUP` = 1.1) | الضريبة غير محسوبة. إن كانت مستحقة وكانت الأسعار شاملة لها، يخسر المتجر في البيع بهامش 10% | عالية | P0 (قرار ومحاسب) |
| 9 | سياسة الخصوصية وبيانات الكيان القانوني | مفقودة | `apps/storefront/app/(shop)/help` و`(shop)/terms` فقط، ولا مجلد `privacy` | لا صفحة خصوصية ولا بيانات للكيان القانوني، وهذا شرط لمتجري Google وApple | متوسطة | P0 قبل الإطلاق |
| 10 | توقيع تطبيق المالك (APK) | جزئية | `apps/admin_app/android` (`key.properties`) و`settings.dart` | إن غاب ملف المفتاح يُوقَّع الإصدار بمفتاح التطوير. وعنوان الخادم الافتراضي يختلف عن المكتوب في `README.md` | عالية | P0 |
| 11 | فصل المهام في المال | جزئية | `payments.service.ts` ← `approveManual`، و`wallet/adjust`، والاسترجاع | يستطيع الموظف قبول تحويل طلبه هو، وتعديل رصيده، واسترجاع طلبه. `wallet/adjust` بلا `Idempotency-Key`. شحن المحفظة وحده يمنع المراجعة الذاتية (#76) | عالية | P1 |
| 12 | كشف الإيصال المكرر | مفقودة | `uploads.service.ts`، و`payments.service.ts` ← `submitTransfer` | لا تُحفظ بصمة للصورة، ولا يُكشف تكرار رقم المرجع بين الدفعات | عالية | P1 |
| 13 | الربح في التقارير | جزئية | `reports/summary.service.ts`، و`OrderItem.unitCost` | التكلفة المسجّلة هي حد الشراء، لا ما دُفع فعلًا. الاسترجاع الكامل بعد التسليم يُسقط تكلفة المورّد من التقرير. العمولات والرسوم لا تُطرح. النتيجة أن الربح المعروض أعلى من الحقيقي | عالية | P1 |
| 14 | مطابقة المحافظ | جزئية | `wallet.service.ts` ← `findDriftFull` | المطابقة الدورية تغطي آخر 48 ساعة فقط، وتكتب في السجل بلا إشعار. الفحص الكامل غير مجدول | متوسطة | P1 |
| 15 | زر «اشترِ الآن» | معطلة جزئيًا | `apps/storefront/components/BrandView.tsx` ← `onBuyNow`، و`lib/cart.ts` ← `add` | الكمية تتضاعف إن كان المنتج في السلة، وتدخل كل السلة في الطلب. العيب ظاهر في الإنتاج | متوسطة | P1 |
| 16 | توثيق رقم واتساب قبل الشراء | مكتملة، لكنها يدوية | `quotes.service.ts` (`PHONE_NOT_VERIFIED`)، والمزوّد `owner_relay` | كل زبون جديد ينتظر المالك ليرسل له الرمز يدويًا. يوجد كود لـ Twilio Verify، لكن الإعداد في الإنتاج لم يمكن التحقق منه | عالية تجاريًا | P1 |
| 17 | شحن رصيد ماتل وموريتل وشنقيتل | معطلة في الإنتاج | API العام: 12 منتجًا من 12 «غير متوفر» | الشحن المحلي غير متاح للشراء | عالية تجاريًا | P1 |
| 18 | حسابات التحويل | مكتملة، وفيها نقص | `payments.manual_accounts` (عام) | الحسابات السبعة كلها بلا اسم مستفيد، فيقلّ اطمئنان الزبون | منخفضة | P1 |
| 19 | المورّد GamesDrop | مكتمل | `apps/api/src/modules/providers/adapters/gamesdrop.adapter.ts` | حجز ذري، ومفتاح منع تكرار ثابت عند المورّد، ومهلة تُعامل «غير مؤكدة»، وسقف شراء. نقص الرصيد لا يُحوِّل الطلب إلى المورّد التالي | متوسطة | P1 |
| 20 | المورّد Reloadly | مكتمل (شحن وPIN وبطاقات #78) | `providers/adapters/reloadly.adapter.ts` | بطاقات `RLG-` المضافة لوضع التجربة ما زالت بتسليم يدوي، مع أن #78 أضاف شراءً آليًا | متوسطة | P1 |
| 21 | المورّدان FazerCards وFoxReload | وهميان أو غير مجرَّبين | `providers/adapters/fazercards.adapter.ts`، `foxreload.adapter.ts` | لم يُجرَّبا مع المورّد، ويحفظان الأكواد بلا تشفير في `provider_calls`، وما زالا مسجَّلين | عالية | P1 |
| 22 | حارس رصيد المورّد | جزئي | `provider-engine.service.ts` | يعمل في وضع التجربة ولمنتجاته فقط، وليس حماية دائمة لكل المنتجات | متوسطة | P1 |
| 23 | ربط المنتج بعدة موردين واختيار الأرخص | مكتملة | `ProductProvider` ومحرك المورّدين | يُختار الأرخص بالسعر اللحظي، لكن نقص الرصيد عند GamesDrop يوقف الانتقال إلى البديل | متوسطة | P1 |
| 24 | إضافة Bulk Epin وG2Bulk | ممكنة | واجهة المحوّلات والسجل في `providers/` | محوّل شراء بربط يدوي جهده M لكل مورّد. التكافؤ الكامل مع GamesDrop (استيراد ومتابعة أسعار) جهده L. الشرط الحاسم: أن يدعم المورّد مفتاحًا لمنع التكرار | لا ينطبق | P3 |
| 25 | المصادقة الثنائية للموظفين | مفقودة | `auth` | لا TOTP للمالك ولا للموظفين. الخروج يمسح الرموز محليًا فقط، فيبقى رمز التجديد صالحًا 30 يومًا | عالية | P1 |
| 26 | إدارة الموظفين والأدوار في اللوحة | مفقودة في الواجهة | الـ API موجود (`roles`، `users`)، ولا صفحة في `apps/admin` | لا يمكن إضافة موظف أو تغيير دوره من اللوحة | متوسطة | P1 |
| 27 | توزيع الصلاحيات | جزئي | ملحق المسارات الـ204 في القسم 4 | قبول الدفعات مربوط بـ `orders.fulfil_manual`. الدعم يحتاج `users.write`. تعديل إعدادات USDT متاح لدور admin | متوسطة | P1 |
| 28 | تخزين رموز الجلسة | جزئي | `localStorage` في المتجر واللوحة، ولا CSP للسكربتات | إن ظهرت ثغرة XSS تُسرق الجلسات. لم تُوجد ثغرة XSS حاليًا | متوسطة | P2 |
| 29 | العامل المنفصل للطوابير | مفقود في الإنتاج | `apps/api/src/worker.ts` غير مستعمل | 11 طابورًا وأعمال الكتالوج تعمل داخل عملية الـ API نفسها، بموارد 0.2 vCPU و512MB. ولا يوجد livenessProbe | متوسطة | P1 |
| 30 | المراقبة الخارجية وتتبع الأخطاء | مفقودة | لا Sentry ولا مراقبة توفّر من الخارج. الفحص الليلي Nightly معطّل | لا إنذار إذا توقف المتجر | متوسطة | P1 |
| 31 | بيئة الاختبار staging | مفقودة | `render.staging.yaml` يخص Render، ولا مقابل له على Northflank | كل تجربة تتم على الإنتاج أو محليًا | متوسطة | P1 |
| 32 | توثيق الاستعادة بعد الكوارث | مضلِّل | `docs/DISASTER_RECOVERY.md` | يصف Render وWAL وKubernetes، وكلها غير موجودة. الوعد بـ RPO 5 دقائق، والواقع نسخة يومية واحدة | متوسطة | P1 |
| 33 | اختبارات الخادم | قوية | CI: 2,446 وحدة، و202 تكامل، و64 e2e، وتغطية أسطر 89.6% | لا يوجد | لا ينطبق | لا ينطبق |
| 34 | اختبارات المتجر ولوحة الإدارة | مفقودة | لا ملفات اختبار في `apps/storefront` و`apps/admin` | الواجهتان بلا أي اختبار | متوسطة | P2 |
| 35 | تطبيق الزبون Flutter | هيكل فقط | `apps/mobile` (شاشة واحدة من 36 سطرًا) | غير موجود عمليًا. المتاح هو متجر الويب | منخفضة | P3 (قرار) |
| 36 | إشعارات Push | معطلة | FCM بالواجهة القديمة، ولا مسار لتسجيل الأجهزة | لا إشعارات على الهاتف للزبائن | متوسطة | P2 |
| 37 | عيوب اتجاه النص (bidi) | مشكلة عرض | 8 مواضع فيها «و» ملتصقة بكلمة لاتينية | تظهر «BGMIو» و«EAو»، وهي سبب «Appleg iCloud» | منخفضة | P2 |
| 38 | صفحات `/brands/*` في Chromium داخل بيئة الفحص | لم يمكن التحقق | ملف JS للصفحة يعود 404 في المتصفح الآلي و200 في `curl` للرابط نفسه ✔︎ | الأرجح أنه أثر من وسيط شبكة بيئة الفحص، لأن الطلب نفسه بـ `curl` يعود 200 اثنتي عشرة مرة متتالية. يجب تأكيده من هاتف حقيقي | عالية إن صحّ | P1 (تحقق فوري) |
| 39 | `stockQty` | معطلة (لا تُنقَص) | `quotes.service.ts` حوالي السطر 315 | يُفحص المخزون ولا يُنقَص بعد البيع. لا يضر اليوم مع المنتجات الرقمية، لكنه مانع لبيع أجهزة STAR NET | عالية لـ STAR NET | P1 مع STAR NET |
| 40 | STAR NET (أجهزة Starlink والتفعيل والتجديد) | مفقودة | لا ذكر لـ starlink في المستودع | لا نوع منتج مادي، ولا عنوان أو شحن، ولا أرقام تسلسلية للأجهزة، ولا اشتراكات أو تذكير بالتجديد | لا ينطبق | P3، والمرحلة 0 P1 |
| 41 | الدفع بالبطاقات Visa/Mastercard | مفقودة (Stripe مخفي) | `payments/gateways/stripe.gateway.ts` | ينتظر حساب تاجر باسم المالك | لا ينطبق | P3 (يعتمد على المالك) |
| 42 | شحن المحفظة ذاتيًا | مكتملة (#76) | `apps/api/src/modules/wallet/topup/*` | راجعه حارس المال، وفيه منع المراجعة الذاتية. لا مشكلة معروفة | لا ينطبق | لا ينطبق |
| 43 | الاحتفاظ بالإيصالات | مكتملة (#64 و#65) | `uploads.service.ts`، و`uploads-backup.ts` | الإيصالات محفوظة ولها نسخة احتياطية مشفّرة. ربط Google Drive ينتظر المالك | منخفضة | P1 (OAuth) |
| 44 | التصفح بلا حساب | مكتملة (#72) | `apps/storefront/lib/private-paths.ts`، و`safe-next.ts` | أُغلقت ثغرة إعادة التوجيه المفتوح | لا ينطبق | لا ينطبق |

---

## 14. الدرجات وخطة التطوير

### 14.1 درجات الأقسام (من 100)

| القسم | الدرجة | التفسير المختصر (التفصيل داخل كل قسم) |
|---|---|---|
| 1. بنية المشروع | **66** | تقنيات حديثة (NestJS وNext.js وPrisma وPostgres وBullMQ) و22 قرارًا معماريًا موثقًا (ADR). لكن الإنتاج يعمل بموارد دنيا، ولا عامل منفصل، ولا staging، والنشر غير مربوط بالفحوص |
| 2. جرد الميزات (الاكتمال) | **66** | تغطية واسعة للتجارة الرقمية. لكن تطبيق الزبون هيكل فقط، والإشعارات على الهاتف لا تعمل، والبطاقات غير مفعّلة، والشحن المحلي غير متوفر |
| 3. واجهات العميل | **68** | ترجمة كاملة (719 من 719 نصًا)، وتصفح بلا حساب، وتفعيل الأكواد بلمسة. لكن «اشترِ الآن» معيب، والتوثيق يدوي، والرئيسية ثقيلة (1,133 منتجًا في 12 طلبًا) |
| 4. لوحة الإدارة | **68** | 38 صفحة، و204 مسارات إدارية كلها محمية بصلاحية أو بطريقة مكافئة. لكن حذف المالك ممكن، ولا واجهة للموظفين، ولا تحقق بخطوتين، وتوزيع الصلاحيات غير منطقي في مواضع |
| 5. الموردون | **68** | طبقة الشراء قوية ماليًا. لكن التسليم اليدوي يمكن أن يتعارض مع المورّد فيُدفع مرتين، والمحوّلان القديمان غير مجرَّبين، ولا تسوية مع كشف المورّد |
| 6. التسعير والمحاسبة | **66** | حسابات Decimal، وعرض سعر مجمّد، وقيود CHECK، وترتيب أقفال صارم. لكن أرقام الربح المعروضة للمالك غير دقيقة، والضريبة غير محسوبة |
| 7. الدفع | **70** | محكم ضد التكرار والتلاعب بالمبلغ. لكن البيع بالتحويل اليدوي وحده، ولا كشف للإيصال المكرر، ولا فصل مهام كامل |
| 8. STAR NET | **35** | الأساس قابل لإعادة الاستعمال: هوية واحدة، وتسليم يدوي، ومدخلات لكل منتج. لكن البضائع المادية والاشتراكات غير موجودة كليًا |
| 9. الأمان | **68** | الكود وحده يستحق نحو 80: حارس يرفض أي مسار ما لم يُعلَّم عامًّا، وArgon2id، وتدوير رموز التجديد، وتشفير AES-GCM، و0 ثغرات في `npm audit`. نزلت الدرجة بسبب رموز OTP المرحَّلة، والنشر بلا فحوص، وغياب المصادقة الثنائية |
| 10. الجودة | **61** | اختبارات الخادم ممتازة. لكن الواجهتين بلا اختبارات، والنسخ الاحتياطي ناقص، ولا مراقبة خارجية، والتوثيق متقادم |
| 11. التصميم وتجربة المستخدم | **72** | واجهة عربية RTL مصقولة على الهاتف. فيها عيوب اتجاه نص، وزر قائمة مقصوص على شاشة 360px، وزر واتساب يغطي الأسعار، وصفحة الطلب لا تتحدّث وحدها |
| 12. الجاهزية التجارية | **42** | صالح لتجربة محدودة بدعوات بعد إغلاق مهام P0، وغير صالح لإطلاق عام الآن |
| **المتوسط العام** | **≈ 62** | متوسط حسابي بسيط للأقسام الاثني عشر، دون أوزان |

### 14.2 خطة التطوير المرتبة

مفتاح الجهد:
- **S:** أقل من يوم.
- **M:** من يومين إلى خمسة أيام.
- **L:** أسبوع أو أكثر.

الخطة كلها **اقتراحات**، ولن يبدأ تنفيذ أي بند قبل أمر جديد من المالك.

#### P0: حرجة (قبل أي إطلاق، والبنود 1 إلى 4 فورًا لأنها تمس المال أو الحساب)

| # | المهمة | الجهد | التبعيات | المخاطر |
|---|---|---|---|---|
| P0-1 | منع التسليم اليدوي لبند `PROCESSING` ما دام طلب المورّد مفتوحًا (قبل `closeSupplierOrder`)، وتنبيه إذا سلّم المورّد بعد التسليم اليدوي، وحفظ الأكواد | S | لا شيء | منخفضة. يحتاج اختبار تكامل |
| P0-2 | سدّ ثغرة رموز OTP المرحَّلة: مهلة بين الرموز، وسقف يومي لكل حساب مع تنبيه، ورمز من 8 أرقام لإعادة التعيين، ونقل حدود الطلبات إلى Redis | M | لا شيء | قد يُبطئ زبونًا حقيقيًا، والحل رسالة واضحة |
| P0-3 | حماية حساب المالك وحسابات الموظفين من الحذف والتعطيل إلا بيد المالك، مع اختبار | S | لا شيء | منخفضة |
| P0-4 | إضافة `provider` و`productProvider` و`providerCall` إلى النسخة الاحتياطية، مع اختبار يفشل إذا أُضيف جدول جديد دون نسخه | M | اختبار `backup-restore` | تكبر النسخة. يجب تجربة استعادة فعلية |
| P0-5 | ربط نشر Northflank بنجاح CI، أو تفعيل حماية فرع النشر | S | CI مستقر على فرع النشر | قد يتأخر النشر عند فشل فحص متقلّب |
| P0-6 | التحقق من `TRUST_PROXY_HOPS` وعدد النسخ في الإنتاج | S | وصول للقراءة إلى إعدادات Northflank | لا شيء |
| P0-7 | قرار وضع التجربة قبل الإطلاق: إطفاؤه، أو اشتراط حد أدنى للهامش في `trialSellable` | S | قرار المالك | إطفاؤه يُخفي آلاف المنتجات |
| P0-8 | قرار ضريبة 16%: هل الأسعار شاملة لها؟ ثم تطبيقها في العرض والتقارير ومراجعة `MARKUP` | M | المحاسب والمالك | تغيّر الأسعار للزبائن |
| P0-9 | صفحة خصوصية، وبيانات الكيان القانوني، وشروط الاسترجاع | S | نص من المالك أو المحامي | لا شيء |
| P0-10 | توقيع تطبيق المالك بمفتاح إصدار، وتوحيد عنوان الخادم فيه | S | مفتاح التوقيع من المالك | فقدان المفتاح يمنع التحديث لاحقًا |
| P0-11 | نسخة من `ENCRYPTION_KEY` و`BACKUP_ENCRYPTION_KEY` محفوظة خارج Northflank (خزنة أو ورقة في مكان آمن) | S | المالك | فقدانهما يُتلف كل الأكواد ومفاتيح المورّدين والنسخ المشفّرة |
| P0-12 | ربط Google Drive للنسخ الاحتياطي، وتمرين استعادة فعلي على قاعدة منفصلة | S | OAuth من المالك | لا شيء |

#### P1: مهمة

| # | المهمة | الجهد | التبعيات | المخاطر |
|---|---|---|---|---|
| P1-1 | التحقق من صفحات `/brands/*` من هاتف حقيقي، وتشغيل `tests/live/check.mjs` ضد الإنتاج | S | لا شيء | إن صحّ العطل فهو أولوية فورية |
| P1-2 | فصل المهام: منع المراجعة الذاتية في التحويلات والاسترجاع وUSDT وتعديل المحفظة، وإضافة `Idempotency-Key` وسقف لـ `wallet/adjust` | S | لا شيء | منخفضة |
| P1-3 | بصمة hash للإيصال وتنبيه عند تكرار الصورة أو رقم المرجع | M | ترحيل قاعدة بيانات | منخفضة |
| P1-4 | تسجيل التكلفة الفعلية لكل بند عند التسليم، وإصلاح تقرير الربح ليشمل المسترجَع بعد التسليم ويطرح العمولات والرسوم | M | ترحيل، واختبارات التقارير | يتغيّر الربح المعروض، وهذا تصحيح لا خلل |
| P1-5 | جدولة المطابقة الكاملة للمحافظ وإشعار المالك عند وجود فرق، وطريقة لتسجيل إعادة مال الدفعة المكررة | S | لا شيء | لا شيء |
| P1-6 | إصلاح «اشترِ الآن» مع اختبار | S | لا شيء | لا شيء |
| P1-7 | مزوّد OTP آلي (Twilio Verify عبر واتساب)، أو نقل التوثيق إلى ما بعد الطلب | M | قرار المالك وحساب مزوّد (تكلفة) | تكلفة لكل رسالة |
| P1-8 | معرفة سبب عدم توفر شحن ماتل وموريتل وشنقيتل ثم تفعيله، وإضافة اسم المستفيد في حسابات التحويل | S | قرار المالك أو رصيد المورّد | لا شيء |
| P1-9 | حارس رصيد دائم لكل المنتجات، ونقل الطلب إلى المورّد التالي عند نقص الرصيد | M | لا شيء | يحتاج اختبار تزامن |
| P1-10 | إزالة FazerCards وFoxReload من السجل وتعطيل صفّيهما، أو تشفير ما يحفظانه | S | لا شيء | لا شيء |
| P1-11 | أتمتة بطاقات Reloadly `RLG-` بالمحوّل الجديد (#78) بدل التسليم اليدوي | S | تجربة شراء حقيقية واحدة بإذن المالك | مال حقيقي، فلا تُنفّذ دون موافقة |
| P1-12 | مصادقة ثنائية TOTP للمالك والموظفين، وخروج يُبطل رمز التجديد، وتغيير كلمة المرور من اللوحة | M-L | ترحيل صغير | يجب ألا يُقفل المالك خارج النظام (رموز استرداد) |
| P1-13 | واجهة إدارة الموظفين والأدوار، وإعادة توزيع الصلاحيات | M | P0-3 | تغيير الصلاحيات قد يمنع موظفًا من عمله |
| P1-14 | خدمة عامل منفصلة على Northflank، وlivenessProbe، والتحقق من سياسة `noeviction` في Redis | S-M | تكلفة خطة إضافية | لا شيء |
| P1-15 | مراقبة خارجية للتوفّر وتتبّع الأخطاء (Sentry أو ما يشبهه) | M | قرار التكلفة | لا شيء |
| P1-16 | بيئة staging على Northflank | M | تكلفة | لا شيء |
| P1-17 | دليل استعادة خاص بـ Northflank، وتحديث `DISASTER_RECOVERY.md` وحذف ما يصف Render وKubernetes | S-M | P0-12 | لا شيء |
| P1-18 | STAR NET المرحلة 0: خدمات التفعيل والتجديد كمنتجات يدوية التسليم، عبر `inputSchema` ورقم الجهاز و`tags`، دون تغيير المخطط | S | قرار المالك والأسعار | منخفضة |

#### P2: تحسينات

| # | المهمة | الجهد | التبعيات | المخاطر |
|---|---|---|---|---|
| P2-1 | إصلاح 8 مواضع لاتجاه النص، وزر القائمة على 360px، وموضع زر واتساب، وتحديث صفحة الطلب تلقائيًا | S | لا شيء | لا شيء |
| P2-2 | فهارس GIN أو تعبيرية لـ `products.metadata` وtrigram للبحث، مع قياس قبل وبعد | M | ترحيل | قفل الجدول أثناء الإنشاء، والحل `CONCURRENTLY` |
| P2-3 | تخفيف حمل الرئيسية (أقل من 1,133 منتجًا عند الفتح) | M | API والمتجر | لا شيء |
| P2-4 | اختبارات للمتجر ولوحة الإدارة (Playwright للرحلات الأساسية) | L | لا شيء | لا شيء |
| P2-5 | سياسة CSP بـ nonce، ونقل رمز التجديد إلى كوكي HttpOnly | L | اختبار مع تطبيق Flutter | قد تكسر سكربتات خارجية |
| P2-6 | إشعارات Push بواجهة FCM v1 وتسجيل الأجهزة | M | مشروع Firebase من المالك | لا شيء |
| P2-7 | ملء `packages/types` وتوحيد العقود بين الواجهات والخادم | M | لا شيء | لا شيء |
| P2-8 | تنظيف بقايا Render وK8s والوثائق المتقادمة، ونقل لقطات الشاشة (12MB) خارج المستودع، وإغلاق PR #1 وطلبات الدمج القديمة | S | قرار مسار CI | تعديل مشغّلات CI أولًا |
| P2-9 | إصدار للنص المشفّر يسمح بتدوير `ENCRYPTION_KEY` | M | P0-11 | خطر فقد بيانات إن أُخطئ، فيلزم اختبار استعادة |

#### P3: مستقبلية

| # | المهمة | الجهد | التبعيات | المخاطر |
|---|---|---|---|---|
| P3-1 | STAR NET المرحلة 1: نوع منتج مادي، و`Address` و`Shipment` و`InventoryMovement` و`DeviceUnit`، وإنقاص `stockQty`، وتذكير التجديد عبر BullMQ | L | P1-18، وقرار المالك في التوصيل والضمان | أنواع المنتج والتسليم مستعملة في 29 ملفًا، فأي قيمة جديدة يجب أن تمر في كل `switch` |
| P3-2 | محوّلا Bulk Epin وG2Bulk | M لكل محوّل شراء فقط، وL للتكافؤ الكامل | وثائق API من المالك | يجب أن يدعم المورّد مفتاحًا لمنع التكرار |
| P3-3 | الدفع بـ Visa وMastercard، مع 3-D Secure وحدود للزبون الجديد ومراجعة أول طلب | L | حساب تاجر من البنك باسم المالك | الاحتيال والاسترداد البنكي (chargeback) |
| P3-4 | أسعار جملة للموزّعين، وعمولة المندوب على الهامش بدل الإجمالي | M | قرار المالك | تغيير قواعد العمولة الحالية |
| P3-5 | تطبيق الزبون Flutter، أو الاكتفاء بتطبيق ويب قابل للتثبيت (PWA) | L | قرار المالك | تكلفة صيانة تطبيقين |
| P3-6 | تذكير بالسلال المتروكة، ومكافأة على شحن المحفظة | M | P2-6 | إزعاج الزبائن إن زاد |

---

## 15. توصيات للمحافظة على الميزات الحالية ومنع فقد البيانات

### 15.1 حقائق قائمة اليوم تحمي البيانات

- كل تغيير في قاعدة البيانات يمر عبر `prisma migrate`، ومعه فحص انجراف المخطط `api-drift` في CI.
- المحفظة سجلّ إضافة فقط (append-only)، مع قيود CHECK وترتيب أقفال موثّق (ADR 010 و013) ومفاتيح منع التكرار (`Idempotency-Key`) في مسارات المال.
- الإيصالات لا تُحذف (#64)، ولها نسخة احتياطية مشفّرة مستقلة (#65). سجل التدقيق لم يعد يُقلَّم.
- للخادم 2,446 اختبار وحدة، و202 اختبار تكامل، و64 اختبار e2e، تعمل على كل دفعة. تغطية الأسطر نحو 89.6%.
- Northflank يأخذ نسخة يومية من Postgres الساعة 03:17 ويحتفظ بها 14 يومًا.
- قاعدة المالك: «لا تحذف الدول أو الطلبات أو الحسابات». الحذف في الكود حذف ناعم (`deletedAt`) في معظم الجداول.

### 15.2 توصيات (اقتراحات)

1. **لا نشر بلا فحوص (P0-5):** هذه أهم حماية للميزات الحالية. اليوم يمكن أن يصل كود مكسور إلى الإنتاج قبل أن تنتهي الاختبارات.
2. **نسخة احتياطية قبل أي ترحيل يغيّر بيانات:** خذ نسخة من التطبيق، ثم شغّل الترحيل على نسخة من الإنتاج في staging، ثم انشر.
3. **اختبار يمنع نسيان جدول في النسخ الاحتياطي (P0-4):** كل جدول جديد يفشل الاختبار ما لم يُضف إلى النسخة أو يُستثنَ صراحة مع سبب مكتوب.
4. **تمرين استعادة شهري:** استعد آخر نسخة على قاعدة منفصلة، وقارن الأعداد (طلبات، محافظ، إيصالات، مورّدون)، واكتب النتيجة. نسخة لم تُجرَّب استعادتها لا يُعتمد عليها.
5. **مفاتيح التشفير خارج الخادم (P0-11):** بدونها لا قيمة للنسخ المشفّرة ولا للأكواد المخزّنة.
6. **ترحيلات إضافية لا هدّامة:** أضف أعمدة وجداول ولا تحذفها في الخطوة نفسها. أي حذف يكون في ترحيل لاحق بعد التأكد من أن الكود الجديد مستقر.
7. **مفاتيح تشغيل للميزات الجديدة:** كما فُعل مع وضع التجربة وشحن المحفظة. تُطفأ الميزة من الإعدادات دون نشر جديد، ولا تُعدَّل صفوف المالك.
8. **عدم لمس بيانات المالك آليًا:** أي مهمة آلية تعدّل فقط الصفوف التي أنشأتها هي وتحمل علامتها (مثل `trialOnly`)، ولا تعدّل منتجًا غيّره المالك بيده.
9. **فصل العامل عن الـ API (P1-14):** فلا يتسبب استيراد كتالوج ضخم في إبطاء المتجر أو إيقافه.
10. **staging قبل STAR NET:** دمج البضائع المادية يغيّر أنواعًا أساسية مستعملة في 29 ملفًا، فيجب أن يُجرَّب كاملًا على staging ببيانات منسوخة من الإنتاج قبل النشر.
11. **مراجعة مستقلة لكل تغيير يمس المال أو الدخول:** مراجعة مالية أو أمنية قبل الدمج، كما في #64 و#72 و#76 و#77.
12. **تحديث الوثائق مع الكود:** وثيقة تصف بنية غير موجودة أخطر من غيابها أثناء الحوادث.


---

## الملخص التنفيذي

**الحالة العامة.** PATRON متجر رقمي حقيقي يعمل في الإنتاج. هيكله:
- خادم NestJS، ومتجر ولوحة إدارة بـ Next.js، وتطبيق مالك بـ Flutter.
- 30 وحدة في الخادم، ونحو 302 مسار HTTP، منها 204 مسارات إدارية.
- قاعدة البيانات Postgres عبر Prisma، والطوابير BullMQ.
- الاستضافة على Northflank.
- يعرض أكثر من 22 ألف منتج في وضع التجربة. وفي الإنتاج 3 طلبات مسلّمة و4 عملاء، وهذه أرقام من واجهات عامة وقت التدقيق.

**الدرجة العامة ≈ 62 من 100.** الأساس الهندسي أقوى من الجاهزية التجارية:
- **حماية المال في الكود قوية:** أقفال وترتيب أقفال موثّق، ومفاتيح منع التكرار، وعرض سعر مجمّد، وسقف شراء من المورّد، وسجل محفظة لا يُعدَّل.
- **اختبارات الخادم ممتازة:** 2,446 اختبار وحدة، و202 تكامل، و64 e2e، وتغطية نحو 89.6%.
- **الأمان في الكود جيد:** حارس يرفض أي مسار ما لم يُعلَّم عامًّا، وArgon2id، وتشفير AES-GCM للأكواد والمفاتيح، و0 ثغرات في `npm audit`.

**أخطر ما وُجد، ويجب إصلاحه قبل أي إطلاق (P0):**
1. **دفع مزدوج للمورّد:** يمكن تسليم بند يدويًا وهو ما زال عند المورّد، فيُدفع ثمنه مرتين. تحقّقتُ منه في الكود.
2. **رموز الدخول المرحَّلة عبر المالك:** لا مهلة بينها ولا سقف لكل حساب، فيمكن نظريًا تخمين رمز أي حساب، ومنها حساب المالك.
3. **حذف المالك:** أي مدير يملك `users.write` يستطيع حذف حساب المالك فيُقفل خارج النظام. تحقّقتُ منه في الكود.
4. **نسخة احتياطية ناقصة:** نسخة التطبيق لا تشمل جداول المورّدين وسجل الشراء. تحقّقتُ منه في الكود.
5. **نشر بلا فحوص:** Northflank ينشر قبل انتهاء الفحوص.
6. **قرارات قبل الإطلاق:**
   - وضع التجربة: إطفاؤه أو مراجعته.
   - ضريبة 16%.
   - صفحة الخصوصية والكيان القانوني.
   - توقيع تطبيق المالك.
   - نسخة من مفاتيح التشفير خارج الخادم.
   - ربط Google Drive وتمرين استعادة.

**أكثر ما يعطّل البيع اليوم (P1):**
- كل زبون جديد ينتظر المالك ليرسل له رمز الدخول يدويًا.
- شحن ماتل وموريتل وشنقيتل غير متوفر بالكامل.
- الدفع بالتحويل اليدوي وحده، دون كشف للإيصال المكرر.
- زر «اشترِ الآن» معيب.
- أرقام الربح المعروضة أعلى من الحقيقة.

**المورّدون:**
- GamesDrop وReloadly يعملان مع حماية جيدة ضد الشراء المكرر.
- يمكن ربط المنتج بأكثر من مورّد، ويُختار الأرخص آليًا.
- FazerCards وFoxReload غير مجرَّبين، ويجب تعطيلهما.
- إضافة Bulk Epin وG2Bulk ممكنة. محوّل الشراء جهده متوسط لكل مورّد، والتكافؤ الكامل مع GamesDrop جهده كبير. الشرط أن يدعم المورّد مفتاح منع التكرار.

**STAR NET:**
- غير موجود في الكود.
- **المرحلة 0** ممكنة بسرعة ودون تغيير قاعدة البيانات: خدمات التفعيل والتجديد كمنتجات يدوية التسليم.
- **المرحلة 1** عمل كبير يحتاج staging، لأنها تمس أنواعًا أساسية في 29 ملفًا. تشمل: الأجهزة والإكسسوارات، والشحن، والأرقام التسلسلية، والتجديد الدوري. ويلزم قبلها إصلاح المخزون الذي لا يُنقَص بعد البيع.

**الحكم:**
- **يصلح الآن لتجربة محدودة بدعوات** بعد إغلاق مهام P0.
- **لا يصلح لإطلاق عام ولا للنشر على متجري Google وApple** قبل:
  - إغلاق مهام P0،
  - وأهم مهام P1، وهي: OTP آلي، والشحن المحلي، وفصل المهام، وتصحيح الربح.

---

## حدود التدقيق

**ما تحقّق فعليًا:**
- قراءة كاملة للكود عند الإيداع `a8565a1`.
- عدّ الملفات والمسارات والصلاحيات بأوامر موثّقة.
- طلبات GET عامة على الإنتاج: الكتالوج، والعملات، ووسائل الدفع العامة، وترويسات الأمان، وCORS.
- تصفح المتجر كزائر في Chromium آلي، مع 50 لقطة شاشة محفوظة في مساحة العمل المؤقتة.
- قراءة حالة خدمات Northflank وسجلات GitHub Actions، للقراءة فقط.
- `npm audit` للقراءة فقط على 4 ملفات قفل.

**ما لم يُتحقق منه، ولماذا:**
- **قاعدة بيانات الإنتاج:** لم تُقرأ، فلا وصول مباشر لها، ولم يُطلب. الأرقام الحية مأخوذة من الواجهات العامة فقط. ولم يُتأكد من وجود الفهرس `payments_one_settled_per_order` في الإنتاج.
- **إعدادات الإنتاج والأسرار:** لم تُقرأ قيمها. من ذلك:
  - `TRUST_PROXY_HOPS`
  - `OTP_PROVIDER`
  - `STRIPE_SECRET_KEY`
  - `FX_FEED_URL`
  - إعدادات FCM والبريد
  - هل ربط Google Drive مفعّل
  - سياسة ذاكرة Redis
- **ما بعد تسجيل الدخول:** لم يُدخل بحساب زبون ولا بحساب إدارة. المحفظة والطلبات والإشعارات والدعم ولوحة الإدارة قُيّمت من الكود فقط.
- **اختبار الاختراق:** لم يُجرَ على الإنتاج. ثغرة رموز OTP تقدير حسابي من الكود، ولم تُجرَّب.
- **المورّدون:** لم يُتصل بأي منهم، فلا أرصدة ولا أسعار حية منهم. لم يُتحقق من أن FazerCards وFoxReload يمنعان الرصيد السالب، ولا من وجود صفّيهما نشطين في الإنتاج.
- **الاختبارات:** لم تُشغَّل محليًا في نسخة التدقيق لأنها بلا `node_modules`. الأعداد مأخوذة من سجلات CI للإيداع نفسه، وهي ناجحة.
- **صفحات `/brands/*`:** فشلت في Chromium داخل بيئة الفحص (ملف JS يعود 404)، بينما الرابط نفسه يعود 200 في `curl` اثنتي عشرة مرة. الأرجح أنه أثر من وسيط الشبكة، لكن يلزم تأكيده من هاتف حقيقي.
- **قياسات الأداء:** أُخذت من بيئة الفحص، ولا تمثّل شبكة هاتف في موريتانيا.
- **الأعداد المتغيّرة:** الكتالوج يكبر أثناء اليوم بسبب استيراد وضع التجربة، فأعداد المنتجات صحيحة لوقت قياسها فقط.
- **تاريخ git:** لم يُفحص كاملًا بحثًا عن أسرار مسرّبة، لأن `gitleaks` غير مثبت في البيئة.
- **الضريبة والقانون:** ما يخص ضريبة 16% والترخيص المحلي لبيع أجهزة Starlink ليس رأيًا قانونيًا أو محاسبيًا، ويحتاج محاسبًا ومحاميًا.

---

## الأسئلة التي تحتاج إجابة من صاحب المشروع

**المال والمحاسبة**
1. هل ضريبة 16% مؤكدة لكم كتابيًا؟ وهل الأسعار المعروضة شاملة لها؟
2. ما أدنى ربح تقبله في المنتج بعد رسوم الدفع؟ وهل تقبل أن ترتفع الأسعار آليًا دون موافقتك؟
3. هل لتطبيقات الاستلام (Bankily وMasrvi) أو لشحن رصيد المورّدين رسوم يجب أن تدخل في التكلفة؟
4. من يحدّث سعر الأوقية ومتى؟ وما قيمة `fx_markup_percent` المضبوطة؟
5. هل يجب أن يطرح الربح المعروض عمولات المندوبين ورسوم الدفع؟ وهل تُحسب العمولة من الربح بدل الإجمالي؟
6. هل تريد أسعار جملة للموزّعين؟ وبأي شرائح؟
7. هل تتحقق من تطبيق البنك عند كل موافقة على تحويل، أم تكتفي بصورة الإيصال؟

**الحسابات والأمان**

8. كم موظفًا لديك غيرك؟ وما أدوارهم؟ ومن يحق له قبول التحويلات وتعديل الأرصدة؟
9. هل حسابك في اللوحة مسجّل برقم هاتف؟ (إن كان كذلك فهو معرّض لثغرة رموز الدخول إلى أن تُصلَح.)
10. هل توجد نسخة من مفاتيح التشفير `ENCRYPTION_KEY` و`BACKUP_ENCRYPTION_KEY` خارج Northflank؟
11. هل توافق على Twilio Verify عبر واتساب لإرسال رموز الدخول آليًا بدلًا منك، مع تكلفة لكل رسالة؟
12. بأي مفتاح وُقّع تطبيق الإدارة المثبّت على هاتفك؟ وهل لديك مفتاح إصدار محفوظ؟

**التشغيل والاستضافة**

13. ما خطة Northflank الحالية وتكلفتها؟ وهل تقبل تكلفة عامل منفصل وبيئة staging ومراقبة خارجية؟
14. ما أقصى فقد بيانات ووقت توقف مقبولان لكم (RPO/RTO)؟ (اليوم أقصى فقد قرابة 24 ساعة.)
15. هل ربطت Google Drive للنسخ الاحتياطي؟
16. هل نُغلق PR #1 ونعتمد فرع النشر فرعًا افتراضيًا للمستودع؟

**المتجر والمنتجات**

17. هل تفتح صفحات المنتجات (مثل بطاقة آيتونز) بلا مشكلة على هاتفك؟
18. لماذا شحن ماتل وموريتل وشنقيتل كله «غير متوفر»؟ ولماذا حسابات التحويل بلا اسم مستفيد؟
19. متى يُطفأ وضع التجربة؟ وأي الأقسام تبقى ظاهرة بعده؟
20. هل تريد قسائم الدفع وبطاقات Visa/Mastercard المسبقة الدفع في المتجر؟ هي مخفية الآن عمدًا.
21. هل صفّا FazerCards وFoxReload موجودان ونشطان في الإنتاج؟ وهل نعطّلهما؟
22. هل لديك وثائق API لـ Bulk Epin وG2Bulk؟
23. هل يكفي متجر الويب القابل للتثبيت (PWA) للإطلاق، أم تريد تطبيق Flutter للزبون؟
24. هل تريد الدفع بالبطاقة عند الإطلاق؟ (يحتاج حساب تاجر من البنك باسمك.)

**STAR NET**

25. هل بيع أجهزة Starlink وإكسسواراتها مرخّص محليًا لنشاطكم؟
26. كم عدد عملاء STAR NET الحاليين؟ وأين بياناتهم (دفتر، أو ملف Excel، أو نظام آخر)؟
27. كيف تُسلَّم الأجهزة: توصيل، أم استلام، أم مع التركيب؟ وما سياسة الضمان والإرجاع؟
28. ما خدمات التفعيل والتجديد المطلوبة؟ وما مدد الاشتراكات وأسعارها؟

**الدعم والإطلاق**

29. من يتولى الدعم، وفي أي ساعات؟
30. ما الكيان القانوني الذي يظهر في الشروط وسياسة الخصوصية؟

---

*انتهى التقرير. لم يُنفَّذ أي تعديل. لا يبدأ تنفيذ أي بند من الخطة قبل أمر جديد من صاحب المشروع.*
