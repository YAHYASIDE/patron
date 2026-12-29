-- أسماء ألعاب المورد العربية التي سقط قوسها الأخير («كول أوف ديوتي Mobile - Activision (IN»):
-- يُعاد القوس إلى اسم اللعبة وإلى أسماء منتجاتها («شحن <اللعبة> – <القيمة>»). بيانات عرض فقط؛ لا مال ولا حذف.
CREATE TEMP TABLE "_game_name_fix" AS
SELECT "id", "nameAr" AS "old", "nameAr" || ')' AS "new"
FROM "games"
WHERE "slug" LIKE 'bf-%'
  AND "nameAr" ~ '\([^()]*$'
  AND "nameEn" ~ '\)$';

UPDATE "products" p
SET "nameAr" = replace(p."nameAr", 'شحن ' || f."old" || ' –', 'شحن ' || f."new" || ' –')
FROM "_game_name_fix" f
WHERE p."gameId" = f."id"
  AND position(('شحن ' || f."old" || ' –') IN p."nameAr") = 1;

UPDATE "games" g
SET "nameAr" = f."new"
FROM "_game_name_fix" f
WHERE g."id" = f."id";

DROP TABLE "_game_name_fix";
