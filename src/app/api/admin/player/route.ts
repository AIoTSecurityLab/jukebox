import { logAdmin, songLabel } from "@/lib/audit";
import { getNowPlaying, publishState } from "@/lib/queue";
import { skipCurrent } from "@/lib/playback";
import { jsonError, requireAdmin } from "@/lib/session";
import { pausePlayback, resumePlayback } from "@/lib/player";
import { SpotifyError } from "@/lib/spotify";

/** Transport controls for the host account. Body: { action: "play" | "pause" | "skip" } */
export async function POST(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  try {
    if (action === "play") {
      await resumePlayback();
      await logAdmin(admin, "player.resume", "Resumed playback");
    } else if (action === "pause") {
      await pausePlayback();
      await logAdmin(admin, "player.pause", "Paused playback");
    } else if (action === "skip") {
      const skipped = await getNowPlaying();
      // Next web-queue track (skipping forward if it's already in Spotify's
      // queue); with an empty queue, the fallback playlist or Spotify's pick.
      const result = await skipCurrent();
      if (!result) return jsonError(409, "A track change is already in progress, try again in a second");
      await publishState();
      await logAdmin(admin, "player.skip", skipped ? `Skipped ${songLabel(skipped)}` : "Skipped");
      return Response.json({ ok: true, ...result });
    } else return jsonError(400, "Unknown action");
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 429) {
      return jsonError(503, `Spotify is rate limiting us. Try again in ${err.retryAfterSec ?? 5}s.`, { retryAfterSec: err.retryAfterSec });
    }
    if (err instanceof SpotifyError) {
      const hint = err.status === 404 ? "No active Spotify device. Open Spotify on the venue machine and press play once." : err.message;
      return jsonError(err.status === 412 ? 412 : 502, hint);
    }
    throw err;
  }
}
