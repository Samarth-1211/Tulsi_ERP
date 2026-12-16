-- AlterTable
ALTER TABLE "User" ADD COLUMN "leadAllocationWeight" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "roundRobinAssignedCount" INTEGER NOT NULL DEFAULT 0;
