"""جولة آلية على تطبيق الإدارة بلا Claude ولا رمز: تدخل، وتفتح كل الشاشات، وتلتقط صورها،
وتجمع أخطاء Flutter والانهيارات. الإعدادات (الخط، الوضع الداكن، الشبكة) من متغيرات الشخصية."""
import os
import re
import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path

APP = os.environ["APP_ID"]
PERSONA = os.environ["PERSONA"]
PASSWORD = os.environ["SEED_ADMIN_PASSWORD"]
OUT = Path("results") / PERSONA
OUT.mkdir(parents=True, exist_ok=True)
NOTES, SHOT = [], [0]


def adb(*args, timeout=90):
    try:
        return subprocess.run(["adb", *args], capture_output=True, timeout=timeout).stdout
    except subprocess.TimeoutExpired:
        NOTES.append(f"انتهت مهلة adb: {' '.join(args[:4])}")
        return b""


def sh(command, timeout=90):
    return adb("shell", command, timeout=timeout).decode(errors="replace")


def note(text):
    NOTES.append(f"[{SHOT[0]:02d}] {text}")


def nodes():
    raw = adb("exec-out", "uiautomator", "dump", "/dev/tty").decode(errors="replace")
    start, end = raw.find("<?xml"), raw.rfind("</hierarchy>")
    if start < 0 or end < 0:
        return []
    return list(ET.fromstring(raw[start : end + 12].encode()).iter("node"))


def said(node):
    return f"{node.get('text', '')} {node.get('content-desc', '')} {node.get('hint', '')}"


def centre(node):
    x1, y1, x2, y2 = map(int, re.findall(r"-?\d+", node.get("bounds")))
    return (x1 + x2) // 2, (y1 + y2) // 2


def tap_node(node, wait=2.0):
    x, y = centre(node)
    sh(f"input tap {x} {y}")
    time.sleep(wait)


def find(text, seconds=8, exact=False):
    end = time.time() + seconds
    while True:
        for node in nodes():
            labels = [node.get("text", ""), node.get("content-desc", "")]
            if (text in labels) if exact else any(text in label for label in labels):
                return node
        if time.time() > end:
            return None
        time.sleep(1)


def tap(text, wait=2.0, **kw):
    node = find(text, **kw)
    if node is None:
        note(f"لم أجد: {text}")
        return False
    tap_node(node, wait)
    return True


def shot(label):
    SHOT[0] += 1
    for _ in range(3):  # المحاكي يعيد أحيانًا صورة ناقصة
        png = adb("exec-out", "screencap", "-p")
        if png.startswith(b"\x89PNG") and png.endswith(b"IEND\xaeB`\x82"):
            (OUT / f"{SHOT[0]:02d}.png").write_bytes(png)
            break
        time.sleep(2)
    else:
        NOTES.append(f"تعذر التقاط الصورة {SHOT[0]:02d}")
    NOTES.append(f"- صورة {SHOT[0]:02d}: {label}")


def size():
    w, h = map(int, re.findall(r"(\d+)x(\d+)", sh("wm size"))[-1])
    rotated = sh("settings get system user_rotation").strip() in ("1", "3")
    return (h, w) if rotated else (w, h)


def swipe(up=True):
    w, h = size()
    a, b = (int(h * 0.75), int(h * 0.3)) if up else (int(h * 0.3), int(h * 0.8))
    sh(f"input swipe {w // 2} {a} {w // 2} {b} 300")
    time.sleep(1.2)


def scroll_through(label, limit=8):
    shot(label)
    before = [said(n) + n.get("bounds", "") for n in nodes()]
    for i in range(limit):
        swipe()
        after = [said(n) + n.get("bounds", "") for n in nodes()]
        if after == before:
            break
        before = after
        shot(f"{label} (تمرير {i + 1})")
    for _ in range(limit):
        swipe(up=False)


def launch():
    sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
    time.sleep(8)
    for _ in range(3):  # نوافذ المحاكي نفسه («لا يستجيب») تغطي التطبيق
        if find("responding", 1) is None:
            break
        tap("Wait", 5)


def fields():
    return [n for n in nodes() if n.get("class", "").endswith("EditText")]


def fill(index, text):
    found = fields()
    if len(found) <= index:
        note(f"حقل رقم {index + 1} غير موجود")
        return
    tap_node(found[index], 1)
    sh("input keyevent KEYCODE_MOVE_END " + " ".join(["67"] * 45))
    sh(f"input text '{text}'")
    time.sleep(0.5)


def hide_keyboard():
    if "mInputShown=true" in sh("dumpsys input_method"):
        sh("input keyevent KEYCODE_BACK")
        time.sleep(1)


def login():
    if find("دخول", 60, exact=True) is None:
        shot("لم تظهر شاشة الدخول")
        return False
    shot("شاشة الدخول")
    tap("دخول", exact=True)
    shot("دخول بحقول فارغة")
    fill(0, "admin@patron.io")
    fill(1, "wrong-password-1")
    hide_keyboard()
    tap("دخول", 6, exact=True)
    shot("كلمة مرور خاطئة")
    fill(1, PASSWORD)
    hide_keyboard()
    tap("دخول", 6, exact=True)
    if find("السماح بالإشعارات", 30):
        shot("طلب السماح بالإشعارات")
        tap("لاحقًا")
    return find("الرئيسية", 30) is not None


def tabs(suffix=""):
    for tab in ("الرئيسية", "إشعارات البنك", "الإعدادات"):
        if tap(tab, 4):
            scroll_through(f"{tab}{suffix}")


def walk():
    if not login():
        shot("فشل الدخول")
        note("توقفت الجولة: لم أصل إلى الرئيسية")
        return
    tabs()
    if tap("إشعارات البنك", 3):
        node = find("MRU", 5)
        if node is not None:
            tap_node(node, 3)
            scroll_through("تفاصيل أول إشعار بنك", 3)
            if find("الإعدادات", 2) is None:
                sh("input keyevent KEYCODE_BACK")
                time.sleep(2)
    if tap("الإعدادات", 3):
        for row, label in (("قراءة إشعارات البنك", "قراءة إشعارات البنك"), ("عناوين الخادم", "عناوين الخادم")):
            for _ in range(5):
                if find(row, 1):
                    break
                swipe()
            if tap(row, 3):
                scroll_through(label, 3)
                if label == "عناوين الخادم":
                    fill(0, "abc")
                    hide_keyboard()
                    tap("حفظ", 2, exact=True)
                    shot("حفظ عنوان خادم خاطئ")
                sh("input keyevent KEYCODE_BACK")
                time.sleep(2)
                if find("الإعدادات", 2) is None:  # الرجوع الأول أغلق لوحة المفاتيح فقط
                    sh("input keyevent KEYCODE_BACK")
                    time.sleep(2)
        for _ in range(5):
            swipe(up=False)
        for _ in range(5):
            if find("تسجيل الخروج", 1):
                break
            swipe()
        if tap("تسجيل الخروج", 2):
            shot("تأكيد تسجيل الخروج")
            tap("إلغاء", 2, exact=True)
        for _ in range(5):
            swipe(up=False)
    # التدوير
    sh("settings put system accelerometer_rotation 0; settings put system user_rotation 1")
    time.sleep(3)
    tabs(" (بالعرض)")
    sh("settings put system user_rotation 0")
    time.sleep(3)
    # انقطاع الشبكة
    sh("cmd connectivity airplane-mode enable; svc wifi disable; svc data disable")  # svc للإصدارات القديمة
    time.sleep(3)
    for tab in ("الرئيسية", "إشعارات البنك"):
        if tap(tab, 3):
            tap("تحديث", 8)
            shot(f"{tab} بلا شبكة")
    sh("cmd connectivity airplane-mode disable; svc wifi enable; svc data enable")
    time.sleep(8)
    if tap("الرئيسية", 3):
        tap("تحديث", 6)
        shot("بعد رجوع الشبكة")
    # شاشة القفل
    sh("locksettings set-pin 1234")
    sh(f"am force-stop {APP}")
    launch()
    shot("فتح التطبيق بعد وضع رمز للهاتف")
    sh("input text 1234; input keyevent KEYCODE_ENTER")
    time.sleep(5)
    shot("بعد إدخال رمز الهاتف")
    sh("locksettings clear --old 1234")


def problems(tag):
    log = adb("logcat", "-d", "-v", "brief", timeout=120).decode(errors="replace").splitlines()
    wanted = re.compile(r"overflowed by|FATAL EXCEPTION|ANR in |Unhandled Exception|EXCEPTION CAUGHT|══╡|E/flutter|E/AndroidRuntime")
    hits = []
    for i, line in enumerate(log):
        if wanted.search(line):
            hits.extend(log[i : i + 3])
    unique = list(dict.fromkeys(re.sub(r"\(\s*\d+\)", "", line)[:300] for line in hits))
    return [f"## أخطاء التطبيق أثناء {tag}: {len(unique)} سطرًا"] + unique[:80]


adb("wait-for-device")
for host in os.environ.get("BLOCK_HOSTS", "").split():
    ip = re.search(r"\(([\d.]+)\)", sh(f"ping -c 1 -W 2 {host} 2>&1 | head -1"))
    if ip and ip.group(1) != "0.0.0.0" and not ip.group(1).startswith("127."):
        raise SystemExit(f"{host} reachable from the emulator: aborting")
adb("install", "-r", "-g", "app.apk", timeout=300)
sh("settings put global hide_error_dialogs 1")  # الانهيارات تبقى في السجل
time.sleep(20)  # يهدأ المحاكي بعد إقلاعه
sh(f"settings put system font_scale {os.environ.get('FONT_SCALE') or '1.0'}")
if os.environ.get("THEME") == "dark":
    sh("cmd uimode night yes")
if os.environ.get("NETWORK") in ("slow", "flaky"):
    adb("emu", "network", "speed", "edge")
    adb("emu", "network", "delay", "edge" if os.environ["NETWORK"] == "slow" else "500:3000")
adb("logcat", "-c")
launch()
report = [f"# {PERSONA}: {os.environ.get('DEVICE', '')}، خط ×{os.environ.get('FONT_SCALE', '1.0')}"]
try:
    walk()
except Exception as error:  # الجولة لا تضيع: ما التُقط يُرسل
    note(f"تعطل السيناريو: {type(error).__name__}: {error}")
report += problems("الجولة")
# ضغط عشوائي للبحث عن الانهيارات
adb("logcat", "-c")
sh("cmd connectivity airplane-mode disable")
launch()
monkey = sh(f"monkey -p {APP} --pct-syskeys 0 --pct-appswitch 2 --throttle 150 -s 42 -v 1500", timeout=600)
report.append("## الضغط العشوائي (1500 حدث)")
report += [line[:300] for line in monkey.splitlines() if re.search(r"CRASH|ANR|Exception|aborted|Monkey finished", line)][:30]
shot("بعد الضغط العشوائي")
report += problems("الضغط العشوائي")
report += ["## خطوات الجولة"] + NOTES
(OUT / "report.md").write_text("\n".join(report), encoding="utf-8")
print(f"walk: {SHOT[0]} screenshots")
