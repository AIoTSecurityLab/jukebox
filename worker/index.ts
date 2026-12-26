/**
 * Playback worker: the web queue drives the venue's Spotify player.
 *
 *  - Polls the host's player as rarely as it can (see src/lib/poll-delay.ts),
 *    and sooner when a skip or a first request changes things in Redis.
 *  - ~15s before the current track ends, pops the next entry (organizer picks
 *    first, then most voted), locks it as "up next" so voting on it stops, and
 *    appends it to Spotify's own queue. Spotify then moves to it by itself, so
 *    the host's Crossfade setting works.
 *  - When Spotify starts that track, it becomes Now Playing (with attribution).
 *  - Fallback: if the track couldn't be queued on Spotify, or the player is
 *    idle, the worker starts the next entry directly.
 *  - Admin "Skip" uses Spotify "next" when up next is already queued there,
 *    otherwise it starts the next web-queue track directly.
 *  - If Spotify moves to some other track while our up next is queued (stale
 *    or hand-queued items ahead of it), the worker skips forward to it.
 *  - When the queue is empty and the organizer set a fallback playlist, it
 *    plays that instead of letting Spotify autoplay pick random songs.
 */
import { publish } from "../src/lib/bus";
import { getEventConfig } from "../src/lib/event-config";
import { env } from "../src/lib/env";
import {
  adoptUpNext,
  getCurrent,
  hasQueuedTrack,
  isSameTrack,
  isSettling,
  refreshLeaderboard,
  lockUpNext,
  retryUpNextPush,
  SETTLE_MS,
  startFallback,
  startNextTrack,
  toNowPlaying,
} from "../src/lib/playback";
import { keys } from "../src/lib/keys";
import { nextPollDelay } from "../src/lib/poll-delay";
import { prisma } from "../src/lib/prisma";
import { getNowPlaying, getUpNext, publishState, setNowPlaying } from "../src/lib/queue";
import { redis } from "../src/lib/redis";
import { getCurrentlyPlaying, usingSoloist } from "../src/lib/player";
import { SpotifyError, type PlayerSnapshot } from "../src/lib/spotify";
import { getSpeaker } from "../src/lib/speaker";
import type { EventConfig } from "../src/lib/types";

/** With Soloist, "polling" only reads Redis, so it's free to look often. */
const SOLOIST_POLL_MS = 3000;
const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 10_000);
const LOCK_MS = Number(process.env.WORKER_LOCK_MS ?? 15000);
/** Start the next track when this little of the current one is left. */
const END_MS = Number(process.env.WORKER_END_MS ?? 1500);

let running = true;
let last: { uri: string; remainingMs: number; progressMs: number } | null = null;
let lastWarn = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Local state that makes an early poll worthwhile: a track change or skip, or a first queued song. */
async function wakeSignal() {
  const k = keys();
  const [current, upNext, settling, queued, speaker] = await Promise.all([redis.get(k.current), redis.get(k.upNext), isSettling(), hasQueuedTrack(), getSpeaker()]);
  return JSON.stringify([current, upNext, settling, queued, !!speaker, speaker?.player?.uri, speaker?.player?.isPlaying]);
}

/** Waits `ms`, or until the web app changes something (checks Redis, not Spotify). */
async function waitForNextPoll(ms: number) {
  const until = Date.now() + ms;
  const before = await wakeSignal();
  while (running && Date.now() < until) {
    await sleep(Math.min(1000, Math.max(0, until - Date.now())));
    if (Date.now() < until && (await wakeSignal()) !== before) return;
  }
}

/** Waits out an error or rate limit, but not once Soloist can take over from the Web API. */
async function waitAfterError(ms: number) {
  const until = Date.now() + ms;
  const hadSoloist = await usingSoloist().catch(() => false);
  while (running && Date.now() < until) {
    await sleep(Math.min(1000, Math.max(0, until - Date.now())));
    if (!hadSoloist && (await usingSoloist().catch(() => false))) return;
  }
}

/** Event settings change rarely; don't hit PostgreSQL on every poll. */
let configCache: { at: number; value: EventConfig } | null = null;
async function config(): Promise<EventConfig> {
  if (!configCache || Date.now() - configCache.at > 10_000) configCache = { at: Date.now(), value: await getEventConfig() };
  return configCache.value;
}

function warnOnce(msg: string) {
  if (msg !== lastWarn) console.warn(`[worker] ${msg}`);
  lastWarn = msg;
}

async function tryStartNext(reason: string) {
  try {
    const started = await startNextTrack();
    if (started) {
      console.log(`[worker] (${reason})`);
      lastWarn = "";
    }
    return started;
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 404) {
      warnOnce("No active Spotify device. Open Spotify on the venue machine (the track waits as up next).");
      return null;
    }
    throw err;
  }
}

async function tick(): Promise<number> {
  let player: PlayerSnapshot | null;
  try {
    player = await getCurrentlyPlaying();
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 412) {
      warnOnce("No Spotify host connected yet. An admin can connect one from /admin.");
      if (await getNowPlaying()) {
        await setNowPlaying(null);
        await publish({ type: "now", now: null });
      }
      return 10_000;
    }
    throw err;
  }

  const current = await getCurrent();
  let upNext = await getUpNext();
  const now = Date.now();
  const cfg = await config();
  const settling =
    (!!current && now - current.startedAt < SETTLE_MS) ||
    (!!upNext?.skipSentAt && now - upNext.skipSentAt < SETTLE_MS) ||
    (await isSettling());
  const remaining = player ? player.durationMs - player.progressMs : 0;

  // 1. Spotify reached the up-next track we queued (crossfade path).
  if (player && upNext?.queuedOnSpotify && isSameTrack(player, upNext.uri)) {
    // The same song can be queued again while it's playing: then only adopt it
    // once Spotify has actually restarted it (progress jumped back).
    const alreadyPlaying = upNext.lockedDuring === player.uri || isSameTrack(player, current?.entry.uri);
    const restarted = !!last && last.uri === player.uri && player.progressMs + 3000 < last.progressMs;
    if ((!alreadyPlaying || restarted) && (await adoptUpNext(player))) {
      last = null;
      return 1000;
    }
  }

  // 1b. Spotify moved to a track that is neither ours nor what was playing when
  // we locked up next: something sits ahead of our track in Spotify's queue
  // (or it was dropped). Skip forward to it instead of drifting off.
  if (
    player &&
    !settling &&
    upNext?.queuedOnSpotify &&
    !isSameTrack(player, upNext.uri) &&
    !isSameTrack(player, upNext.lockedDuring) &&
    !isSameTrack(player, current?.entry.uri)
  ) {
    if (await tryStartNext(`Spotify played "${player.title}" instead of up next`)) {
      last = null;
      return 1000;
    }
  }

  // 2. Lock the next pick ~15s before the end and queue it on Spotify.
  if (player && player.isPlaying && !settling && remaining <= LOCK_MS && !upNext) {
    try {
      await lockUpNext(player.uri); // broadcasts the locked state itself
    } catch (err) {
      if (err instanceof SpotifyError && err.status === 404) warnOnce("Could not queue on Spotify: no active device.");
      else throw err;
    }
    upNext = await getUpNext();
  } else if (upNext && !upNext.queuedOnSpotify && player?.isPlaying && remaining > END_MS) {
    // Retry a queue push that failed earlier.
    try {
      await retryUpNextPush();
      upNext = await getUpNext();
    } catch (err) {
      if (!(err instanceof SpotifyError && err.status === 404)) throw err;
    }
  }

  // 3. Direct-play fallback (Spotify doesn't have our track queued, or is idle).
  if (!settling && (await hasQueuedTrack())) {
    const spotifyHasIt = !!upNext?.queuedOnSpotify;
    const idle = !player || (!player.isPlaying && player.progressMs === 0);
    const endingNow = !spotifyHasIt && !!player && player.isPlaying && remaining <= END_MS;
    const endedBetweenPolls =
      !spotifyHasIt && !!player && !!last && last.remainingMs <= LOCK_MS && player.uri !== last.uri && !isSameTrack(player, current?.entry.uri);

    const reason = idle ? "player idle" : endingNow ? "track ending" : endedBetweenPolls ? "track ended" : null;
    if (reason && (await tryStartNext(reason))) {
      last = null;
      return 1000;
    }
  }

  // 4. Queue is empty: play the fallback playlist rather than Spotify autoplay.
  if (cfg.fallbackPlaylist && !settling && player?.contextUri !== cfg.fallbackPlaylist && !(await hasQueuedTrack())) {
    const idle = !player || (!player.isPlaying && player.progressMs === 0);
    const endingNow = !!player && player.isPlaying && remaining <= END_MS;
    const endedBetweenPolls = !!player && !!last && last.remainingMs <= LOCK_MS && player.uri !== last.uri;
    if (idle || endingNow || endedBetweenPolls) {
      try {
        if (await startFallback(cfg.fallbackPlaylist)) {
          last = null;
          await publishState();
          return 1000;
        }
      } catch (err) {
        if (err instanceof SpotifyError && err.status === 404) warnOnce("No active Spotify device for the fallback playlist.");
        else if (err instanceof SpotifyError && (err.status === 400 || err.status === 403)) warnOnce(`Fallback playlist failed: ${err.message}`);
        else throw err;
      }
    }
  }

  // Broadcast the player state, attributed to the jukebox entry if it's ours.
  const previous = await getNowPlaying();
  if (!(settling && player && current && !isSameTrack(player, current.entry.uri))) {
    const entry = current && isSameTrack(player, current.entry.uri) ? current.entry : null;
    const np = player ? toNowPlaying(player, entry, cfg.fallbackPlaylist) : null;
    await setNowPlaying(np);
    if (previous?.uri !== np?.uri) await publishState();
    else await publish({ type: "now", now: np });
  }

  last = player ? { uri: player.uri, remainingMs: remaining, progressMs: player.progressMs } : null;

  const soloist = await usingSoloist();
  const delay = nextPollDelay({
    player: player && { isPlaying: player.isPlaying, remainingMs: remaining },
    settling,
    queuedOnSpotify: !!upNext?.queuedOnSpotify,
    startAtEnd: !!cfg.fallbackPlaylist || (await hasQueuedTrack()),
    pollMs: POLL_MS,
    lockMs: LOCK_MS,
    endMs: END_MS,
  });
  return soloist ? Math.min(delay, SOLOIST_POLL_MS) : delay;
}

async function main() {
  await redis.connect().catch(() => {}); // lazyConnect; commands also auto-connect
  await getEventConfig(); // make sure the event row exists
  await refreshLeaderboard().catch((err) => console.error("[worker] leaderboard refresh failed", err));
  console.log(`[worker] started for event "${env.eventId}" (poll ${POLL_MS}ms, lock ${LOCK_MS}ms, end ${END_MS}ms)`);

  while (running) {
    let delay = POLL_MS;
    let ok = false;
    try {
      delay = await tick();
      ok = true;
      if (lastWarn === "rate_limited") {
        console.log("[worker] Spotify rate limit cleared");
        lastWarn = "";
      }
    } catch (err) {
      if (err instanceof SpotifyError && err.status === 429) {
        // The shared cooldown (set by whichever process got the 429) keeps
        // everyone off Spotify; re-check at least every 30s so a long
        // Retry-After doesn't leave the worker asleep past it.
        const waitSec = err.retryAfterSec ?? 5;
        delay = Math.min(waitSec, 30) * 1000 + 250;
        // One log line per cooldown, not one per re-check.
        if (lastWarn !== "rate_limited") console.warn(`[worker] Spotify rate limited (Retry-After ${waitSec}s). Playback control paused until the cooldown clears.`);
        lastWarn = "rate_limited";
      } else {
        console.error("[worker] tick failed", err);
        delay = 5000;
      }
    }
    // After an error (including a rate limit) wait the full time.
    if (ok) await waitForNextPoll(delay).catch(() => sleep(1000));
    else await waitAfterError(delay);
  }
}

async function shutdown() {
  running = false;
  await prisma.$disconnect();
  redis.disconnect();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
