-- توحيد باقات ببجي 60 و325 و660 (طلب المالك، 29 ديسمبر 2026): منتج واحد ظاهر لكل باقة، بلا أي حذف.
-- المنتج الأساسي (TOP-PUBG-*) يبقى، وتنتقل إليه روابط المورّدين من المنتج المكرر فيُشترى من الأرخص، ويأخذ
-- سعره (325 و660 وحدهما؛ 60 يبقى على سعره). المكرر وبطاقة الكود للباقة نفسها يُخفيان بعلامة ownerHidden.
-- الحد قطعة واحدة لكل طلب بعد الدمج: شحن أحد المورّدين لا يقبل كمية ولا ينتقل إلى غيره.
-- القيم السابقة تُحفظ في system_settings (catalog.pubg_unify.v1) وفي سجل التدقيق للتراجع.
DO $$
DECLARE
  pack record;
  keep record;
  dup record;
  moved jsonb;
  hidden jsonb;
  new_sell numeric;
  next_priority int;
  done jsonb := '[]'::jsonb;
BEGIN
  FOR pack IN
    SELECT * FROM (VALUES
      ('TOP-PUBG-60', 'BF-TU-A6BC039280', 'GD-40', false),
      ('TOP-PUBG-325', 'BF-TU-DA58A5B6EA', 'GD-41', true),
      ('TOP-PUBG-660', 'BF-TU-19FD18A99A', 'GD-42', true)
    ) AS t(keep_sku, dup_sku, card_sku, reprice)
  LOOP
    SELECT * INTO keep FROM products WHERE sku = pack.keep_sku AND "deletedAt" IS NULL AND "isActive" FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    moved := '[]'::jsonb;
    hidden := '[]'::jsonb;
    new_sell := keep."sellPrice";

    SELECT * INTO dup FROM products WHERE sku = pack.dup_sku AND "deletedAt" IS NULL AND "isActive" FOR UPDATE;
    IF FOUND THEN
      SELECT COALESCE(max(priority), -1) + 1 INTO next_priority FROM product_providers WHERE "productId" = keep.id;
      WITH m AS (
        UPDATE product_providers SET "productId" = keep.id, priority = next_priority + priority, "updatedAt" = now()
        WHERE "productId" = dup.id AND "isActive"
          AND "providerId" NOT IN (SELECT "providerId" FROM product_providers WHERE "productId" = keep.id)
        RETURNING id, "providerId", "providerSku"
      )
      SELECT COALESCE(jsonb_agg(to_jsonb(m)), '[]'::jsonb) INTO moved FROM m;

      -- لا يُخفى المكرر إن لم ينتقل منه شيء: قد يكون وحده القابل للتسليم
      IF jsonb_array_length(moved) > 0 THEN
        UPDATE supplier_offers so SET "productId" = keep.id
        FROM jsonb_to_recordset(moved) AS x("providerId" uuid, "providerSku" text)
        WHERE so."providerId" = x."providerId" AND so."providerSku" = x."providerSku";

        -- السعر يُخفض فقط، ولا يُمسّ سعر جمّده المالك أو حدّد له هامشًا أو عليه خصم
        IF pack.reprice AND dup."sellPrice" < keep."sellPrice"
          AND COALESCE(keep."discountPercent", 0) = 0 AND COALESCE(dup."discountPercent", 0) = 0
          AND NOT (COALESCE(keep.metadata, '{}'::jsonb) ?| ARRAY['priceLocked', 'marginPercent'])
        THEN
          new_sell := dup."sellPrice";
          UPDATE products SET "sellPrice" = new_sell, "costPrice" = dup."costPrice" WHERE id = keep.id;
          -- حدّ الشراء من أي رابط يبقى تحت سعر البيع الجديد
          UPDATE product_providers SET "providerCost" = new_sell - 0.01, "updatedAt" = now()
          WHERE "productId" = keep.id AND "providerCost" > new_sell - 0.01;
        END IF;

        UPDATE products SET "maxPerOrder" = 1, "updatedAt" = now() WHERE id = keep.id;
        UPDATE products SET "isActive" = false, metadata = COALESCE(metadata, '{}'::jsonb) || '{"ownerHidden": true}'::jsonb,
          "updatedAt" = now() WHERE id = dup.id;
        hidden := hidden || to_jsonb(dup.sku);
      END IF;
    END IF;

    WITH h AS (
      UPDATE products SET "isActive" = false, metadata = COALESCE(metadata, '{}'::jsonb) || '{"ownerHidden": true}'::jsonb,
        "updatedAt" = now()
      WHERE sku = pack.card_sku AND "nameEn" LIKE 'PUBG Mobile %' AND "isActive" AND "deletedAt" IS NULL
      RETURNING sku
    )
    SELECT hidden || COALESCE(jsonb_agg(sku), '[]'::jsonb) INTO hidden FROM h;

    CONTINUE WHEN jsonb_array_length(hidden) = 0;

    INSERT INTO audit_logs (id, action, "entityType", "entityId", before, after)
    VALUES (gen_random_uuid(), 'catalog.pubg_unify', 'Product', keep.id,
      jsonb_build_object('sellPrice', keep."sellPrice", 'costPrice', keep."costPrice", 'maxPerOrder', keep."maxPerOrder"),
      jsonb_build_object('sku', keep.sku, 'sellPrice', new_sell, 'movedLinks', moved, 'hidden', hidden));
    done := done || jsonb_build_array(jsonb_build_object(
      'sku', keep.sku, 'sellPriceBefore', keep."sellPrice", 'costPriceBefore', keep."costPrice",
      'maxPerOrderBefore', keep."maxPerOrder", 'sellPrice', new_sell, 'movedLinks', moved, 'hidden', hidden));
  END LOOP;

  IF jsonb_array_length(done) > 0 THEN
    INSERT INTO system_settings (key, value, "group", "updatedAt")
    VALUES ('catalog.pubg_unify.v1', jsonb_build_object('appliedAt', now(), 'packs', done), 'catalog', now())
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;
