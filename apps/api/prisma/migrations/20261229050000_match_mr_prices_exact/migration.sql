-- مطابقة أرخص متجر محلي (طلب المالك، 29 ديسمبر 2026): سعرنا هو سعره نفسه بلا زيادة ولا نقصان، رفعًا أو خفضًا،
-- وكل أسعار الأوقية تنتهي بـ0 أو 5 (تقريب إلى الأعلى، ويُعدَّل من صفحة العملات في لوحة الإدارة).
-- الاستثناء الوحيد: لا بيع تحت التكلفة (أرضية: التكلفة + 1%). ولا يُمسّ سعر جمّده المالك أو حدّد له هامشًا أو خصمًا.
DO $$
DECLARE
  k numeric;
  target record;
  item record;
  current_mru numeric;
  new_mru numeric;
  new_usd numeric;
  done jsonb := '[]'::jsonb;
BEGIN
  UPDATE currencies SET "roundingStep" = 5, "roundingMode" = 'UP', "updatedAt" = now() WHERE code = 'MRU';

  SELECT rate INTO k FROM fx_rates
  WHERE "baseCurrency" = 'USD' AND "quoteCurrency" = 'MRU' AND "isActive" AND "effectiveAt" <= now()
    AND ("expiresAt" IS NULL OR "expiresAt" > now())
  ORDER BY "effectiveAt" DESC LIMIT 1;
  IF k IS NULL THEN RETURN; END IF;
  k := k * (1 + COALESCE((SELECT (value #>> '{}')::numeric FROM system_settings
    WHERE key = 'currency.fx_markup_percent' AND jsonb_typeof(value) = 'number'), 0) / 100);

  FOR target IN
    SELECT * FROM (VALUES
      -- فري فاير: الأرخص بين شنقيط وRimCarte
      ('BF-TU-F4E1B4A745', 47),
      ('TOP-FF-100', 47),
      ('BF-TU-D1B9CF6896', 94),
      ('TOP-FF-210', 94),
      ('BF-TU-701B1F5927', 237),
      ('TOP-FF-530', 237),
      ('BF-TU-BC995F9A99', 473),
      ('TOP-FF-1080', 473),
      ('BF-TU-A183CE108C', 938),
      ('TOP-FF-2200', 938),
      ('FF-MENA-341', 170),
      ('FF-MENA-462', 220),
      ('FF-MENA-814', 375),
      ('FF-MENA-1419', 660),
      ('FF-MENA-1771', 790),
      ('FF-MENA-4840', 2190),
      ('BF-TU-9E2B48339C', 100),
      ('BF-TU-B2CFC9A5C2', 330),
      -- ببجي: شحن مباشر
      ('TOP-PUBG-60', 46),
      ('BF-TU-DA58A5B6EA', 232),
      ('BF-TU-19FD18A99A', 463),
      ('GD-87290', 674),
      ('GD-86323', 898),
      ('BF-TU-BC21987F2D', 1110),
      ('GD-86326', 1572),
      ('BF-TU-CC02C58280', 2196),
      ('GD-86329', 3368),
      ('BF-TU-820A72B84F', 4291),
      ('GD-86332', 6735),
      ('GD-86322', 9244),
      ('GD-86324', 13662),
      ('GD-86327', 18488),
      -- ببجي: بطاقات كود
      ('GD-40', 45),
      ('GD-41', 225),
      ('GD-42', 449),
      ('GD-43', 1123),
      ('GD-44', 2245),
      ('GD-45', 4490),
      -- ببجي: باقات (Prime الشهر مستثنى: رقم المنافس فيه يبدو خطأ)
      ('BF-TU-5C43BBDC7A', 44),
      ('BF-TU-2E8743C08A', 46),
      ('BF-TU-BEE020CBED', 59),
      ('BF-TU-FBFA41566D', 131),
      ('BF-TU-1395ACF614', 131),
      ('BF-TU-2CB870506F', 134),
      ('BF-TU-CF5356199F', 222),
      ('BF-TU-95B8C94FF8', 232),
      ('BF-TU-25707863C3', 254),
      ('BF-TU-885CB316B4', 258),
      ('BF-TU-B68FB237D5', 430),
      ('BF-TU-758FCD1C9B', 464),
      ('BF-TU-C41E94666E', 508),
      ('BF-TU-C970853CF0', 516),
      ('BF-TU-5634DBB237', 1159),
      ('BF-TU-0D67DECD31', 1283),
      ('BF-TU-FB47D149F3', 2318),
      ('BF-TU-9EB18D204C', 2578),
      ('BF-TU-299A50A1E5', 4635),
      ('BF-TU-AADA6921C3', 5156),
      -- G-Coins
      ('KEY-STEAM-47106', 45),
      ('KEY-STEAM-19661', 217),
      ('KEY-STEAM-47107', 433),
      ('KEY-STEAM-47108', 1082),
      -- بلايستيشن
      ('GD-17830', 53),
      ('GD-61739', 99),
      ('GD-16785', 150),
      ('GD-17831', 200),
      ('GD-17832', 250),
      ('GD-16664', 469),
      ('GC-PSN-US-10', 469),
      ('GD-18733', 696),
      ('GD-16665', 928),
      ('GC-PSN-US-25', 1148),
      ('GD-16896', 1148),
      ('GD-61258', 1900),
      ('GC-PSN-US-50', 2295),
      ('GD-16650', 2295),
      ('GC-PSN-US-75', 3368),
      ('GD-18660', 3368),
      ('GC-PSN-US-100', 4590),
      ('GD-11', 4590),
      ('GD-18653', 4590),
      ('GD-61778', 6885),
      ('GD-60077', 9358),
      ('GD-45397', 11599),
      ('GD-60577', 650),
      ('GD-71498', 4800),
      -- نتفليكس أمريكا
      ('GD-71933', 729),
      ('GD-71934', 998),
      ('GC-NETFLIX-US-25', 1190),
      ('GD-71948', 1190),
      ('GD-386', 1422),
      ('GD-71947', 1422),
      ('GC-NETFLIX-US-50', 2425),
      ('GD-71969', 2425),
      ('GD-76191', 2874),
      ('GD-71954', 3592),
      ('GD-71957', 4790)
    ) AS t(sku, theirs)
  LOOP
    SELECT * INTO item FROM products WHERE sku = target.sku AND "deletedAt" IS NULL AND "isActive" AND currency = 'USD' FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    CONTINUE WHEN item."costPrice" <= 0 OR COALESCE(item."discountPercent", 0) > 0
      OR COALESCE(item.metadata, '{}'::jsonb) ?| ARRAY['priceLocked', 'marginPercent'];
    CONTINUE WHEN EXISTS (SELECT 1 FROM product_prices WHERE "productId" = item.id AND "currencyCode" = 'MRU' AND "isActive");

    current_mru := CEIL(ROUND(item."sellPrice" * k, 2) / 5) * 5;
    new_mru := GREATEST(CEIL(target.theirs / 5.0) * 5, CEIL(item."costPrice" * 1.01 * k / 5) * 5);
    -- يُقطع الدولار إلى أسفل عند الخانة الرابعة، فلا يقفز التقريب إلى الأعلى خمس أواقٍ زائدة
    new_usd := TRUNC(new_mru / k, 4);
    CONTINUE WHEN new_usd = item."sellPrice";

    UPDATE products SET "sellPrice" = new_usd, "updatedAt" = now() WHERE id = item.id;
    INSERT INTO audit_logs (id, action, "entityType", "entityId", before, after)
    VALUES (gen_random_uuid(), 'catalog.match_mr_exact', 'Product', item.id,
      jsonb_build_object('sku', item.sku, 'sellPrice', item."sellPrice", 'mru', current_mru),
      jsonb_build_object('sku', item.sku, 'sellPrice', new_usd, 'mru', new_mru, 'competitorMru', target.theirs));
    done := done || jsonb_build_array(item.sku);
  END LOOP;

  IF jsonb_array_length(done) > 0 THEN
    INSERT INTO system_settings (key, value, "group", "updatedAt")
    VALUES ('catalog.match_mr_exact.v1', jsonb_build_object('appliedAt', now(), 'skus', done), 'catalog', now())
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;
