-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'ECHO';

-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "echoOfId" TEXT;

-- CreateIndex
CREATE INDEX "Post_echoOfId_idx" ON "Post"("echoOfId");

-- AddForeignKey
ALTER TABLE "Post" ADD CONSTRAINT "Post_echoOfId_fkey" FOREIGN KEY ("echoOfId") REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE;

