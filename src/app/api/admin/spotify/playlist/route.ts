import { logAdmin } from "@/lib/audit";
import { env } from "@/lib/env";
import { getEventConfig } from "@/lib/event-config";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/session";
import { getHostStatus, savePlaylist, SpotifyError } from "@/lib/spotify";

/**
 * Saves every song the jukebox played this event (in play order, each song
 * once) as a new playlist on the host Spotify account. Body: { public?: boolean }
 */
export async function POST(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { public: isPublic = false } = (await req.json().catch(() => ({}))) as { public?: boolean };

  const status = await getHostStatus();
  if (!status.connected) return jsonError(412, "Connect a Spotify host account first");
  if (!status.canSavePlaylist) return jsonError(403, "Reconnect Spotify (Event settings → Reconnect) to allow saving playlists", { reason: "reconnect" });

  const plays = await prisma.playHistory.findMany({ where: { eventId: env.eventId }, orderBy: { queuedAt: "asc" }, select: { trackUri: true } });
  const uris = [...new Set(plays.map((p) => p.trackUri))];
  if (!uris.length) return jsonError(409, "Nothing has played yet");

  const cfg = await getEventConfig();
  const date = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  try {
    const playlist = await savePlaylist({
      name: `${cfg.name} · ${date}`,
      description: `${uris.length} songs requested and voted on by the crowd at ${cfg.name}.`,
      isPublic: Boolean(isPublic),
      uris,
    });
    await logAdmin(admin, "playlist.save", `Saved ${uris.length} songs to a ${isPublic ? "public" : "private"} Spotify playlist`);
    return Response.json({ ok: true, url: playlist.url, count: uris.length });
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 429) {
      return jsonError(503, `Spotify is rate limiting us. Try again in ${err.retryAfterSec ?? 5}s.`, { retryAfterSec: err.retryAfterSec });
    }
    if (err instanceof SpotifyError) {
      const hint = err.status === 403 ? "Spotify refused. Reconnect the host account to grant playlist access." : `Spotify error: ${err.message}`;
      return jsonError(502, hint);
    }
    throw err;
  }
}
