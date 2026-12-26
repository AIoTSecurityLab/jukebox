import { env } from "./env";

/** Redis key layout. Everything queue-related is namespaced by event id. */
export function keys(eventId: string = env.eventId) {
  const p = `event:${eventId}`;
  return {
    adminQueue: `${p}:admin_queue`, // LIST  – strict FIFO organizer picks
    userQueue: `${p}:user_queue`, // ZSET  – upvote-ranked community picks
    track: (entryId: string) => `${p}:track:${entryId}`, // HASH
    voters: (entryId: string) => `${p}:voters:${entryId}`, // SET of user ids
    uris: `${p}:uris`, // SET   – track URIs currently queued (dedupe)
    upNext: `${p}:up_next`, // STRING(JSON) – entry locked & handed to Spotify
    nowPlaying: `${p}:now_playing`, // STRING(JSON) – latest player snapshot
    current: `${p}:current`, // STRING(JSON) – jukebox entry we last started + when
    transitionLock: `${p}:transition_lock`, // STRING – serializes track starts
    userCounts: `${p}:user_counts`, // HASH  – userId -> tracks waiting in the queues
    skipVotes: (uri: string) => `${p}:skip:${uri}`, // SET of user ids voting to skip that track
    online: `${p}:online`, // SET   – signed-in user ids with an open socket
    leaderboard: `${p}:leaderboard`, // STRING(JSON) – cached top DJs / top track
    settle: `${p}:settle`, // STRING(PX) – ignore stale player reads while it exists
    skipDone: (uri: string) => `${p}:skip_done:${uri}`, // STRING(EX) – a vote-skip already fired
    screenKey: `${p}:screen_key`, // STRING – secret that pairs /screen and derives the song codes
    codeAttempts: (userId: string) => `${p}:code_attempts:${userId}`, // STRING(EX) – recent song-code tries
    speakerKey: `${p}:speaker_key`, // STRING – secret the speaker PC helper signs in with
    speakerReport: `${p}:speaker_report`, // STRING(JSON, PX) – latest state from the speaker PC
    rateLimit: (userId: string) => `rl:${eventId}:${userId}`, // ZSET of add timestamps
  };
}

export const BUS_CHANNEL = "jukebox:bus";
/** Commands for the speaker PC: any process publishes, server.ts forwards and stores the reply. */
export const SPEAKER_CHANNEL = "jukebox:speaker";
export const SPEAKER_REPLY_PREFIX = "speaker:reply:";
export const SEARCH_CACHE_PREFIX = "search:";
export const TRACK_CACHE_PREFIX = "spotify:track:";
export const CLIENT_TOKEN_KEY = "spotify:client_token";
export const HOST_TOKEN_KEY = "spotify:host_token";
export const HOST_REFRESH_LOCK = "spotify:host_token:lock";
/**
 * STRING(PX) – set after a Spotify 429; every process skips Spotify calls while it exists.
 * A used-up quota sets `spotify:cooldown:{scope}` instead, which only pauses that kind of call.
 */
export const SPOTIFY_COOLDOWN_KEY = "spotify:cooldown";
/** STRING counter per 30s window – catalog (search/track) calls made by the whole app. */
export const CATALOG_BUDGET_PREFIX = "spotify:catalog_budget:";
