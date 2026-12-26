/**
 * How long the worker can wait before asking Spotify for the player again.
 * Spotify tells us how much of the song is left, so between songs' ends there
 * is little to learn: poll rarely mid-song, and only as needed near the end.
 * (Every poll counts toward the app's Spotify rate limit.)
 */
export interface PollInput {
  player: { isPlaying: boolean; remainingMs: number } | null;
  /** A track was just changed: Spotify's answers may be stale for a moment. */
  settling: boolean;
  /** Up next is already in Spotify's queue, so Spotify changes track by itself. */
  queuedOnSpotify: boolean;
  /** We must act right at the end (a queued song or the fallback playlist to start). */
  startAtEnd: boolean;
  /** Mid-song interval, lock window and direct-start point. */
  pollMs: number;
  lockMs: number;
  endMs: number;
}

const NEAR_END_MS = 3000;
const PAUSED_MS = 15_000;
const IDLE_MS = 30_000;
const IDLE_QUEUED_MS = 10_000;

export function nextPollDelay(i: PollInput): number {
  if (i.settling) return NEAR_END_MS;
  if (!i.player) return i.startAtEnd ? IDLE_QUEUED_MS : IDLE_MS;
  if (!i.player.isPlaying) return PAUSED_MS;

  const left = i.player.remainingMs;
  // Mid-song: but wake up in time to lock the next song.
  if (left > i.lockMs) return Math.max(500, Math.min(i.pollMs, left - i.lockMs + 100));
  // Spotify does the transition: look shortly after the song should have ended.
  if (i.queuedOnSpotify || !i.startAtEnd) return Math.min(NEAR_END_MS, Math.max(0, left) + 500);
  return Math.max(500, Math.min(NEAR_END_MS, left - i.endMs));
}
