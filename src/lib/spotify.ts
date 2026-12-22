import { env } from "./env";
import {
  CLIENT_TOKEN_KEY,
  HOST_REFRESH_LOCK,
  HOST_TOKEN_KEY,
  SEARCH_CACHE_PREFIX,
  TRACK_CACHE_PREFIX,
} from "./keys";
import { prisma } from "./prisma";
import { redis } from "./redis";
import type { SpotifyTrackSummary } from "./types";

const API = "https://api.spotify.com/v1";
const ACCOUNTS = "https://accounts.spotify.com";
export const HOST_SCOPES = [
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  // Saving the night's play history as a playlist.
  "playlist-modify-private",
  "playlist-modify-public",
];
const SEARCH_TTL_SEC = 300;
const TRACK_TTL_SEC = 3600;

export class SpotifyError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterSec?: number,
  ) {
    super(message);
  }
}

function basicAuth() {
  return "Basic " + Buffer.from(`${env.spotifyClientId}:${env.spotifyClientSecret}`).toString("base64");
}

async function tokenRequest(body: Record<string, string>) {
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    method: "POST",
    headers: { Authorization: basicAuth(), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  if (!res.ok) throw new SpotifyError(res.status, `Spotify token request failed: ${await res.text()}`);
  return (await res.json()) as {
    access_token: string;
    expires_in: number;
    refresh_token?: string;
    scope?: string;
  };
}

async function api(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
  });
  if (res.status === 429) {
    throw new SpotifyError(429, "Spotify rate limit hit", Number(res.headers.get("retry-after") ?? "5"));
  }
  if (!res.ok && res.status !== 204) {
    let msg = res.statusText;
    try {
      const j = await res.json();
      msg = j?.error?.message ?? msg;
    } catch {}
    throw new SpotifyError(res.status, msg);
  }
  return res;
}

// ---------------------------------------------------------------------------
// App token (Client Credentials) – used for catalog search & lookups
// ---------------------------------------------------------------------------

export async function getClientToken(): Promise<string> {
  const cached = await redis.get(CLIENT_TOKEN_KEY);
  if (cached) return cached;
  const t = await tokenRequest({ grant_type: "client_credentials" });
  await redis.set(CLIENT_TOKEN_KEY, t.access_token, "EX", Math.max(60, t.expires_in - 120));
  return t.access_token;
}

interface RawTrack {
  id: string;
  uri: string;
  name: string;
  duration_ms: number;
  explicit: boolean;
  is_playable?: boolean;
  /** Set when Spotify relinked the track for the market; holds the URI we asked for. */
  linked_from?: { uri: string };
  artists: { name: string }[];
  album: { name: string; images: { url: string; width: number | null }[] };
}

function mapTrack(t: RawTrack): SpotifyTrackSummary {
  const images = [...(t.album?.images ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  // Prefer the ~300px image; fall back to whatever exists.
  const art = images.find((i) => (i.width ?? 0) <= 320)?.url ?? images[0]?.url ?? null;
  return {
    id: t.id,
    uri: t.uri,
    title: t.name,
    artist: t.artists.map((a) => a.name).join(", "),
    album: t.album?.name ?? "",
    art,
    durationMs: t.duration_ms,
    explicit: t.explicit,
  };
}

export function normalizeQuery(q: string) {
  return q.toLowerCase().trim().replace(/\s+/g, " ");
}

/** Cached catalog search. Results are cached unfiltered; callers apply event rules. */
export async function searchTracks(rawQuery: string): Promise<SpotifyTrackSummary[]> {
  const q = normalizeQuery(rawQuery);
  if (!q) return [];
  const cacheKey = SEARCH_CACHE_PREFIX + q;
  const cached = await redis.get(cacheKey);
  if (cached) return JSON.parse(cached);

  const token = await getClientToken();
  const params = new URLSearchParams({ q, type: "track", limit: "10", market: env.spotifyMarket });
  const res = await api(token, `/search?${params}`);
  const body = (await res.json()) as { tracks?: { items: (RawTrack | null)[] } };
  const tracks = (body.tracks?.items ?? [])
    .filter((t): t is RawTrack => !!t && t.is_playable !== false)
    .map(mapTrack);

  const pipe = redis.pipeline().set(cacheKey, JSON.stringify(tracks), "EX", SEARCH_TTL_SEC);
  for (const t of tracks) pipe.set(TRACK_CACHE_PREFIX + t.id, JSON.stringify(t), "EX", TRACK_TTL_SEC);
  await pipe.exec();
  return tracks;
}

/** Authoritative track lookup so clients can't spoof duration/explicit flags. */
export async function getTrack(id: string): Promise<SpotifyTrackSummary | null> {
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) return null;
  const cached = await redis.get(TRACK_CACHE_PREFIX + id);
  if (cached) return JSON.parse(cached);
  const token = await getClientToken();
  try {
    const res = await api(token, `/tracks/${id}?market=${env.spotifyMarket}`);
    const t = mapTrack((await res.json()) as RawTrack);
    await redis.set(TRACK_CACHE_PREFIX + id, JSON.stringify(t), "EX", TRACK_TTL_SEC);
    return t;
  } catch (err) {
    if (err instanceof SpotifyError && (err.status === 404 || err.status === 400)) return null;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Host account (Authorization Code) – controls venue playback
// ---------------------------------------------------------------------------

export function hostAuthorizeUrl(state: string) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.spotifyClientId,
    scope: HOST_SCOPES.join(" "),
    redirect_uri: env.spotifyRedirectUri,
    state,
    show_dialog: "true",
  });
  return `${ACCOUNTS}/authorize?${params}`;
}

export async function connectHost(code: string) {
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: env.spotifyRedirectUri });
  if (!t.refresh_token) throw new Error("Spotify did not return a refresh token");
  const me = (await (await api(t.access_token, "/me")).json()) as { id: string; display_name?: string };
  await prisma.spotifyHost.upsert({
    where: { id: "host" },
    create: { id: "host", spotifyUserId: me.id, displayName: me.display_name, refreshToken: t.refresh_token, scope: t.scope },
    update: { spotifyUserId: me.id, displayName: me.display_name, refreshToken: t.refresh_token, scope: t.scope },
  });
  await redis.set(HOST_TOKEN_KEY, t.access_token, "EX", Math.max(60, t.expires_in - 120));
  return me;
}

export async function disconnectHost() {
  await prisma.spotifyHost.deleteMany({ where: { id: "host" } });
  await redis.del(HOST_TOKEN_KEY);
}

export async function getHostStatus() {
  const h = await prisma.spotifyHost.findUnique({ where: { id: "host" } });
  if (!h) return { connected: false as const };
  const granted = new Set((h.scope ?? "").split(" "));
  return {
    connected: true as const,
    displayName: h.displayName ?? h.spotifyUserId,
    connectedAt: h.connectedAt,
    // Accounts connected before playlist saving existed must reconnect once.
    canSavePlaylist: granted.has("playlist-modify-private") && granted.has("playlist-modify-public"),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Returns a valid host access token, refreshing it when needed. A Redis lock
 * makes sure only one process (normally the worker) refreshes at a time.
 * Returns null when no host account is connected.
 */
export async function getHostAccessToken(): Promise<string | null> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const cached = await redis.get(HOST_TOKEN_KEY);
    if (cached) return cached;
    const gotLock = await redis.set(HOST_REFRESH_LOCK, "1", "PX", 10_000, "NX");
    if (!gotLock) {
      await sleep(250);
      continue;
    }
    try {
      const host = await prisma.spotifyHost.findUnique({ where: { id: "host" } });
      if (!host) return null;
      const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: host.refreshToken });
      if (t.refresh_token && t.refresh_token !== host.refreshToken) {
        await prisma.spotifyHost.update({ where: { id: "host" }, data: { refreshToken: t.refresh_token } });
      }
      await redis.set(HOST_TOKEN_KEY, t.access_token, "EX", Math.max(60, t.expires_in - 120));
      return t.access_token;
    } finally {
      await redis.del(HOST_REFRESH_LOCK);
    }
  }
  throw new Error("Timed out waiting for Spotify host token refresh");
}

async function hostApi(path: string, init?: RequestInit) {
  const token = await getHostAccessToken();
  if (!token) throw new SpotifyError(412, "No Spotify host account connected");
  try {
    return await api(token, path, init);
  } catch (err) {
    // Token revoked/expired early: drop the cache so the next call refreshes.
    if (err instanceof SpotifyError && err.status === 401) await redis.del(HOST_TOKEN_KEY);
    throw err;
  }
}

export interface PlayerSnapshot {
  uri: string;
  title: string;
  artist: string;
  art: string | null;
  durationMs: number;
  progressMs: number;
  isPlaying: boolean;
  /** Original URI when Spotify relinked the track (so it differs from what we queued). */
  linkedFromUri?: string | null;
  /** Playlist/album Spotify is playing from, if any. */
  contextUri?: string | null;
}

export async function getCurrentlyPlaying(): Promise<PlayerSnapshot | null> {
  const res = await hostApi("/me/player/currently-playing?additional_types=track&market=from_token");
  if (res.status === 204) return null;
  const body = (await res.json()) as {
    is_playing: boolean;
    progress_ms: number | null;
    item: RawTrack | null;
    context: { uri: string } | null;
  };
  if (!body?.item) return null;
  const t = mapTrack(body.item);
  return {
    uri: t.uri,
    title: t.title,
    artist: t.artist,
    art: t.art,
    durationMs: t.durationMs,
    progressMs: body.progress_ms ?? 0,
    isPlaying: body.is_playing,
    linkedFromUri: body.item.linked_from?.uri ?? null,
    contextUri: body.context?.uri ?? null,
  };
}

/** Append to Spotify's own queue (used only for the locked up-next track, so crossfade works). */
export async function addToSpotifyQueue(uri: string) {
  await hostApi(`/me/player/queue?uri=${encodeURIComponent(uri)}`, { method: "POST" });
}

export async function playNow(uri: string) {
  await hostApi("/me/player/play", { method: "PUT", body: JSON.stringify({ uris: [uri] }) });
}

/** Plays a playlist/album on shuffle (the fallback when the queue is empty). */
export async function playContext(contextUri: string) {
  await hostApi("/me/player/shuffle?state=true", { method: "PUT" }).catch(() => {});
  await hostApi("/me/player/play", { method: "PUT", body: JSON.stringify({ context_uri: contextUri }) });
}

/** Repeat must be off, or a single-track `playNow` context loops forever. */
export async function setRepeatOff() {
  await hostApi("/me/player/repeat?state=off", { method: "PUT" });
}

export async function resumePlayback() {
  await hostApi("/me/player/play", { method: "PUT" });
}

export async function pausePlayback() {
  await hostApi("/me/player/pause", { method: "PUT" });
}

export async function skipToNext() {
  await hostApi("/me/player/next", { method: "POST" });
}

/** Creates a playlist on the host account and fills it (100 tracks per request). */
export async function savePlaylist(opts: { name: string; description: string; isPublic: boolean; uris: string[] }) {
  const res = await hostApi("/me/playlists", {
    method: "POST",
    body: JSON.stringify({ name: opts.name, description: opts.description, public: opts.isPublic }),
  });
  const playlist = (await res.json()) as { id: string; external_urls?: { spotify?: string } };
  for (let i = 0; i < opts.uris.length; i += 100) {
    await hostApi(`/playlists/${playlist.id}/items`, { method: "POST", body: JSON.stringify({ uris: opts.uris.slice(i, i + 100) }) });
  }
  return { id: playlist.id, url: playlist.external_urls?.spotify ?? `https://open.spotify.com/playlist/${playlist.id}` };
}
