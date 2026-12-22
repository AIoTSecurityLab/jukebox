import { blockedTermIn, getEventConfig } from "@/lib/event-config";
import { jsonError, requireUser } from "@/lib/session";
import { searchTracks, SpotifyError } from "@/lib/spotify";

export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;

  const q = new URL(req.url).searchParams.get("q") ?? "";
  if (q.trim().length < 2) return Response.json({ tracks: [] });
  if (q.length > 100) return jsonError(400, "Query too long");

  try {
    const [tracks, config] = await Promise.all([searchTracks(q), getEventConfig()]);
    const filtered = tracks.filter(
      (t) => t.durationMs <= config.maxDurationSec * 1000 && (config.allowExplicit || !t.explicit) && !blockedTermIn(config, t),
    );
    return Response.json({ tracks: filtered, hidden: tracks.length - filtered.length });
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 429) {
      return jsonError(503, "Spotify is busy, try again in a moment", { retryAfterSec: err.retryAfterSec });
    }
    console.error("[search]", err);
    return jsonError(502, "Spotify search failed");
  }
}
