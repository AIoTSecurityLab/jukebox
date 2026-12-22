import { blockedTermIn, getEventConfig } from "@/lib/event-config";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { addTrack, getNowPlaying, getRateLimitStatus, getSnapshot, getUpNext, publishState } from "@/lib/queue";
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
    if (blockedTermIn(config, track)) return jsonError(422, "The organizers have blocked this track or artist");

    const [np, upNext] = await Promise.all([getNowPlaying(), getUpNext()]);
    if (np?.uri === track.uri) return jsonError(409, "That song is playing right now");
    if (upNext?.uri === track.uri) return jsonError(409, "That song is up next");

    if (config.replayCooldownMin > 0) {
      const cooldownMs = config.replayCooldownMin * 60_000;
      const lastPlay = await prisma.playHistory.findFirst({
        where: { eventId: env.eventId, trackUri: track.uri, queuedAt: { gte: new Date(Date.now() - cooldownMs) } },
        orderBy: { queuedAt: "desc" },
        select: { queuedAt: true },
      });
      if (lastPlay) {
        const ago = Math.max(1, Math.round((Date.now() - lastPlay.queuedAt.getTime()) / 60_000));
        const wait = Math.max(1, Math.ceil((lastPlay.queuedAt.getTime() + cooldownMs - Date.now()) / 60_000));
        return jsonError(409, `That song played ${ago} min ago. It can be requested again in ${wait} min.`, { reason: "recently_played" });
      }
    }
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
      user_full: `You already have ${config.maxQueuedPerUser} song${config.maxQueuedPerUser === 1 ? "" : "s"} waiting. Add more once one plays!`,
    } as const;
    const status = result.reason === "rate_limited" ? 429 : 409;
    return jsonError(status, messages[result.reason], { reason: result.reason, retryAfterMs: result.retryAfterMs, limits });
  }

  await prisma.user.update({ where: { id: user.id }, data: { tracksSubmitted: { increment: 1 } } });
  await publishState();
  return Response.json({ ok: true, entryId: result.entryId, target: result.target, limits }, { status: 201 });
}
