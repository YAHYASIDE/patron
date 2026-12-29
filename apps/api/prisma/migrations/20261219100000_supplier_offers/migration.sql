-- لقطة عروض الشحن المباشر عند Bulk Epin وFazerCards (19 ديسمبر 2026). تُعاد بناؤها من المورّدين، فلا تدخل النسخة الاحتياطية.
-- CreateTable
CREATE TABLE "supplier_offers" (
    "id" UUID NOT NULL,
    "providerId" UUID NOT NULL,
    "providerSku" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "groupKey" TEXT NOT NULL,
    "categoryName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "region" TEXT,
    "price" DECIMAL(14,4),
    "inStock" BOOLEAN NOT NULL,
    "fields" JSONB NOT NULL,
    "excludeReason" TEXT,
    "productId" UUID,
    "crawlId" UUID NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "goneAt" TIMESTAMP(3),

    CONSTRAINT "supplier_offers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_offers_groupKey_idx" ON "supplier_offers"("groupKey");

-- CreateIndex
CREATE INDEX "supplier_offers_productId_idx" ON "supplier_offers"("productId");

-- CreateIndex
CREATE INDEX "supplier_offers_crawlId_groupKey_idx" ON "supplier_offers"("crawlId", "groupKey");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_offers_providerId_providerSku_key" ON "supplier_offers"("providerId", "providerSku");

