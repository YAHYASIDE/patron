# مصادر المهارات والأدوات الخارجية

كل ما هنا نُسخ من مصدره الأصلي بإصدار مثبّت وبعد قراءته. لا شيء منها يحمل مفاتيح أو يتصل بالإنتاج.
عند التحديث: انسخ من الإيداع الجديد، أعد الفحص، وحدّث هذا الجدول.

| المهارة/الأداة | المصدر | الإيداع/الإصدار | الرخصة | ملاحظات الفحص |
|---|---|---|---|---|
| `frontend-design` | anthropics/claude-plugins-official `plugins/frontend-design/skills/frontend-design` | `c9308d8f85c0dd11919e9c9620743e5246980241` | انظر `LICENSE.txt` | تعليمات فقط. |
| `vercel-react-best-practices` | vercel-labs/agent-skills `skills/react-best-practices` | `18e8440f8e9eebe072fe1617bf19af957e942a97` | MIT | تعليمات وقواعد؛ حُذفت ملفات zip؛ أُعيدت تسمية المجلد ليطابق `name`. |
| `ui-ux-pro-max` | nextlevelbuilder/ui-ux-pro-max-skill `.claude/skills/ui-ux-pro-max` | `8e8e3f93225267bf1e3fc11809c111a8e289f943` (2.15.0) | MIT | سكربتات Python تستورد csv/re/json/pathlib/urllib.parse فقط؛ لا شبكة ولا subprocess؛ تكتب فقط مخرجات التصميم المطلوبة. |
| `ponytail` | DietrichGebert/ponytail `skills/ponytail` | `c01848810e995f356b91dfcf5d1d24fa8c5dda67` | MIT | المهارة الأساسية فقط (تعليمات). **لم تُثبَّت الخطافات** (`hooks/`): تشغّل عمليات خلفية منفصلة وتقرأ git وتعدّل شريط الحالة. |
| مهارة `code-simplifier` (كانت وكيلًا) | anthropics/claude-plugins-official `plugins/code-simplifier/agents` | `c9308d8f85c0dd11919e9c9620743e5246980241` | — | حُذف سطر `model:`، ونُقل إلى مهارة لأن فريق الوكلاء محصور في 11 وكيلًا وثلاثة فقط يعدّلون الملفات. |
| Playwright MCP (`.mcp.json`) | npm `@playwright/mcp` | `0.0.86` | Apache-2.0 | جُرّب في بيئة دنيا: 25 أداة وتصفّح محلي ناجح. يحتاج `--no-sandbox` في الحاويات، ومسار المتصفح من متغيّر `PLAYWRIGHT_MCP_EXECUTABLE_PATH` على الجهاز (لا يُكتب في الملف). المخرجات في `.playwright-mcp/` (مستثنى من git). |
| Context7 (`.mcp.json`) | `https://mcp.context7.com/mcp` | خدمة مستضافة | — | بلا مفتاح (اختياري ولا يُستخدم). مضيفه محجوب في بيئة السحابة الحالية؛ يعمل على الأجهزة التي تسمح به. لا يُرسل إليه كود أو أسرار، فقط أسماء المكتبات وأسئلة التوثيق. |
| إضافة `typescript-lsp` | `claude-plugins-official` (مفعّلة في `settings.json`) | يتبع السوق الرسمي | — | تحتاج `typescript-language-server` على الجهاز: `npm i -g typescript-language-server@6.1.0 typescript@5`. |

## دُرس ولم يُعتمد

- **Context Mode** (mksglu/context-mode، `d614c603be709073f1f728bf68af7505ceda5ffe`، npm 2.2.7): خادم MCP مع خطافات تحوّل Bash/Read/Grep إلى صندوق معزول وتفهرس المخرجات في SQLite.
  - جُرّب في مجلد مؤقت ببيئة دنيا: **لا يعمل** لأنه يتطلب Node ≥ 24.15، والمشروع وصوره على Node 22.
  - رخصته Elastic License 2.0 (ليست مفتوحة بالكامل).
  - خطافاته تعترض كل الأدوات وتخزّن مخرجاتها (قد تشمل أسرارًا) في قاعدة محلية، وهذا يتعارض مع قواعد الأمان.
  - القرار: لا يُعتمد الآن. يُعاد النظر بعد الانتقال إلى Node 24، ويُجرَّب بلا خطافات (`claude mcp add` فقط).
- **Ponytail (الخطافات والأوامر الإضافية)**: لم تُعتمد؛ تكفي المهارة الأساسية، وقواعدها مدمجة في `patron-efficient-dev`.
