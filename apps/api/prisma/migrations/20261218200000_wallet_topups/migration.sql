-- شحن المحفظة بتحويل يدوي (قرار المالك، 18 ديسمبر 2026): يطلب الزبون الشحن، يحوّل إلى أحد حسابات
-- المتجر المفعّلة، يرفق الإيصال، ثم يوافق المالك فتُضاف حركة TOPUP إلى دفتر المحفظة مرة واحدة.
-- إضافة فقط: نوع وجدول جديدان وعمود اختياري في uploads، ولا يُمسّ أي صف موجود.

-- CreateEnum
CREATE TYPE "WalletTopupStatus" AS ENUM ('AWAITING_TRANSFER', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED');

-- CreateTable
CREATE TABLE "wallet_topups" (
    "id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount" DECIMAL(14,4) NOT NULL,
    "creditedAmount" DECIMAL(14,4),
    "status" "WalletTopupStatus" NOT NULL DEFAULT 'AWAITING_TRANSFER',
    "accountKey" TEXT NOT NULL,
    "accountMethod" TEXT NOT NULL,
    "accountName" TEXT,
    "accountNumber" TEXT NOT NULL,
    "payerPhone" TEXT,
    "reference" TEXT,
    "reviewedById" UUID,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "rejectReason" TEXT,
    "walletTransactionId" UUID,
    "submittedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallet_topups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_topups_number_key" ON "wallet_topups"("number");

-- حركة دفتر واحدة لكل طلب شحن: موافقتان متزامنتان لا تضيفان المبلغ مرتين
CREATE UNIQUE INDEX "wallet_topups_walletTransactionId_key" ON "wallet_topups"("walletTransactionId");

-- CreateIndex
CREATE INDEX "wallet_topups_userId_createdAt_idx" ON "wallet_topups"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "wallet_topups_status_createdAt_idx" ON "wallet_topups"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "wallet_topups" ADD CONSTRAINT "wallet_topups_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_topups" ADD CONSTRAINT "wallet_topups_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_topups" ADD CONSTRAINT "wallet_topups_walletTransactionId_fkey" FOREIGN KEY ("walletTransactionId") REFERENCES "wallet_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- إيصالات الشحن في جدول الإيصالات نفسه (kind = topup_proof)، ولا تُحذف أبدًا
ALTER TABLE "uploads" ADD COLUMN "walletTopupId" UUID;

-- CreateIndex
CREATE INDEX "uploads_walletTopupId_idx" ON "uploads"("walletTopupId");

-- AddForeignKey
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_walletTopupId_fkey" FOREIGN KEY ("walletTopupId") REFERENCES "wallet_topups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- أرقام الشحن المقروءة (TP-20261218-01000000) من تسلسل، كأرقام الطلبات: لا تصادم أبدًا
CREATE SEQUENCE IF NOT EXISTS wallet_topup_number_seq START 1000000;
