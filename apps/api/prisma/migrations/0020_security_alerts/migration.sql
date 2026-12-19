-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'SECURITY';

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "code" TEXT,
ALTER COLUMN "actorId" DROP NOT NULL;

