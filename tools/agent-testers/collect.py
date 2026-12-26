"""يفكّ تقارير المختبرين من سجلّ التشغيل.
الاستعمال: collect.py <private_key> <out_dir> <job_log>..."""
import base64
import io
import re
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

private_key, out = sys.argv[1], Path(sys.argv[2])
for log in sys.argv[3:]:
    text = Path(log).read_text(errors="replace")
    persona = re.search(r"PATRON-PERSONA ([a-z0-9_-]+)", text)
    key = re.search(r"PATRON-KEY ([A-Za-z0-9+/=]+)", text)
    if not persona or not key:
        print(f"{log}: no report")
        continue
    data = "".join(re.findall(r"PATRON-DATA ([A-Za-z0-9+/=]+)", text))
    with tempfile.TemporaryDirectory() as tmp:
        enc = Path(tmp, "r.enc")
        enc.write_bytes(base64.b64decode(data))
        secret = Path(tmp, "pass")
        secret.write_bytes(subprocess.run(
            ["openssl", "pkeyutl", "-decrypt", "-inkey", private_key, "-pkeyopt", "rsa_padding_mode:oaep"],
            input=base64.b64decode(key.group(1)), check=True, capture_output=True).stdout)
        plain = subprocess.run(["openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-in", str(enc),
                                "-pass", f"file:{secret}"], check=True, capture_output=True).stdout
    target = out / persona.group(1)
    target.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(plain), mode="r:gz") as tar:
        tar.extractall(target, filter="data")
    print(f"{persona.group(1)}: {target}")
