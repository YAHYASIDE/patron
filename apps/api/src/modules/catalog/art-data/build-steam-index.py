#!/usr/bin/env python3
"""إنشاء الدليل من ملفّي JSON لأسماء Steam ومعرّفاتها (لا اتصالات بالشبكة)."""
import argparse
import collections
import hashlib
import json
import struct
import unicodedata
from pathlib import Path

def normalized(value):
    value = unicodedata.normalize("NFKC", value.replace("™", "").replace("®", "").replace("©", "")).lower()
    return " ".join("".join(c if unicodedata.category(c)[0] in "LN" else " " for c in value).split())

parser = argparse.ArgumentParser()
parser.add_argument("catalogues", nargs="+", type=Path)
parser.add_argument("--output", type=Path, default=Path(__file__).with_name("steam-index.bin"))
args = parser.parse_args()
ids = collections.defaultdict(set)
for file in args.catalogues:
    for row in json.loads(file.read_text(encoding="utf-8")):
        name, appid = normalized(row["name"]), row["appid"]
        if name and isinstance(appid, int) and 0 < appid < 2**32:
            ids[hashlib.sha256(name.encode()).digest()[:12]].add(appid)
data = b"".join(key + struct.pack(">I", next(iter(values))) for key, values in sorted(ids.items()) if len(values) == 1)
args.output.write_bytes(data)
print(f"{len(data) // 16} matches")
