# -*- coding: utf-8 -*-
"""الأجزاء المشتركة بين أدوات satr-founder. مكتبة بايثون القياسية فقط، بدون إنترنت.

فيها ثلاث أشياء تحتاجها كل أداة:
  ١. قراءة الأرقام بالعربي والإنجليزي (٨٩ و 89 و ١٬٢٠٠ و "89 ريال").
  ٢. عرض الأرقام والأخطاء بالعربي.
  ٣. قراءة الملفات وكتابتها بـUTF-8 على أي جهاز، ويندوز بالذات.
"""

import argparse
import json
import math
import os
import re
import sys

CURRENCY = "ريال"

_ASCII = {ord(a): b for a, b in zip("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")}
_ARABIC = str.maketrans("0123456789,.", "٠١٢٣٤٥٦٧٨٩٬٫")
_INVISIBLE = re.compile("[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff]")
_CURRENCIES = ["ريال سعودي", "ريالات", "ريال", "ر.س.", "ر.س", "﷼", "\u20c1", "sar", "sr", "دولار", "usd", "$",
               "درهم", "aed", "دينار", "kwd", "bhd", "جنيه", "egp", "€", "£"]


class Fail(Exception):
    """خطأ مفهوم نعرضه للمستخدم بالعربي، بدل رسالة برمجة طويلة."""


# ── الأرقام: قراءة ───────────────────────────────────────────────────────────
def to_ascii_digits(text):
    return str(text).translate(_ASCII).replace("٫", ".").replace("٬", ",")


def parse_number(value, what="الرقم", percent=False, negative=False, currency=None):
    """يرجّع float من ٨٩ أو 89 أو "١٬٢٠٠ ريال". أي شي مو واضح يرفضه، ما يخمّن."""
    if isinstance(value, bool) or value is None or isinstance(value, (list, dict)):
        raise Fail("%s لازم يكون رقم، والمكتوب: %s" % (what, json.dumps(value, ensure_ascii=False)))
    if isinstance(value, (int, float)):
        out = float(value)
    else:
        text = _INVISIBLE.sub("", to_ascii_digits(value)).replace("\u00a0", " ").strip().lower()
        words = sorted(_CURRENCIES + ([str(currency).lower()] if currency else []), key=len, reverse=True)
        cur = "|".join(re.escape(w) for w in words)
        m = re.match(r"^(?:%s)?\s*([+-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+))\s*(%%|٪|(?:%s))?$" % (cur, cur), text)
        if not m:
            raise Fail("%s: «%s» مو رقم. اكتبه رقم بس، مثل 89 أو ٨٩." % (what, value))
        digits, tail = m.group(1), m.group(2)
        if "," in digits and not re.match(r"^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$", digits):
            raise Fail("%s: «%s» مو واضح. الكسر اكتبه بنقطة، مثل 4.5، والألوف مثل 1,200." % (what, value))
        out = float(digits.replace(",", ""))
        if tail in ("%", "٪"):
            if not percent:
                raise Fail("%s: «%s» نسبة، والمطلوب مبلغ. احسبها واكتب المبلغ نفسه." % (what, value))
            out /= 100.0
    if math.isnan(out) or math.isinf(out):
        raise Fail("%s لازم يكون رقم حقيقي." % what)
    if out < 0 and not negative:
        raise Fail("%s ما يصير بالسالب (%s)." % (what, value))
    return out


# ── الأرقام: عرض ─────────────────────────────────────────────────────────────
def digits(text):
    """يحوّل الأرقام داخل نص جاهز إلى أرقام عربية، ويترك الباقي مثل ما هو."""
    return str(text).translate(str.maketrans("0123456789", "٠١٢٣٤٥٦٧٨٩"))


def num(value, dec=None):
    """١٢٣٤٫٥ تنعرض ١٬٢٣٤٫٥. بدون dec: خانتين كحد أقصى وبدون أصفار زايدة."""
    s = "{:,.{d}f}".format(value, d=2 if dec is None else dec)
    if dec is None and "." in s:
        s = s.rstrip("0").rstrip(".")
    if s in ("-0", "-0.0", "-0.00"):
        s = s[1:]
    return s.translate(_ARABIC)


def money(value, currency=CURRENCY, dec=None):
    return "%s %s" % (num(value, dec), currency)


def gain(value, currency=CURRENCY):
    """ربح أو خسارة بالكلمة، لأن علامة السالب تضيع في النص العربي."""
    v = round(value)
    if v == 0:
        return "صفر"
    return "%s %s" % ("ربح" if v > 0 else "خسارة", money(abs(v), currency, 0))


def pct(value, dec=0):
    v = value * 100
    return ("سالب " if round(v, dec) < 0 else "") + num(abs(v), dec) + "٪"


def count(n, one, two, few, fem=False):
    """العدد مع المعدود: عميل واحد، عميلين، ٣ عملاء، ٢٠ عميل."""
    n = int(n)
    if n == 0:
        return "ولا %s" % one
    if n == 1:
        return "%s %s" % (one, "وحدة" if fem else "واحد")
    if n == 2:
        return two
    return "%s %s" % (num(n, 0), few if 3 <= n % 100 <= 10 else one)


def customers(n):
    return count(n, "عميل", "عميلين", "عملاء")


# ── الملفات ──────────────────────────────────────────────────────────────────
def decode(raw):
    """يفك أي ملف نصي: UTF-8، أو UTF-16 من باور شل، أو ويندوز عربي من Excel القديم."""
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16", errors="replace")
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("cp1256", errors="replace")


def read_text(path, what="الملف"):
    try:
        with open(path, "rb") as fh:
            return decode(fh.read())
    except FileNotFoundError:
        raise Fail("ما لقيت %s: %s" % (what, path))
    except (IsADirectoryError, PermissionError):
        raise Fail("ما قدرت أفتح %s: %s" % (what, path))


def ascii_outside_strings(text):
    """داخل JSON: أرقام عربية بدون علامات تنصيص (السعر: ٨٩) تصير مقروءة. النصوص ما تتغير."""
    out, inside, escaped = [], False, False
    table = dict(_ASCII)
    table.update({ord("٫"): ".", ord("٬"): "", ord("،"): ","})
    for ch in text:
        if inside:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                inside = False
        else:
            if ch == '"':
                inside = True
            out.append(table.get(ord(ch), ch))
    return "".join(out)


def _no_constant(name):
    raise Fail("فيه قيمة مو رقم (%s). اكتب رقم حقيقي أو احذف الحقل." % name)


def parse_json(text, what="الملف"):
    try:
        return json.loads(ascii_outside_strings(text), parse_constant=_no_constant)
    except json.JSONDecodeError as e:
        hint = "شف الفاصلة والأقواس في هذا المكان."
        if "“" in text or "”" in text:
            hint = "فيه علامات تنصيص مائلة “ ”، بدّلها بالعادية \"."
        raise Fail("%s مكسور عند السطر %s. %s" % (what, num(e.lineno, 0), hint))


def read_json(path, what="الملف"):
    return parse_json(read_text(path, what), "%s (%s)" % (what, os.path.basename(str(path))))


def write_text(path, text):
    folder = os.path.dirname(os.path.abspath(path))
    try:
        os.makedirs(folder, exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
    except OSError:
        raise Fail("ما قدرت أكتب في: %s. اشتغل في مجلد تقدر تكتب فيه، مو داخل مجلد المهارة." % path)


def write_json(path, obj):
    write_text(path, json.dumps(obj, indent=1, ensure_ascii=False) + "\n")


# ── سطر الأوامر ──────────────────────────────────────────────────────────────
_ARG_ERRORS = [
    (r"the following arguments are required: (.+)", "الأمر ناقص: %s"),
    (r"one of the arguments (.+) is required", "اختر واحد من: %s"),
    (r"unrecognized arguments: (.+)", "ما أعرف هذا الخيار: %s"),
    (r"argument (.+?): invalid choice: (.+?) \(choose from (.+)\)", "%s: ما أعرف %s. الاختيارات: %s"),
    (r"argument (.+?): expected (?:one|at least one) argument", "الخيار %s يحتاج قيمة بعده"),
    (r"argument (.+?): not allowed with argument (.+)", "لا تستخدم %s مع %s"),
    (r"argument (.+?): (.+)", "%s: %s"),
]


class Args(argparse.ArgumentParser):
    """قارئ الأوامر، ورسائله وشرحه بالعربي."""
    guide = ""

    def __init__(self, *a, **k):
        k.setdefault("allow_abbrev", False)
        super().__init__(*a, **k)

    def format_help(self):
        return Args.guide.strip() + "\n"

    format_usage = format_help

    def error(self, message):
        for pattern, text in _ARG_ERRORS:
            m = re.match(pattern + "$", message)
            if m:
                message = text % m.groups()
                break
        else:
            message = "الأمر مو مكتوب صح"
        raise Fail("%s. للشرح شغّل نفس الأداة مع --help." % message)


def arg_number(what, percent=False):
    """نوع لخيارات سطر الأوامر: يقبل ٨٩ و 89 و ٢٥٪."""
    def convert(text):
        try:
            return parse_number(text, what, percent=percent)
        except Fail as e:
            raise argparse.ArgumentTypeError(str(e).rstrip("."))
    return convert


def arg_int(what, low=1, high=None):
    def convert(text):
        v = arg_number(what)(text)
        if v != int(v) or v < low or (high is not None and v > high):
            limits = "من %s%s" % (num(low, 0), " إلى %s" % num(high, 0) if high is not None else " وفوق")
            raise argparse.ArgumentTypeError("%s لازم يكون رقم صحيح %s" % (what, limits))
        return int(v)
    return convert


def setup_io():
    """كل اللي ينطبع UTF-8. بدونها ويندوز العربي يطبع بترميز ثاني ويخرب النص."""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except (ValueError, OSError):
                pass


def run(body, argv=None):
    """يشغّل الأداة: الأخطاء المعروفة تطلع سطر واحد بالعربي ورمز خروج 2."""
    setup_io()
    try:
        return body(argv) or 0
    except Fail as e:
        print("خطأ: %s" % e, file=sys.stderr)
        return 2
    except OSError as e:
        print("خطأ: ما قدرت أقرا أو أكتب ملف: %s" % (e.filename or ""), file=sys.stderr)
        return 2
