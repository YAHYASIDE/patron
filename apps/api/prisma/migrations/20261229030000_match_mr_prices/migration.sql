-- مجاراة أرخص أسعار السوق الموريتاني (طلب المالك، 29 ديسمبر 2026): السعر الجديد أقل من أرخص منافس بأوقية واحدة،
-- ولا ينزل أبدًا تحت التكلفة الفعلية + أدنى هامش (5% أو إعداد مراقبة الأسعار إن كان أعلى). خفض فقط، ولا رفع.
-- لا يمسّ: سعرًا جمّده المالك أو حدّد له هامشًا، ولا منتجًا عليه خصم أو سعر أوقية ثابت، ولا منتجًا بلا مورّد مفعّل.
-- تعديل لمرة واحدة، والأسعار تبقى قابلة للتغيير من لوحة الإدارة، والسعر السابق محفوظ في سجل التدقيق.
DO $$
DECLARE
  k numeric;
  margin numeric;
  target record;
  item record;
  cost numeric;
  current_mru numeric;
  new_mru numeric;
  new_usd numeric;
  done jsonb := '[]'::jsonb;
BEGIN
  -- سعر صرف الأوقية الساري مع هامش الصرف، كما يحسبه المتجر
  SELECT rate INTO k FROM fx_rates
  WHERE "baseCurrency" = 'USD' AND "quoteCurrency" = 'MRU' AND "isActive" AND "effectiveAt" <= now()
    AND ("expiresAt" IS NULL OR "expiresAt" > now())
  ORDER BY "effectiveAt" DESC LIMIT 1;
  IF k IS NULL THEN RETURN; END IF;
  k := k * (1 + COALESCE((SELECT (value #>> '{}')::numeric FROM system_settings
    WHERE key = 'currency.fx_markup_percent' AND jsonb_typeof(value) = 'number'), 0) / 100);
  margin := GREATEST(5, COALESCE((SELECT (value ->> 'minMarginPercent')::numeric FROM system_settings
    WHERE key = 'supplier.price_watch' AND jsonb_typeof(value -> 'minMarginPercent') = 'number'), 5));

  FOR target IN
    SELECT * FROM (VALUES
      -- فري فاير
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
      -- ببجي: شدات
      ('TOP-PUBG-60', 46),
      ('BF-TU-BC21987F2D', 1110),
      ('BF-TU-CC02C58280', 2196),
      ('BF-TU-820A72B84F', 4291),
      ('GD-87290', 674),
      ('GD-86323', 898),
      ('GD-86326', 1572),
      ('GD-86329', 3368),
      ('GD-86332', 6735),
      -- ببجي: باقات
      ('BF-TU-5C43BBDC7A', 44),
      ('BF-TU-2E8743C08A', 46),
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
      -- بلايستيشن أمريكا
      ('GD-17830', 53),
      ('GD-61739', 99),
      ('GD-16785', 150),
      ('GD-17831', 200),
      ('GD-17832', 250),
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

    -- أعلى تكلفة بين المرجعية وروابط المورّدين المفعّلة، فلا يخسر البيع عند التحويل لمورّد احتياطي
    SELECT GREATEST(item."costPrice", MAX(pp."providerCost")) INTO cost
    FROM product_providers pp JOIN providers p ON p.id = pp."providerId"
    WHERE pp."productId" = item.id AND pp."isActive" AND p."isActive"
    HAVING COUNT(*) > 0;
    CONTINUE WHEN cost IS NULL;

    current_mru := ROUND(item."sellPrice" * k);
    new_mru := GREATEST(target.theirs - 1, CEIL(cost * (1 + margin / 100) * k));
    CONTINUE WHEN new_mru >= current_mru;
    new_usd := ROUND(new_mru / k, 4);

    UPDATE products SET "sellPrice" = new_usd, "updatedAt" = now() WHERE id = item.id;
    INSERT INTO audit_logs (id, action, "entityType", "entityId", before, after)
    VALUES (gen_random_uuid(), 'catalog.match_mr_prices', 'Product', item.id,
      jsonb_build_object('sku', item.sku, 'sellPrice', item."sellPrice", 'mru', current_mru),
      jsonb_build_object('sku', item.sku, 'sellPrice', new_usd, 'mru', new_mru, 'competitorMru', target.theirs));
    done := done || jsonb_build_array(item.sku);
  END LOOP;

  IF jsonb_array_length(done) > 0 THEN
    INSERT INTO system_settings (key, value, "group", "updatedAt")
    VALUES ('catalog.match_mr_prices.v1', jsonb_build_object('appliedAt', now(), 'skus', done), 'catalog', now())
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;
