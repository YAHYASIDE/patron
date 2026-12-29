-- توحيد باقات ببجي الكبيرة 1800 و3850 و8100 (طلب المالك، 29 ديسمبر 2026) كما وُحّدت 325 و660: المنتج الأرخص
-- ينتقل إلى صفحة ببجي الرئيسية باسم الأساسي وصورته ودليله، ويُخفى الأساسي الأغلى وبطاقة الكود للباقة نفسها.
-- بلا لمس أي سعر أو رابط مورّد، وبلا حذف.
DO $$
DECLARE
  pack record;
  main record;
  cheap record;
  hidden jsonb;
  done jsonb := '[]'::jsonb;
BEGIN
  FOR pack IN
    SELECT * FROM (VALUES
      ('TOP-PUBG-1800', 'BF-TU-BC21987F2D', 'GD-43'),
      ('TOP-PUBG-3850', 'BF-TU-CC02C58280', 'GD-44'),
      ('TOP-PUBG-8100', 'BF-TU-820A72B84F', 'GD-45')
    ) AS t(main_sku, cheap_sku, card_sku)
  LOOP
    SELECT * INTO main FROM products WHERE sku = pack.main_sku AND "deletedAt" IS NULL AND "isActive" FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    SELECT * INTO cheap FROM products WHERE sku = pack.cheap_sku AND "deletedAt" IS NULL AND "isActive" FOR UPDATE;
    CONTINUE WHEN NOT FOUND;

    -- الأرخص يجب أن يكون قابلًا للتسليم: رابط مفعّل عند مورّد مفعّل
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM product_providers pp JOIN providers p ON p.id = pp."providerId"
      WHERE pp."productId" = cheap.id AND pp."isActive" AND p."isActive"
    );
    -- سعر جمّده المالك أو حدّد له هامشًا على الأساسي، أو خصم عليه: قراره يبقى
    CONTINUE WHEN cheap."sellPrice" > main."sellPrice"
      OR COALESCE(main."discountPercent", 0) > 0
      OR COALESCE(main.metadata, '{}'::jsonb) ?| ARRAY['priceLocked', 'marginPercent'];

    UPDATE products SET
      "gameId" = main."gameId", "categoryId" = main."categoryId", "nameAr" = main."nameAr", "nameEn" = main."nameEn",
      "imageUrl" = main."imageUrl", "isFeatured" = main."isFeatured", "sortOrder" = main."sortOrder",
      metadata = COALESCE(cheap.metadata, '{}'::jsonb)
        || CASE WHEN main.metadata ? 'guide' THEN jsonb_build_object('guide', main.metadata->'guide') ELSE '{}'::jsonb END,
      "updatedAt" = now()
    WHERE id = cheap.id;
    UPDATE products SET "isActive" = false, metadata = COALESCE(metadata, '{}'::jsonb) || '{"ownerHidden": true}'::jsonb,
      "updatedAt" = now() WHERE id = main.id;

    WITH h AS (
      UPDATE products SET "isActive" = false, metadata = COALESCE(metadata, '{}'::jsonb) || '{"ownerHidden": true}'::jsonb,
        "updatedAt" = now()
      WHERE sku = pack.card_sku AND "nameEn" LIKE 'PUBG Mobile %' AND "isActive" AND "deletedAt" IS NULL
      RETURNING sku
    )
    SELECT jsonb_build_array(main.sku) || COALESCE(jsonb_agg(sku), '[]'::jsonb) INTO hidden FROM h;

    INSERT INTO audit_logs (id, action, "entityType", "entityId", before, after)
    VALUES (gen_random_uuid(), 'catalog.pubg_unify', 'Product', cheap.id,
      jsonb_build_object('sku', cheap.sku, 'gameId', cheap."gameId", 'categoryId', cheap."categoryId", 'nameAr', cheap."nameAr",
        'nameEn', cheap."nameEn", 'imageUrl', cheap."imageUrl", 'isFeatured', cheap."isFeatured", 'sortOrder', cheap."sortOrder"),
      jsonb_build_object('kept', cheap.sku, 'hidden', hidden));
    done := done || jsonb_build_array(jsonb_build_object('kept', cheap.sku, 'hidden', hidden));
  END LOOP;

  IF jsonb_array_length(done) > 0 THEN
    INSERT INTO system_settings (key, value, "group", "updatedAt")
    VALUES ('catalog.pubg_unify.v3', jsonb_build_object('appliedAt', now(), 'packs', done), 'catalog', now())
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;
