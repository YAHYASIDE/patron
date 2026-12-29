#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""يجمع خطة المشروع. مكتبة بايثون القياسية فقط، بدون إنترنت.

يقرا كل اللي كتبته الأدوار في مجلد founder، ويطلّع ملف واحد: business-plan.md.
الحكم اللي في أوله محسوب من الأرقام، وما ينكتب باليد أبدًا.
"""

import importlib.util
import math
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))


def _load(name, *parts):
    if name in sys.modules:
        return sys.modules[name]
    path = os.path.normpath(os.path.join(HERE, *parts))
    if not os.path.exists(path):
        sys.exit("خطأ: مجلد المهارة ناقص، ما لقيت %s. ركّب المهارة كاملة من جديد." % os.path.basename(path))
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


ar = _load("founder_ar", "..", "common", "founder_ar.py")
ue = _load("founder_unit_economics", "..", "founder-cfo", "unit_economics.py")

GUIDE = """
يجمع خطة المشروع من مجلد founder، ويحسب الحكم من الأرقام.

  compile.py                          يقرا ./founder ويكتب founder/business-plan.md
  compile.py --dir مسار/founder       مجلد ثاني
  compile.py --min-buy-rate 30%       أقل نسبة شراء تقبلها من العملاء الوهميين (الأساسي ٢٥٪)
  compile.py --check                  يطبع الحكم والفحوص بس

الحكم واحد من ثلاث:
  رابح على الورق   كل فحص له أرقام نجح
  لسا مو جاهز      فحص أو أكثر ما نجح، ومكتوب رقمه
  ناقص أرقام       ما فيه حسبة من المدير المالي
"""

PROFITABLE, NOT_YET, INCOMPLETE = "profitable", "not_yet", "incomplete"
VERDICTS = {PROFITABLE: "رابح على الورق", NOT_YET: "لسا مو جاهز", INCOMPLETE: "ناقص أرقام"}
SECTIONS = [  # (الملف في founder، العنوان، الدور اللي يكتبه)
    ("summary.md", "الخلاصة", "الخطة"),
    ("board.md", "رأي المجلس", "المجلس"),
    ("competitors.md", "المنافسين", "المنافسين"),
    ("panel/results.md", "تجربة العملاء", "العملاء الوهميين"),
    ("pricing.md", "التسعير", "التسعير"),
    ("offer.md", "العرض", "العرض"),
    ("cfo.md", "الأرقام", "المدير المالي"),
    ("marketing.md", "التسويق", "مدير التسويق"),
    ("brand.md", "الهوية", "الهوية"),
    ("ops.md", "التشغيل", "التشغيل"),
    ("launch.md", "الإطلاق", "الإطلاق"),
]


def _read(d, name):
    path = os.path.join(d, *name.split("/"))
    return ar.read_text(path, "الملف").strip() or None if os.path.exists(path) else None


def _nest(text):
    """يشيل العنوان الأول، وينزّل باقي العناوين درجة عشان تدخل تحت عنوان القسم."""
    lines, code = text.splitlines(), False
    if lines and lines[0].startswith("# "):
        lines = lines[1:]
    out = []
    for line in lines:
        if line.lstrip().startswith("```"):
            code = not code
        out.append("#" + line if line.startswith("#") and not code else line)
    return "\n".join(out).strip()


def verdict(d, min_buy_rate=0.25):
    """يرجّع (الحكم، الفحوص، أرقام المشروع، نتيجة العملاء). الفحص: (نجح، النص)، ونجح = None يعني ما انفحص."""
    checks, numbers, panel = [], None, None
    raw = _read(d, "numbers.json")
    if raw:
        numbers = ue.analyse(ar.parse_json(raw, "ملف الأرقام (numbers.json)"))
        cur, unit, c = numbers["currency"], numbers["unit"], numbers["contribution"]
        checks.append((c > 0, "يبقى لك من كل %s %s قبل المصاريف الثابتة (%s)." % (
            unit, ar.money(c, cur), ar.pct(numbers["contribution_pct"])) if c > 0 else
            "تخسر في كل %s %s قبل المصاريف الثابتة." % (unit, ar.money(-c, cur)) if c < 0 else
            "ما يبقى لك شي من كل %s قبل المصاريف الثابتة." % unit))
        y = numbers["year1_profit"]
        checks.append((y > 0, "السنة الأولى من التشغيل: %s." % ("بدون ربح ولا خسارة" if round(y) == 0 else ar.gain(y, cur))))
        be, cap = numbers["breakeven_per_month"], numbers["capacity_per_month"]
        if cap is not None:
            checks.append((be <= cap, "نقطة التعادل %s، وطاقتك %s بالشهر." % (
                "ما لها وجود، لأن كل بيعة تخسّر" if math.isinf(be) else "%s بالشهر" % ue.units(ue.need(be), numbers), ar.num(cap, 0))))
        else:
            checks.append((None, "نقطة التعادل مع طاقتك: ما كتبت أكثر شي تقدر تبيعه."))
    raw = _read(d, "panel/results.json")
    if raw:
        panel = ar.parse_json(raw, "نتائج العملاء (results.json)")
        try:
            rate, buys, total = float(panel["buy_rate"]), int(panel["buys"]), int(panel["answered"])
        except (KeyError, TypeError, ValueError):
            raise ar.Fail("ملف نتائج العملاء ناقص. شغّل panel.py tally من جديد")
        checks.append((rate >= min_buy_rate, "اشترى %s من %s %s (%s، والحد %s)." % (
            ar.num(buys, 0), ar.customers(total), "وهميين" if total == 2 or 3 <= total % 100 <= 10 else "وهمي",
            ar.pct(rate), ar.pct(min_buy_rate))))
    else:
        checks.append((None, "تجربة العملاء الوهميين: ما انعملت للحين."))
    if numbers is None:
        v = INCOMPLETE
    else:
        v = NOT_YET if any(ok is False for ok, _ in checks) else PROFITABLE
    return v, checks, numbers, panel


def _lines(checks):
    mark = {True: "✓", False: "✗", None: "؟"}
    return ["%s %s%s" % (mark[ok], "ما انفحص: " if ok is None else "", text) for ok, text in checks]


def compile_plan(d, min_buy_rate=0.25):
    idea, name = _read(d, "idea.md"), None
    if idea and idea.splitlines()[0].startswith("# "):
        name = idea.splitlines()[0][2:].strip()
    v, checks, a, panel = verdict(d, min_buy_rate)
    title = name or (a["business"] if a and a.get("business") else "مشروعك")
    L = ["# خطة المشروع: %s" % title, "", "**الحكم: %s**" % VERDICTS[v], ""] + ["- %s" % l for l in _lines(checks)]
    if v == INCOMPLETE:
        L.append("- ما فيه أرقام للحين. شغّل دور المدير المالي، وبعدها اجمع الخطة من جديد.")
    L.append("")
    if a:
        cur, be = a["currency"], ue.need(a["breakeven_per_month"])
        L += ["| الرقم | |", "| --- | ---: |",
              "| السعر | %s لكل %s |" % (ar.money(a["price"], cur), a["unit"]),
              "| يبقى لك من كل بيعة | %s |" % (ar.money(a["contribution"], cur) if a["contribution"] >= 0 else "خسارة " + ar.money(-a["contribution"], cur)),
              "| الربح الصافي لما توصل خطتك | %s |" % ue.margin_text(a["margin_at_plan"]),
              "| نقطة التعادل | %s |" % ("ما فيه" if be is None else "%s بالشهر" % ue.units(be, a)),
              "| نتيجة التشغيل في السنة الأولى | %s |" % ar.gain(a["year1_profit"], cur),
              "| مصاريف البداية | %s |" % ar.money(a["startup"], cur, 0),
              "| الفلوس اللي تحتاجها في يدك | %s |" % ar.money(a["cash_needed"], cur, 0),
              "| متى ترجع فلوس البداية | %s |" % (
                  "الشهر %s" % ar.num(a["payback_month"], 0) if a["payback_month"] else "مو في السنة الأولى")]
        if panel:
            chat = (panel.get("modes") or {}).get("chat")
            L.append("| العملاء الوهميين | اشترى %s · رفض %s%s |" % (
                ar.num(panel["buys"], 0), ar.num(panel["passes"], 0), " (داخل المحادثة، أقل استقلالًا)" if chat else ""))
        L.append("")
        if a["flags"]:
            L += ["**انتبه:**", ""] + ["- %s" % f for f in a["flags"]] + [""]
    if idea:
        L += ["## الفكرة", "", _nest(idea), ""]
    missing = []
    for fname, heading, role in SECTIONS:
        text = _read(d, fname)
        if text:
            L += ["## %s" % heading, "", _nest(text), ""]
        else:
            missing.append((heading, role))
    if missing:
        L += ["## باقي ما انعمل", ""] + ["- %s: قل لـClaude «شغّل دور %s»" % m for m in missing] + [""]
    L.append("_العملاء وهميين، والأرقام توقعات من مدخلاتك. أكّد الطلب مع ناس حقيقيين، والتكاليف بعروض أسعار فعلية، "
             "قبل ما تدفع. هذي مو استشارة مالية ولا قانونية._")
    return v, "\n".join(L) + "\n"


def body(argv=None):
    ar.Args.guide = GUIDE
    ap = ar.Args()
    ap.add_argument("--dir", default="founder")
    ap.add_argument("--min-buy-rate", type=ar.arg_number("أقل نسبة شراء", percent=True), default=0.25)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--out")
    a = ap.parse_args(argv)
    bar = a.min_buy_rate / 100 if a.min_buy_rate > 1 else a.min_buy_rate
    if not os.path.isdir(a.dir):
        raise ar.Fail("ما لقيت مجلد %s هنا. ابدأ بدور المجلس، هو اللي يكتب ملف الفكرة" % a.dir)
    if a.check:
        v, checks, _, _ = verdict(a.dir, bar)
        print("الحكم: %s" % VERDICTS[v])
        for line in _lines(checks):
            print("  %s" % line)
        return 0 if v == PROFITABLE else 1
    v, text = compile_plan(a.dir, bar)
    out = a.out or os.path.join(a.dir, "business-plan.md")
    ar.write_text(out, text)
    print("الحكم: %s. الخطة في %s" % (VERDICTS[v], out))
    return 0


def main(argv=None):
    return ar.run(body, argv)


if __name__ == "__main__":
    sys.exit(main())
