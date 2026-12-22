import { getEventConfig } from "@/lib/event-config";
import { prisma } from "@/lib/prisma";
import { addTrack, getRateLimitStatus, getSnapshot, publishState } from "@/lib/queue";
import { jsonError, requireUser } from "@/lib/session";
import { getTrack, SpotifyError } from "@/lib/spotify";

/** Current queue snapshot (also pushed over Socket.io). */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  return Response.json(await getSnapshot());
}

/** Request a track. Body: { trackId, target?: "admin" | "user" } */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;

  const body = (await req.json().catch(() => ({}))) as { trackId?: string; target?: string };
  if (!body.trackId) return jsonError(400, "trackId is required");

  const isAdmin = user.role === "admin";
  // Admin picks go to the priority queue unless they explicitly choose the community queue.
  const target = isAdmin && body.target !== "user" ? "admin" : "user";

  const config = await getEventConfig();
  let track;
  try {
    track = await getTrack(body.trackId);
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 429) return jsonError(503, "Spotify is busy, try again shortly");
    throw err;
  }
  if (!track) return jsonError(404, "Track not found");
  if (!isAdmin) {
    if (track.durationMs > config.maxDurationSec * 1000) return jsonError(422, "Track is longer than the event allows");
    if (track.explicit && !config.allowExplicit) return jsonError(422, "Explicit tracks are disabled for this event");
  }

  const result = await addTrack({
    submitter: { id: user.id, name: user.discordUsername ?? user.name, image: user.image },
    track,
    target,
    bypassLimits: isAdmin,
    config,
  });

  const limits = await getRateLimitStatus(user.id, config, isAdmin);
  if (!result.ok) {
    const messages = {
      duplicate: "That track is already in the queue",
      full: `The queue is full (${config.queueCap} tracks). Upvote something instead!`,
      rate_limited: "Slow down! You've hit your request limit",
    } as const;
    const status = result.reason === "rate_limited" ? 429 : 409;
    return jsonError(status, messages[result.reason], { reason: result.reason, retryAfterMs: result.retryAfterMs, limits });
  }

  await prisma.user.update({ where: { id: user.id }, data: { tracksSubmitted: { increment: 1 } } });
  await publishState();
  return Response.json({ ok: true, entryId: result.entryId, target: result.target, limits }, { status: 201 });
}
