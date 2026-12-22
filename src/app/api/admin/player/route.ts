import { hasQueuedTrack, startNextTrack } from "@/lib/playback";
import { getUpNext } from "@/lib/queue";
import { jsonError, requireAdmin } from "@/lib/session";
import { pausePlayback, resumePlayback, skipToNext, SpotifyError } from "@/lib/spotify";

/** Transport controls for the host account. Body: { action: "play" | "pause" | "skip" } */
export async function POST(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  try {
    if (action === "play") await resumePlayback();
    else if (action === "pause") await pausePlayback();
    else if (action === "skip") {
      // Skip goes to the next track in the *web* queue.
      const upNext = await getUpNext();
      if (upNext?.queuedOnSpotify) {
        // It's already next in Spotify's queue: let Spotify move to it (the worker adopts it).
        await skipToNext();
        return Response.json({ ok: true, playing: { title: upNext.title, artist: upNext.artist } });
      }
      if (await hasQueuedTrack()) {
        const started = await startNextTrack();
        if (!started) return jsonError(409, "A track change is already in progress, try again in a second");
        return Response.json({ ok: true, playing: { title: started.title, artist: started.artist } });
      }
      // Nothing queued in the jukebox: let Spotify move on by itself.
      await skipToNext();
      return Response.json({ ok: true, playing: null, note: "Jukebox queue is empty, so Spotify picked the next track" });
    } else return jsonError(400, "Unknown action");
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof SpotifyError) {
      const hint = err.status === 404 ? "No active Spotify device. Open Spotify on the venue machine and press play once." : err.message;
      return jsonError(err.status === 412 ? 412 : 502, hint);
    }
    throw err;
  }
}
