-- قاعدة المالك (29 ديسمبر 2026): ما تبيعه المتاجر المحلية وليس عندنا يُضاف. هنا ما له مصدر تسليم:
-- (1) بطاقات أكواد ببجي الست كانت مخفية عند التوحيد: تعود باسم واضح «بطاقة كود»، بسعر يناسب أرخص منافس.
-- (2) مقادير فري فاير غير الموجودة: كل منها باقتان من الموجود، تسليم يدوي، بسعر مجموعهما.
-- لا خفض تحت التكلفة + أدنى هامش، ولا حذف.
DO $$
DECLARE
  k numeric;
  margin numeric;
  card record;
  item record;
  cost numeric;
  new_mru numeric;
  combo record;
  a record;
  b record;
  ff record;
  done jsonb := '[]'::jsonb;
BEGIN
  SELECT rate INTO k FROM fx_rates
  WHERE "baseCurrency" = 'USD' AND "quoteCurrency" = 'MRU' AND "isActive" AND "effectiveAt" <= now()
    AND ("expiresAt" IS NULL OR "expiresAt" > now())
  ORDER BY "effectiveAt" DESC LIMIT 1;
  k := k * (1 + COALESCE((SELECT (value #>> '{}')::numeric FROM system_settings
    WHERE key = 'currency.fx_markup_percent' AND jsonb_typeof(value) = 'number'), 0) / 100);
  margin := GREATEST(5, COALESCE((SELECT (value ->> 'minMarginPercent')::numeric FROM system_settings
    WHERE key = 'supplier.price_watch' AND jsonb_typeof(value -> 'minMarginPercent') = 'number'), 5));

  FOR card IN
    SELECT * FROM (VALUES ('GD-40', 45), ('GD-41', 225), ('GD-42', 449), ('GD-43', 1123), ('GD-44', 2245), ('GD-45', 4490))
      AS t(sku, theirs)
  LOOP
    -- ما أخفاه التوحيد وحده، وله مورّد مفعّل
    SELECT * INTO item FROM products
    WHERE sku = card.sku AND "deletedAt" IS NULL AND NOT "isActive" AND "nameEn" LIKE 'PUBG Mobile %'
      AND metadata ->> 'ownerHidden' = 'true' FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    SELECT GREATEST(item."costPrice", MAX(pp."providerCost")) INTO cost
    FROM product_providers pp JOIN providers p ON p.id = pp."providerId"
    WHERE pp."productId" = item.id AND pp."isActive" AND p."isActive"
    HAVING COUNT(*) > 0;
    CONTINUE WHEN cost IS NULL;

    UPDATE products SET "isActive" = true, metadata = metadata - 'ownerHidden',
      "nameAr" = "nameAr" || ' — بطاقة كود', "nameEn" = "nameEn" || ' — code card', "updatedAt" = now()
    WHERE id = item.id;

    IF k IS NOT NULL AND cost > 0 AND COALESCE(item."discountPercent", 0) = 0
      AND NOT item.metadata ?| ARRAY['priceLocked', 'marginPercent'] THEN
      new_mru := GREATEST(card.theirs - 1, CEIL(cost * (1 + margin / 100) * k));
      IF new_mru < ROUND(item."sellPrice" * k) THEN
        UPDATE products SET "sellPrice" = ROUND(new_mru / k, 4) WHERE id = item.id;
      END IF;
    END IF;
    done := done || jsonb_build_array(item.sku);
  END LOOP;

  SELECT g.id AS game_id, p."categoryId" AS category_id, p."imageUrl" AS image INTO ff
  FROM games g JOIN products p ON p."gameId" = g.id AND p.sku = 'TOP-FF-100'
  WHERE g.slug = 'free-fire';

  IF ff.game_id IS NOT NULL THEN
    FOR combo IN
      SELECT * FROM (VALUES
        (341, 'BF-TU-F4E1B4A745', 'BF-TU-D1B9CF6896'),
        (462, 'BF-TU-D1B9CF6896', 'BF-TU-D1B9CF6896'),
        (814, 'BF-TU-D1B9CF6896', 'BF-TU-701B1F5927'),
        (1419, 'BF-TU-D1B9CF6896', 'BF-TU-BC995F9A99'),
        (1771, 'BF-TU-701B1F5927', 'BF-TU-BC995F9A99'),
        (4840, 'BF-TU-A183CE108C', 'BF-TU-A183CE108C')
      ) AS t(diamonds, first_sku, second_sku)
    LOOP
      SELECT * INTO a FROM products WHERE sku = combo.first_sku AND "deletedAt" IS NULL AND "isActive" AND currency = 'USD';
      CONTINUE WHEN NOT FOUND;
      SELECT * INTO b FROM products WHERE sku = combo.second_sku AND "deletedAt" IS NULL AND "isActive" AND currency = 'USD';
      CONTINUE WHEN NOT FOUND;
      CONTINUE WHEN a."costPrice" <= 0 OR b."costPrice" <= 0;

      INSERT INTO products (id, sku, type, delivery, "nameAr", "nameEn", "imageUrl", "costPrice", "sellPrice", currency,
        "categoryId", "gameId", "sortOrder", metadata, "updatedAt")
      VALUES (gen_random_uuid(), 'FF-MENA-' || combo.diamonds, 'GAME_TOPUP', 'MANUAL',
        'فري فاير ' || combo.diamonds || ' جوهرة', 'Free Fire ' || combo.diamonds || ' Diamonds', ff.image,
        a."costPrice" + b."costPrice", a."sellPrice" + b."sellPrice", 'USD', ff.category_id, ff.game_id, combo.diamonds,
        jsonb_build_object('bundleOf', jsonb_build_array(a.sku, b.sku)), now())
      ON CONFLICT (sku) DO NOTHING;
      done := done || jsonb_build_array('FF-MENA-' || combo.diamonds);
    END LOOP;
  END IF;

  IF jsonb_array_length(done) > 0 THEN
    INSERT INTO system_settings (key, value, "group", "updatedAt")
    VALUES ('catalog.local_market.v1', jsonb_build_object('appliedAt', now(), 'skus', done), 'catalog', now())
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;
