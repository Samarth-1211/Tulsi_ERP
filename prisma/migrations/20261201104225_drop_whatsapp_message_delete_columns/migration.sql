/*
  Warnings:

  - You are about to drop the column `deletedAt` on the `whatsapp_messages` table. All the data in the column will be lost.
  - You are about to drop the column `deletedByUserId` on the `whatsapp_messages` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "whatsapp_messages" DROP COLUMN "deletedAt",
DROP COLUMN "deletedByUserId";
