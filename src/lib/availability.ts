import { env } from "./env";
import { keys } from "./keys";
import { prisma } from "./prisma";
import { getNowPlaying, getUpNext } from "./queue";
import { redis } from "./redis";
import type { EventConfig, SpotifyTrackSummary, Unavailable } from "./types";
import { formatMinutes } from "./format-time";

/**
 * Why each track can't be requested right now, keyed by URI (missing = OK).
 * Used for the badges in search and to reject requests. Admins skip the
 * event rules (length, explicit, replay cooldown) but not duplicates.
 * Blocked terms are handled separately: those tracks are hidden entirely.
 */
export async function checkAvailability(
  tracks: SpotifyTrackSummary[],
  config: EventConfig,
  isAdmin: boolean,
): Promise<Map<string, Unavailable>> {
  const out = new Map<string, Unavailable>();
  if (!tracks.length) return out;
  const uris = tracks.map((t) => t.uri);
  const cooldownMs = config.replayCooldownMin * 60_000;

  const [np, upNext, queued, recent] = await Promise.all([
    getNowPlaying(),
    getUpNext(),
    redis.smismember(keys().uris, ...uris),
    !isAdmin && cooldownMs > 0
      ? prisma.playHistory.groupBy({
          by: ["trackUri"],
          where: { eventId: env.eventId, trackUri: { in: uris }, queuedAt: { gte: new Date(Date.now() - cooldownMs) } },
          _max: { queuedAt: true },
        })
      : Promise.resolve([]),
  ]);
  const lastPlayed = new Map(recent.map((r) => [r.trackUri, r._max.queuedAt!.getTime()]));
  const now = Date.now();

  tracks.forEach((t, i) => {
    let u: Unavailable | null = null;
    if (np?.uri === t.uri) u = { reason: "playing", label: "Playing now" };
    else if (upNext?.uri === t.uri) u = { reason: "up_next", label: "Up next" };
    else if (queued[i] === 1) u = { reason: "queued", label: "In queue" };
    else if (lastPlayed.has(t.uri)) {
      const at = lastPlayed.get(t.uri)!;
      u = { reason: "recent", label: `Played ${formatMinutes(now - at)} ago · back in ${formatMinutes(at + cooldownMs - now)}` };
    } else if (!isAdmin && t.explicit && !config.allowExplicit) u = { reason: "explicit", label: "Explicit not allowed" };
    else if (!isAdmin && t.durationMs > config.maxDurationSec * 1000) {
      u = { reason: "too_long", label: `Too long (max ${formatMinutes(config.maxDurationSec * 1000)})` };
    }
    if (u) out.set(t.uri, u);
  });
  return out;
}
