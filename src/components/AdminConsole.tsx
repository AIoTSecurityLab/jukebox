"use client";
import { useCallback, useEffect, useState } from "react";
import type { AppUser } from "@/lib/session";
import type { AdminActionItem, EventConfig, Leaderboard, PlaybackMode } from "@/lib/types";
import { Avatar } from "./Avatar";
import { ConfirmButton } from "./ConfirmButton";
import { api, formatCountdown } from "./format";
import { Header } from "./Header";
import { NowPlayingCard } from "./NowPlayingCard";
import { QueueList } from "./QueueList";
import { RecentlyPlayed } from "./RecentlyPlayed";
import { SearchPanel } from "./SearchPanel";
import { Toast, type ToastMsg } from "./Toast";
import { useJukebox, useTicker } from "./useJukebox";

interface AdminUserRow {
  id: string;
  name: string;
  image: string | null;
  discordUsername: string | null;
  discordId: string | null;
  role: string;
  isBanned: boolean;
  tracksSubmitted: number;
  timeoutUntil: string | null;
  createdAt: string;
}

type Tab = "queue" | "history" | "users" | "activity" | "settings";

const SPOTIFY_NOTICES: Record<string, ToastMsg> = {
  connected: { kind: "ok", text: "Spotify host account connected", id: 1 },
  denied: { kind: "error", text: "Spotify authorization was cancelled", id: 1 },
  invalid_state: { kind: "error", text: "Spotify authorization expired, try again", id: 1 },
  rate_limited: { kind: "error", text: "Spotify is rate limiting the app. Try connecting again later.", id: 1 },
  error: { kind: "error", text: "Could not connect Spotify (check server logs)", id: 1 },
};

export function AdminConsole({ user, spotifyNotice }: { user: AppUser; spotifyNotice?: string }) {
  const [tab, setTab] = useState<Tab>(spotifyNotice ? "settings" : "queue");
  const [toast, setToast] = useState<ToastMsg>(() => (spotifyNotice ? (SPOTIFY_NOTICES[spotifyNotice] ?? null) : null));
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const message = useCallback((m: { kind: "ok" | "error"; text: string }) => setToast({ ...m, id: Date.now() }), []);
  const clearToast = useCallback(() => setToast(null), []);

  // Drop ?spotify=... after showing its toast so a reload doesn't repeat it.
  useEffect(() => {
    if (spotifyNotice) window.history.replaceState(null, "", "/admin");
  }, [spotifyNotice]);

  const loadUsers = useCallback(async () => {
    const r = await api<{ users: AdminUserRow[] }>("/api/admin/users");
    if (r.ok) setUsers(r.data.users);
  }, []);

  const { state, now, connected, historyVersion, logVersion } = useJukebox({
    onUsersChanged: loadUsers,
    onMeChanged: () => location.reload(),
  });

  useEffect(() => {
    api<{ users: AdminUserRow[] }>("/api/admin/users").then((r) => r.ok && setUsers(r.data.users));
  }, []);

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-24">
      <Header user={user} title={`${state?.eventName ?? "Jukebox"} · Admin`} connected={connected} />

      <div className="mb-6 flex gap-1 overflow-x-auto rounded-xl bg-white/5 p-1 text-sm">
        {(
          [
            ["queue", "Queue & playback"],
            ["history", "Recently played"],
            ["users", `Users (${users.length})`],
            ["activity", "Activity"],
            ["settings", "Event settings"],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`flex-1 whitespace-nowrap rounded-lg px-3 py-2 font-medium transition ${tab === id ? "bg-white text-black" : "text-zinc-400 hover:text-white"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "queue" && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="min-w-0 space-y-6">
            <NowPlayingCard now={now} />
            <PlayerControls onMessage={message} />
            <SearchPanel isAdmin limits={null} onLimits={() => {}} onMessage={message} />
          </div>
          <div className="min-w-0">{state ? <QueueList state={state} meId={user.id} canRemove onError={(text) => message({ kind: "error", text })} /> : <p className="text-sm text-zinc-500">Connecting…</p>}</div>
        </div>
      )}

      {tab === "history" && <RecentlyPlayed nowUri={now?.uri ?? null} version={historyVersion} admin onMessage={message} />}

      {tab === "activity" && <ActivityLog version={logVersion} />}

      {tab === "users" && <UsersTable users={users} meId={user.id} onChanged={loadUsers} onMessage={message} />}

      {tab === "settings" && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <SettingsForm onMessage={message} />
          <div className="min-w-0 space-y-6">
            <SpotifyPanel onMessage={message} />
            <PlaybackPanel onMessage={message} />
            <ScreenPanel onMessage={message} />
            <LeaderboardPanel leaderboard={state?.leaderboard ?? null} />
            <ResetPanel onMessage={message} onDone={loadUsers} />
          </div>
        </div>
      )}

      <Toast msg={toast} onDone={clearToast} />
    </div>
  );
}

function PlayerControls({ onMessage }: { onMessage: (m: { kind: "ok" | "error"; text: string }) => void }) {
  const [busy, setBusy] = useState(false);
  async function act(action: "play" | "pause" | "skip") {
    setBusy(true);
    const r = await api<{ error?: string; note?: string; playing?: { title: string; artist: string } | null }>("/api/admin/player", {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    setBusy(false);
    if (!r.ok) onMessage({ kind: "error", text: r.data.error ?? "Player command failed" });
    else if (action === "skip") onMessage({ kind: "ok", text: r.data.playing ? `Skipped → ${r.data.playing.title}` : (r.data.note ?? "Skipped") });
  }
  const btn = "flex-1 rounded-lg border border-white/10 px-3 py-2 text-sm font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-50";
  return (
    <div className="flex gap-2">
      <button type="button" className={btn} disabled={busy} onClick={() => act("play")}>
        ▶ Resume
      </button>
      <button type="button" className={btn} disabled={busy} onClick={() => act("pause")}>
        ❚❚ Pause
      </button>
      <button type="button" className={btn} disabled={busy} onClick={() => act("skip")}>
        ⏭ Skip
      </button>
    </div>
  );
}

function UsersTable({
  users,
  meId,
  onChanged,
  onMessage,
}: {
  users: AdminUserRow[];
  meId: string;
  onChanged: () => void;
  onMessage: (m: { kind: "ok" | "error"; text: string }) => void;
}) {
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  async function call(id: string, path: string, body: unknown, ok: string) {
    setBusy(id);
    const r = await api<{ error?: string }>(`/api/admin/users/${id}/${path}`, { method: "PATCH", body: JSON.stringify(body) });
    setBusy(null);
    onMessage(r.ok ? { kind: "ok", text: ok } : { kind: "error", text: r.data.error ?? "Update failed" });
    onChanged();
  }

  const [timeoutFor, setTimeoutFor] = useState<Record<string, number>>({});
  const timeoutOpts = [10, 30, 60, 120];
  const now = useTicker(15_000); // re-render so expired timeouts drop off

  async function timeout(u: AdminUserRow, minutes: number) {
    setBusy(u.id);
    const r = await api<{ error?: string }>(`/api/admin/users/${u.id}/timeout`, { method: "PATCH", body: JSON.stringify({ minutes }) });
    setBusy(null);
    onMessage(r.ok ? { kind: "ok", text: minutes ? `${u.name} timed out for ${minutes} min` : `${u.name}'s timeout ended` } : { kind: "error", text: r.data.error ?? "Timeout failed" });
    onChanged();
  }

  const f = filter.toLowerCase();
  const rows = users.filter((u) => !f || u.name.toLowerCase().includes(f) || u.discordUsername?.toLowerCase().includes(f) || u.discordId?.includes(f));

  return (
    <section className="space-y-3">
      <input
        type="search"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filter by name, username or Discord ID…"
        className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
      />
      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full text-left text-sm">
          <thead className="bg-white/5 text-xs uppercase tracking-wider text-zinc-400">
            <tr>
              <th className="px-3 py-2 font-medium">User</th>
              <th className="px-3 py-2 font-medium">Discord ID</th>
              <th className="px-3 py-2 font-medium">Role</th>
              <th className="px-3 py-2 text-right font-medium">Tracks</th>
              <th className="px-3 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {rows.map((u) => (
              <tr key={u.id} className={u.isBanned ? "opacity-50" : ""}>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <Avatar src={u.image} name={u.name} size={28} />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-white">
                        {u.name} {u.id === meId && <span className="text-xs text-zinc-500">(you)</span>}
                      </p>
                      {u.discordUsername && <p className="truncate text-xs text-zinc-500">@{u.discordUsername}</p>}
                    </div>
                  </div>
                </td>
                <td className="px-3 py-2 font-mono text-xs text-zinc-400">{u.discordId ?? "—"}</td>
                <td className="px-3 py-2">
                  {u.isBanned ? (
                    <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-xs font-semibold text-red-300">banned</span>
                  ) : (
                    <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${u.role === "admin" ? "bg-fuchsia-500/15 text-fuchsia-300" : "bg-white/10 text-zinc-300"}`}>{u.role}</span>
                  )}
                  {!u.isBanned && u.timeoutUntil && new Date(u.timeoutUntil).getTime() > now && (
                    <span className="ml-1 whitespace-nowrap rounded bg-amber-400/15 px-1.5 py-0.5 text-xs font-semibold text-amber-300">
                      ⏳ until {new Date(u.timeoutUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 text-right font-mono text-zinc-300">{u.tracksSubmitted}</td>
                <td className="px-3 py-2">
                  <div className="flex justify-end gap-2">
                    {!u.isBanned &&
                      (u.role === "admin" ? (
                        <button type="button" disabled={busy === u.id} onClick={() => call(u.id, "role", { role: "user" }, `${u.name} is now a user`)} className="rounded-md border border-white/10 px-2 py-1 text-xs text-zinc-300 hover:bg-white/10 disabled:opacity-50">
                          Demote
                        </button>
                      ) : (
                        <button type="button" disabled={busy === u.id} onClick={() => call(u.id, "role", { role: "admin" }, `${u.name} is now an admin`)} className="rounded-md border border-fuchsia-400/30 px-2 py-1 text-xs text-fuchsia-300 hover:bg-fuchsia-500/10 disabled:opacity-50">
                          Promote
                        </button>
                      ))}
                    {u.id !== meId && u.role !== "admin" && !u.isBanned &&
                      (u.timeoutUntil && new Date(u.timeoutUntil).getTime() > now ? (
                        <button type="button" disabled={busy === u.id} onClick={() => timeout(u, 0)} className="rounded-md border border-amber-400/30 px-2 py-1 text-xs text-amber-300 hover:bg-amber-500/10 disabled:opacity-50">
                          End timeout
                        </button>
                      ) : (
                        <span className="flex overflow-hidden rounded-md border border-amber-400/30">
                          <select
                            aria-label={`Timeout length for ${u.name}`}
                            value={timeoutFor[u.id] ?? 30}
                            onChange={(e) => setTimeoutFor({ ...timeoutFor, [u.id]: Number(e.target.value) })}
                            className="bg-transparent px-1 text-xs text-amber-200 focus:outline-none [&>option]:bg-zinc-900"
                          >
                            {timeoutOpts.map((m) => (
                              <option key={m} value={m}>
                                {m < 60 ? `${m}m` : `${m / 60}h`}
                              </option>
                            ))}
                          </select>
                          <button type="button" disabled={busy === u.id} onClick={() => timeout(u, timeoutFor[u.id] ?? 30)} className="border-l border-amber-400/30 px-2 py-1 text-xs text-amber-300 hover:bg-amber-500/10 disabled:opacity-50">
                            Timeout
                          </button>
                        </span>
                      ))}
                    {u.id !== meId && u.role !== "admin" && (
                      <button
                        type="button"
                        disabled={busy === u.id}
                        onClick={() => call(u.id, "ban", { banned: !u.isBanned }, u.isBanned ? `${u.name} unbanned` : `${u.name} banned and their queued tracks removed`)}
                        className={`rounded-md border px-2 py-1 text-xs disabled:opacity-50 ${u.isBanned ? "border-white/10 text-zinc-300 hover:bg-white/10" : "border-red-400/30 text-red-300 hover:bg-red-500/10"}`}
                      >
                        {u.isBanned ? "Unban" : "Ban"}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-zinc-500">
                  No users match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function SettingsForm({ onMessage }: { onMessage: (m: { kind: "ok" | "error"; text: string }) => void }) {
  const [cfg, setCfg] = useState<EventConfig | null>(null);
  // Edited as free text (one per line) and split on the server.
  const [blockedText, setBlockedText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<EventConfig>("/api/admin/event").then((r) => {
      if (!r.ok) return;
      setCfg(r.data);
      setBlockedText(r.data.blockedTerms.join("\n"));
    });
  }, []);

  if (!cfg) return <p className="text-sm text-zinc-500">Loading settings…</p>;

  const num = (key: keyof EventConfig, label: string, hint: string, suffix?: string, min = 1) => (
    <label className="block space-y-1">
      <span className="text-sm font-medium text-zinc-200">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="number"
          min={min}
          value={cfg[key] as number}
          onChange={(e) => setCfg({ ...cfg, [key]: Number(e.target.value) })}
          className="w-32 rounded-lg border border-white/10 bg-white/5 px-3 py-2 font-mono text-white focus:border-amber-400/60 focus:outline-none"
        />
        {suffix && <span className="text-xs text-zinc-500">{suffix}</span>}
      </div>
      <span className="block text-xs text-zinc-500">{hint}</span>
    </label>
  );

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const r = await api<EventConfig & { error?: string }>("/api/admin/event", {
      method: "PATCH",
      // The playback method has its own switch; don't overwrite it with a stale value.
      body: JSON.stringify({ ...cfg, playbackMode: undefined, fallbackPlaylist: cfg?.fallbackPlaylist ?? "", blockedTerms: blockedText }),
    });
    setSaving(false);
    if (r.ok) {
      setCfg(r.data);
      setBlockedText(r.data.blockedTerms.join("\n"));
      onMessage({ kind: "ok", text: "Settings saved" });
    } else onMessage({ kind: "error", text: r.data.error ?? "Save failed" });
  }

  return (
    <form onSubmit={save} className="space-y-5 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Event rules</h2>
      <label className="block space-y-1">
        <span className="text-sm font-medium text-zinc-200">Event name</span>
        <input
          value={cfg.name}
          onChange={(e) => setCfg({ ...cfg, name: e.target.value })}
          className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-white focus:border-amber-400/60 focus:outline-none"
        />
      </label>
      {num("queueCap", "Queue cap (X)", "Max tracks waiting across both queues. Admin picks bypass the cap.", "tracks")}
      <div className="grid grid-cols-2 gap-4">
        {num("rateLimitCount", "Adds per user (N)", "Requests allowed per window.")}
        {num("rateLimitWindowSec", "Window (T)", "Sliding window length.", "seconds")}
      </div>
      {num("maxDurationSec", "Max track length", "Longer tracks are hidden from search.", "seconds")}
      <label className="flex items-center gap-3">
        <input type="checkbox" checked={cfg.allowExplicit} onChange={(e) => setCfg({ ...cfg, allowExplicit: e.target.checked })} className="h-4 w-4 accent-amber-400" />
        <span className="text-sm text-zinc-200">Allow explicit tracks</span>
      </label>

      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={cfg.requireScreenCode}
          onChange={(e) => setCfg({ ...cfg, requireScreenCode: e.target.checked })}
          className="mt-0.5 h-4 w-4 accent-amber-400"
        />
        <span>
          <span className="block text-sm text-zinc-200">Require the code on the venue screen</span>
          <span className="block text-xs text-zinc-500">Attendees type the rotating code from the screen for every song. Admins don&apos;t need it.</span>
        </span>
      </label>

      <h2 className="pt-2 text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Crowd &amp; fairness</h2>
      <div className="grid grid-cols-2 gap-4">
        {num("maxQueuedPerUser", "Songs waiting per user", "How many songs one person can have in the queue at once. 0 = no limit.", "songs", 0)}
        {num("replayCooldownMin", "Replay cooldown", "A song that played can't be requested again for this long. 0 = off.", "minutes", 0)}
      </div>
      {num("skipVotePercent", "Vote-to-skip threshold", "Share of signed-in people with the app open needed to skip a song. 0 = off.", "%", 0)}
      <label className="block space-y-1">
        <span className="text-sm font-medium text-zinc-200">Fallback playlist</span>
        <input
          value={cfg.fallbackPlaylist ?? ""}
          onChange={(e) => setCfg({ ...cfg, fallbackPlaylist: e.target.value })}
          placeholder="https://open.spotify.com/playlist/…"
          className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 font-mono text-sm text-white placeholder:text-zinc-600 focus:border-amber-400/60 focus:outline-none"
        />
        <span className="block text-xs text-zinc-500">Played on shuffle when the queue is empty, instead of Spotify autoplay. Leave blank to turn off.</span>
      </label>
      <label className="block space-y-1">
        <span className="text-sm font-medium text-zinc-200">Blocked artists &amp; words</span>
        <textarea
          value={blockedText}
          onChange={(e) => setBlockedText(e.target.value)}
          rows={4}
          placeholder={"one per line, e.g.\nnickelback\nremix"}
          className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 font-mono text-sm text-white placeholder:text-zinc-600 focus:border-amber-400/60 focus:outline-none"
        />
        <span className="block text-xs text-zinc-500">Tracks whose title, artist or album contain any of these are hidden from search and can&apos;t be requested.</span>
      </label>
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={cfg.hideAdminsFromLeaderboard}
          onChange={(e) => setCfg({ ...cfg, hideAdminsFromLeaderboard: e.target.checked })}
          className="mt-0.5 h-4 w-4 accent-amber-400"
        />
        <span>
          <span className="block text-sm text-zinc-200">Hide admins from the leaderboard</span>
          <span className="block text-xs text-zinc-500">Organizers&apos; community requests won&apos;t count toward &ldquo;Top DJs&rdquo; on the projector.</span>
        </span>
      </label>
      <button type="submit" disabled={saving} className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-black hover:bg-amber-300 disabled:opacity-50">
        {saving ? "Saving…" : "Save settings"}
      </button>
    </form>
  );
}

function SpotifyPanel({ onMessage }: { onMessage: (m: { kind: "ok" | "error"; text: string }) => void }) {
  const [status, setStatus] = useState<{ connected: boolean; displayName?: string; canSavePlaylist?: boolean } | null>(null);
  /** Epoch ms when Spotify allows each kind of call again. */
  const [limitedUntil, setLimitedUntil] = useState({ player: 0, catalog: 0, account: 0 });
  const t = useTicker(1000);
  const load = useCallback(() => {
    api<{ connected: boolean; displayName?: string; canSavePlaylist?: boolean; cooldowns: typeof limitedUntil }>("/api/admin/spotify").then((r) => {
      if (!r.ok) return;
      setStatus(r.data);
      const { player, catalog, account } = r.data.cooldowns;
      const until = (sec: number) => Date.now() + sec * 1000;
      setLimitedUntil({ player: until(player), catalog: until(catalog), account: until(account) });
    });
  }, []);
  useEffect(load, [load]);
  const paused = (
    [
      ["Playback control", limitedUntil.player],
      ["New searches", limitedUntil.catalog],
      ["Connecting and saving playlists", limitedUntil.account],
    ] as const
  ).filter(([, until]) => t > 0 && until > t);

  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Spotify host account</h2>
      {paused.length > 0 && (
        <div className="rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          <p>Spotify is limiting this app. Paused for now:</p>
          <ul className="mt-1 space-y-0.5">
            {paused.map(([label, until]) => (
              <li key={label}>
                {label}: back in about {formatCountdown(until - t)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {status === null ? (
        <p className="text-sm text-zinc-500">Checking…</p>
      ) : status.connected ? (
        <>
          <p className="text-sm text-zinc-200">
            Connected as <span className="font-semibold text-white">{status.displayName}</span>. The worker controls this account&apos;s active device.
          </p>
          {!status.canSavePlaylist && (
            <p className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
              Reconnect once to allow &ldquo;Save tonight&apos;s playlist to Spotify&rdquo;. This account was connected before playlist access was added.
            </p>
          )}
          <div className="flex gap-2">
            <a href="/api/spotify/connect" className="rounded-lg border border-white/10 px-3 py-2 text-sm text-zinc-200 hover:bg-white/10">
              Reconnect
            </a>
            <button
              type="button"
              onClick={async () => {
                await api("/api/admin/spotify", { method: "DELETE" });
                onMessage({ kind: "ok", text: "Spotify disconnected" });
                load();
              }}
              className="rounded-lg border border-red-400/30 px-3 py-2 text-sm text-red-300 hover:bg-red-500/10"
            >
              Disconnect
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-zinc-400">
            Connect the Spotify Premium account that plays audio at the venue. Keep Spotify open on that machine so there&apos;s an active device.
          </p>
          <a href="/api/spotify/connect" className="inline-block rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-black hover:bg-amber-300">
            Connect Spotify
          </a>
        </>
      )}
    </section>
  );
}

interface SpeakerStatus {
  mode: PlaybackMode;
  connected: boolean;
  deviceName: string | null;
  server: string;
  key: string;
}

/** Switches playback between the Spotify Web API and Soloist on the speaker PC. */
function PlaybackPanel({ onMessage }: { onMessage: (m: { kind: "ok" | "error"; text: string }) => void }) {
  const [status, setStatus] = useState<SpeakerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<SpeakerStatus>("/api/admin/speaker").then((r) => r.ok && setStatus(r.data)).catch(() => {}), []);
  useEffect(() => {
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [load]);

  async function choose(mode: PlaybackMode) {
    setBusy(true);
    const r = await api<{ error?: string }>("/api/admin/event", { method: "PATCH", body: JSON.stringify({ playbackMode: mode }) });
    await load();
    setBusy(false);
    onMessage(r.ok ? { kind: "ok", text: mode === "soloist" ? "Using Soloist when it's connected" : "Using the Spotify Web API" } : { kind: "error", text: r.data.error ?? "Couldn't switch" });
  }

  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Playback</h2>
      {status === null ? (
        <p className="text-sm text-zinc-500">Loading…</p>
      ) : (
        <>
          <div className="flex gap-1 rounded-lg bg-white/5 p-1 text-xs" role="group" aria-label="Playback method">
            {(
              [
                ["api", "Spotify Web API"],
                ["soloist", "Soloist"],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                disabled={busy}
                aria-pressed={status.mode === mode}
                onClick={() => status.mode !== mode && choose(mode)}
                className={`flex-1 rounded-md px-2 py-1.5 font-medium transition ${status.mode === mode ? "bg-amber-400 text-black" : "text-zinc-400 hover:text-white"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {status.mode === "api" ? (
            <p className="text-sm text-zinc-400">Controls whichever device the host account is playing on. Supports crossfade, but uses up Spotify&apos;s request limit.</p>
          ) : (
            <>
              <p className="text-sm text-zinc-400">Controls Spotify Soloist on the speaker PC, without using up Spotify&apos;s request limit. No crossfade. Song search still uses the Web API.</p>
              <p className={`rounded-lg border px-3 py-2 text-xs ${status.connected ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" : "border-amber-400/30 bg-amber-400/10 text-amber-200"}`}>
                {status.connected ? `Speaker PC connected: ${status.deviceName}` : "Speaker PC not connected. Using the Web API until it is."}
              </p>
              <details className="text-sm text-zinc-400" open={!status.connected}>
                <summary className="cursor-pointer text-zinc-200">Set up the speaker PC</summary>
                <ol className="mt-2 list-decimal space-y-2 pl-5">
                  <li>
                    Start Soloist: <code className="font-mono text-xs text-zinc-200">.\soloist.exe --device-name &quot;Jukebox&quot; --ws 127.0.0.1:9090</code>
                  </li>
                  <li>In the jukebox folder, save the settings below as <code className="font-mono text-xs text-zinc-200">.env.speaker</code></li>
                  <li>
                    Run <code className="font-mono text-xs text-zinc-200">npm run speaker</code> and leave both running.
                  </li>
                </ol>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(`JUKEBOX_SERVER=${status.server}\nSPEAKER_KEY=${status.key}\n`);
                        onMessage({ kind: "ok", text: "Settings copied. Keep them private." });
                      } catch {
                        onMessage({ kind: "error", text: "Couldn't copy. Open this page over https and try again." });
                      }
                    }}
                    className="rounded-lg border border-white/10 px-3 py-1.5 text-zinc-200 hover:bg-white/10"
                  >
                    Copy settings
                  </button>
                  <ConfirmButton
                    confirmLabel="Disconnect speaker PC?"
                    onConfirm={async () => {
                      const r = await api<SpeakerStatus & { error?: string }>("/api/admin/speaker", { method: "POST" });
                      if (r.ok) setStatus(r.data);
                      onMessage(r.ok ? { kind: "ok", text: "New key created. Copy the settings again." } : { kind: "error", text: r.data.error ?? "Couldn't create a new key" });
                    }}
                  >
                    New key
                  </ConfirmButton>
                </div>
              </details>
            </>
          )}
        </>
      )}
    </section>
  );
}

/** Private link that lets the venue's browser show the rotating song code. */
function ScreenPanel({ onMessage }: { onMessage: (m: { kind: "ok" | "error"; text: string }) => void }) {
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    api<{ key: string }>("/api/admin/screen").then((r) => r.ok && setKey(r.data.key));
  }, []);
  const path = `/screen#key=${key}`;

  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Venue screen</h2>
      <p className="text-sm text-zinc-400">
        Open this link once in the projector&apos;s browser to show the song code there. Keep it private: anyone with the link can see the code from anywhere.
      </p>
      {key === null ? (
        <p className="text-sm text-zinc-500">Loading…</p>
      ) : (
        <div className="flex flex-wrap gap-2 text-sm">
          <a href={path} target="_blank" rel="noreferrer" className="rounded-lg bg-amber-400 px-3 py-1.5 font-semibold text-black hover:bg-amber-300">
            Open screen
          </a>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(window.location.origin + path);
                onMessage({ kind: "ok", text: "Screen link copied" });
              } catch {
                onMessage({ kind: "error", text: "Couldn't copy. Use Open screen instead." });
              }
            }}
            className="rounded-lg border border-white/10 px-3 py-1.5 text-zinc-200 hover:bg-white/10"
          >
            Copy link
          </button>
          <ConfirmButton
            confirmLabel="Disconnect old screens?"
            onConfirm={async () => {
              const r = await api<{ key: string; error?: string }>("/api/admin/screen", { method: "POST" });
              if (r.ok) setKey(r.data.key);
              onMessage(r.ok ? { kind: "ok", text: "New link created. Open it on the venue screen." } : { kind: "error", text: r.data.error ?? "Couldn't create a new link" });
            }}
          >
            New link
          </ConfirmButton>
        </div>
      )}
    </section>
  );
}

/** What the projector's "Top DJs" currently shows, so admins can check it before/after a reset. */
function LeaderboardPanel({ leaderboard }: { leaderboard: Leaderboard | null }) {
  const djs = leaderboard?.topDjs ?? [];
  return (
    <section className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Leaderboard</h2>
      {djs.length === 0 ? (
        <p className="text-sm text-zinc-500">No community songs have played since the last reset.</p>
      ) : (
        <ol className="space-y-2">
          {djs.map((d, i) => (
            <li key={d.userId} className="flex items-center gap-2 text-sm">
              <span className="w-5 text-right font-mono text-xs text-zinc-500">{i + 1}</span>
              <Avatar src={d.image} name={d.name} size={22} />
              <span className="min-w-0 flex-1 truncate text-white">{d.name}</span>
              <span className="font-mono text-xs text-zinc-400">
                {d.plays} played · ▲{d.votes}
              </span>
            </li>
          ))}
        </ol>
      )}
      {leaderboard?.topTrack && (
        <p className="truncate text-xs text-zinc-400">
          Most loved: <span className="text-white">{leaderboard.topTrack.title}</span> · ▲{leaderboard.topTrack.votes}
        </p>
      )}
    </section>
  );
}

const RESETS = [
  { target: "leaderboard", label: "Reset leaderboard", hint: "Top DJs and most-loved song start fresh. Play history is kept, so the replay cooldown still applies." },
  { target: "rate_limits", label: "Reset request limits", hint: "Everyone gets their full request allowance back right away." },
  { target: "track_counts", label: "Reset track counts", hint: "Sets every user's \u201cTracks\u201d count in the Users tab back to 0." },
] as const;

function ResetPanel({ onMessage, onDone }: { onMessage: (m: { kind: "ok" | "error"; text: string }) => void; onDone: () => void }) {
  // Two-step confirm: first click arms the button for a few seconds.
  const [armed, setArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(null), 4000);
    return () => clearTimeout(id);
  }, [armed]);

  async function reset(target: string) {
    if (armed !== target) return setArmed(target);
    setArmed(null);
    setBusy(target);
    const r = await api<{ error?: string; message?: string }>("/api/admin/reset", { method: "POST", body: JSON.stringify({ target }) });
    setBusy(null);
    onMessage(r.ok ? { kind: "ok", text: r.data.message ?? "Reset done" } : { kind: "error", text: r.data.error ?? "Reset failed" });
    if (r.ok) onDone();
  }

  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Reset counters</h2>
      {RESETS.map((r) => (
        <div key={r.target} className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-zinc-200">{r.label}</p>
            <p className="text-xs text-zinc-500">{r.hint}</p>
          </div>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => reset(r.target)}
            className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
              armed === r.target ? "border-red-400 bg-red-500 text-white" : "border-red-400/30 text-red-300 hover:bg-red-500/10"
            }`}
          >
            {busy === r.target ? "Resetting…" : armed === r.target ? "Click to confirm" : "Reset"}
          </button>
        </div>
      ))}
    </section>
  );
}

/** Who did what, newest first. Refreshes live when any admin acts. */
function ActivityLog({ version }: { version: number }) {
  const [actions, setActions] = useState<AdminActionItem[] | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    let live = true;
    api<{ actions: AdminActionItem[] }>("/api/admin/log").then((r) => live && r.ok && setActions(r.data.actions));
    return () => {
      live = false;
    };
  }, [version]);

  const f = filter.toLowerCase();
  const rows = (actions ?? []).filter((a) => !f || a.summary.toLowerCase().includes(f) || a.adminName.toLowerCase().includes(f) || a.action.includes(f));

  return (
    <section className="space-y-3">
      <input
        type="search"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filter by admin, action or song…"
        className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
      />
      {actions === null ? (
        <p className="text-sm text-zinc-500">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-white/10 p-6 text-center text-sm text-zinc-500">{actions.length ? "No actions match." : "No admin actions yet."}</p>
      ) : (
        <ol className="divide-y divide-white/5 overflow-hidden rounded-xl border border-white/10">
          {rows.map((a) => (
            <li key={a.id} className="flex items-baseline gap-3 px-3 py-2 text-sm">
              <time className="w-28 shrink-0 font-mono text-xs text-zinc-500" dateTime={new Date(a.createdAt).toISOString()}>
                {new Date(a.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
              </time>
              <span className="w-28 shrink-0 truncate font-medium text-fuchsia-300">{a.adminName}</span>
              <span className="min-w-0 flex-1 text-zinc-200">{a.summary}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
