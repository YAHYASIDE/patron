// بوابة تدقيق الاعتماديات: تفشل على أي ثغرة بمستوى الحد أو أعلى، إلا الاستشارات المستثناة
// صراحةً في .github/audit-allowlist.json قبل تاريخ انتهائها. الاستثناء المنتهي يُفشل الفحص.
// الاستخدام: npm audit --json | node audit-gate.mjs <allowlist> [moderate|high|critical]
import { readFileSync } from 'node:fs';

const LEVELS = ['info', 'low', 'moderate', 'high', 'critical'];
const [allowPath, level = 'moderate'] = process.argv.slice(2);
const min = LEVELS.indexOf(level);
const report = JSON.parse(readFileSync(0, 'utf8'));
const today = new Date().toISOString().slice(0, 10);
const allow = new Map();
let failed = false;
for (const a of JSON.parse(readFileSync(allowPath, 'utf8')).advisories) {
  if (a.until < today) { console.log(`::error::انتهى استثناء ${a.id} (${a.package}) في ${a.until}`); failed = true; }
  else allow.set(a.id, a);
}

const vulns = report.vulnerabilities ?? {};
const idOf = (url = '') => url.split('/').pop();
// هل كل الاستشارات التي تصل إليها هذه الحزمة (مباشرةً أو عبر حزم أخرى) مستثناة؟
function allowed(name, seen = new Set()) {
  if (seen.has(name)) return true;
  seen.add(name);
  const v = vulns[name];
  if (!v) return true;
  return v.via.every(via => (typeof via === 'string' ? allowed(via, seen) : allow.has(idOf(via.url))));
}

for (const [name, v] of Object.entries(vulns)) {
  if (LEVELS.indexOf(v.severity) < min) continue;
  if (allowed(name)) { console.log(`مستثنى: ${name} (${v.severity})`); continue; }
  console.log(`::error::${name} (${v.severity}): ${v.via.map(x => (typeof x === 'string' ? x : x.url)).join(', ')}`);
  failed = true;
}
process.exit(failed ? 1 : 0);
