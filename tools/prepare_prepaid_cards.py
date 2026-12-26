"""تحضير عروض بطاقات الدفع من تصدير أسعار PATRON (CSV أو CSV.gz).

لا اتصال بمورد، لا شراء، لا كتابة في قاعدة البيانات. الناتج قائمة مراجعة فقط.
تشغيل: python3 prepare_prepaid_cards.py supplier-prices.csv.gz cards-review.jsonl
اختبار: python3 prepare_prepaid_cards.py --self-test
"""
from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import unittest
from collections import Counter
from decimal import Decimal, InvalidOperation, ROUND_CEILING
from pathlib import Path

SUPPLIERS = {"GamesDrop", "Reloadly", "Bulk Epin", "FazerCards"}
NETWORKS = re.compile(r"\b(visa|master\s*card|american express|amex)\b", re.I)
EXCLUDED = re.compile(
    r"\b(onlyfans|fansly|chaturbate|stripchat|camsoda|myfreecams|nutaku|frekkem\S*|dating|adult|xxx|porn\S*|escort|"
    r"binance|crypto|bitcoin|btc|eth|usdt|sol|doge|coinbase|kraken|bybit|okx|kucoin|"
    r"paypal|skrill|neteller|payeer|advcash|perfect money|volet|payz|paysafe\S*|fasapay|epay|"
    r"luxon|capitalist|bank transfer|sepa|wise|revolut|venmo|cash app|voltpay|paysera|"
    r"safetypay|papara|dana|gopay|linkaja|ovo|shopeepay|webmoney|western union|gift me crypto|digizani|casino|gambling)\b", re.I
)
HEADERS = (
    "المورد", "معرّف العرض عند المورد", "اسم المنتج", "الفئة", "القيمة (المبلغ والعملة)",
    "الدولة", "المنطقة", "سعر الشراء بالدولار", "الرسوم بالدولار", "نسبة الرسوم",
    "التوفر", "نوع التسليم", "مصدر السعر", "تاريخ تحديث السعر", "منتجنا المرتبط", "ملاحظات",
)
FACE = re.compile(r"^(\d+(?:\.\d+)?)(?:[–-](\d+(?:\.\d+)?))?\s+([A-Z]{3})$")
SAFE_ID = re.compile(r"^[A-Za-z0-9:_./-]{1,150}$")


def decimal(value: str) -> Decimal | None:
    try:
        result = Decimal(value)
        return result if result.is_finite() and result >= 0 else None
    except (InvalidOperation, ValueError):
        return None


def network(name: str) -> str:
    match = NETWORKS.search(name)
    if not match:
        return ""
    value = re.sub(r"\s+", "", match.group(1).lower())
    return {"visa": "Visa", "mastercard": "Mastercard",
            "americanexpress": "American Express", "amex": "American Express"}[value]


def scan(source, emit):
    """قراءة متدفقة تدعم الفواصل والتنصيص والأسطر داخل الخلايا؛ لا تحمل الكتالوج كله."""
    reader = csv.DictReader(source, strict=True)
    if reader.fieldnames != list(HEADERS):
        raise ValueError("رأس الملف غير مطابق لتصدير PATRON.")
    counts = Counter()
    seen = set()
    for row in reader:
        counts["scanned"] += 1
        if None in row or any(v is None for v in row.values()):
            raise ValueError(f"صف غير مكتمل قرب السطر {reader.line_num}.")
        supplier, offer_id, name, category, value, country, region, cost, fee, percent, available, delivery, price_source, priced_at, linked, notes = (row[k].strip() for k in HEADERS)
        card_network = network(name)
        if not card_network:
            continue
        counts["network_matches"] += 1
        if supplier not in SUPPLIERS or EXCLUDED.search(name) or EXCLUDED.search(category):
            counts["excluded"] += 1
            continue
        if delivery != "رمز" or not SAFE_ID.fullmatch(offer_id):
            counts["unsupported"] += 1
            continue
        face = FACE.fullmatch(value)
        first = decimal(face[1]) if face else None
        last = decimal(face[2]) if face and face[2] else None
        if not face or first is None or first <= 0 or (face[2] and (last is None or last < first)):
            counts["unknown_face"] += 1
            continue
        # المدى عرض واحد؛ سعره لأدنى قيمة فقط. لا نخترع سعرًا لأي فئة.
        denom = str(first.normalize()) + (f"-{last.normalize()}" if last is not None else "")
        identity = (supplier, offer_id, denom, face[3])
        if identity in seen:
            counts["duplicate"] += 1
            continue
        seen.add(identity)
        reasons = ["resale_unverified", "issuer_eligibility_unverified", "issuer_fees_unverified", "live_quote_required", "delivery_verification_required"]
        purchase_cost = decimal(cost)
        if purchase_cost is None or purchase_cost <= 0:
            reasons.append("unknown_cost")
        if available != "متوفر":
            reasons.append("unavailable_in_snapshot")
        if linked:
            reasons.append("already_linked_in_snapshot")
        if last is not None:
            reasons.append("variable_amount")
        if "التفعيل في MR: محظور" in notes:
            reasons.append("supplier_reports_mr_blocked")
        elif "التفعيل في MR: مسموح" in notes:
            counts["supplier_reports_mr_allowed"] += 1
        else:
            reasons.append("supplier_mr_compatibility_unconfirmed")
        # أسعار التصدير تكلفة تاريخية، لا تُضاف إليها الرسوم المعروضة ثانية.
        # هامش 10% تقديري للفئة الثابتة فقط ولن يُستعمل للبيع تلقائيًا.
        suggested = None
        if purchase_cost is not None and purchase_cost > 0 and last is None:
            suggested = str((purchase_cost * Decimal("1.10")).quantize(Decimal("0.01"), rounding=ROUND_CEILING))
        key = hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
        emit({
            "draftKey": key, "supplier": supplier, "offerId": offer_id,
            "name": name, "network": card_network, "category": category,
            "face": str(first), "faceMax": str(last) if last is not None else None,
            "faceCurrency": face[3], "country": country or None, "region": region or None,
            "snapshotCostUsd": str(purchase_cost) if purchase_cost is not None else None,
            "snapshotFeeUsd": str(decimal(fee)) if decimal(fee) is not None else None,
            "snapshotFeePercent": str(decimal(percent)) if decimal(percent) is not None else None,
            "suggestedSellUsd": suggested, "pricedAt": priced_at, "priceSource": price_source,
            "availableInSnapshot": available == "متوفر", "delivery": delivery,
            "linkedInSnapshot": linked or None, "supplierNotes": notes or None,
            "isActive": False, "reviewRequired": True, "reviewReasons": reasons,
        })
        counts["candidates"] += 1
        counts["supplier:" + supplier] += 1
        counts["network:" + card_network] += 1
        counts["linked" if linked else "unlinked"] += 1
        if last is not None:
            counts["variable"] += 1
    return dict(counts)


class IntakeTests(unittest.TestCase):
    def test_stream_and_gates(self):
        buffer = io.StringIO()
        w = csv.writer(buffer)
        w.writerow(HEADERS)
        base = ["GamesDrop", "123", "Rewarble MasterCard, \"Gift\"\nVoucher", "بطاقات هدايا",
                "25 USD", "", "Global", "28.02", "0.2", "0", "متوفر", "رمز", "حي من API",
                "2026-12-19", "", "التفعيل في MR: مسموح"]
        w.writerow(base)
        w.writerow(base)
        w.writerow([*base[:2], "Visa to PayPal", *base[3:]])
        w.writerow([*base[:2], "Visage gift card", *base[3:]])
        w.writerow([*base[:2], "Mastercard", *base[3:4], "50 USD", *base[5:]])
        w.writerow([*base[:2], "Mastercard", *base[3:4], "5–100 USD", *base[5:]])
        buffer.seek(0)
        rows = []
        stats = scan(buffer, rows.append)
        self.assertEqual(stats["candidates"], 3)
        self.assertEqual(stats["duplicate"], 1)
        self.assertEqual(stats["excluded"], 1)
        self.assertEqual(rows[0]["name"], base[2])
        self.assertEqual(rows[0]["suggestedSellUsd"], "30.83")
        self.assertTrue(all(not r["isActive"] and r["reviewRequired"] for r in rows))
        self.assertIsNone(rows[2]["suggestedSellUsd"])
        self.assertEqual(len({r["draftKey"] for r in rows}), 3)
        self.assertIn("resale_unverified", rows[0]["reviewReasons"])

    def test_reject_wrong_header(self):
        with self.assertRaises(ValueError):
            scan(io.StringIO("bad,header\n"), lambda _: None)


def main():
    if sys.argv[1:] == ["--self-test"]:
        unittest.main(argv=[sys.argv[0]])
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve() or args.output.exists():
        parser.error("اختر ملف ناتج جديدًا؛ لن نستبدل ملفات موجودة.")
    opener = gzip.open if args.source.suffix == ".gz" else open
    csv.field_size_limit(1_000_000)
    temp = None
    try:
        with opener(args.source, "rt", encoding="utf-8-sig", newline="") as src:
            with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=args.output.parent, delete=False) as out:
                temp = Path(out.name)
                result = scan(src, lambda r: out.write(json.dumps(r, ensure_ascii=False) + "\n"))
        # الرابط الصلب يرفض استبدال أي ملف ظهر أثناء التحضير.
        os.link(temp, args.output)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
