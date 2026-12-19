-- AlterTable
ALTER TABLE "Reply" ADD COLUMN     "depth" INTEGER NOT NULL DEFAULT 0;


-- Las respuestas que ya colgaban de una principal pasan a profundidad 1.
UPDATE "Reply" SET "depth" = 1 WHERE "parentId" IS NOT NULL;
