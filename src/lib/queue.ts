import { randomUUID } from "node:crypto";
import { publish } from "./bus";
import { getEventConfig } from "./event-config";
import { env } from "./env";
import { keys } from "./keys";
import { redis } from "./redis";
import type {
  EventConfig,
  JukeboxState,
  Leaderboard,
  NowPlaying,
  QueueEntry,
  QueueSource,
  RateLimitStatus,
  SkipVoteState,
  SpotifyTrackSummary,
} from "./types";

export interface Submitter {
  id: string;
  name: string;
  image: string | null;
}

export type AddResult =
  | { ok: true; entryId: string; target: QueueSource }
  | { ok: false; reason: "duplicate" | "full" | "rate_limited" | "user_full"; retryAfterMs?: number };

/** Composite ZSET score: more votes sort first, then older entries (FIFO). */
export function queueScore(votes: number, createdAtMs: number) {
  return -votes + createdAtMs / 1e13;
}

export async function addTrack(opts: {
  submitter: Submitter;
  track: SpotifyTrackSummary;
  target: QueueSource;
  /** Admins skip the cap and rate limit. */
  bypassLimits: boolean;
  config: EventConfig;
}): Promise<AddResult> {
  const { submitter, track, target, bypassLimits, config } = opts;
  const k = keys();
  const entryId = randomUUID();
  const now = Date.now();
  const fields: Record<string, string> = {
    entryId,
    source: target,
    id: track.id,
    uri: track.uri,
    title: track.title,
    artist: track.artist,
    album: track.album,
    art: track.art ?? "",
    durationMs: String(track.durationMs),
    explicit: track.explicit ? "1" : "0",
    votes: "0",
    createdAt: String(now),
    submittedById: submitter.id,
    submittedByName: submitter.name,
    submittedByAvatar: submitter.image ?? "",
  };

  const res = await redis.jbAdd(
    k.adminQueue,
    k.userQueue,
    k.rateLimit(submitter.id),
    k.uris,
    k.track(entryId),
    k.userCounts,
    now,
    config.rateLimitWindowSec * 1000,
    config.rateLimitCount,
    config.queueCap,
    entryId,
    target,
    track.uri,
    bypassLimits ? "1" : "0",
    String(queueScore(0, now)),
    config.maxQueuedPerUser,
    submitter.id,
    ...Object.entries(fields).flat(),
  );

  switch (res[0]) {
    case "ok":
      return { ok: true, entryId, target };
    case "rate_limited":
      return { ok: false, reason: "rate_limited", retryAfterMs: Math.max(0, Number(res[1])) };
    case "duplicate":
    case "full":
    case "user_full":
      return { ok: false, reason: res[0] };
    default:
      throw new Error(`Unexpected add result: ${res[0]}`);
  }
}

export async function getRateLimitStatus(userId: string, config: EventConfig, exempt: boolean): Promise<RateLimitStatus> {
  const key = keys().rateLimit(userId);
  const windowMs = config.rateLimitWindowSec * 1000;
  const now = Date.now();
  const stamps = (await redis.zrangebyscore(key, now - windowMs, "+inf", "WITHSCORES"))
    .filter((_, i) => i % 2 === 1)
    .map(Number);
  const used = stamps.length;
  const nextSlotAt = used >= config.rateLimitCount && stamps.length ? stamps[0] + windowMs : null;
  return { limit: config.rateLimitCount, used, windowSec: config.rateLimitWindowSec, nextSlotAt, exempt };
}

export async function vote(entryId: string, userId: string, direction: "up" | "down") {
  const k = keys();
  const res = await redis.jbVote(k.userQueue, k.voters(entryId), k.track(entryId), entryId, userId, direction);
  if (res[0] !== "ok") return { ok: false as const };
  return { ok: true as const, votes: Number(res[1]), changed: res[2] === "1" };
}

function parseEntry(h: Record<string, string>, voters: string[] = []): QueueEntry {
  return {
    entryId: h.entryId,
    source: h.source as QueueSource,
    id: h.id,
    uri: h.uri,
    title: h.title,
    artist: h.artist,
    album: h.album,
    art: h.art || null,
    durationMs: Number(h.durationMs),
    explicit: h.explicit === "1",
    votes: Number(h.votes ?? 0),
    createdAt: Number(h.createdAt),
    submittedById: h.submittedById,
    submittedByName: h.submittedByName,
    submittedByAvatar: h.submittedByAvatar || null,
    voters,
  };
}

/** Atomically takes the next entry: admin FIFO first, then highest-voted community pick. */
export async function popNext(): Promise<QueueEntry | null> {
  const k = keys();
  const res = await redis.jbPop(k.adminQueue, k.userQueue, k.uris, k.userCounts, `event:${env.eventId}:`);
  if (!res) return null;
  const [entryId, source, ...flat] = res;
  const h: Record<string, string> = {};
  for (let i = 0; i < flat.length; i += 2) h[flat[i]] = flat[i + 1];
  if (!h.uri) return null; // orphaned id without metadata
  return parseEntry({ ...h, entryId, source });
}

export async function removeEntry(entryId: string) {
  const k = keys();
  return (await redis.jbRemove(k.adminQueue, k.userQueue, k.uris, k.userCounts, `event:${env.eventId}:`, entryId)) > 0;
}

/** A user withdrawing their own request (only while it's still waiting). */
export async function removeOwnEntry(entryId: string, userId: string): Promise<"removed" | "not_found" | "not_yours"> {
  const owner = await redis.hget(keys().track(entryId), "submittedById");
  if (!owner) return "not_found";
  if (owner !== userId) return "not_yours";
  return (await removeEntry(entryId)) ? "removed" : "not_found";
}

export type MoveAction = "promote" | "demote" | "up" | "down";

/** Admin reordering: promote/demote between queues, or nudge an organizer pick. */
export async function moveEntry(entryId: string, action: MoveAction): Promise<"ok" | "not_found" | "edge"> {
  const k = keys();
  return (await redis.jbMove(k.adminQueue, k.userQueue, k.track(entryId), entryId, action)) as "ok" | "not_found" | "edge";
}

/** Votes needed to skip: a share of the signed-in users who have the app open. */
export async function skipVotesNeeded(config: EventConfig): Promise<number> {
  const online = await redis.scard(keys().online);
  return Math.max(1, Math.ceil((Math.max(online, 1) * config.skipVotePercent) / 100));
}

async function getSkipVotes(config: EventConfig, nowPlaying: NowPlaying | null): Promise<SkipVoteState | null> {
  if (!config.skipVotePercent || !nowPlaying) return null;
  const [voters, needed] = await Promise.all([redis.smembers(keys().skipVotes(nowPlaying.uri)), skipVotesNeeded(config)]);
  return { uri: nowPlaying.uri, voters, needed };
}

export async function getLeaderboard(): Promise<Leaderboard | null> {
  const raw = await redis.get(keys().leaderboard);
  return raw ? (JSON.parse(raw) as Leaderboard) : null;
}

export async function getUpNext(): Promise<QueueEntry | null> {
  const raw = await redis.get(keys().upNext);
  return raw ? (JSON.parse(raw) as QueueEntry) : null;
}

export async function setUpNext(entry: QueueEntry | null) {
  if (entry) await redis.set(keys().upNext, JSON.stringify(entry));
  else await redis.del(keys().upNext);
}

export async function getNowPlaying(): Promise<NowPlaying | null> {
  const raw = await redis.get(keys().nowPlaying);
  return raw ? (JSON.parse(raw) as NowPlaying) : null;
}

export async function setNowPlaying(np: NowPlaying | null) {
  if (np) await redis.set(keys().nowPlaying, JSON.stringify(np));
  else await redis.del(keys().nowPlaying);
}

export async function getSnapshot(config?: EventConfig): Promise<JukeboxState> {
  const cfg = config ?? (await getEventConfig());
  const k = keys();
  const [adminIds, userIds, upNext, nowPlaying, leaderboard] = await Promise.all([
    redis.lrange(k.adminQueue, 0, -1),
    redis.zrange(k.userQueue, 0, -1),
    getUpNext(),
    getNowPlaying(),
    getLeaderboard(),
  ]);
  const skipVotes = await getSkipVotes(cfg, nowPlaying);

  const pipe = redis.pipeline();
  for (const id of adminIds) pipe.hgetall(k.track(id));
  for (const id of userIds) pipe.hgetall(k.track(id)).smembers(k.voters(id));
  const results = ((await pipe.exec()) ?? []).map(([, v]) => v);

  const adminQueue: QueueEntry[] = [];
  let i = 0;
  for (; i < adminIds.length; i++) {
    const h = results[i] as Record<string, string>;
    if (h?.uri) adminQueue.push(parseEntry(h));
  }
  const userQueue: QueueEntry[] = [];
  for (let j = 0; j < userIds.length; j++, i += 2) {
    const h = results[i] as Record<string, string>;
    if (h?.uri) userQueue.push(parseEntry(h, results[i + 1] as string[]));
  }

  return {
    eventName: cfg.name,
    adminQueue,
    userQueue,
    upNext,
    nowPlaying,
    queueCap: cfg.queueCap,
    total: adminQueue.length + userQueue.length,
    skipVotes,
    leaderboard,
  };
}

/** Recompute the full queue snapshot and broadcast it to every connected client. */
export async function publishState() {
  await publish({ type: "state", state: await getSnapshot() });
}
