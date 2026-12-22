import { checkAvailability } from "@/lib/availability";
import { blockedTermIn, getEventConfig } from "@/lib/event-config";
import { keys } from "@/lib/keys";
import { redis } from "@/lib/redis";
import { jsonError, requireUser } from "@/lib/session";
import { searchTracks, SpotifyError } from "@/lib/spotify";
import type { SearchResult } from "@/lib/types";

/**
 * Catalog search. Blocked tracks are dropped; every other track that can't be
 * requested right now comes back with an `unavailable` badge (and the reason).
 * `notice` explains anything that stops this user requesting at all.
 */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;

  const q = new URL(req.url).searchParams.get("q") ?? "";
  if (q.trim().length < 2) return Response.json({ tracks: [] });
  if (q.length > 100) return jsonError(400, "Query too long");

  try {
    const isAdmin = user.role === "admin";
    const [found, config] = await Promise.all([searchTracks(q), getEventConfig()]);
    const tracks = isAdmin ? found : found.filter((t) => !blockedTermIn(config, t));
    const [unavailable, mine] = await Promise.all([
      checkAvailability(tracks, config, isAdmin),
      redis.hget(keys().userCounts, user.id),
    ]);
    const results: SearchResult[] = tracks.map((t) => {
      const u = unavailable.get(t.uri);
      return u ? { ...t, unavailable: u } : t;
    });

    let notice: string | null = null;
    if (!isAdmin && user.timeoutUntil) notice = "You're in a timeout and can't request songs right now.";
    else if (!isAdmin && config.maxQueuedPerUser > 0 && Number(mine ?? 0) >= config.maxQueuedPerUser) {
      notice = `You already have ${config.maxQueuedPerUser} song${config.maxQueuedPerUser === 1 ? "" : "s"} waiting. Add more once one plays!`;
    }
    return Response.json({ tracks: results, notice });
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 429) {
      return jsonError(503, "Spotify is busy, try again in a moment", { retryAfterSec: err.retryAfterSec });
    }
    console.error("[search]", err);
    return jsonError(502, "Spotify search failed");
  }
}
