-- CreateEnum
CREATE TYPE "AudioPurpose" AS ENUM ('POST', 'REPLY', 'MESSAGE', 'VOICE_BIO');

-- CreateTable
CREATE TABLE "AudioAsset" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "purpose" "AudioPurpose" NOT NULL,
    "status" "ProcessingStatus" NOT NULL DEFAULT 'UPLOADING',
    "rawKey" TEXT NOT NULL,
    "key" TEXT,
    "sizeBytes" INTEGER,
    "durationMs" INTEGER,
    "waveform" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AudioAsset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AudioAsset_ownerId_createdAt_idx" ON "AudioAsset"("ownerId", "createdAt");

-- AddForeignKey
ALTER TABLE "AudioAsset" ADD CONSTRAINT "AudioAsset_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

