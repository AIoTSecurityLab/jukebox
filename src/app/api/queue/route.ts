import { checkAvailability } from "@/lib/availability";
import { blockedTermIn, getEventConfig } from "@/lib/event-config";
import { formatMinutes } from "@/lib/format-time";
import { prisma } from "@/lib/prisma";
import { addTrack, getRateLimitStatus, getSnapshot, publishState } from "@/lib/queue";
import { checkScreenCode } from "@/lib/screen-code";
import { jsonError, requireUser } from "@/lib/session";
import { getTrack, SpotifyError } from "@/lib/spotify";

/** Current queue snapshot (also pushed over Socket.io). */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  return Response.json(await getSnapshot());
}

/** Request a track. Body: { trackId, target?: "admin" | "user", code? } */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;

  const body = (await req.json().catch(() => ({}))) as { trackId?: string; target?: string; code?: string };
  if (!body.trackId) return jsonError(400, "trackId is required");

  const isAdmin = user.role === "admin";
  if (user.timeoutUntil && !isAdmin) {
    return jsonError(403, `You're in a timeout. You can request again in ${formatMinutes(user.timeoutUntil - Date.now())}.`, { reason: "timeout" });
  }
  // Admin picks go to the priority queue unless they explicitly choose the community queue.
  const target = isAdmin && body.target !== "user" ? "admin" : "user";

  const config = await getEventConfig();
  if (config.requireScreenCode && !isAdmin) {
    const check = await checkScreenCode(user.id, body.code);
    if (!check.ok) {
      const messages = {
        code_required: "Enter the code shown on the venue screen",
        code_invalid: "That code is wrong or has expired. Check the screen for the current one.",
        code_locked: `Too many tries. Wait ${check.retryAfterSec}s, then enter the current code.`,
      } as const;
      return jsonError(check.reason === "code_locked" ? 429 : 403, messages[check.reason], { reason: check.reason, retryAfterSec: check.retryAfterSec });
    }
  }
  let track;
  try {
    track = await getTrack(body.trackId);
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 429) return jsonError(503, "Spotify is busy, try again shortly", { retryAfterSec: err.retryAfterSec });
    throw err;
  }
  if (!track) return jsonError(404, "Track not found");
  if (!isAdmin && blockedTermIn(config, track)) return jsonError(422, "The organizers have blocked this track or artist");
  // Same checks that drive the badges in search (playing / up next / queued / cooldown / explicit / length).
  const unavailable = (await checkAvailability([track], config, isAdmin)).get(track.uri);
  if (unavailable) return jsonError(409, `Can't add this song: ${unavailable.label}`, { reason: unavailable.reason });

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
