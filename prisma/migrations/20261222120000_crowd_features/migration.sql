-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "replayCooldownMin" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "maxQueuedPerUser" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "skipVotePercent" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "fallbackPlaylist" TEXT,
ADD COLUMN     "blockedTerms" TEXT[] DEFAULT ARRAY[]::TEXT[];
