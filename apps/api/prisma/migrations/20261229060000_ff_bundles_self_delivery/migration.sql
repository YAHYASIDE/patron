-- مقادير فري فاير المركّبة يسلّمها المالك بنفسه (بإرسال باقتين). دون خيار «أسلّمه بنفسي» كانت تظهر «غير متوفّر».
-- يمكن إطفاء الخيار لكل منتج من لوحة الإدارة.
UPDATE products SET "selfDelivery" = true, "updatedAt" = now()
WHERE sku LIKE 'FF-MENA-%' AND delivery = 'MANUAL' AND metadata ? 'bundleOf' AND "deletedAt" IS NULL;
