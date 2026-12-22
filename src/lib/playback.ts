import { env } from "./env";
import { keys } from "./keys";
import { prisma } from "./prisma";
import { getUpNext, popNext, publishState, setNowPlaying, setUpNext } from "./queue";
import { redis } from "./redis";
import { addToSpotifyQueue, playNow, type PlayerSnapshot } from "./spotify";
import type { NowPlaying, QueueEntry } from "./types";

/**
 * The web queue is the source of truth. Only the single locked "up next"
 * track is ever placed in Spotify's own queue (~15s before the end), so
 * Spotify transitions to it naturally and its crossfade setting applies.
 * Everything else (skips, idle starts, fallbacks) is started directly with
 * `PUT /me/player/play`.
 */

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

export function toNowPlaying(p: PlayerSnapshot, entry: QueueEntry | null): NowPlaying {
  return {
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
        source: entry.source,
        votes: entry.votes,
        submittedById: submitter?.id ?? null,
      },
    });
  } catch (err) {
    console.error("[playback] failed to log play", err);
  }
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
export async function lockUpNext(): Promise<QueueEntry | null> {
  return withTransitionLock(async () => {
    if (await getUpNext()) return null;
    const entry = await popNext();
    if (!entry) return null;
    await setUpNext({ ...entry, queuedOnSpotify: false });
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

/** Spotify reached our queued up-next track on its own (crossfade path). */
export async function adoptUpNext(player: PlayerSnapshot): Promise<QueueEntry | null> {
  return withTransitionLock(async () => {
    const upNext = await getUpNext();
    if (!upNext || upNext.uri !== player.uri) return null;
    await markStarted(upNext, player);
    console.log(`[playback] Spotify started up next: ${upNext.title}`);
    return upNext;
  });
}

export async function startNextTrack(): Promise<QueueEntry | null> {
  return withTransitionLock(async () => {
    let entry = await getUpNext();
    if (!entry) {
      entry = await popNext();
      if (!entry) return null;
      await setUpNext(entry); // keep it safe until Spotify accepts it
    }
    await playNow(entry.uri);
    await markStarted(entry);
    console.log(`[playback] started ${entry.title} — ${entry.artist} (${entry.source})`);
    return entry;
  });
}

/** True if a queued track exists (locked up-next or anything in either queue). */
export async function hasQueuedTrack(): Promise<boolean> {
  const k = keys();
  const [upNext, a, u] = await Promise.all([redis.exists(k.upNext), redis.llen(k.adminQueue), redis.zcard(k.userQueue)]);
  return upNext + a + u > 0;
}
