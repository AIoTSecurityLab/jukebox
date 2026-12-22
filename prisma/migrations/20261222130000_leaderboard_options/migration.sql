-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "hideAdminsFromLeaderboard" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "leaderboardResetAt" TIMESTAMP(3);
