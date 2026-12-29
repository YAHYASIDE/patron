#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""نطاق السعر المقبول (طريقة Van Westendorp). مكتبة بايثون القياسية فقط، بدون إنترنت.

كل عميل يجاوب أربع أسئلة: بكم تحسه رخيص لدرجة تشك فيه؟ بكم تحسه لقطة؟ بكم يبدأ يغلى؟
وبكم ما تشتريه أبدًا؟ من الأربع أجوبة يطلع النطاق اللي أغلب الناس يتقبلونه.
"""

import csv
import importlib.util
import io
import json
import os
import re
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
نطاق السعر المقبول، من أجوبة العملاء على أسئلة السعر الأربعة.

  van_westendorp.py founder/panel/answers                          من تجربة العملاء
  van_westendorp.py founder/panel/answers --price 89               وين يوقع سعرك الحالي
  van_westendorp.py founder/panel/answers --out founder/pricing-curve.md
  van_westendorp.py استبيان.csv                                     من استبيان حقيقي (أقوى بكثير)
  van_westendorp.py founder/panel/answers --json                   الأرقام بس

ملف الـCSV يحتاج أربع أعمدة: too_cheap, cheap, expensive, too_expensive
--currency يغيّر العملة. بدونه ياخذها من ملف التجربة، وإلا ريال.
"""

KEYS = ("too_cheap", "cheap", "expensive", "too_expensive")
LEAST = 5


class PricingError(ar.Fail):
    pass


def _value(v):
    try:
        x = ar.parse_number(v, "السعر")
    except ar.Fail:
        return None
    return x if x > 0 else None


def _csv_rows(path):
    text = ar.read_text(path, "ملف الاستبيان")
    lines = [l for l in text.splitlines() if l.strip()]
    if not lines:
        raise PricingError("ملف الاستبيان فاضي")
    sep = max(",;\t", key=lines[0].count)
    table = list(csv.reader(io.StringIO("\n".join(lines)), delimiter=sep))
    head = [re.sub(r"^price_", "", h.strip().lower()) for h in table[0]]
    missing = [k for k in KEYS if k not in head]
    if missing:
        raise PricingError("الاستبيان ناقصه أعمدة: %s. سمّ الأعمدة: %s" % ("، ".join(missing), "، ".join(KEYS)))
    where = [head.index(k) for k in KEYS]
    return [tuple(_value(r[i]) if i < len(r) else None for i in where) for r in table[1:]]


def read(path):
    """يرجّع (الأجوبة الكاملة، عدد اللي طلعوا من الحسبة). الجواب الناقص أو غير المرتب ما يدخل."""
    if os.path.isdir(path):
        raw = []
        for f in sorted(os.listdir(path)):
            if f.endswith(".json"):
                try:
                    a = ar.read_json(os.path.join(path, f), "الجواب")
                    raw.append(tuple(_value(a.get("price_" + k)) for k in KEYS) if isinstance(a, dict) else None)
                except ar.Fail:
                    raw.append(None)
    elif str(path).lower().endswith(".csv"):
        raw = _csv_rows(path)
    elif os.path.exists(path):
        raise PricingError("أعطني مجلد الأجوبة (founder/panel/answers) أو ملف ينتهي بـ .csv")
    else:
        raise PricingError("ما لقيت: %s" % path)
    rows = [r for r in raw if r and None not in r and r[0] <= r[1] <= r[2] <= r[3]]
    return rows, len(raw) - len(rows)


def curves(rows, grid):
    n = float(len(rows))
    return (
        [sum(1 for r in rows if r[0] >= p) / n for p in grid],   # رخيص لدرجة الشك عند هذا السعر (ينزل)
        [sum(1 for r in rows if r[1] >= p) / n for p in grid],   # لقطة عند هذا السعر (ينزل)
        [sum(1 for r in rows if r[2] <= p) / n for p in grid],   # غالي عند هذا السعر (يطلع)
        [sum(1 for r in rows if r[3] <= p) / n for p in grid],   # ما يشتريه عند هذا السعر (يطلع)
    )


def cross(grid, falling, rising):
    """أول سعر يلتقي فيه الخط الطالع مع الخط النازل."""
    for i in range(1, len(grid)):
        d0, d1 = rising[i - 1] - falling[i - 1], rising[i] - falling[i]
        if d0 <= 0 <= d1 and d1 != d0:
            return grid[i - 1] + (-d0 / (d1 - d0)) * (grid[i] - grid[i - 1])
        if d0 == 0:
            return grid[i - 1]
    return None


def analyse(rows, step=None):
    if len(rows) < LEAST:
        raise PricingError("أحتاج %s أجوبة كاملة على الأقل، والموجود %s" % (ar.num(LEAST, 0), ar.num(len(rows), 0)))
    lo, hi = min(r[0] for r in rows), max(r[3] for r in rows)
    step = step or max(0.01, round((hi - lo) / 400, 2))
    grid, k = [], 0
    while lo + k * step <= hi + 1e-9:
        grid.append(round(lo + k * step, 4))
        k += 1
    tc, ch, ex, te = curves(rows, grid)
    points = {"PMC": cross(grid, tc, [1 - v for v in ch]), "PME": cross(grid, [1 - v for v in ex], te),
              "OPP": cross(grid, tc, te), "IPP": cross(grid, ch, ex)}
    # فيه تعريفين منشورين للحدّين. الأول (فوق) أوسع، وهذا أضيق وأحوط، ودايم داخل الأول
    narrow = [cross(grid, tc, ex), cross(grid, ch, te)]
    return {"n": len(rows), "points": points, "range": [points["PMC"], points["PME"]],
            "narrow": narrow if None not in narrow and narrow[0] <= narrow[1] else None,
            "median": {k: sorted(r[i] for r in rows)[len(rows) // 2] for i, k in enumerate(KEYS)}}


def place(res, price):
    """inside أو below أو above، أو None لو النطاق مو واضح."""
    lo, hi = res["range"]
    if price is None or lo is None or hi is None or lo > hi:
        return None
    return "below" if price < lo else "above" if price > hi else "inside"


def report(res, dropped, price=None, currency=ar.CURRENCY, simulated=True):
    m = lambda v: "مو واضح" if v is None else ar.money(v, currency, 0 if v >= 20 else 2)
    p, md = res["points"], res["median"]
    lo, hi = res["range"]
    L = ["# نطاق السعر", "", "من أجوبة %s%s." % (
        ar.customers(res["n"]), "، و%s طلعوا من الحسبة لأن أسعارهم ناقصة أو مو مرتبة" % ar.customers(dropped) if dropped else "")]
    if simulated:
        L.append("هذولي عملاء وهميين: خذ من النطاق وش السعر اللي **تجرّبه**، مو السعر النهائي.")
    L.append("")
    if lo is None or hi is None or lo > hi:
        L += ["**النطاق مو واضح من هذي الأجوبة.** الأجوبة متفرقة مرة. زد عدد العملاء، أو تأكد إن السؤال مفهوم.", ""]
    else:
        L += ["**النطاق المقبول: من %s إلى %s.**" % (m(lo), m(hi)), ""]
        if res["narrow"]:
            L += ["**والنطاق الأضيق: من %s إلى %s.** فيه طريقتين منشورتين لحساب الحدّين، وهذي الأحوط. خذ سعرك منها لو تقدر." % (
                m(res["narrow"][0]), m(res["narrow"][1])), ""]
    L += ["| النقطة | السعر | وش تعني |", "| --- | ---: | --- |",
          "| الحد الأدنى (PMC) | %s | أقل منه، كثير يشكّون في الجودة |" % m(p["PMC"]),
          "| أقل مقاومة (OPP) | %s | اللي يقولون رخيص بزيادة قد اللي يقولون غالي بزيادة |" % m(p["OPP"]),
          "| نقطة الحياد (IPP) | %s | اللي يشوفونه لقطة قد اللي يشوفونه غالي |" % m(p["IPP"]),
          "| الحد الأعلى (PME) | %s | أعلى منه، كثير ما يشترون أبدًا |" % m(p["PME"]), "",
          "جواب العميل اللي في النص: يشك تحت %s، ولقطة عند %s، ويبدأ يغلى عند %s، وما يشتري عند %s." % tuple(
              m(md[k]) for k in KEYS)]
    where = place(res, price)
    if where:
        L += ["", "سعرك الحالي %s: **%s**." % (ar.money(price, currency), {
            "inside": "داخل النطاق المقبول", "below": "تحت النطاق المقبول", "above": "فوق النطاق المقبول"}[where])]
        if where == "inside" and res["narrow"] and not res["narrow"][0] <= price <= res["narrow"][1]:
            L[-1] += " بس هو %s، فلا تعتبره سعر مريح للكل." % (
                "فوق النطاق الأضيق: جزء واضح منهم بدا يشوفه غالي" if price > res["narrow"][1] else "تحت النطاق الأضيق: جزء واضح منهم بيشك في الجودة")
    return "\n".join(L) + "\n"


def _currency(source):
    """العملة من ملف التجربة اللي جنب مجلد الأجوبة."""
    path = os.path.join(os.path.dirname(os.path.abspath(source)), "panel.json")
    if os.path.isdir(source) and os.path.exists(path):
        try:
            return ar.read_json(path).get("currency") or ar.CURRENCY
        except ar.Fail:
            pass
    return ar.CURRENCY


def body(argv=None):
    ar.Args.guide = GUIDE
    ap = ar.Args()
    ap.add_argument("source")
    ap.add_argument("--price", type=ar.arg_number("السعر"))
    ap.add_argument("--currency")
    ap.add_argument("--out")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    rows, dropped = read(a.source)
    res = analyse(rows)
    if a.json:
        print(json.dumps(dict(res, dropped=dropped, place=place(res, a.price)), indent=1, ensure_ascii=False))
        return 0
    text = report(res, dropped, a.price, a.currency or _currency(a.source), simulated=os.path.isdir(a.source))
    if a.out:
        ar.write_text(a.out, text)
        print("كتبت نطاق السعر في %s" % a.out)
    else:
        sys.stdout.write(text)
    return 0


def main(argv=None):
    return ar.run(body, argv)


if __name__ == "__main__":
    sys.exit(main())
