// Shared, serializable types used by the server, worker and browser.

export type QueueSource = "admin" | "user";

export interface SpotifyTrackSummary {
  id: string;
  uri: string;
  title: string;
  artist: string;
  album: string;
  art: string | null;
  durationMs: number;
  explicit: boolean;
}

export interface QueueEntry extends SpotifyTrackSummary {
  entryId: string;
  source: QueueSource;
  votes: number;
  createdAt: number;
  submittedById: string;
  submittedByName: string;
  submittedByAvatar: string | null;
  /** User ids that upvoted this entry (community queue only). */
  voters: string[];
  /** Up-next only: already appended to Spotify's own queue (for crossfade). */
  queuedOnSpotify?: boolean;
  /** Up-next only: URI that was playing when this entry was locked (not "foreign"). */
  lockedDuring?: string;
  /** Up-next only: when we last asked Spotify to skip forward to it. */
  skipSentAt?: number;
  /** Up-next only: how many times we've skipped forward trying to reach it. */
  skipAttempts?: number;
}

export interface NowPlaying {
  uri: string;
  title: string;
  artist: string;
  art: string | null;
  durationMs: number;
  progressMs: number;
  isPlaying: boolean;
  /** Epoch ms when the snapshot was taken, so clients can interpolate progress. */
  fetchedAt: number;
  /** Present when the track came from the jukebox queue. */
  entry: Pick<QueueEntry, "submittedByName" | "submittedByAvatar" | "source" | "votes"> | null;
}

export interface JukeboxState {
  eventName: string;
  adminQueue: QueueEntry[];
  userQueue: QueueEntry[];
  /** Entry already handed to Spotify; locked against further votes. */
  upNext: QueueEntry | null;
  nowPlaying: NowPlaying | null;
  queueCap: number;
  total: number;
}

export interface EventConfig {
  id: string;
  name: string;
  queueCap: number;
  rateLimitCount: number;
  rateLimitWindowSec: number;
  maxDurationSec: number;
  allowExplicit: boolean;
}

export interface RateLimitStatus {
  limit: number;
  used: number;
  windowSec: number;
  /** Epoch ms when the next slot frees up (null if a slot is free now). */
  nextSlotAt: number | null;
  exempt: boolean;
}

export type BusMessage =
  | { type: "state"; state: JukeboxState }
  | { type: "now"; now: NowPlaying | null }
  | { type: "kick"; userId: string }
  | { type: "users"; userId?: string };
