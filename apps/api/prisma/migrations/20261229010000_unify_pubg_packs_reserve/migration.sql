-- تتمة توحيد باقات ببجي: الهجرة السابقة أخفت بطاقات الأكواد، ولم تنقل روابط المورّدين في المتجر الحي (المنتج
-- الأساسي مربوط أصلًا بالمورّدين أنفسهم). هنا بلا لمس أي سعر أو رابط: منتجا 325 و660 الأرخصان ينتقلان إلى صفحة
-- ببجي الرئيسية باسم الأساسي وصورته ودليله، ويُخفى الأساسي الأغلى. و60 يبقى الأساسي ويُخفى مكرره. لا حذف.
DO $$
DECLARE
  pack record;
  main record;
  cheap record;
  done jsonb := '[]'::jsonb;
BEGIN
  FOR pack IN
    SELECT * FROM (VALUES
      ('TOP-PUBG-60', 'BF-TU-A6BC039280', 'main'),
      ('TOP-PUBG-325', 'BF-TU-DA58A5B6EA', 'cheap'),
      ('TOP-PUBG-660', 'BF-TU-19FD18A99A', 'cheap')
    ) AS t(main_sku, cheap_sku, keep)
  LOOP
    SELECT * INTO main FROM products WHERE sku = pack.main_sku AND "deletedAt" IS NULL AND "isActive" FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    SELECT * INTO cheap FROM products WHERE sku = pack.cheap_sku AND "deletedAt" IS NULL AND "isActive" FOR UPDATE;
    CONTINUE WHEN NOT FOUND;

    -- الباقي يجب أن يكون قابلًا للتسليم: رابط مفعّل عند مورّد مفعّل
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM product_providers pp JOIN providers p ON p.id = pp."providerId"
      WHERE pp."productId" = CASE pack.keep WHEN 'main' THEN main.id ELSE cheap.id END AND pp."isActive" AND p."isActive"
    );

    IF pack.keep = 'main' THEN
      UPDATE products SET "isActive" = false, metadata = COALESCE(metadata, '{}'::jsonb) || '{"ownerHidden": true}'::jsonb,
        "updatedAt" = now() WHERE id = cheap.id;
    ELSE
      -- سعر جمّده المالك أو حدّد له هامشًا على الأساسي: قراره يبقى
      CONTINUE WHEN cheap."sellPrice" > main."sellPrice"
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
    END IF;

    INSERT INTO audit_logs (id, action, "entityType", "entityId", before, after)
    VALUES (gen_random_uuid(), 'catalog.pubg_unify', 'Product', CASE pack.keep WHEN 'main' THEN main.id ELSE cheap.id END,
      jsonb_build_object('sku', cheap.sku, 'gameId', cheap."gameId", 'categoryId', cheap."categoryId", 'nameAr', cheap."nameAr",
        'nameEn', cheap."nameEn", 'imageUrl', cheap."imageUrl", 'isFeatured', cheap."isFeatured", 'sortOrder', cheap."sortOrder"),
      jsonb_build_object('kept', CASE pack.keep WHEN 'main' THEN main.sku ELSE cheap.sku END,
        'hidden', CASE pack.keep WHEN 'main' THEN cheap.sku ELSE main.sku END));
    done := done || jsonb_build_array(jsonb_build_object(
      'kept', CASE pack.keep WHEN 'main' THEN main.sku ELSE cheap.sku END,
      'hidden', CASE pack.keep WHEN 'main' THEN cheap.sku ELSE main.sku END));
  END LOOP;

  IF jsonb_array_length(done) > 0 THEN
    INSERT INTO system_settings (key, value, "group", "updatedAt")
    VALUES ('catalog.pubg_unify.v2', jsonb_build_object('appliedAt', now(), 'packs', done), 'catalog', now())
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;
