"""يجمع تقرير المختبِر وصوره وأخطاء الخادم، ويشفّرها ويطبعها في سجلّ التشغيل.
الاستعمال: pack.py <results_dir> <persona> <api_log> <public_key>"""
import base64
import io
import os
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

results, persona, api_log, public_key = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]), sys.argv[4]


def add(tar, name, data):
    info = tarfile.TarInfo(name)
    info.size = len(data)
    tar.addfile(info, io.BytesIO(data))


buffer = io.BytesIO()
with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
    files = [p for p in sorted(results.rglob("*")) if p.is_file() and not p.is_symlink()] if results.exists() else []
    for path in files:
        name = str(path.relative_to(results))
        if path.name in ("report.md", "findings.json", "agent-output.json", "agent-errors.txt"):
            add(tar, name, path.read_bytes()[-200_000:])
    from PIL import Image

    for path in [p for p in files if p.suffix == ".png"][:60]:
        try:
            image = Image.open(path).convert("RGB")
        except OSError:  # صورة تالفة لا تُضيّع التقرير كله
            continue
        image.thumbnail((360, 900))
        out = io.BytesIO()
        image.save(out, "JPEG", quality=55)
        add(tar, str(path.relative_to(results).with_suffix(".jpg")), out.getvalue())
    if api_log.exists():
        lines = api_log.read_text(errors="replace").splitlines()
        bad = [line for line in lines if "ERROR" in line or '"level":50' in line or '"statusCode":500' in line]
        add(tar, "server-errors.log", "\n".join(bad[-300:]).encode())

with tempfile.TemporaryDirectory() as tmp:
    plain, secret = os.path.join(tmp, "r.tgz"), os.path.join(tmp, "pass")
    Path(plain).write_bytes(buffer.getvalue())
    Path(secret).write_text(base64.b64encode(os.urandom(32)).decode())
    subprocess.run(["openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-salt", "-in", plain, "-out", plain + ".enc",
                    "-pass", "file:" + secret], check=True)
    key = subprocess.run(["openssl", "pkeyutl", "-encrypt", "-pubin", "-inkey", public_key, "-pkeyopt",
                          "rsa_padding_mode:oaep", "-in", secret], check=True, capture_output=True).stdout
    data = base64.b64encode(Path(plain + ".enc").read_bytes()).decode()

print(f"PATRON-PERSONA {persona}")
print("PATRON-KEY " + base64.b64encode(key).decode())
for i in range(0, len(data), 200):
    print("PATRON-DATA " + data[i:i + 200])
