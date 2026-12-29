#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""تجربة العملاء الوهميين. مكتبة بايثون القياسية فقط، بدون إنترنت.

الأداة توزّع بطاقات العملاء، وتجهّز لكل واحد وش ينعرض عليه، وتفحص الأجوبة، وتعدّها.
هي ما تجاوب عن أي عميل أبدًا: كل رقم في النتائج معدود من ملفات الأجوبة.
"""

import argparse
import importlib.util
import json
import os
import random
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
تجربة العملاء الوهميين: توزّع البطاقات، وتفحص الأجوبة، وتعدّها.

  panel.py init --customer founder/customer.json --pitch founder/pitch.md [--quick | --n 100] [--seed 7]
      يوزّع البطاقات. --quick يعني ٢٠ عميل. نفس الرقم في --seed يطلّع نفس العملاء.

  panel.py prompts --mode groups      وكيل فرعي لكل ١٠ عملاء (الأساسي لو عندك وكلاء)
  panel.py prompts --mode single      وكيل فرعي لكل عميل
  panel.py prompts --mode chat        بدون وكلاء: يطبع لك ١٠ بطاقات، تجاوب عنها، وبعدها العشرة اللي بعدها

  panel.py save-batch [ملف ...]       يحفظ مجموعة أجوبة. بدون ملف: يقرا كل اللي في founder/panel/inbox
  panel.py save P003 [--file رد.txt]  يحفظ جواب عميل واحد
  panel.py check                      وش الناقص ووش المكسور
  panel.py tally                      يعدّ ويكتب النتائج
  panel.py status                     وين وصلنا

كل شي ينحفظ في founder/panel (تغيّره بـ --dir).
"""

REASONS = {
    "price": "السعر", "habit": "العادة", "need": "الحاجة", "trust": "الثقة", "quality": "الجودة",
    "convenience": "السهولة", "timing": "التوقيت", "values": "القناعة", "other": "سبب ثاني",
}
PRICES = ("price_too_cheap", "price_cheap", "price_expensive", "price_too_expensive")
MODES = ("groups", "single", "chat")
MODE_NAMES = {"groups": "وكلاء فرعيين، كل وكيل يمثّل مجموعة", "single": "وكيل فرعي مستقل لكل عميل",
              "chat": "داخل المحادثة بدون وكلاء", "unknown": "طريقة ما انسجلت"}
QUICK, FULL, BATCH, THIN, MOST = 20, 100, 10, 8, 1000

MEN = """محمد أحمد عبدالله عبدالرحمن عبدالعزيز فهد سعود خالد سلطان تركي فيصل بندر نايف ماجد نواف مشعل طلال وليد سعد
ناصر صالح إبراهيم علي حسن حسين عمر عثمان يوسف يعقوب إسماعيل موسى عيسى يحيى زياد زيد أنس أسامة حمزة بلال معاذ مازن
باسل باسم بدر ثامر جابر جاسم حاتم حامد حمد حمود خلف داود راشد راكان رائد رامي سامي سالم سلمان سليمان شاكر صقر ضاري
طارق طلحة عادل عاصم عامر عايض عبدالإله عبداللطيف عبدالمجيد عبدالمحسن عبدالملك عبدالوهاب عدنان عزام عماد عمار غازي
فارس فواز فراس قاسم كريم لؤي ماهر متعب محمود مروان مساعد مسفر مصعب مصطفى منصور مهند ناجي نبيل هاشم هاني هشام هيثم
ياسر يزيد يزن مبارك مرزوق مشاري مقرن مطلق معن وائل""".split()
WOMEN = """نورة سارة ريم منيرة هيا لطيفة فاطمة عائشة خديجة مريم زينب هند هدى هيفاء هنادي هالة هبة أسماء آلاء أمينة أروى
أريج أشواق أفنان بدور بسمة بشرى بشاير تغريد تهاني جميلة جواهر حصة حنان حنين خلود خولة دانة دلال دعاء ديمة رزان رغد
رنا رنيم رهف روان ريما ريناد رقية رشا زهراء سحر سعاد سلمى سمر سمية سهام سهى سوسن شهد شروق شيماء شيخة صفية ضحى عبير
عفاف عهود غادة غدير غلا فوزية لمى لمياء لينا ليلى لجين ليان مشاعل مها منى منال ميساء مضاوي موضي نجلاء نجود ندى نوال
نوف نهى نهلة هاجر هتون هيلة وفاء ياسمين يارا العنود البندري ابتسام ابتهال إيمان إيناس أحلام آمنة أميرة أنفال تماضر
ثريا جمانة حليمة دينا رانيا رؤى روابي زبيدة سديم شذى عالية عزيزة غزل كوثر لولوة مرام نسرين سجى""".split()


class PanelError(ar.Fail):
    pass


# ── توزيع البطاقات ───────────────────────────────────────────────────────────
def quota(shares, n):
    """يقسم n على الحصص بالضبط (أكبر باقي)، والمجموع دايم n."""
    total = sum(shares)
    if total <= 0:
        raise PanelError("مجموع الحصص (share) صفر. اكتب حصة لكل مجموعة، مثل 0.3")
    raw = [n * s / total for s in shares]
    counts = [int(r) for r in raw]
    order = sorted(range(len(raw)), key=lambda i: raw[i] - counts[i], reverse=True)
    for i in order[: n - sum(counts)]:
        counts[i] += 1
    return counts


def _pair(value, what):
    if not isinstance(value, list) or len(value) != 2:
        raise PanelError("%s لازم يكون رقمين: [من، إلى]" % what)
    lo, hi = ar.parse_number(value[0], what), ar.parse_number(value[1], what)
    if lo > hi:
        raise PanelError("%s مقلوب: الأول لازم يكون أصغر من الثاني" % what)
    return [lo, hi]


def _texts(value, what, required=True):
    if not value and not required:
        return []
    if not isinstance(value, list) or not value or not all(isinstance(v, str) and v.strip() for v in value):
        raise PanelError("%s لازم تكون قائمة جمل، كل جملة بين علامتي تنصيص" % what)
    return list(dict.fromkeys(v.strip() for v in value))


def _gender(value):
    """حصة الرجال والنساء. لو ما انكتبت: نص بنص."""
    names = {"m": "m", "male": "m", "رجال": "m", "رجل": "m", "ذكر": "m",
             "f": "f", "female": "f", "نساء": "f", "حريم": "f", "مرأة": "f", "أنثى": "f"}
    if value in (None, "", {}):
        return {"m": 0.5, "f": 0.5}
    if isinstance(value, str):
        value = {value: 1}
    if not isinstance(value, dict) or any(str(k).strip().lower() not in names for k in value):
        raise PanelError('gender مكتوب غلط. اكتبه كذا: {"m": 0.6, "f": 0.4} أو "f" لو كل العملاء نساء')
    out = {"m": 0.0, "f": 0.0}
    for k, v in value.items():
        out[names[str(k).strip().lower()]] += ar.parse_number(v, "حصة الجنس (gender)", percent=True)
    return out


def clean_customer(c):
    """يفحص ملف العميل ويرجّع نسخة أرقامها جاهزة."""
    if not isinstance(c, dict):
        raise PanelError("ملف العميل لازم يكون بين { }، مثل customer.example.json")
    labels = {"business": "اسم المشروع (business)", "target": "مين العميل (target)", "segments": "الشرائح (segments)",
              "behaviours": "طرق الشراء (behaviours)", "objections": "الاعتراضات (objections)"}
    for k, label in labels.items():
        if c.get(k) in ("", [], {}, None):
            raise PanelError("ملف العميل ناقصه: %s" % label)
    out = dict(c)
    out["currency"] = str(c.get("currency") or ar.CURRENCY).strip()
    age = _pair(c.get("age", [25, 45]), "العمر (age)")
    out["gender"] = _gender(c.get("gender"))
    segs = []
    for key, label in (("segments", "الشريحة"), ("behaviours", "طريقة الشراء")):
        if not isinstance(c[key], list) or not all(isinstance(x, dict) and str(x.get("name") or "").strip() for x in c[key]):
            raise PanelError("كل عنصر في %s يحتاج اسم (name)" % labels[key])
    for s in c["segments"]:
        if "income" not in s:
            raise PanelError("الشريحة «%s» ناقصها الدخل بالشهر: income [من، إلى]" % s["name"])
        segs.append(dict(s, share=ar.parse_number(s.get("share", 1), "حصة «%s»" % s["name"], percent=True),
                         income=_pair(s["income"], "دخل «%s»" % s["name"]),
                         age=_pair(s["age"], "عمر «%s»" % s["name"]) if s.get("age") else age))
    out["segments"] = segs
    out["behaviours"] = [dict(b, share=ar.parse_number(b.get("share", 1), "حصة «%s»" % b["name"], percent=True))
                         for b in c["behaviours"]]
    out["objections"] = _texts(c["objections"], "الاعتراضات (objections)")
    out["habits"] = _texts(c.get("habits"), "العادات (habits)", required=False)
    return out


def _incomes(rng, lo, hi, k, used):
    """k دخل مختلف داخل المدى، وما تكرر عند أي عميل ثاني إلا لو المدى ضيق ما يكفي."""
    pool = []
    for step in (1000, 500, 250, 100, 50, 10, 5, 1):
        pool = [v for v in range(int(-(-lo // step) * step), int(hi) + 1, step) if v not in used]
        if len(pool) >= 2 * k:
            break
    picked = rng.sample(pool, min(k, len(pool)))
    while len(picked) < k:
        picked.append(int(round(rng.uniform(lo, hi))))
    used.update(picked)
    return picked


def _cycle(rng, items, n):
    """يوزّع القائمة بالتساوي على n، والترتيب عشوائي."""
    order = items[:]
    rng.shuffle(order)
    return [order[i % len(order)] for i in range(n)]


def deal(customer, n=FULL, seed=7):
    """يوزّع n بطاقة. نفس العميل ونفس n ونفس seed = نفس البطاقات كل مرة."""
    c = clean_customer(customer)
    if n < 1:
        raise PanelError("عدد العملاء لازم يكون ١ وفوق")
    rng = random.Random(seed)

    def spread(items, shares):
        out = []
        for it, k in zip(items, quota(shares, n)):
            out += [it] * k
        rng.shuffle(out)
        return out

    segs = spread(c["segments"], [s["share"] for s in c["segments"]])
    genders = spread(["m", "f"], [c["gender"]["m"], c["gender"]["f"]])
    behs = spread(c["behaviours"], [b["share"] for b in c["behaviours"]])

    incomes, used = [None] * n, set()
    for s in c["segments"]:
        where = [i for i in range(n) if segs[i] is s]
        for i, v in zip(where, _incomes(rng, s["income"][0], s["income"][1], len(where), used)):
            incomes[i] = v

    # الاعتراضات بالدور داخل كل طريقة شراء، عشان نفس الاعتراض ما يتكرر عند أصحاب نفس الطريقة
    objections = [None] * n
    turn = iter(_cycle(rng, c["objections"], n))
    for b in c["behaviours"]:
        for i in range(n):
            if behs[i] is b:
                objections[i] = next(turn)
    habits = _cycle(rng, c["habits"], n) if c["habits"] else [""] * n
    rng.shuffle(habits)

    names = {}
    for g, pool in (("m", MEN), ("f", WOMEN)):
        order = pool[:]
        rng.shuffle(order)
        need = genders.count(g)
        names[g] = iter([order[i % len(order)] + ("" if i < len(order) else " (%s)" % ar.num(i // len(order) + 1, 0))
                         for i in range(need)])
    cards = []
    for i in range(n):
        s, b, g = segs[i], behs[i], genders[i]
        cards.append({
            "id": "P%03d" % (i + 1), "name": next(names[g]), "gender": g,
            "age": rng.randint(int(s["age"][0]), int(s["age"][1])),
            "segment": str(s["name"]).strip(), "income": incomes[i],
            "behaviour": str(b["name"]).strip(), "behaviour_how": str(b.get("how") or "").strip(),
            "objection": objections[i], "habit": habits[i],
        })
    return cards


# ── الملفات ──────────────────────────────────────────────────────────────────
def _path(d, *p):
    return os.path.join(d, *p)


def init(d, customer_path, pitch_path, n=FULL, seed=None):
    customer = ar.read_json(customer_path, "ملف العميل")
    pitch = ar.read_text(pitch_path, "ملف العرض").strip()
    if not pitch:
        raise PanelError("ملف العرض فاضي. اكتب فيه وش تبيع، وبكم، ومن وين ينطلب")
    if seed is None:
        seed = random.SystemRandom().randrange(1, 10 ** 6)
    cards = deal(customer, n, seed)
    moved = _archive(d)
    ar.write_json(_path(d, "panel.json"), {"n": n, "seed": seed, "currency": clean_customer(customer)["currency"],
                                           "round": 0, "modes": {}, "customer": customer, "pitch": pitch})
    ar.write_json(_path(d, "personas.json"), cards)
    for sub in ("briefs", "answers", "inbox"):
        os.makedirs(_path(d, sub), exist_ok=True)
    return cards, moved


def _archive(d):
    """تجربة قديمة في نفس المكان تنتقل لمجلد جنبها. لو بقيت، أجوبتها تنعد على العملاء الجدد."""
    if not (os.path.exists(_path(d, "panel.json")) or os.path.isdir(_path(d, "answers"))):
        return None
    base, k = os.path.normpath(d), 1
    while os.path.exists("%s-old-%d" % (base, k)):
        k += 1
    target = "%s-old-%d" % (base, k)
    try:
        os.rename(base, target)
    except OSError:
        raise PanelError("فيه تجربة قديمة في %s وما قدرت أنقلها. سكّر أي ملف مفتوح منها وجرّب من جديد" % d)
    return target


def load_state(d):
    if not os.path.exists(_path(d, "panel.json")) or not os.path.exists(_path(d, "personas.json")):
        raise PanelError("ما فيه تجربة في %s. ابدأ بـ init" % d)
    return ar.read_json(_path(d, "panel.json"), "ملف التجربة"), ar.read_json(_path(d, "personas.json"), "ملف البطاقات")


# ── وش يوصل لكل عميل ─────────────────────────────────────────────────────────
HONEST = """صاحب المشروع يبي يعرف قبل ما يدفع ولا ريال: الناس اللي كذا بيشترون ولا لا؟
الجواب ما يفيده إلا إذا كان صادق. أغلب الناس ما يشترون أغلب الأشياء، و«إيه» من باب المجاملة أسوأ من «لا» الواضحة."""

DECIDE = """قرر مثل ما بيقرر صاحب البطاقة فعلًا: براتبه، وعاداته، وشكوكه، في أسبوع عادي.
الاعتراض اللي في بطاقته أول شي يجي في باله، مو قراره. ممكن يشتري وهو متردد، وممكن يرفض لسبب ثاني.
وطريقة شرائه عادة، مو حكم: اللي ينتظر العروض ممكن يشتري بدونها لو المنتج يناسبه، واللي يحب الجديد ما كل جديد يشتريه.
لا تجامل، ولا ترفض من باب الحذر. ولا تخترع معلومة عن المشروع مو مكتوبة في العرض."""

SHAPE = """{
  "id": "%(id)s",
  "buys": true أو false,
  "purchases_first_month": كم مرة يشتري في أول شهر (0 لو ما راح يشتري),
  "reason_code": واحد من: %(codes)s,
  "reason": "ليش، في جملة أو جملتين، بصوت العميل نفسه، مو نسخ اللي في بطاقته",
  "objection": "أكثر شي يخليه يتردد، بكلامه",
  "would_change_my_mind": "الشي الواحد اللي يغير رأيه، أو فاضي",
  "price_too_cheap": السعر اللي يحسه رخيص لدرجة يشك في الجودة (رقم),
  "price_cheap": السعر اللي يحسه لقطة (رقم),
  "price_expensive": السعر اللي يبدأ يصير غالي بس ممكن يشتري (رقم),
  "price_too_expensive": السعر اللي ما يشتري عنده أبدًا (رقم)
}"""

CODES = "معنى الأكواد: " + " · ".join("%s = %s" % kv for kv in REASONS.items())


def card_text(c, currency):
    f = c["gender"] == "f"
    lines = ["%s · %s (%s) · %s سنة · %s" % (c["id"], c["name"], "أنثى، تتكلم عن نفسها بالمؤنث" if f else "ذكر",
                                           ar.num(c["age"], 0), c["segment"]),
             "الدخل: %s بالشهر" % ar.money(c["income"], currency, 0),
             "طريقة الشراء: %s%s" % (c["behaviour"], (". " + c["behaviour_how"]) if c["behaviour_how"] else "")]
    if c.get("habit"):
        lines.append("من %s: %s" % ("يومها" if f else "يومه", c["habit"]))
    lines.append("أول شي يجي في %s لما %s عرض مثل هذا: «%s»" % (
        "بالها" if f else "باله", "تسمع" if f else "يسمع", c["objection"]))
    return "\n".join(lines)


def _offer(state):
    return "=== العرض (يشوفه العميل أول مرة، مثل أي واحد يتصفح جواله) ===\n%s\n=== انتهى العرض ===" % state["pitch"]


def _shape(pid):
    return SHAPE % {"id": pid, "codes": " / ".join(REASONS)}


def single_brief(state, c, out):
    return "\n\n".join([
        "أنت عميل وهمي في تجربة سوق، ودورك تكون الشخص اللي في البطاقة.\n" + HONEST,
        "=== من أنت ===\n%s\nمن ضمن: %s\n=== انتهت البطاقة ===" % (card_text(c, state["currency"]), state["customer"]["target"]),
        _offer(state), DECIDE,
        "اكتب الجواب في هذا الملف بأداة كتابة الملفات، ولا تكتفي بطباعته في ردك:\n%s\n"
        "الملف فيه هذا الـJSON بس، بدون أي كلام قبله أو بعده:\n%s\n%s" % (out, _shape(c["id"]), CODES),
    ]) + "\n"


def group_brief(state, cards, out):
    return "\n\n".join([
        "أنت تمثّل %s في تجربة سوق، كل واحد لحاله.\n%s" % (ar.customers(len(cards)), HONEST),
        _offer(state),
        "كل العملاء من: %s" % state["customer"]["target"],
        "طريقة الشغل:\n"
        "١. خذ العميل الأول، وقرر عنه من بطاقته بس، وخلّص جوابه كامل قبل ما تنتقل للي بعده.\n"
        "٢. انسَ العميل اللي قبله. لا تحاول تطلع نتيجة متوازنة، ولا تعدّ كم اشترى وكم رفض.\n"
        "٣. " + DECIDE.replace("\n", " "),
        "\n\n".join("--- البطاقة ---\n" + card_text(c, state["currency"]) for c in cards),
        "اكتب الأجوبة كلها في ملف واحد بأداة كتابة الملفات، ولا تكتفي بطباعتها في ردك:\n%s\n"
        "الملف قائمة JSON واحدة [ ... ] فيها %s، واحد لكل بطاقة، وكل جواب بهذا الشكل:\n%s\n%s" % (
            out, ar.count(len(cards), "جواب", "جوابين", "أجوبة"), _shape(cards[0]["id"]), CODES),
    ]) + "\n"


def _again(d, cmd):
    """الأمر مثل ما ينكتب، ومعه --dir لو المجلد مو الأساسي."""
    usual = os.path.normpath(d) == os.path.join("founder", "panel")
    return "panel.py %s%s" % ("" if usual else '--dir "%s" ' % d, cmd)


def chat_batch(d, state, cards, out, left):
    return "\n\n".join([
        "دفعة من %s، %s. أنت تجاوب عنهم داخل المحادثة، لأن ما فيه وكلاء فرعيين." % (
            ar.customers(len(cards)), "وباقي بعدها %s" % ar.customers(left) if left else "وهذي آخر دفعة"),
        HONEST, _offer(state), "كل العملاء من: %s" % state["customer"]["target"],
        "خذهم واحد واحد. كل جواب من بطاقة صاحبه بس: دخله، وطريقة شرائه، ويومه، واعتراضه.\n"
        "لا تعدّ كم اشترى وكم رفض، ولا توازن النتيجة. " + DECIDE.replace("\n", " "),
        "\n\n".join("--- البطاقة ---\n" + card_text(c, state["currency"]) for c in cards),
        "اكتب الأجوبة قائمة JSON واحدة [ ... ] في هذا الملف:\n%s\nوكل جواب بهذا الشكل:\n%s\n%s" % (out, _shape(cards[0]["id"]), CODES),
        "بعدها احفظها:  %s\nثم:  %s" % (_again(d, "save-batch"), _again(d, "prompts --mode chat") if left else _again(d, "tally")),
    ]) + "\n"


def prompts(d, mode, batch=BATCH):
    """يجهّز العملاء اللي ما جاوبوا. يرجّع قائمة (اسم، بطاقات، ملف التعليمات أو النص، ملف الجواب)."""
    if mode not in MODES:
        raise PanelError("الطريقة لازم تكون وحدة من: groups أو single أو chat")
    state, cards = load_state(d)
    bad = dict(check(d))
    todo = [c for c in cards if c["id"] in bad]
    if not todo:
        return []
    jobs = []
    if mode == "chat":
        used = [int(m.group(1)) for m in (re.match(r"chat-(\d+)\.json$", f) for f in _files(_path(d, "inbox"))) if m]
        now = todo[:batch]
        out = os.path.abspath(_path(d, "inbox", "chat-%02d.json" % (max(used or [0]) + 1)))
        jobs.append(("chat", now, chat_batch(d, state, now, out, len(todo) - len(now)), out))
    else:
        state["round"] = int(state.get("round", 0)) + 1
        if mode == "groups":
            for k in range(0, len(todo), batch):
                name = "r%d-group-%02d" % (state["round"], k // batch + 1)
                part, out = todo[k:k + batch], os.path.abspath(_path(d, "inbox", name + ".json"))
                brief = os.path.abspath(_path(d, "briefs", name + ".md"))
                ar.write_text(brief, group_brief(state, part, out))
                jobs.append((name, part, brief, out))
        else:
            for c in todo:
                out = os.path.abspath(_path(d, "answers", c["id"] + ".json"))
                brief = os.path.abspath(_path(d, "briefs", c["id"] + ".md"))
                ar.write_text(brief, single_brief(state, c, out))
                jobs.append((c["id"], [c], brief, out))
    for _, part, _, _ in jobs:
        for c in part:
            state["modes"][c["id"]] = mode
    ar.write_json(_path(d, "panel.json"), state)
    return jobs


# ── الأجوبة: فحص وحفظ ────────────────────────────────────────────────────────
def clean_answer(a, ids):
    """يرجّع (جواب نظيف، None) أو (None، المشكلة). ما يكمّل أي حقل ناقص من عنده."""
    if not isinstance(a, dict):
        return None, "مو جواب كامل بين { }"
    pid = str(a.get("id") or "").strip()
    if pid not in ids:
        return None, "رقم العميل «%s» مو في هذي التجربة" % pid
    missing = [k for k in ("buys", "reason_code", "reason") if a.get(k) in (None, "")]
    if missing:
        return None, "ناقص: " + "، ".join(missing)
    if not isinstance(a["buys"], bool):
        return None, "buys لازم يكون true أو false بدون علامات تنصيص"
    code = str(a["reason_code"]).strip()
    code = {v: k for k, v in REASONS.items()}.get(code, code)
    if code not in REASONS:
        return None, "reason_code «%s» مو من الأكواد: %s" % (code, " / ".join(REASONS))
    out = {"id": pid, "buys": a["buys"], "purchases_first_month": None, "reason_code": code}
    for k in ("reason", "objection", "would_change_my_mind"):
        out[k] = " ".join(str(a.get(k) or "").split())
    if not any(ch.isalpha() for ch in out["reason"]):
        return None, "السبب ما فيه كلام مقروء (لو طلع ؟؟؟؟ فالترميز انكسر: اكتب الملف بأداة كتابة الملفات)"
    try:
        for k in ("purchases_first_month",) + PRICES:
            v = a.get(k)
            v = None if v in (None, "") else ar.parse_number(v, k)
            out[k] = int(v) if v is not None and v == int(v) else v
    except ar.Fail as e:
        return None, str(e).rstrip(".")
    times = out["purchases_first_month"]
    if times is not None and out["buys"] and times == 0:
        return None, "كاتب إنه يشتري، وعدد مرات الشراء صفر"
    if times and not out["buys"]:
        return None, "كاتب إنه ما يشتري، ومع كذا حاط عدد مرات شراء"
    return out, None


def prices_out_of_order(a):
    p = [a[k] for k in PRICES]
    return None not in p and not (p[0] <= p[1] <= p[2] <= p[3])


def _files(folder):
    return sorted(os.listdir(folder)) if os.path.isdir(folder) else []


def read_answer(d, pid, ids):
    path = _path(d, "answers", pid + ".json")
    if not os.path.exists(path):
        return None, "ما جاوب"
    found, broken = extract(ar.read_text(path, "ملف الجواب"))
    if broken or len(found) != 1:
        return None, "ملف الجواب مكسور"
    good, problem = clean_answer(found[0], ids)
    if good and good["id"] != pid:
        return None, "الملف مكتوب فيه رقم عميل ثاني (%s)" % good["id"]
    return good, problem


def check(d):
    _, cards = load_state(d)
    ids = {c["id"] for c in cards}
    return [(c["id"], problem) for c in cards for good, problem in [read_answer(d, c["id"], ids)] if not good]


def extract(text):
    """يطلّع كل الأجوبة من نص: قائمة، أو جواب ورا جواب، أو داخل ```json. يرجّع (الأجوبة، القطع المكسورة بنصها)."""
    text = ar.ascii_outside_strings(text) if text.count('"') % 2 == 0 else text
    dec, found, broken, i = json.JSONDecoder(strict=False), [], [], 0
    while True:
        m = re.search(r"[\[{]", text[i:])
        if not m:
            return found, broken
        i += m.start()
        try:
            obj, end = dec.raw_decode(text, i)
        except json.JSONDecodeError:
            if text[i] == "{":
                nxt = re.search(r"\}\s*,?\s*(?=[{\]]|$)", text[i:])
                end = i + nxt.end() if nxt else len(text)
                broken.append(text[i:end])
                i = end
            else:
                i += 1
            continue
        i = end
        if isinstance(obj, dict) and isinstance(obj.get("answers"), list):
            obj = obj["answers"]
        found += obj if isinstance(obj, list) else [obj]


def save_batch(d, sources=None, replace=False, stdin=None):
    """يحفظ مجموعة أجوبة. السليم ينحفظ، والمكسور ينرفض مع السبب، ولا شي ينكتب من عند الأداة."""
    _, cards = load_state(d)
    ids = {c["id"] for c in cards}
    texts = []
    if stdin is not None:
        texts.append(("النص", stdin))
    elif sources:
        texts = [(os.path.basename(p), ar.read_text(p, "ملف الأجوبة")) for p in sources]
    else:
        inbox = _path(d, "inbox")
        texts = [(f, ar.read_text(_path(inbox, f), "ملف الأجوبة")) for f in _files(inbox) if not f.startswith(".")]
        if not texts:
            raise PanelError("ما فيه أجوبة في %s" % inbox)
    saved, refused, kept, warned = [], [], [], []
    for name, text in texts:
        found, broken = extract(text)
        for chunk in broken:
            who = re.search(r'"id"\s*:\s*"?(P\d+)', chunk)
            refused.append((who.group(1) if who else name, "جوابه مكسور وما ينقرا، في %s" % name if who else "فيه جواب مكسور ما ينقرا، وما أعرف لمين"))
        if not found and not broken:
            refused.append((name, "ما لقيت فيه أي جواب"))
        seen = [str(a.get("id")) for a in found if isinstance(a, dict)]
        for a in found:
            pid = str(a.get("id") or "؟") if isinstance(a, dict) else "؟"
            old, _ = read_answer(d, pid, ids) if pid in ids else (None, None)
            good, problem = clean_answer(a, ids)
            if seen.count(pid) > 1 and pid in ids:
                good, problem = None, "مكرر في نفس الملف، وما أعرف أي واحد الصح"
            if not good:
                if not old:
                    refused.append((pid, problem))
                continue
            if old == good:
                continue
            if old and not replace:
                kept.append(pid)
                continue
            ar.write_json(_path(d, "answers", pid + ".json"), good)
            saved.append(pid)
            if prices_out_of_order(good):
                warned.append(pid)
    # اللي انرفض له جواب ثم وصل جوابه السليم في ملف ثاني، ما عاد مرفوض
    waiting = {pid for pid, _ in check(d)}
    refused = [(who, why) for who, why in refused if who not in ids or who in waiting]
    if not waiting:
        refused = [(who, why) for who, why in refused if who not in {name for name, _ in texts} or sources or stdin is not None]
    return {"saved": saved, "refused": list(dict.fromkeys(refused)), "kept": list(dict.fromkeys(kept)), "price_order": warned}


# ── العدّ ────────────────────────────────────────────────────────────────────
def _rate(rows):
    return (sum(1 for r in rows if r["buys"]) / len(rows)) if rows else 0.0


def tally(d):
    state, cards = load_state(d)
    ids, cur = {c["id"] for c in cards}, state.get("currency") or ar.CURRENCY
    rows, skipped = [], []
    for c in cards:
        a, problem = read_answer(d, c["id"], ids)
        if problem:
            skipped.append([c["id"], problem])
        else:
            rows.append(dict(c, card_objection=c["objection"], **{k: v for k, v in a.items() if k != "id"}))
    if not rows:
        raise PanelError("ما فيه ولا جواب سليم. شغّل prompts أول")

    # الدخل ينقسم ثلاث أقسام متساوية من العملاء نفسهم
    incomes = sorted(r["income"] for r in rows)
    low, high = incomes[len(incomes) // 3], incomes[2 * len(incomes) // 3]
    m = lambda v: ar.num(v, 0)
    for r in rows:
        r["income_band"] = ("أقل من %s" % ar.money(low, cur, 0) if r["income"] < low else
                            "%s وفوق" % ar.money(high, cur, 0) if r["income"] >= high else
                            "من %s إلى أقل من %s %s" % (m(low), m(high), cur))

    def group(key):
        out = {}
        for r in rows:
            out.setdefault(r[key], []).append(r)
        return sorted(([k, len(v), _rate(v)] for k, v in out.items()), key=lambda t: -t[2])

    def reasons(rs):
        out = {}
        for r in rs:
            out.setdefault(r["reason_code"], []).append(r)
        return [[k, len(v), [r["reason"] for r in v[:2]], [r["id"] for r in v[:2]]]
                for k, v in sorted(out.items(), key=lambda kv: -len(kv[1]))]

    yes, no = [r for r in rows if r["buys"]], [r for r in rows if not r["buys"]]
    times = [r["purchases_first_month"] for r in yes if r["purchases_first_month"] is not None]
    modes = {}
    for r in rows:
        k = state.get("modes", {}).get(r["id"], "unknown")
        modes[k] = modes.get(k, 0) + 1
    texts = [r["reason"] for r in rows]
    return {
        "business": state["customer"]["business"], "currency": cur, "seed": state["seed"], "modes": modes,
        "dealt": len(cards), "answered": len(rows), "skipped": skipped, "buys": len(yes), "passes": len(no),
        "buy_rate": len(yes) / len(rows),
        "by_segment": group("segment"), "by_behaviour": group("behaviour"), "by_income": group("income_band"),
        "why_not": reasons(no), "why_yes": reasons(yes),
        "flip": [r["would_change_my_mind"] for r in no if r["would_change_my_mind"]],
        "purchases_first_month_per_buyer": sum(times) / len(times) if times else None,
        "price_answers": sum(1 for r in rows if None not in [r[k] for k in PRICES]),
        "repeated_reasons": len(texts) - len(set(texts)),
    }, rows


def _cell(text):
    return " ".join(str(text).replace("|", "/").split())


def results_md(res):
    n = res["answered"]
    L = ["# تجربة العملاء: %s" % res["business"], "",
         "**اشترى %s · رفض %s** (%s اشتروا) من أصل %s." % (
             ar.num(res["buys"], 0), ar.num(res["passes"], 0), ar.pct(res["buy_rate"]), ar.customers(n)), ""]
    if res["skipped"]:
        L += ["%s بدون جواب سليم، وطلعوا من الحسبة: %s%s" % (
            ar.customers(len(res["skipped"])), "، ".join("%s (%s)" % tuple(s) for s in res["skipped"][:10]),
            " وغيرهم." if len(res["skipped"]) > 10 else "."), ""]
    L += ["## كيف انعملت التجربة", ""]
    notes = {"groups": "العملاء عند نفس الوكيل ممكن يتأثرون ببعض شوي.",
             "single": "هذي أكثر طريقة استقلالًا.",
             "chat": "Claude نفسه جاوب عن كل عميل من بطاقته. **هذي أقل استقلالًا من الوكلاء**، لأن نفس المحادثة شايفة كل "
                     "الأجوبة. خذ منها الاعتراضات أكثر من النسبة.",
             "unknown": "ما نعرف كيف طلعت هذي الأجوبة، فاعتبرها أقل استقلالًا."}
    for k in MODES + ("unknown",):
        if res["modes"].get(k):
            L.append("- %s: %s. %s" % (ar.customers(res["modes"][k]), MODE_NAMES[k], notes[k]))
    L += ["- رقم التوزيع (seed): %s. نفس الرقم يطلّع نفس العملاء." % res["seed"],
          "- هذولي عملاء وهميين، مو عملاءك. ممكن يجاملون، وممكن يتشددون أكثر من الناس. فالنسبة **مو توقع مبيعات**، "
          "والفايدة في الأسباب. أكّد القرارات الكبيرة مع ناس حقيقيين قبل ما تدفع.",
          "- النسبة تتبع حصص الشرائح وطرق الشراء المكتوبة في ملف العميل. لو الحصص تخمين، فالنسبة تخمين. قارن بين المجموعات تحت أكثر من الرقم الكلي."]
    if res["buy_rate"] <= 0.05:
        L.append("- **النتيجة متطرفة: الكل تقريبًا رفض.** اقرا الأسباب تحت قبل ما تحكم. لو هي عن العرض (الثقة، السعر، الكمية) "
                 "عدّله وجرّب نفس العملاء بنفس رقم التوزيع. ولو هم ما يحتاجون المنتج أصلًا، فملف العميل فيه ناس مو جمهورك.")
    elif res["buy_rate"] >= 0.9:
        L.append("- **النتيجة متطرفة: الكل تقريبًا اشترى.** لا تصدّقها. شف هل الاعتراضات في ملف العميل حقيقية، "
                 "وجرّب مع ناس حقيقيين قبل ما تبني عليها.")
    if n < 50:
        L.append("- العدد صغير: يكشف لك الاعتراضات، وما يكفي للحكم على النسبة.")
    if res["repeated_reasons"]:
        L.append("- انتبه: %s مكرر حرفيًا عند أكثر من عميل. هذي علامة إن الأجوبة انكتبت بسرعة." % ar.count(
            res["repeated_reasons"], "سبب", "سببين", "أسباب"))
    for title, key in (("حسب الشريحة", "by_segment"), ("حسب طريقة الشراء", "by_behaviour"), ("حسب الدخل بالشهر", "by_income")):
        L += ["", "## %s" % title, "", "| المجموعة | العدد | نسبة اللي اشتروا |", "| --- | ---: | ---: |"]
        L += ["| %s | %s | %s%s |" % (_cell(k), ar.num(c, 0), ar.pct(r), " (عدد قليل)" if c < THIN else "") for k, c, r in res[key]]
    for title, key in (("ليش رفضوا", "why_not"), ("ليش اشتروا", "why_yes")):
        L += ["", "## %s" % title, ""]
        if not res[key]:
            L.append("ولا واحد.")
            continue
        L += ["| السبب | العدد | بكلامهم |", "| --- | ---: | --- |"]
        L += ["| %s | %s | %s |" % (REASONS[k], ar.num(c, 0), " · ".join("«%s» (%s)" % (_cell(q), i) for q, i in zip(qs, who)))
              for k, c, qs, who in res[key]]
    if res["flip"]:
        L += ["", "## وش يغيّر رأي اللي رفضوا", ""] + ["- %s" % _cell(f) for f in res["flip"][:12]]
        if len(res["flip"]) > 12:
            L.append("- والباقي في customers.md")
    if res["purchases_first_month_per_buyer"] is not None:
        L += ["", "اللي اشترى يقول إنه يطلب **%s مرة** في أول شهر بالمتوسط." % ar.num(res["purchases_first_month_per_buyer"], 1)]
    L += ["", "كل عميل باسمه وقراره وسببه في الملف: `customers.md`"]
    if res["price_answers"]:
        L += ["", "%s جاوبوا أسئلة السعر الأربعة. الخطوة الجاية: دور التسعير." % ar.customers(res["price_answers"])]
    return "\n".join(L) + "\n"


def customers_md(res, rows):
    """كل عميل بالاسم: اشترى ولا رفض، وليش."""
    cur = res["currency"]
    L = ["# كل عميل وش سوّى: %s" % res["business"], "",
         "عملاء وهميين. كل سطر من بطاقة العميل وملف جوابه، بدون أي تعديل."]
    for title, want in (("اللي اشتروا", True), ("اللي رفضوا", False)):
        part = [r for r in rows if r["buys"] is want]
        L += ["", "## %s: %s" % (title, ar.num(len(part), 0)), ""]
        if not part:
            L.append("ولا واحد.")
            continue
        L += ["| العميل | العمر | الشريحة | الدخل بالشهر | طريقة الشراء | القرار وسببه | أكثر شي يوقفه | وش يغيّر رأيه |",
              "| --- | ---: | --- | ---: | --- | --- | --- | --- |"]
        for r in part:
            verb = ("اشترت" if want else "رفضت") if r["gender"] == "f" else ("اشترى" if want else "رفض")
            L.append("| %s | %s | %s | %s | %s | %s (%s): %s | %s | %s |" % (
                "%s %s" % (r["id"], r["name"]), ar.num(r["age"], 0), _cell(r["segment"]), ar.money(r["income"], cur, 0),
                _cell(r["behaviour"]), verb, REASONS[r["reason_code"]], _cell(r["reason"]),
                _cell(r["objection"] or r["card_objection"]), _cell(r["would_change_my_mind"]) or "-"))
    return "\n".join(L) + "\n"


# ── الأوامر ──────────────────────────────────────────────────────────────────
def _stdin():
    data = sys.stdin.buffer.read() if hasattr(sys.stdin, "buffer") else sys.stdin.read().encode("utf-8")
    text = ar.decode(data)
    if not text.strip():
        raise PanelError("ما وصل أي نص. مرّر ملف، أو اكتب الأجوبة في مجلد inbox")
    return text


def _show_jobs(d, mode, jobs):
    if mode == "chat":
        print(jobs[0][2])
        return
    total = sum(len(j[1]) for j in jobs)
    if mode == "groups":
        print("%s على %s. شغّلهم كلهم في رسالة وحدة، وقل لكل وكيل:" % (
            ar.customers(total), ar.count(len(jobs), "وكيل فرعي", "وكيلين فرعيين", "وكلاء فرعيين")))
        print("  «اقرا هذا الملف ونفّذه حرفيًا، هو مهمتك كاملة: <المسار>»\n")
        for name, part, brief, _ in jobs:
            print("%s (%s إلى %s): %s" % (name, part[0]["id"], part[-1]["id"], brief))
        print("\nبعد ما يخلصون كلهم: %s" % _again(d, "save-batch"))
        return
    waves = [jobs[i:i + BATCH] for i in range(0, len(jobs), BATCH)]
    print("%s، كل واحد له وكيل فرعي. شغّلهم دفعة دفعة (%s)، وقل لكل وكيل:" % (
        ar.customers(total), ar.count(len(waves), "دفعة", "دفعتين", "دفعات", fem=True)))
    print("  «اقرا هذا الملف ونفّذه حرفيًا، هو مهمتك كاملة: <المسار>»")
    for k, w in enumerate(waves, 1):
        print("\nالدفعة %s:" % ar.num(k, 0))
        for name, _, brief, _ in w:
            print("%s: %s" % (name, brief))
    print("\nبعد كل الدفعات: %s" % _again(d, "check"))


def _saved_report(d, r):
    print("انحفظ %s." % ar.count(len(r["saved"]), "جواب", "جوابين", "أجوبة"))
    for who, why in r["refused"]:
        print("مرفوض %s: %s" % (who, why))
    if r["kept"]:
        print("لهم جواب محفوظ من قبل وما غيّرته: %s. للتبديل مرّر الملف مع --replace" % "، ".join(r["kept"]))
    if r["price_order"]:
        print("انتبه، أسعارهم مو مرتبة من الأرخص للأغلى، فما تدخل في حسبة السعر: %s" % "، ".join(r["price_order"]))
    left = len(check(d))
    print("باقي %s." % ar.customers(left) if left else "كل العملاء جاوبوا. الخطوة الجاية: %s" % _again(d, "tally"))
    return 1 if r["refused"] else 0


def body(argv=None):
    ar.Args.guide = GUIDE
    ap = ar.Args()
    ap.add_argument("--dir", default=os.path.join("founder", "panel"))
    sub = ap.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("init")
    i.add_argument("--customer", required=True)
    i.add_argument("--pitch", required=True)
    size = i.add_mutually_exclusive_group()
    size.add_argument("--n", type=ar.arg_int("عدد العملاء", 1, MOST), default=FULL)
    size.add_argument("--quick", action="store_true")
    i.add_argument("--seed", type=ar.arg_int("رقم التوزيع", 0))
    p = sub.add_parser("prompts")
    p.add_argument("--mode", choices=MODES)
    p.add_argument("--batch", type=ar.arg_int("حجم الدفعة", 1, 25), default=BATCH)
    sub.add_parser("check")
    sv = sub.add_parser("save")
    sv.add_argument("id")
    sv.add_argument("--file")
    sv.add_argument("--replace", action="store_true")
    sb = sub.add_parser("save-batch")
    sb.add_argument("files", nargs="*")
    sb.add_argument("--replace", action="store_true")
    t = sub.add_parser("tally")
    t.add_argument("--out")
    sub.add_parser("status")
    for each in sub.choices.values():           # --dir ينقبل قبل الأمر أو بعده
        each.add_argument("--dir", default=argparse.SUPPRESS)
    a = ap.parse_args(argv)

    if a.cmd == "init":
        cards, moved = init(a.dir, a.customer, a.pitch, QUICK if a.quick else a.n, a.seed)
        state, _ = load_state(a.dir)
        cur, inc = state["currency"], [c["income"] for c in cards]
        women = sum(1 for c in cards if c["gender"] == "f")
        if moved:
            print("لقيت تجربة قديمة، ونقلتها كاملة إلى: %s" % moved)
        print("وزّعت %s (رقم التوزيع %s). رجال: %s، نساء: %s. والدخل من %s إلى %s بالشهر." % (
            ar.customers(len(cards)), state["seed"], ar.num(len(cards) - women, 0), ar.num(women, 0),
            ar.num(min(inc), 0), ar.money(max(inc), cur, 0)))
        if len(set(inc)) < len(inc):
            print("انتبه: مدى الدخل ضيق، فتكرر نفس الدخل عند أكثر من عميل.")
        if not re.search(r"\d", ar.to_ascii_digits(state["pitch"])):
            print("انتبه: ما لقيت سعر في العرض. العميل ما يقدر يقرر بدون سعر.")
        same = len(cards) - len({(c["behaviour"], c["objection"]) for c in cards})
        if same:
            print("نفس طريقة الشراء مع نفس الاعتراض تكررت عند %s. تبي تنوع أكثر؟ زد الاعتراضات في ملف العميل." % ar.customers(same))
        print("الخطوة الجاية: %s (لو عندك وكلاء فرعيين) أو --mode chat (لو ما عندك)." % _again(a.dir, "prompts --mode groups"))
    elif a.cmd == "prompts":
        if not a.mode:
            raise PanelError("حدد الطريقة: --mode groups (وكيل فرعي لكل ١٠) أو --mode single (وكيل لكل عميل) أو "
                             "--mode chat (بدون وكلاء)")
        jobs = prompts(a.dir, a.mode, a.batch)
        if jobs:
            _show_jobs(a.dir, a.mode, jobs)
        else:
            print("كل العملاء جاوبوا. الخطوة الجاية: %s" % _again(a.dir, "tally"))
    elif a.cmd == "check":
        problems = check(a.dir)
        for pid, problem in problems:
            print("%s: %s" % (pid, problem))
        if not problems:
            print("كل الأجوبة موجودة وسليمة.")
        return 1 if problems else 0
    elif a.cmd == "save":
        text = ar.read_text(a.file, "ملف الجواب") if a.file else _stdin()
        found, _ = extract(text)
        mine = [x for x in found if isinstance(x, dict) and str(x.get("id")) == a.id]
        if not mine:
            raise PanelError("ما لقيت جواب سليم للعميل %s في النص" % a.id)
        return _saved_report(a.dir, save_batch(a.dir, replace=a.replace, stdin=json.dumps(mine[0], ensure_ascii=False)))
    elif a.cmd == "save-batch":
        if a.replace and not a.files:
            raise PanelError("مع --replace لازم تحدد الملف بالاسم، عشان ما نبدّل شي بالغلط")
        text = _stdin() if a.files == ["-"] else None
        return _saved_report(a.dir, save_batch(a.dir, a.files, a.replace, text))
    elif a.cmd == "tally":
        res, rows = tally(a.dir)
        out = a.out or _path(a.dir, "results.md")
        ar.write_text(out, results_md(res))
        ar.write_text(_path(a.dir, "customers.md"), customers_md(res, rows))
        ar.write_json(_path(a.dir, "results.json"), res)
        print("اشترى %s · رفض %s (%s اشتروا). النتائج في %s، وكل عميل باسمه في %s" % (
            ar.num(res["buys"], 0), ar.num(res["passes"], 0), ar.pct(res["buy_rate"]), out, _path(a.dir, "customers.md")))
    elif a.cmd == "status":
        state, cards = load_state(a.dir)
        left = len(check(a.dir))
        print("%s (رقم التوزيع %s): جاوب %s، وباقي %s." % (
            ar.customers(len(cards)), state["seed"], ar.num(len(cards) - left, 0), ar.num(left, 0)))
    return 0


def main(argv=None):
    return ar.run(body, argv)


if __name__ == "__main__":
    sys.exit(main())
