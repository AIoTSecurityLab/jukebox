import { getEventConfig } from "@/lib/event-config";
import { keys } from "@/lib/keys";
import { skipCurrent } from "@/lib/playback";
import { getNowPlaying, publishState, skipVotesNeeded } from "@/lib/queue";
import { redis } from "@/lib/redis";
import { jsonError, requireUser } from "@/lib/session";
import { SpotifyError } from "@/lib/spotify";

/**
 * Crowd vote to skip the song that's playing. Body: { uri } (the track the
 * voter is looking at, so a vote can't land on the next song by accident).
 * Once enough of the online users agree, the song is skipped.
 */
async function handle(req: Request, direction: "up" | "down") {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const config = await getEventConfig();
  if (!config.skipVotePercent) return jsonError(403, "Vote-to-skip is turned off for this event");

  const { uri } = (await req.json().catch(() => ({}))) as { uri?: string };
  const np = await getNowPlaying();
  if (!np || !uri || np.uri !== uri) return jsonError(409, "The song already changed");

  const k = keys();
  const key = k.skipVotes(uri);
  if (direction === "down") {
    await redis.srem(key, user.id);
    await publishState();
    return Response.json({ skipped: false });
  }

  await redis.multi().sadd(key, user.id).expire(key, 3600).exec();
  const [votes, needed] = await Promise.all([redis.scard(key), skipVotesNeeded(config)]);

  // Only the vote that crosses the line skips (concurrent votes can't double-skip).
  if (votes >= needed && (await redis.set(k.skipDone(uri), "1", "EX", 60, "NX"))) {
    try {
      const result = await skipCurrent();
      if (!result) await redis.del(k.skipDone(uri)); // a change was in flight; next vote retries
      await publishState();
      return Response.json({ skipped: !!result, votes, needed });
    } catch (err) {
      await redis.del(k.skipDone(uri));
      if (err instanceof SpotifyError && err.status === 429) {
        return jsonError(503, "Spotify is busy, the skip will go through on the next vote", { retryAfterSec: err.retryAfterSec });
      }
      if (err instanceof SpotifyError) return jsonError(502, "Couldn't skip on Spotify right now");
      throw err;
    }
  }

  await publishState();
  return Response.json({ skipped: false, votes, needed });
}

export function POST(req: Request) {
  return handle(req, "up");
}

export function DELETE(req: Request) {
  return handle(req, "down");
}
