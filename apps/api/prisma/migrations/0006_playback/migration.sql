-- AlterEnum
ALTER TYPE "ListenSessionStatus" ADD VALUE 'PAUSED';

-- AlterTable
ALTER TABLE "AudioAsset" ADD COLUMN     "segmentsMs" INTEGER[] DEFAULT ARRAY[]::INTEGER[];

-- AlterTable
ALTER TABLE "ListenSession" ADD COLUMN     "accumulatedMs" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "deviceId" TEXT NOT NULL,
ADD COLUMN     "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "maxSegment" INTEGER NOT NULL DEFAULT -1,
ADD COLUMN     "pausedAt" TIMESTAMP(3),
ADD COLUMN     "positionMs" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "resumedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "segmentsMs" INTEGER[] DEFAULT ARRAY[]::INTEGER[];

-- CreateTable
CREATE TABLE "PlayHistory" (
    "userId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "plays" INTEGER NOT NULL DEFAULT 1,
    "positionMs" INTEGER NOT NULL DEFAULT 0,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "lastPlayedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlayHistory_pkey" PRIMARY KEY ("userId","postId")
);

-- CreateIndex
CREATE INDEX "PlayHistory_userId_lastPlayedAt_idx" ON "PlayHistory"("userId", "lastPlayedAt");

-- AddForeignKey
ALTER TABLE "PlayHistory" ADD CONSTRAINT "PlayHistory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayHistory" ADD CONSTRAINT "PlayHistory_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

