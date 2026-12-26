import { env } from "./env";
import { prisma } from "./prisma";
import type { EventConfig } from "./types";

export async function getEventConfig(eventId: string = env.eventId): Promise<EventConfig> {
  const e = await prisma.event.upsert({ where: { id: eventId }, update: {}, create: { id: eventId } });
  return {
    id: e.id,
    name: e.name,
    queueCap: e.queueCap,
    rateLimitCount: e.rateLimitCount,
    rateLimitWindowSec: e.rateLimitWindowSec,
    maxDurationSec: e.maxDurationSec,
    allowExplicit: e.allowExplicit,
    replayCooldownMin: e.replayCooldownMin,
    maxQueuedPerUser: e.maxQueuedPerUser,
    skipVotePercent: e.skipVotePercent,
    fallbackPlaylist: e.fallbackPlaylist,
    blockedTerms: e.blockedTerms,
    playbackMode: e.playbackMode === "soloist" ? "soloist" : "api",
    requireScreenCode: e.requireScreenCode,
    hideAdminsFromLeaderboard: e.hideAdminsFromLeaderboard,
    leaderboardResetAt: e.leaderboardResetAt?.getTime() ?? null,
    historyClearedAt: e.historyClearedAt?.getTime() ?? null,
  };
}

/** First blocked term found in the track's title, artist or album, if any. */
export function blockedTermIn(config: EventConfig, t: { title: string; artist: string; album: string }): string | null {
  if (!config.blockedTerms.length) return null;
  const hay = `${t.title}\n${t.artist}\n${t.album}`.toLowerCase();
  return config.blockedTerms.find((term) => hay.includes(term)) ?? null;
}

/** Accepts spotify:playlist:ID, spotify:album:ID or an open.spotify.com link. */
export function normalizeContextUri(input: string): string | null {
  const s = input.trim();
  const m =
    s.match(/^spotify:(playlist|album):([A-Za-z0-9]{10,40})$/) ??
    s.match(/^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album)\/([A-Za-z0-9]{10,40})/);
  return m ? `spotify:${m[1]}:${m[2]}` : null;
}

const LIMITS = {
  queueCap: [1, 1000],
  rateLimitCount: [1, 100],
  rateLimitWindowSec: [1, 86400],
  maxDurationSec: [30, 3600],
  replayCooldownMin: [0, 1440],
  maxQueuedPerUser: [0, 100],
  skipVotePercent: [0, 100],
} as const;

/** Validates and applies a partial config update from the admin console. */
export async function updateEventConfig(input: Record<string, unknown>): Promise<EventConfig> {
  const data: Partial<Omit<EventConfig, "id" | "leaderboardResetAt" | "historyClearedAt">> = {};
  for (const [field, [min, max]] of Object.entries(LIMITS) as [keyof typeof LIMITS, readonly [number, number]][]) {
    if (input[field] === undefined) continue;
    const n = Number(input[field]);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${field} must be an integer between ${min} and ${max}`);
    data[field] = n;
  }
  if (input.allowExplicit !== undefined) data.allowExplicit = Boolean(input.allowExplicit);
  if (input.playbackMode !== undefined) {
    if (input.playbackMode !== "api" && input.playbackMode !== "soloist") throw new Error("playbackMode must be api or soloist");
    data.playbackMode = input.playbackMode;
  }
  if (input.requireScreenCode !== undefined) data.requireScreenCode = Boolean(input.requireScreenCode);
  if (input.hideAdminsFromLeaderboard !== undefined) data.hideAdminsFromLeaderboard = Boolean(input.hideAdminsFromLeaderboard);
  if (input.name !== undefined) {
    const name = String(input.name).trim();
    if (!name || name.length > 80) throw new Error("name must be 1-80 characters");
    data.name = name;
  }
  if (input.fallbackPlaylist !== undefined) {
    const raw = String(input.fallbackPlaylist ?? "").trim();
    if (!raw) data.fallbackPlaylist = null;
    else {
      const uri = normalizeContextUri(raw);
      if (!uri) throw new Error("Fallback playlist must be a Spotify playlist/album link or URI");
      data.fallbackPlaylist = uri;
    }
  }
  if (input.blockedTerms !== undefined) {
    const list = Array.isArray(input.blockedTerms) ? input.blockedTerms : String(input.blockedTerms).split(/[\n,]/);
    const terms = [...new Set(list.map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
    if (terms.length > 200 || terms.some((t) => t.length > 60)) throw new Error("Up to 200 blocked terms, 60 characters each");
    data.blockedTerms = terms;
  }
  await getEventConfig();
  await prisma.event.update({ where: { id: env.eventId }, data });
  return getEventConfig();
}
