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
  /** True when it's playing from the organizer's fallback playlist. */
  fallback?: boolean;
}

export interface SkipVoteState {
  /** Track the votes are for (votes reset when the track changes). */
  uri: string;
  voters: string[];
  needed: number;
}

export interface LeaderboardRow {
  userId: string;
  name: string;
  image: string | null;
  plays: number;
  votes: number;
}

export interface Leaderboard {
  topDjs: LeaderboardRow[];
  topTrack: { title: string; artist: string; votes: number; submittedByName: string | null } | null;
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
  /** null when vote-to-skip is off or nothing is playing. */
  skipVotes: SkipVoteState | null;
  leaderboard: Leaderboard | null;
}

export type PlaybackMode = "api" | "soloist";

export interface EventConfig {
  id: string;
  name: string;
  queueCap: number;
  rateLimitCount: number;
  rateLimitWindowSec: number;
  maxDurationSec: number;
  allowExplicit: boolean;
  replayCooldownMin: number;
  maxQueuedPerUser: number;
  skipVotePercent: number;
  fallbackPlaylist: string | null;
  blockedTerms: string[];
  /** How playback is controlled; "soloist" falls back to the Web API while the speaker PC is away. */
  playbackMode: PlaybackMode;
  /** Song requests need the rotating code shown on the venue screen (admins exempt). */
  requireScreenCode: boolean;
  hideAdminsFromLeaderboard: boolean;
  /** Epoch ms; the leaderboard only counts plays after this. */
  leaderboardResetAt: number | null;
  /** Epoch ms; "Recently played" only lists plays after this. */
  historyClearedAt: number | null;
}

/** Why a search result can't be requested right now (shown as a badge). */
export type UnavailableReason = "playing" | "up_next" | "queued" | "recent" | "explicit" | "too_long";
export interface Unavailable {
  reason: UnavailableReason;
  label: string;
}
export type SearchResult = SpotifyTrackSummary & { unavailable?: Unavailable };

export interface HistoryItem {
  id: string;
  uri: string;
  title: string;
  artist: string;
  art: string | null;
  source: QueueSource;
  votes: number;
  submittedByName: string | null;
  playedAt: number;
}

export interface AdminActionItem {
  id: string;
  adminName: string;
  action: string;
  summary: string;
  createdAt: number;
}

export interface RateLimitStatus {
  limit: number;
  used: number;
  windowSec: number;
  /** Epoch ms when the next slot frees up (null if a slot is free now). */
  nextSlotAt: number | null;
  exempt: boolean;
}

export interface ScreenCodeStatus {
  enabled: boolean;
  /** null when codes are off or this browser isn't a paired venue screen. */
  current: { code: string; expiresInMs: number; periodMs: number } | null;
}

/** Sent by the speaker PC helper whenever something changes, and every few seconds. */
export interface SpeakerReport {
  /** Soloist is running and paired with a Spotify account. */
  ready: boolean;
  deviceName: string;
  player: {
    uri: string;
    title: string;
    artist: string;
    art: string | null;
    durationMs: number;
    progressMs: number;
    isPlaying: boolean;
    /** False while paused or buffering: the position isn't moving. */
    advancing: boolean;
    contextUri: string | null;
  } | null;
}

export type SpeakerCommand = { type: "play" | "play_context" | "queue"; uri: string } | { type: "resume" | "pause" | "next" };
export type SpeakerReply = { ok: true } | { ok: false; error: string };

export type BusMessage =
  | { type: "state"; state: JukeboxState }
  | { type: "now"; now: NowPlaying | null }
  | { type: "kick"; userId: string }
  | { type: "users"; userId?: string; all?: boolean }
  | { type: "history" }
  | { type: "log" }
  | { type: "speaker_kick" };
