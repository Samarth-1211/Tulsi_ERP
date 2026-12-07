-- AlterTable
ALTER TABLE "whatsapp_messages" ADD COLUMN     "customerReadAt" TIMESTAMP(3),
ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedByUserId" TEXT,
ADD COLUMN     "ourReaction" TEXT,
ADD COLUMN     "replyToWaMessageId" TEXT;
