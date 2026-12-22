import { env } from "./env";
import { getEventConfig } from "./event-config";
import { keys } from "./keys";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { getNowPlaying, getUpNext, popNext, publishState, setNowPlaying, setUpNext } from "./queue";
import { redis } from "./redis";
import {
  addToSpotifyQueue,
  getCurrentlyPlaying,
  playContext,
  playNow,
  setRepeatOff,
  skipToNext,
  type PlayerSnapshot,
} from "./spotify";
import type { EventConfig, Leaderboard, NowPlaying, QueueEntry } from "./types";

/**
 * The web queue is the source of truth. Only the single locked "up next"
 * track is ever placed in Spotify's own queue (~15s before the end), so
 * Spotify transitions to it naturally and its crossfade setting applies.
 * Everything else (skips, idle starts, fallbacks) is started directly with
 * `PUT /me/player/play`.
 *
 * Invariant: a track that is already in Spotify's queue is never started with
 * `playNow` (that would leave the queued copy behind and Spotify would play the
 * song a second time). It is reached with `skipToNext` instead.
 */

/** Ignore stale player reads for this long after we change track. */
export const SETTLE_MS = 5000;
/** Give up skipping towards a queued up-next after this many tries and play it directly. */
const MAX_SKIP_ATTEMPTS = 3;

/** Spotify may relink a track to a different URI for the market; match either. */
export function isSameTrack(player: Pick<PlayerSnapshot, "uri" | "linkedFromUri"> | null, uri: string | undefined) {
  return !!player && !!uri && (player.uri === uri || player.linkedFromUri === uri);
}

export interface CurrentTrack {
  entry: QueueEntry;
  startedAt: number;
}

export async function getCurrent(): Promise<CurrentTrack | null> {
  const raw = await redis.get(keys().current);
  return raw ? (JSON.parse(raw) as CurrentTrack) : null;
}

async function setCurrent(c: CurrentTrack | null) {
  if (c) await redis.set(keys().current, JSON.stringify(c));
  else await redis.del(keys().current);
}

export function toNowPlaying(p: PlayerSnapshot, entry: QueueEntry | null, fallbackUri?: string | null): NowPlaying {
  return {
    fallback: !entry && !!fallbackUri && p.contextUri === fallbackUri,
    uri: p.uri,
    title: p.title,
    artist: p.artist,
    art: p.art,
    durationMs: p.durationMs,
    progressMs: p.progressMs,
    isPlaying: p.isPlaying,
    fetchedAt: Date.now(),
    entry: entry
      ? {
          submittedByName: entry.submittedByName,
          submittedByAvatar: entry.submittedByAvatar,
          source: entry.source,
          votes: entry.votes,
        }
      : null,
  };
}

async function logPlay(entry: QueueEntry) {
  try {
    const submitter = await prisma.user.findUnique({ where: { id: entry.submittedById }, select: { id: true } });
    await prisma.playHistory.create({
      data: {
        eventId: env.eventId,
        entryId: entry.entryId,
        trackUri: entry.uri,
        title: entry.title,
        artist: entry.artist,
        art: entry.art,
        source: entry.source,
        votes: entry.votes,
        submittedById: submitter?.id ?? null,
      },
    });
  } catch (err) {
    console.error("[playback] failed to log play", err);
  }
  await refreshLeaderboard().catch((err) => console.error("[playback] leaderboard refresh failed", err));
}

/**
 * Recomputes tonight's top DJs and most-loved track (cached for the projector).
 * Honors the admin's "hide organizers" switch and the last leaderboard reset.
 */
export async function refreshLeaderboard() {
  const cfg = await getEventConfig();
  const where = leaderboardWhere(cfg);
  const groups = await prisma.playHistory.groupBy({
    by: ["submittedById"],
    where,
    _count: { _all: true },
    _sum: { votes: true },
    orderBy: [{ _count: { submittedById: "desc" } }, { _sum: { votes: "desc" } }],
    take: 5,
  });
  return storeLeaderboard(groups, where);
}

/** Plays that count toward the ranking (community picks since the last reset, admins optionally hidden). */
export function leaderboardWhere(cfg: EventConfig): Prisma.PlayHistoryWhereInput {
  return {
    eventId: env.eventId,
    source: "user",
    submittedById: { not: null },
    ...(cfg.leaderboardResetAt ? { queuedAt: { gt: new Date(cfg.leaderboardResetAt) } } : {}),
    ...(cfg.hideAdminsFromLeaderboard ? { submittedBy: { role: { not: "admin" } } } : {}),
  };
}

async function storeLeaderboard(
  groups: { submittedById: string | null; _count: { _all: number }; _sum: { votes: number | null } }[],
  where: Prisma.PlayHistoryWhereInput,
) {
  const ids = groups.map((g) => g.submittedById!);
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, discordUsername: true, image: true } });
  const byId = new Map(users.map((u) => [u.id, u]));
  const top = await prisma.playHistory.findFirst({
    where: { ...where, votes: { gt: 0 } },
    orderBy: [{ votes: "desc" }, { queuedAt: "asc" }],
    include: { submittedBy: { select: { name: true, discordUsername: true } } },
  });
  const board: Leaderboard = {
    topDjs: groups.flatMap((g) => {
      const u = byId.get(g.submittedById!);
      return u ? [{ userId: u.id, name: u.discordUsername ?? u.name, image: u.image, plays: g._count._all, votes: g._sum.votes ?? 0 }] : [];
    }),
    topTrack: top
      ? { title: top.title, artist: top.artist, votes: top.votes, submittedByName: top.submittedBy ? (top.submittedBy.discordUsername ?? top.submittedBy.name) : null }
      : null,
  };
  await redis.set(keys().leaderboard, JSON.stringify(board));
}

/**
 * Plays the next jukebox track right now: the locked "up next" entry if there
 * is one, otherwise the head of the queue (organizer picks first, then most
 * voted). Returns the entry that started, or null when the queue is empty or
 * another transition is already in progress.
 *
 * If Spotify refuses (e.g. no active device) the entry is kept as "up next"
 * so it isn't lost, and the error is rethrown.
 */
async function withTransitionLock<T>(fn: () => Promise<T>): Promise<T | null> {
  const lockKey = keys().transitionLock;
  const token = `${process.pid}:${Date.now()}:${Math.random()}`;
  if (!(await redis.set(lockKey, token, "PX", 8000, "NX"))) return null;
  try {
    return await fn();
  } finally {
    if ((await redis.get(lockKey)) === token) await redis.del(lockKey);
  }
}

async function markStarted(entry: QueueEntry, player?: PlayerSnapshot) {
  const clean: QueueEntry = { ...entry };
  delete clean.queuedOnSpotify;
  delete clean.lockedDuring;
  delete clean.skipSentAt;
  delete clean.skipAttempts;
  await setUpNext(null);
  await setCurrent({ entry: clean, startedAt: Date.now() });
  await setNowPlaying(
    toNowPlaying(
      player ?? { uri: entry.uri, title: entry.title, artist: entry.artist, art: entry.art, durationMs: entry.durationMs, progressMs: 0, isPlaying: true },
      clean,
    ),
  );
  await logPlay(clean);
  await publishState();
}

/**
 * ~15s before the end: pop the next entry, lock it as "up next" (no more
 * votes) and append it to Spotify's queue. If Spotify refuses, the entry stays
 * locked with queuedOnSpotify=false and pushUpNextToSpotify() retries.
 */
export async function lockUpNext(playingUri: string): Promise<QueueEntry | null> {
  return withTransitionLock(async () => {
    if (await getUpNext()) return null;
    // A track was just started (e.g. admin skip raced this tick): the caller's
    // "time remaining" belonged to the previous track, so don't lock yet.
    const current = await getCurrent();
    if (current && Date.now() - current.startedAt < SETTLE_MS) return null;
    const entry = await popNext();
    if (!entry) return null;
    await setUpNext({ ...entry, queuedOnSpotify: false, lockedDuring: playingUri });
    await publishState();
    console.log(`[playback] locked up next: ${entry.title} — ${entry.artist} (${entry.source})`);
    await pushUpNextToSpotify();
    return entry;
  });
}

/** Appends the locked entry to Spotify's queue if it isn't there yet. */
export async function pushUpNextToSpotify(): Promise<boolean> {
  const upNext = await getUpNext();
  if (!upNext || upNext.queuedOnSpotify) return false;
  await addToSpotifyQueue(upNext.uri);
  await setUpNext({ ...upNext, queuedOnSpotify: true });
  console.log(`[playback] queued on Spotify: ${upNext.title}`);
  return true;
}

/** Worker retry of a failed push, serialized with removals and track changes. */
export async function retryUpNextPush(): Promise<boolean> {
  return (await withTransitionLock(pushUpNextToSpotify)) ?? false;
}

export type RemoveUpNextResult = "removed" | "locked" | "busy" | "not_up_next";

/**
 * Removes the up-next entry, unless it's already in Spotify's queue: Spotify
 * has no API to take it back out, so from then on it's locked and will play.
 * Runs under the transition lock so it can't race the push to Spotify.
 */
export async function removeUpNext(entryId: string): Promise<RemoveUpNextResult> {
  const res = await withTransitionLock(async (): Promise<RemoveUpNextResult> => {
    const upNext = await getUpNext();
    if (upNext?.entryId !== entryId) return "not_up_next";
    if (upNext.queuedOnSpotify) return "locked";
    await setUpNext(null);
    await publishState();
    return "removed";
  });
  return res ?? "busy";
}

/** Spotify reached our queued up-next track on its own (crossfade path). */
export async function adoptUpNext(player: PlayerSnapshot): Promise<QueueEntry | null> {
  return withTransitionLock(async () => {
    const upNext = await getUpNext();
    if (!upNext?.queuedOnSpotify || !isSameTrack(player, upNext.uri)) return null;
    await markStarted(upNext, player);
    console.log(`[playback] Spotify started up next: ${upNext.title}`);
    return upNext;
  });
}

/**
 * Moves playback to the next jukebox track now. If the up-next entry is
 * already in Spotify's queue we skip forward to it (the worker adopts it once
 * Spotify reports it); otherwise it is started directly.
 */
export async function startNextTrack(): Promise<QueueEntry | null> {
  return withTransitionLock(async () => {
    let entry = await getUpNext();
    if (!entry) {
      entry = await popNext();
      if (!entry) return null;
      await setUpNext(entry); // keep it safe until Spotify accepts it
    }

    if (entry.queuedOnSpotify && (entry.skipAttempts ?? 0) < MAX_SKIP_ATTEMPTS) {
      const attempts = (entry.skipAttempts ?? 0) + 1;
      await setUpNext({ ...entry, skipSentAt: Date.now(), skipAttempts: attempts });
      await skipToNext();
      console.log(`[playback] skipping forward to queued ${entry.title} (attempt ${attempts})`);
      return entry;
    }

    await playNow(entry.uri);
    await setRepeatOff().catch((err) => console.warn("[playback] could not turn repeat off", err?.message));
    await markStarted(entry);
    console.log(`[playback] started ${entry.title} — ${entry.artist} (${entry.source})`);
    return entry;
  });
}

/** Marks a track change we made, so the worker ignores stale player reads. */
async function settleFor(ms = SETTLE_MS) {
  await redis.set(keys().settle, "1", "PX", ms);
}

export async function isSettling() {
  return (await redis.exists(keys().settle)) === 1;
}

/** Starts the organizer's fallback playlist (on shuffle) when the queue is empty. */
export async function startFallback(contextUri: string): Promise<boolean> {
  return (
    (await withTransitionLock(async () => {
      if (await hasQueuedTrack()) return false; // someone just added a song
      await playContext(contextUri);
      await settleFor();
      await setCurrent(null);
      console.log(`[playback] queue empty, playing fallback ${contextUri}`);
      return true;
    })) ?? false
  );
}

export type SkipResult = { playing: { title: string; artist: string } | null; note?: string };

/**
 * Skips the current song (admin Skip and crowd vote-skip). Goes to the next
 * web-queue track; with an empty queue it plays the fallback playlist, or lets
 * Spotify move on. Returns null when another track change is in progress.
 */
export async function skipCurrent(): Promise<SkipResult | null> {
  const np = await getNowPlaying();
  if (np) await redis.del(keys().skipVotes(np.uri));

  if (await hasQueuedTrack()) {
    const started = await startNextTrack();
    return started ? { playing: { title: started.title, artist: started.artist } } : null;
  }

  const { fallbackPlaylist } = await getEventConfig();
  if (fallbackPlaylist) {
    const player = await getCurrentlyPlaying();
    if (player?.contextUri !== fallbackPlaylist) {
      if (!(await startFallback(fallbackPlaylist))) return null;
      return { playing: null, note: "Queue is empty, so the fallback playlist is playing" };
    }
    await skipToNext();
    await settleFor();
    return { playing: null, note: "Next song from the fallback playlist" };
  }

  await skipToNext();
  await settleFor();
  return { playing: null, note: "Jukebox queue is empty, so Spotify picked the next track" };
}

/** True if a queued track exists (locked up-next or anything in either queue). */
export async function hasQueuedTrack(): Promise<boolean> {
  const k = keys();
  const [upNext, a, u] = await Promise.all([redis.exists(k.upNext), redis.llen(k.adminQueue), redis.zcard(k.userQueue)]);
  return upNext + a + u > 0;
}
