-- سعر الجملة للمندوبين (قرار المالك، 19 ديسمبر 2026): يشحن المندوب محفظته ويشتري بسعر أقل من سعر
-- الزبون ثم يعيد البيع. إضافة فقط: نوع جديد وأعمدة بقيم افتراضية أو فارغة، فكل صف موجود يبقى «سعر زبون»
-- وكل مندوب يبقى بلا سعر جملة حتى يشغّله المالك من اللوحة.

-- CreateEnum
CREATE TYPE "PriceTier" AS ENUM ('RETAIL', 'WHOLESALE');

-- AlterTable
ALTER TABLE "agents" ADD COLUMN     "wholesaleEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "wholesaleMarginPercent" DECIMAL(6,2);

-- AlterTable
ALTER TABLE "checkout_quotes" ADD COLUMN     "fxMarkup" DECIMAL(10,6),
ADD COLUMN     "priceTier" "PriceTier" NOT NULL DEFAULT 'RETAIL',
ADD COLUMN     "wholesaleMinMarginPercent" DECIMAL(6,2);

-- AlterTable
ALTER TABLE "quote_items" ADD COLUMN     "listUnitPrice" DECIMAL(14,4);

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "fxMarkup" DECIMAL(10,6),
ADD COLUMN     "priceTier" "PriceTier" NOT NULL DEFAULT 'RETAIL',
ADD COLUMN     "wholesaleMinMarginPercent" DECIMAL(6,2);

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "listUnitPrice" DECIMAL(14,4);
