# تقرير التسليم — 19 ديسمبر 2026

> **ابدأ أي محادثة جديدة من هنا**، ثم من `.claude/WORK_STATE.md`. التقرير الأقدم في `docs/HANDOVER.md` (يوليو 2026) تاريخي فقط.
> الإنتاج على `c8932fe`، وفرع النشر على `c16b818`. هدف الإطلاق: 1 يناير 2027.

## 1. المهارات المثبتة وطريقة استخدامها

مكانها `.claude/skills/`، وتُحمَّل تلقائيًا في كل جلسة على المشروع. تُستدعى بالأمر `/<اسم-المهارة>`، أو تلقائيًا حين تطابق المهمة وصفها. **القاعدة: حمّل المهارة حين تلمس مجالها فقط.**

| متى | المهارة |
|---|---|
| بداية أي مهمة (اختصار، توكنز أقل) | `patron-efficient-dev`، و`ponytail` لأسلوب أصغر حل |
| مسار العمل السريع: فرع، بوابات CI، قاعدة اختبار مؤقتة | `patron-dev-fast` |
| مرجع المشروع الشامل (عند الحاجة فقط) | `patron-skill` |
| المال: المحفظة، الدفع، الاسترجاع، الطلبات | `patron-payment-guardian`، `patron-accounting` |
| إضافة مورّد أو ربط منتجاته | `patron-supplier-onboarding`، `patron-product-manager` |
| الدخول ورموز التحقق | `patron-auth` |
| واجهة المتجر واللوحة | `patron-ui-ux`، `frontend-design`، `ui-ux-pro-max`، `design-taste-frontend`، `vercel-react-best-practices`، `patron-admin` |
| تطبيق الهاتف (Flutter) | `patron-mobile` |
| واجهة الأعمال (Business API) | `patron-business-api` |
| الأمان والنشر والنسخ الاحتياطي | `patron-security`، `patron-release`، `patron-backup` |
| الاختبار والإصلاح | `patron-live-tester`، `patron-auto-fixer`، `code-simplifier` |
| مجالات أخرى | `patron-agents` (المندوبون)، `patron-usdt`، `patron-notifications`، `patron-market-intelligence`، `patron-performance`، `patron-discovery`، `patron-auditor`، `patron-ai-team` |

**أدوات MCP** (`.mcp.json`):
- **Playwright** `0.0.86`: لتصفّح المتجر واختباره. يحتاج المتغيّر `PLAYWRIGHT_MCP_EXECUTABLE_PATH` على الجهاز.
- **Context7**: توثيق المكتبات، بلا مفتاح. محجوب في بيئة السحابة الحالية.

**إضافة `typescript-lsp`** مفعّلة، وتحتاج على الجهاز: `npm i -g typescript-language-server@6.1.0 typescript@5`.

**فريق الوكلاء** (11 وكيلًا) في `.claude/agents/`، ودليله `docs/AI_TEAM_GUIDE.md`.

**مصادر المهارات الخارجية ورخصها** في `.claude/VENDORED.md`.

## 2. المهام

### مكتملة ومنشورة (ديسمبر)
- **#90** تأمين رموز التحقق: حد لكل حساب، تجزئة HMAC، وزر «أعد فتح رموز التحقق» في اللوحة.
- **#91** سرعة الكتالوج: عرض `view=store` وذاكرة مؤقتة. ظهور العلامات صار 2–8 ثوانٍ بعد أن كان نحو 27 ثانية.
- **#92** إخفاء المنتجات التي تطلب كلمة مرور أو رمز دخول (305 منتجات، بلا حذف).
- **#93** إصلاح خطأي مزامنة المورّدين (`gc` وحد متغيّرات Postgres).
- **#94** بيئة التطوير والمهارات المشتركة.
- النسخ الاحتياطية قبل النشر: `pre-deploy-003-and-catalog` و`pre-deploy-hide-login-products` و`pre-deploy-supplier-sync-fixes`.

### متبقية
- **ينتظر المالك (لا يُنفَّذ دونه):**
  - التأكد من إيقاف FoxReload.
  - رفع حد اتصالات قاعدة البيانات من 5 إلى 10–15 في Northflank.
  - إعداد البريد، لأن استعادة كلمة المرور تعيد `EMAIL_NOT_CONFIGURED`.
  - أرقام استقبال وسائل الدفع المعطّلة (مالي والجزائر والنيجر وBinance وUSDT). لا تخمين لأي رقم.
  - قرار الدفع بالبطاقة: `docs/CARD_PAYMENTS_LATER.md`.
- **تحقق بعد التشغيل:** التأكد في السجلات من نجاح أول مزامنة بعد #93، فالمزامنة تعمل مرة كل 20 ساعة.
- **أمان منخفض الخطورة، بعد الإطلاق:**
  - تمييز رقم الموظف في رد الدخول.
  - تلاعب تجميع التنبيهات بحسابات وهمية.
  - لا حد لتكرار إعادة فتح الرموز.
  - ربط `Idempotency-Key` بالمستخدم (`IdempotencyService.claim`).
- **ميزات مؤجلة:**
  - واجهة الأعمال: المهارة جاهزة، ولم يُبنَ شيء.
  - تطبيق العميل (`apps/mobile`): هيكل فقط.
  - نموذج البطاقة (Stripe.js).
  - إعادة دراسة Context Mode بعد الانتقال إلى Node 24.

## 3. توزيع المتبقي

| المسار | المهام | المهارات/الوكلاء |
|---|---|---|
| **النظام الرئيسي** (API، الدفع، الأمان، التشغيل) | حد اتصالات القاعدة، البريد، ربط `Idempotency-Key` بالمستخدم، ملاحظات الأمان الثلاث، وسائل الدفع حين تصل الأرقام | `patron-payment-guardian`، `patron-security`، `patron-release` / `payment-guardian`، `security-guardian` |
| **الموردون** | تأكيد إيقاف FoxReload، متابعة أول مزامنة بعد #93، أي مورّد جديد | `patron-supplier-onboarding`، `patron-product-manager` / `app-developer` |
| **التصميم** | لا مهمة مفتوحة؛ أي شاشة جديدة تمر بالمهارات | `patron-ui-ux`، `frontend-design`، `ui-ux-pro-max` / `ux-designer` |
| **التطبيق** | تطبيق العميل Flutter (هيكل فقط)، تطبيق المالك قائم | `patron-mobile` / `app-developer` |
| **Business API** | لم يبدأ: يحتاج موافقة المالك على النطاق أولًا (قائمة الموافقة في المهارة) | `patron-business-api`، `patron-accounting` |

## 4. الملفات المشتركة للمحادثات الجديدة

اقرأها بهذا الترتيب، ولا تقرأ المشروع كاملًا:
1. `.claude/HANDOFF.md`: هذا الملف.
2. `.claude/WORK_STATE.md`: الحالة الحية؛ يُحدَّث بعد كل مرحلة.
3. `CLAUDE.md`: القواعد الملزمة (العربية، الأسرار، الأقفال، CI).
4. `.claude/skills/patron-efficient-dev/SKILL.md`: قواعد العمل المختصر.
5. `.claude/skills/patron-dev-fast/SKILL.md`: الأوامر والبوابات وقاعدة الاختبار.
6. المهارة المتخصصة بالمجال فقط (الجدول في القسم 1).

**مراجع عند الحاجة:**
- `docs/adr/`: قرارات البنية.
- `apps/api/DATABASE.md`: قاعدة البيانات.
- `docs/OPERATIONS.md`: التشغيل.
- `docs/DISASTER_RECOVERY.md`: الاستعادة.
- `.claude/VENDORED.md`: المصادر الخارجية.
