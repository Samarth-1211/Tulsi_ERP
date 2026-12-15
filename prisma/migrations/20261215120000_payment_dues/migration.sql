-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'PAYMENT_DUE';

-- CreateEnum
CREATE TYPE "PaymentDueStatus" AS ENUM ('PENDING', 'PAID');

-- CreateTable
CREATE TABLE "payment_dues" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT,
    "productName" TEXT NOT NULL,
    "numberOfSheets" INTEGER NOT NULL,
    "orderDate" DATE NOT NULL,
    "note" TEXT,
    "status" "PaymentDueStatus" NOT NULL DEFAULT 'PENDING',
    "paidAt" TIMESTAMP(3),
    "reminderSentAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "payment_dues_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_dues_orgId_status_deletedAt_idx" ON "payment_dues"("orgId", "status", "deletedAt");

-- CreateIndex
CREATE INDEX "payment_dues_orgId_orderDate_idx" ON "payment_dues"("orgId", "orderDate");

-- AddForeignKey
ALTER TABLE "payment_dues" ADD CONSTRAINT "payment_dues_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
