# Hackathon Jukebox: Collaborative Spotify Queue Controller

A self-hosted, real-time collaborative music queue built for hackathons and live events. Attendees sign in with Discord to search Spotify's catalog, request tracks, and upvote songs to bump them up the queue—while organizers control playback priority, rate limits, and user permissions from a built-in admin console.

---

## Quick start

### 1. Create the OAuth apps

| Provider | Where | Redirect URI to register |
| --- | --- | --- |
| Discord | <https://discord.com/developers/applications> → OAuth2 | `http://127.0.0.1:3000/api/auth/callback/discord` |
| Spotify | <https://developer.spotify.com/dashboard> (Web API) | `http://127.0.0.1:3000/api/spotify/callback` |

> Spotify no longer accepts `localhost` redirect URIs, so use `127.0.0.1` locally and open the app at **http://127.0.0.1:3000**. In production, set `BETTER_AUTH_URL` to your public HTTPS origin and register the matching URIs.
> A Spotify app in Development Mode only works for accounts you add under *User Management*, and playback control requires the host account to have **Spotify Premium**.

### 2. Configure

```bash
cp .env.example .env
# fill in BETTER_AUTH_SECRET (openssl rand -base64 32), DISCORD_*, SPOTIFY_*
# optional: DISCORD_GUILD_ID to restrict sign-in to your server's members
```

### 3. Run everything with Docker Compose

```bash
docker compose up -d --build
```

This starts `postgres`, `redis`, runs `migrate` (`prisma migrate deploy`) once, then boots `web` (port 3000) and `worker`.

### 4. First-run checklist

1. Open http://127.0.0.1:3000 and **sign in with Discord first**. The first account ever created becomes `admin`.
2. Go to **/admin → Event settings → Connect Spotify** and authorize the venue's Spotify Premium account.
3. Open Spotify on the venue machine and press play once, so the account has an active device.
4. In **/admin → Event settings → Venue screen**, copy the screen link and open it on the projector. It shows a QR code that attendees scan to join, and the rotating song code they need to request songs. Opening plain `/screen` works too, but doesn't show the code.
5. Tune the queue cap (X), adds per user (N), window (T), max length and explicit filter under **Event settings**.

### Local development (without containerizing the app)

```bash
npm install
docker compose up -d postgres redis   # Postgres on 127.0.0.1:5442, Redis on 6379
npx prisma migrate deploy
npm run dev          # Next.js + Socket.io (custom server) on :3000
npm run dev:worker   # playback worker, in a second terminal
npm run selftest     # integration tests for the queue engine (real Redis + Postgres)
```

---

### Optional: play through Spotify Soloist

[Spotify Soloist](https://developer.spotify.com/documentation/soloist) is Spotify's own headless player. With it, the jukebox controls playback directly on the speaker PC instead of through the Web API, so playback no longer uses up Spotify's request limit. Search still uses the Web API, and there is no crossfade.

On the PC connected to the speakers (needs Node.js 22+ and this repository with `npm install` done):

1. Create a [Soloist API key](https://developer.spotify.com/dashboard/soloist), download Soloist, run `soloist setup-api-key`, then keep this running:
   `soloist --device-name "Jukebox" --ws 127.0.0.1:9090`. Always use `127.0.0.1`: that port has no password.
2. The first time, pick **Jukebox** in the Spotify app's device list (same network) to pair it. Use the same account that's connected in the admin console.
3. In **/admin → Event settings → Playback**, choose **Soloist**, click **Copy settings** and save them as `.env.speaker` in this folder.
4. Run `npm run speaker` and leave it running.

If the speaker PC disconnects, playback goes back to the Web API after about 15 seconds, and returns to Soloist when it reconnects. Soloist builds expire 90 days after they're built, so download a fresh one before an event.

---

## Core Features

* **Bootstrap First-User Admin & User Management:** The very first user to log in via Discord is automatically promoted to `admin`. From the `/admin` dashboard, admins can view all registered attendees, promote other users to `admin` (or demote them), and ban abusive accounts.
* **Integrated Spotify Track Search:** Debounced search bar backed by the Spotify Web API (`GET /v1/search?type=track`), with album art, artist names, track duration, explicit-content filtering, and short-lived Redis result caching.
* **Admin-First Priority Scheduling:** Separate `admin_queue` and `user_queue` pipelines. Organizer picks always drain before community tracks, without interrupting the track that's playing.
* **Upvote & Dynamic Queue Bumping:** Attendees can upvote tracks in the community queue (one vote per user per song). Higher-voted tracks rise toward the top, and equal vote counts break ties FIFO.
* **Global Queue Cap (`X`):** A configurable maximum number of active tracks keeps the playlist fresh and responsive.
* **Per-User Rate Limiting (`N` adds per `T` seconds):** Atomic sliding-window rate limits stop individual users flooding the queue, with live cooldown timers in the UI.
* **Discord OAuth2 Authentication:** Attendees sign in with Discord via Better-Auth, optionally gated to your hackathon's Discord server. This stops incognito multi-voting and ties every pick to a verified Discord username and avatar.
* **Live Sync & Projector View:** Real-time WebSocket updates broadcast vote shifts, queue re-ordering and "Now Playing" metadata to phones and venue screens.
* **Venue Screen Code:** Every song request needs a 6-digit code that rotates every 30 s on the venue screen, so people elsewhere can't add songs. The previous code is still accepted for one more rotation, and 5 wrong tries lock a user out for up to a minute. Only browsers opened with the private screen link get the code; **New link** in the admin console revokes old ones. Admins are exempt, voting doesn't need a code, and it can be turned off in Event settings.
* **Replay Cooldown:** A song that just played can't be requested again for a configurable time (default 60 min), and neither can the song playing now or the one up next.
* **Per-User Queue Cap:** Each person can have only a limited number of songs waiting at once (default 2), enforced atomically in Redis. Attendees can withdraw their own waiting songs.
* **Vote-to-Skip:** Attendees can vote to skip the current song; it skips once a configurable share of the signed-in people with the app open agree (default 30%).
* **Fallback Playlist:** When the queue runs dry the worker plays an organizer-chosen playlist on shuffle instead of Spotify autoplay. New requests take over as soon as they're added.
* **"You're Up Next" Alerts & Leaderboard:** Submitters get a toast when their song is locked in; the projector shows tonight's top DJs and the most-upvoted song.
* **Recently Played:** A tab for attendees and admins listing what the jukebox played, with "Open in Spotify" links. Admins can clear it (the replay cooldown still applies).
* **Search Badges:** Results that can't be requested show why (playing now, up next, in queue, played N min ago, explicit, too long). Blocked tracks are hidden from search.
* **Timeouts:** Admins can stop someone requesting songs for 10 min to 2 h without banning them. The user sees a countdown and can still vote.
* **Activity Log:** Every admin action (skip, pause, remove, reorder, ban, timeout, role change, reset, settings, Spotify connect) is recorded and shown live in the admin console.
* **Save to Spotify & CSV Export:** Admins can save the night's play history as a Spotify playlist (each song once, in play order) and download the play history and leaderboard as CSV.
* **Admin Queue Tools:** Reorder organizer picks, promote community songs to play first (or demote them), and block artists or words from search and requests. Once a song is in Spotify's own queue it's locked and can't be removed.

---

## System Architecture

Spotify's public Web API can't reorder its queue, delete items from it, or enforce a capacity limit atomically. So **Redis is the single source of truth** for queue state. Only the next track is handed to Spotify's queue, just before it's needed.

```text
┌───────────────────┐     HTTPS / WSS      ┌──────────────────────────┐
│  Attendees & DJs  │ ◄──────────────────► │   Next.js App Router     │
│ (Mobile / Screen) │                      │  • Search, Queue & Admin │
└───────────────────┘                      │  • Better-Auth (Discord) │
                                           │  • Socket.io Server      │
                                           └──────┬────────────┬──────┘
                                                  │            │
                         ┌────────────────────────┘            └────────────────────────┐
                         ▼                                                              ▼
          ┌──────────────────────────────┐                               ┌──────────────────────────────┐
          │         PostgreSQL 18        │                               │           Redis 7            │
          │  • Better-Auth Users/Roles   │                               │  • admin_queue (LIST)        │
          │  • Event Config (X, N, T)    │                               │  • user_queue (ZSET)         │
          │  • Ban List & Play History   │                               │  • voters:{entryId} (SET)    │
          └──────────────▲───────────────┘                               │  • Rate Limit & Search Cache │
                         │                                               │  • jukebox:bus (Pub/Sub)     │
                         │                                               └──────────────▲───────────────┘
                         │                 ┌──────────────────────────┐                 │
                         └────────────────►│     Playback Worker      │◄────────────────┘
                                           │  • Polls Spotify Player  │
                                           │  • Pops Admin -> User    │
                                           │  • Refreshes OAuth Token │
                                           └────────────┬─────────────┘
                                                        │ Spotify Web API
                                                        ▼
                                           ┌──────────────────────────┐
                                           │   Spotify Host Account   │
                                           │   (Venue Audio Output)   │
                                           └──────────────────────────┘
```

Route handlers and the worker never talk to sockets directly. They publish to the Redis channel `jukebox:bus`, and the Socket.io server in `server.ts` subscribes and fans each message out to browsers.

---

## Tech Stack

| Layer | Technology | Purpose |
| --- | --- | --- |
| **Framework** | Next.js 16 (App Router, TypeScript) + custom server | Attendee mobile UI, track search, `/admin` console, `/screen` projector view, API routes. |
| **Styling** | Tailwind CSS v4 | Responsive dark UI for phones and large venue screens. |
| **Authentication & RBAC** | Better-Auth + Discord OAuth2 | Sessions, `identify` + `email` + `guilds` scopes, server-membership gate, first-user-admin bootstrap, `admin` / `user` roles. |
| **Queue, Cache & Rate Limits** | Redis 7 + atomic Lua scripts | Queue operations, voter dedupe, sliding-window rate limits, Spotify search caching, pub/sub bus. |
| **Database & ORM** | PostgreSQL 18 + Prisma 6 | User directory (`role`, `isBanned`), event settings, play history, Spotify host tokens. |
| **Realtime Layer** | Socket.io | Broadcasts queue snapshots, now-playing progress, role changes and ban kicks. |
| **Background Worker** | Node.js / TypeScript (`tsx`) | Polls Spotify playback state and promotes tracks deterministically. |
| **Deployment** | Docker Compose | `web`, `worker`, `migrate`, `postgres`, `redis`. |

---

## Key Workflows & Mechanics

### 1. First-Login Admin Bootstrap & User Promotion

* **Atomic first-user promotion:** In Better-Auth's `databaseHooks.user.create.after` hook, a PostgreSQL transaction takes `pg_advisory_xact_lock` and counts admins. If the count is 0, the new user's `role` is set to `"admin"`. `npm run selftest` checks that 8 simultaneous first logins produce exactly one admin.
* **Guild gate before user creation:** When `DISCORD_GUILD_ID` is set, membership is checked inside the Discord provider's `getUserInfo` (`GET /users/@me/guilds`), and `user.validateUserInfo` rejects non-members *before* a user row exists. Outsiders therefore can never claim the bootstrap admin.
* **User directory & role management:**
  * `GET /api/admin/users`: every signed-in user with Discord display name, `@username`, avatar, Discord ID, role, tracks-submitted count and ban status.
  * `PATCH /api/admin/users/[userId]/role` with `{ role }`: promote or demote. It uses the same advisory lock, and the last remaining admin can't be demoted.
  * `PATCH /api/admin/users/[userId]/ban` with `{ banned }`: deletes the user's sessions, removes their queued tracks, and disconnects their sockets. Banned users can't create new sessions. Admins must be demoted before they can be banned.

### 2. Spotify Music Search Proxy

* **`GET /api/spotify/search?q=...`** queries `/v1/search` with an app (Client Credentials) token, so credentials stay server-side. Signed-in users only.
* **Caching & guardrails:** Queries are normalized (lowercase, trimmed, whitespace collapsed) and cached in Redis as `search:{q}` for **5 minutes**. Each track is also cached as `spotify:track:{id}` for 1 hour. Event rules (max duration, explicit filter) are applied after the cache, so settings changes take effect immediately.
* **Server-side validation:** `POST /api/queue` re-fetches track metadata from Spotify (through the cache) and never trusts client-sent duration or explicit flags.

### 3. Redis Queue & Composite Priority Score

* `event:{id}:admin_queue` (`LIST`): strict FIFO for organizer picks (`RPUSH` / `LPOP`).
* `event:{id}:user_queue` (`ZSET`): upvote-ranked community queue (`ZADD` / `ZPOPMIN`).
* `event:{id}:track:{entryId}` (`HASH`): track URI, title, artist, album art, submitter, vote count, creation timestamp.
* `event:{id}:voters:{entryId}` (`SET`): user IDs that upvoted an entry. Enforces one vote per user and supports unvoting.
* `event:{id}:uris` (`SET`): URIs currently queued, used to reject duplicates.
* `event:{id}:up_next` / `event:{id}:now_playing`: the locked next entry and the latest player snapshot.
* `rl:{eventId}:{userId}` (`ZSET`): sliding-window timestamps enforcing `N` adds per `T` seconds.

`user_queue` is ordered with `ZPOPMIN` on a composite score:

$$\text{score} = -\text{votes} + \frac{\text{created\_at\_ms}}{10^{13}}$$

The vote script rebuilds the score from scratch (it never uses `ZINCRBY`), so floating-point drift can't break FIFO tie-breaking. Adding a track is a single Lua script that checks dedupe, the cap and the rate limit, then inserts. Concurrent requests therefore can't overshoot `X` or `N`. Admin adds skip the cap and the rate limit.

### 4. Playback Promotion Loop (`worker/index.ts`, `src/lib/playback.ts`)

The web queue is the source of truth. Only the single locked "up next" track ever goes into Spotify's own queue, so Spotify moves to it by itself and the host's **Crossfade** setting applies.

1. The worker polls `GET /v1/me/player/currently-playing` every 10 s mid-song, up to every 3 s near the end of a track, and every 15–30 s when paused or idle, to stay clear of Spotify's rate limit. Skips and new requests wake it early (it watches Redis for those, not Spotify).
2. With ~15 s left (`WORKER_LOCK_MS`), it atomically pops the next entry: the head of `admin_queue` if there is one, otherwise the most-voted, oldest `user_queue` entry. The entry is shown as **🔒 Up next**, votes on it are refused, and it's appended to Spotify's queue (`POST /v1/me/player/queue`).
3. Spotify crossfades into it. When the worker sees it playing, it becomes Now Playing with its requester, is logged to `PlayHistory`, and is broadcast.
4. **Fallbacks:**
   - If the queue push failed (e.g. no active device), the worker retries. If the song still ends first, the worker plays the track directly with `PUT /v1/me/player/play` (no crossfade).
   - If the player is idle, the next entry starts immediately.
5. **Skip** in `/admin`:
   - if Up next is already in Spotify's queue, it uses Spotify's "next";
   - otherwise it starts the next web-queue track directly;
   - if the jukebox queue is empty, it falls back to Spotify's own "next".

   A Redis lock (`event:{id}:transition_lock`) keeps the worker and admins from starting two tracks at once.
6. Keep Spotify's own queue empty apart from what the jukebox adds. Items the host queues by hand play *before* the jukebox's up-next pick, and Spotify's API can't remove queued items.
7. Host tokens are refreshed under a Redis lock, and rotated refresh tokens are saved back to PostgreSQL.

---

## Deployment Architecture (Docker Compose)

All services run on an isolated Docker network, and startup is ordered by healthchecks:

1. **`postgres` & `redis`:** stateful stores on named volumes (`pgdata`, `redisdata`). Postgres is published on `127.0.0.1:5442` (override with `POSTGRES_HOST_PORT`) so it doesn't clash with a local install.
2. **`migrate`:** one-shot container running `prisma migrate deploy` before the app boots.
3. **`web`:** `tsx server.ts`, a production Next.js server with Socket.io on the same port. It serves the UI, Better-Auth Discord callbacks, the Spotify search proxy and the admin APIs.
4. **`worker`:** `tsx worker/index.ts`, which handles Spotify token refreshes and queue draining outside the HTTP request lifecycle.

Put the `web` service behind a TLS-terminating reverse proxy that forwards WebSocket upgrades on `/socket.io/`.

### Environment variables

See [.env.example](.env.example). Key ones: `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `DISCORD_CLIENT_ID/SECRET`, `DISCORD_GUILD_ID` (optional), `SPOTIFY_CLIENT_ID/SECRET`, `SPOTIFY_MARKET`, `EVENT_ID` (change it to start a fresh event namespace).

---

## Project layout

```text
server.ts                 Custom server: Next.js + Socket.io + Redis bus subscriber
worker/index.ts           Playback worker
prisma/schema.prisma      Better-Auth models + Event, PlayHistory, SpotifyHost
src/lib/redis.ts          Redis client + atomic Lua scripts (add, vote, pop, remove)
src/lib/queue.ts          Queue engine (scores, snapshots, rate-limit status)
src/lib/screen-code.ts    Rotating venue-screen code + screen pairing key
src/lib/player.ts         Playback control: Web API or Soloist
src/lib/speaker.ts        Link to the speaker PC (state + commands through Redis)
speaker/                  Helper that runs on the speaker PC next to Soloist
src/lib/spotify.ts        Spotify search, host OAuth, token refresh, player control
src/lib/auth.ts           Better-Auth config, guild gate, first-admin bootstrap
src/app/api/**            REST endpoints (queue, votes, search, admin)
src/app/{page,admin,screen}  Attendee app, admin console, projector view
scripts/selftest.ts       Integration tests for the queue engine
```
