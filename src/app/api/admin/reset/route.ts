import { logAdmin } from "@/lib/audit";
import { publish } from "@/lib/bus";
import { env } from "@/lib/env";
import { refreshLeaderboard } from "@/lib/playback";
import { prisma } from "@/lib/prisma";
import { publishState } from "@/lib/queue";
import { redis } from "@/lib/redis";
import { jsonError, requireAdmin } from "@/lib/session";

type Target = "leaderboard" | "rate_limits" | "track_counts" | "history";
const TARGETS: Target[] = ["leaderboard", "rate_limits", "track_counts", "history"];

/**
 * Admin resets. Body: { target }
 *  leaderboard:  rank only plays from now on (play history is kept, so the
 *                replay cooldown still works)
 *  rate_limits:  everyone gets their full request allowance back
 *  track_counts: zero every user's "tracks submitted" counter
 *  history:      clear "Recently played" (rows are kept for the replay
 *                cooldown, the CSV export and the Spotify playlist)
 */
export async function POST(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { target } = (await req.json().catch(() => ({}))) as { target?: string };
  if (!TARGETS.includes(target as Target)) return jsonError(400, `target must be one of ${TARGETS.join(", ")}`);

  switch (target as Target) {
    case "leaderboard":
      await prisma.event.update({ where: { id: env.eventId }, data: { leaderboardResetAt: new Date() } });
      await refreshLeaderboard();
      await publishState();
      await logAdmin(admin, "reset.leaderboard", "Reset the leaderboard");
      return Response.json({ ok: true, message: "Leaderboard reset. Rankings start fresh from now" });

    case "rate_limits": {
      let cleared = 0;
      let cursor = "0";
      do {
        const [next, batch] = await redis.scan(cursor, "MATCH", `rl:${env.eventId}:*`, "COUNT", 500);
        cursor = next;
        if (batch.length) cleared += await redis.del(...batch);
      } while (cursor !== "0");
      // Signed-in clients re-read /api/me, which refreshes their cooldown timer.
      await publish({ type: "users", all: true });
      await logAdmin(admin, "reset.rate_limits", `Reset request limits (${cleared} user${cleared === 1 ? "" : "s"})`);
      return Response.json({ ok: true, message: `Request limits reset for ${cleared} user${cleared === 1 ? "" : "s"}` });
    }

    case "track_counts": {
      const { count } = await prisma.user.updateMany({ where: { tracksSubmitted: { gt: 0 } }, data: { tracksSubmitted: 0 } });
      await publish({ type: "users" });
      await logAdmin(admin, "reset.track_counts", `Reset track counts (${count} user${count === 1 ? "" : "s"})`);
      return Response.json({ ok: true, message: `Track counts reset for ${count} user${count === 1 ? "" : "s"}` });
    }

    case "history":
      await prisma.event.update({ where: { id: env.eventId }, data: { historyClearedAt: new Date() } });
      await publish({ type: "history" });
      await logAdmin(admin, "reset.history", "Cleared Recently played");
      return Response.json({ ok: true, message: "Recently played cleared" });
  }
}
