-- GIN trigram على اسمي المنتج: البحث بالكلمات (contains في searchWords) لا يخدمه فهرس btree، والكتالوج يكبر
-- بآلاف منتجات الشحن من Bulk Epin وFazerCards. أمر واحد في الملف: CONCURRENTLY لا يعمل داخل معاملة.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "products_name_trgm_idx"
  ON "products" USING GIN ("nameAr" gin_trgm_ops, "nameEn" gin_trgm_ops);
