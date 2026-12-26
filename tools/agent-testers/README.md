# المختبرون الآليون لتطبيق الإدارة

6 مختبرين (Claude) يقود كل منهم محاكي أندرويد على GitHub Actions ضد خادم تجريبي ببيانات وهمية.
مواقع الإنتاج محجوبة عن المحاكي.

- **جولة آلية بلا رمز:** `{"mode": "walk", "personas": "all"}`، تنفّذها `walk.py`.
- **للمختبرين بقيادة Claude** (`"mode": "agent"`) مرة واحدة: أضف سرّ المستودع `CLAUDE_CODE_OAUTH_TOKEN` (من `claude setup-token`). يستهلك من اشتراك Claude.
- **التشغيل:** ادفع تعديلًا على `run.json`، مثل `{"personas": "all", "run": 1}` أو `{"personas": "sidi,mariem"}`.
- **التقارير:** تُطبع مشفّرة في سجلّ كل مهمة، وتُفك بـ `collect.py` بالمفتاح الخاص المطابق لـ `results_public.pub`.
  إن ضاع المفتاح الخاص فولّد زوجًا جديدًا واستبدل العام.

## الإزالة
1. احذف `.github/workflows/agent-testers.yml` و`tools/agent-testers/` و`.claude/skills/mobile-agent-testers/`.
2. احذف السر `CLAUDE_CODE_OAUTH_TOKEN` من إعدادات المستودع.
