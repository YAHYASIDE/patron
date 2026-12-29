#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""حسبة المشروع للمدير المالي. مكتبة بايثون القياسية فقط، بدون إنترنت.

تاخذ ملف واحد فيه السعر والتكاليف والخطة، وتطلّع كم يبقى لك من كل بيعة، وكم لازم
تبيع عشان ما تخسر، وكيف تمشي السنة الأولى، ومتى ترجع فلوس البداية.
كل رقم في التقرير طالع من الملف. الناقص تقول إنه ناقص، وما تكمّله من عندها.
"""

import copy
import importlib.util
import json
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

GUIDE = """
حسبة المشروع: كم يبقى لك من كل بيعة، وكم لازم تبيع، وكيف تمشي السنة الأولى.

  unit_economics.py founder/numbers.json                       يطبع التقرير
  unit_economics.py founder/numbers.json --out founder/cfo.md  يكتبه في ملف
  unit_economics.py founder/numbers.json --price 99            وش يصير لو السعر ٩٩
  unit_economics.py founder/numbers.json --volume 0.8          وش يصير لو بعت أقل بـ٢٠٪
  unit_economics.py founder/numbers.json --json                الأرقام بس

حقول الملف (مثال جاهز: numbers.example.json):
  unit, unit_plural     وش تبيع: "صندوق" و "صناديق"
  price                 السعر اللي يدفعه العميل
  price_includes_vat    true لو أنت مسجّل في ضريبة القيمة المضافة والسعر شاملها
  variable              تكلفة الوحدة الواحدة: [{"label": "الشحن", "cost": 18}]
  fixed_monthly         مصاريف كل شهر، بعت ولا ما بعت
  startup               مصاريف البداية مرة وحدة
  plan_per_month        كم تتوقع تبيع بالشهر لما يمشي المشروع (أو plan_per_day باليوم)
  ramp_per_month        ١٢ رقم، البيع المتوقع في كل شهر من السنة الأولى (أو ramp_per_day)
  capacity_per_month    أكثر شي تقدر تبيعه بالشهر، لو فيه حد (أو capacity_per_day)
  days_per_month        أيام الشغل في الشهر (الأساسي ٣٠)
  currency              العملة (الأساسي ريال)
"""

VAT = 0.15               # النسبة الأساسية في السعودية، دليل الهيئة للتجارة الإلكترونية، مايو ٢٠٢٦
VAT_LIMIT = 375000       # حد التسجيل الإلزامي بالسنة، من نفس الدليل
RIYAL = ("ريال", "ريال سعودي", "ر.س", "sar", "sr")


class NumbersError(ar.Fail):
    pass


def _items(spec, field, name):
    """قائمة تكاليف مفحوصة: [{label, cost}]."""
    raw = spec.get(field)
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise NumbersError('%s (%s) لازم تكون قائمة: [{"label": "الاسم", "cost": 10}]' % (name, field))
    out = []
    for i, it in enumerate(raw):
        if not isinstance(it, dict) or it.get("cost") in (None, ""):
            raise NumbersError("%s: البند رقم %s ناقصه المبلغ (cost)" % (name, ar.num(i + 1, 0)))
        label = str(it.get("label") or "بند").strip()
        out.append({"label": label, "cost": ar.parse_number(it["cost"], "%s، «%s»" % (name, label))})
    return out


def _volume(spec, field, days):
    """يقرا الحقل بالشهر أو باليوم، ويرجّعه بالشهر. الاثنين مع بعض خطأ، لأنهم ممكن يتعارضون."""
    monthly, daily = field + "_per_month", field + "_per_day"
    if spec.get(monthly) is not None and spec.get(daily) is not None:
        raise NumbersError("كاتب %s و%s مع بعض. اختر واحد" % (monthly, daily))
    key, factor = (monthly, 1.0) if spec.get(monthly) is not None else (daily, days)
    value = spec.get(key)
    if value is None:
        return None
    if isinstance(value, list):
        return [ar.parse_number(v, "%s، الشهر %s" % (key, ar.num(i, 0))) * factor for i, v in enumerate(value, 1)]
    return ar.parse_number(value, key) * factor


def analyse(spec, price=None, volume=1.0):
    """يرجّع كل أرقام التقرير. ما يغيّر الملف."""
    if not isinstance(spec, dict):
        raise NumbersError("ملف الأرقام لازم يكون بين { }، مثل numbers.example.json")
    cur = str(spec.get("currency") or ar.CURRENCY).strip()
    if price is None and spec.get("price") in (None, ""):
        raise NumbersError("السعر (price) ناقص")
    p = ar.parse_number(price if price is not None else spec["price"], "السعر (price)", currency=cur)
    if p <= 0:
        raise NumbersError("السعر (price) لازم يكون أكبر من صفر")
    days = ar.parse_number(spec.get("days_per_month", 30), "أيام الشغل في الشهر (days_per_month)")
    if not 0 < days <= 31:
        raise NumbersError("أيام الشغل في الشهر (days_per_month) لازم تكون من ١ إلى ٣١")
    with_vat = spec.get("price_includes_vat", False)
    if not isinstance(with_vat, bool):
        raise NumbersError("price_includes_vat لازم يكون true أو false")
    rate = ar.parse_number(spec.get("vat_rate", VAT), "نسبة الضريبة (vat_rate)", percent=True) if with_vat else 0.0
    net = p / (1 + rate)

    variable = _items(spec, "variable", "تكلفة الوحدة")
    fixed_items = _items(spec, "fixed_monthly", "المصاريف الثابتة")
    startup_items = _items(spec, "startup", "مصاريف البداية")
    var, fixed, startup = (sum(i["cost"] for i in x) for x in (variable, fixed_items, startup_items))

    plan, ramp, cap = (_volume(spec, k, days) for k in ("plan", "ramp", "capacity"))
    if isinstance(plan, list) or isinstance(cap, list):
        raise NumbersError("plan وcapacity كل واحد رقم واحد. الاثنا عشر رقم مكانها ramp")
    if plan is None and ramp is None:
        raise NumbersError("اكتب كم تتوقع تبيع: plan_per_month (بالشهر) أو plan_per_day (باليوم)")
    if ramp is not None and (not isinstance(ramp, list) or len(ramp) != 12):
        raise NumbersError("ramp يحتاج ١٢ رقم، واحد لكل شهر")
    volume = ar.parse_number(volume, "حجم البيع (volume)")
    plan = plan * volume if plan is not None else None
    ramp = [v * volume for v in ramp] if ramp is not None else [plan] * 12
    if not plan:
        plan = ramp[-1]

    contribution = net - var
    breakeven = math.inf if contribution <= 0 else fixed / contribution
    margin = (contribution - fixed / plan) / net if plan else None

    months, cumulative, payback = [], -startup, None
    for m, units in enumerate(ramp, start=1):
        profit = units * contribution - fixed
        cumulative += profit
        if payback is None and cumulative >= 0:
            payback = m
        months.append({"month": m, "per_day": units / days, "units": units, "revenue": units * net,
                       "variable": units * var, "fixed": fixed, "profit": profit, "cumulative": cumulative})
    year_profit, year_revenue = sum(m["profit"] for m in months), sum(m["revenue"] for m in months)
    # الفلوس اللي تحتاجها: مصاريف البداية + أعمق حفرة تحفرها خسارة الشهور الأولى
    cash = -min([-startup] + [m["cumulative"] for m in months])

    flags = []
    if not variable:
        flags.append("ما كتبت تكلفة الوحدة، فالحسبة ماشية على إنها صفر. اكتبها قبل ما تصدّق أي رقم هنا.")
    if spec.get("fixed_monthly") is None:
        flags.append("ما كتبت المصاريف الثابتة، فالحسبة ماشية على إنها صفر.")
    if spec.get("startup") is None:
        flags.append("ما كتبت مصاريف البداية، فالحسبة ماشية على إنها صفر.")
    if contribution <= 0:
        flags.append("كل بيعة تخسّرك قبل الإيجار والرواتب: السعر أقل من تكلفة الوحدة أو يساويها.")
    if cap is not None and breakeven > cap:
        flags.append("عشان ما تخسر لازم تبيع أكثر من طاقتك (%s بالشهر)." % ar.num(cap, 0))
    if cap is not None and max([plan] + ramp) > cap:
        flags.append("خطة البيع فوق طاقتك (%s بالشهر)." % ar.num(cap, 0))
    if year_profit < 0:
        flags.append("السنة الأولى تطلع بخسارة من التشغيل: %s." % ar.money(-year_profit, cur, 0))
    if payback is None:
        flags.append("فلوس البداية ما ترجع خلال السنة الأولى.")
    if not with_vat and cur.lower() in RIYAL and year_revenue > VAT_LIMIT:
        flags.append("مبيعات السنة تعدّي %s، وهذا حد التسجيل الإلزامي في ضريبة القيمة المضافة. حط "
                     "price_includes_vat على true وشف كم يبقى لك بعد الضريبة. تأكد من الحد في zatca.gov.sa."
                     % ar.money(VAT_LIMIT, cur, 0))

    return {
        "business": spec.get("business", ""), "unit": str(spec.get("unit") or "وحدة"),
        "unit_plural": spec.get("unit_plural"), "currency": cur,
        "price": p, "vat_rate": rate, "vat_per_unit": p - net, "net_price": net,
        "variable_per_unit": var, "contribution": contribution, "contribution_pct": contribution / net,
        "fixed_monthly": fixed, "startup": startup, "days_per_month": days,
        "plan_per_month": plan, "plan_per_day": plan / days, "margin_at_plan": margin,
        "breakeven_per_month": breakeven, "breakeven_per_day": breakeven / days,
        "capacity_per_month": cap, "capacity_per_day": None if cap is None else cap / days,
        "year1_revenue": year_revenue, "year1_profit": year_profit, "year1_after_startup": year_profit - startup,
        "payback_month": payback, "cash_needed": cash, "months": months, "flags": flags,
        "variable_items": variable, "fixed_items": fixed_items, "startup_items": startup_items,
    }


def what_if(spec, **k):
    """نسخة من الملف معدّلة، بدون ما نلمس الأصل."""
    s = copy.deepcopy(spec)
    if "costs" in k:
        s["variable"] = [dict(i, cost=i["cost"] * k["costs"]) for i in _items(spec, "variable", "تكلفة الوحدة")]
    return analyse(s, price=k.get("price"), volume=k.get("volume", 1.0))


def sensitivity(spec):
    """ثلاث مواقف لازم أي خطة تتحملها."""
    base = analyse(spec)
    return [("الخطة مثل ما هي", base),
            ("السعر أقل بـ١٠٪", what_if(spec, price=base["price"] * 0.9)),
            ("البيع أقل بـ٢٠٪", what_if(spec, volume=0.8)),
            ("تكلفة الوحدة أعلى بـ١٥٪", what_if(spec, costs=1.15))]


def need(value):
    """عدد البيع المطلوب، لفوق. التقريب الصغير يمنع ١٠٠٫٠٠٠٠٠٠١ تصير ١٠١."""
    return None if math.isinf(value) else int(math.ceil(round(value, 6)))


def units(n, a):
    """العدد مع اسم الوحدة: ٦ صناديق، ٢٠ صندوق."""
    word = a["unit_plural"] if a["unit_plural"] and 3 <= abs(int(n)) % 100 <= 10 else a["unit"]
    return "%s %s" % (ar.num(n, 0), word)


def margin_text(value):
    if value is None:
        return "ما فيه بيع في الخطة"
    return "خسارة %s" % ar.pct(-value) if round(value * 100) < 0 else ar.pct(value)


def report(spec, a):
    cur, u = a["currency"], a["unit"]
    be, be_day = need(a["breakeven_per_month"]), need(a["breakeven_per_day"])
    L = ["# حسبة المشروع: %s" % (a["business"] or "مشروعك"), "",
         "كل رقم هنا طالع من ملف الأرقام (numbers.json). ما فيه رقم من عند الأداة.", "",
         "## من كل بيعة (%s)" % u, "", "| البند | لكل %s |" % u, "| --- | ---: |",
         "| السعر اللي يدفعه العميل | %s |" % ar.money(a["price"], cur)]
    if a["vat_rate"]:
        L.append("| ضريبة القيمة المضافة (%s، من داخل السعر) | ناقص %s |" % (ar.pct(a["vat_rate"]), ar.money(a["vat_per_unit"], cur)))
    L += ["| %s | ناقص %s |" % (i["label"].replace("|", "/"), ar.money(i["cost"], cur)) for i in a["variable_items"]]
    c = a["contribution"]
    L += ["| **يبقى لك** (تغطي منه مصاريفك الثابتة، والزايد ربح) | **%s** (%s) |" % (
        ar.money(c, cur) if c >= 0 else "خسارة " + ar.money(-c, cur), margin_text(a["contribution_pct"])), ""]

    L += ["## كم لازم تبيع", ""]
    if a["fixed_items"]:
        L.append("مصاريفك الثابتة %s كل شهر: %s." % (ar.money(a["fixed_monthly"], cur, 0), "، ".join(
            "%s %s" % (i["label"], ar.num(i["cost"], 0)) for i in a["fixed_items"])))
        L.append("")
    if be is None:
        L.append("- **نقطة التعادل: ما فيه.** كل بيعة تخسّرك، وكل ما بعت أكثر خسرت أكثر.")
    elif be == 0:
        L.append("- **نقطة التعادل: من أول بيعة**، لأن ما فيه مصاريف ثابتة.")
    else:
        L.append("- **نقطة التعادل: %s بالشهر** (حوالي %s باليوم). أقل من كذا أنت تخسر." % (units(be, a), ar.num(be_day, 0)))
    L.append("- **ربحك الصافي لما توصل خطتك** (%s بالشهر): **%s** من كل بيعة، بعد كل المصاريف." % (
        units(a["plan_per_month"], a), margin_text(a["margin_at_plan"])))
    if a["capacity_per_month"] is not None:
        L.append("- أكثر شي تقدر تبيعه: %s بالشهر." % units(a["capacity_per_month"], a))

    L += ["", "## السنة الأولى شهر بشهر", "",
          "| الشهر | البيع | المبيعات%s | ربح أو خسارة الشهر | المجموع بعد مصاريف البداية |" % (" بدون الضريبة" if a["vat_rate"] else ""),
          "| ---: | ---: | ---: | ---: | ---: |"]
    L += ["| %s | %s | %s | %s | %s |" % (ar.num(m["month"], 0), units(round(m["units"]), a), ar.money(m["revenue"], cur, 0),
                                        ar.gain(m["profit"], cur), ar.gain(m["cumulative"], cur)) for m in a["months"]]
    L += ["", "- **نتيجة التشغيل في السنة الأولى: %s**، من مبيعات %s." % (
              ar.gain(a["year1_profit"], cur), ar.money(a["year1_revenue"], cur, 0)),
          "- بعد ما نشيل مصاريف البداية (%s): %s." % (ar.money(a["startup"], cur, 0), ar.gain(a["year1_after_startup"], cur)),
          "- فلوس البداية ترجع لك: %s." % (
              "في الشهر %s" % ar.num(a["payback_month"], 0) if a["payback_month"] else "مو في السنة الأولى"),
          "- الفلوس اللي تحتاجها في يدك قبل ما يصرف المشروع على نفسه: **%s**." % ar.money(a["cash_needed"], cur, 0),
          "", "## وش يصير لو", "",
          "| الموقف | الربح الصافي من كل بيعة | نقطة التعادل بالشهر | نتيجة السنة الأولى |", "| --- | ---: | ---: | ---: |"]
    for name, s in sensitivity(spec):
        n = need(s["breakeven_per_month"])
        L.append("| %s | %s | %s | %s |" % (name, margin_text(s["margin_at_plan"]), "ما فيه" if n is None else units(n, a),
                                         ar.gain(s["year1_profit"], cur)))
    L.append("")
    if a["flags"]:
        L += ["## انتبه", ""] + ["- %s" % f for f in a["flags"]]
    else:
        L.append("ما فيه إشارة خطر في هذي الأرقام. بس هي على قد المدخلات: قارن كل تكلفة بعرض سعر حقيقي.")
    return "\n".join(L) + "\n"


def body(argv=None):
    ar.Args.guide = GUIDE
    ap = ar.Args()
    ap.add_argument("numbers")
    ap.add_argument("--out")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--price", type=ar.arg_number("السعر"))
    ap.add_argument("--volume", type=ar.arg_number("حجم البيع", percent=True), default=1.0)
    args = ap.parse_args(argv)
    spec = ar.read_json(args.numbers, "ملف الأرقام")
    if not isinstance(spec, dict):
        raise NumbersError("ملف الأرقام لازم يكون بين { }، مثل numbers.example.json")
    if args.price is not None:
        spec = dict(spec, price=args.price)
    if args.volume != 1.0:
        spec = dict(spec)
        for k in ("plan_per_day", "plan_per_month", "ramp_per_day", "ramp_per_month"):
            v = spec.get(k)
            if isinstance(v, list):
                spec[k] = [ar.parse_number(x, k) * args.volume for x in v]
            elif v is not None:
                spec[k] = ar.parse_number(v, k) * args.volume
    a = analyse(spec)
    if args.json:
        out = {k: v for k, v in a.items() if not k.endswith("_items")}
        for k in ("breakeven_per_day", "breakeven_per_month"):
            out[k] = None if math.isinf(out[k]) else out[k]
        print(json.dumps(out, indent=1, ensure_ascii=False))
        return 0
    text = report(spec, a)
    if args.out:
        ar.write_text(args.out, text)
        print("كتبت الحسبة في %s" % args.out)
    else:
        sys.stdout.write(text)
    return 0


def main(argv=None):
    return ar.run(body, argv)


if __name__ == "__main__":
    sys.exit(main())
