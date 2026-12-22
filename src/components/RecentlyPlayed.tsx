"use client";
import { useEffect, useState } from "react";
import type { HistoryItem } from "@/lib/types";
import { AlbumArt } from "./Avatar";
import { ConfirmButton } from "./ConfirmButton";
import { api } from "./format";
import { useTicker } from "./useJukebox";

type Msg = (m: { kind: "ok" | "error"; text: string }) => void;

/** "12 min ago", "just now", or a clock time for older plays. */
function ago(at: number, now: number) {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * Songs the jukebox played, newest first. Refetches when the song changes or
 * an admin clears the list. Admins also get clear / export / save-to-Spotify.
 */
export function RecentlyPlayed({ nowUri, version, admin, onMessage }: { nowUri: string | null; version: number; admin?: boolean; onMessage: Msg }) {
  const [plays, setPlays] = useState<HistoryItem[] | null>(null);
  const t = useTicker(30_000);

  useEffect(() => {
    let live = true;
    api<{ plays: HistoryItem[] }>("/api/history?limit=100").then((r) => live && r.ok && setPlays(r.data.plays));
    return () => {
      live = false;
    };
  }, [nowUri, version]);

  async function clear() {
    const r = await api<{ error?: string; message?: string }>("/api/admin/reset", { method: "POST", body: JSON.stringify({ target: "history" }) });
    onMessage(r.ok ? { kind: "ok", text: r.data.message ?? "Cleared" } : { kind: "error", text: r.data.error ?? "Clear failed" });
  }

  return (
    <section className="min-w-0 space-y-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Recently played</h2>
        {admin && plays && plays.length > 0 && (
          <ConfirmButton onConfirm={clear} confirmLabel="Click to clear" className="text-xs">
            Clear list
          </ConfirmButton>
        )}
      </div>

      {admin && <AdminHistoryTools onMessage={onMessage} />}

      {plays === null ? (
        <p className="text-sm text-zinc-500">Loading…</p>
      ) : plays.length === 0 ? (
        <p className="rounded-xl border border-dashed border-white/10 p-6 text-center text-sm text-zinc-500">Nothing has played yet.</p>
      ) : (
        <ol className="space-y-2">
          {plays.map((p) => (
            <li key={p.id} className="flex items-center gap-3 rounded-xl border border-white/5 bg-white/[0.03] p-2 pr-3">
              <AlbumArt src={p.art} size={40} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-white" title={p.title}>
                  {p.title}
                </p>
                <p className="truncate text-xs text-zinc-400" title={p.artist}>
                  {p.artist}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                  {p.source === "admin" ? "Organizer pick" : p.submittedByName ? `Requested by ${p.submittedByName}` : "Requested"}
                  {p.votes > 0 && ` · ▲ ${p.votes}`}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="font-mono text-[11px] text-zinc-500">{t ? ago(p.playedAt, t) : ""}</span>
                <a
                  href={`https://open.spotify.com/track/${p.uri.split(":").pop()}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
                >
                  Open in Spotify ↗
                </a>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function AdminHistoryTools({ onMessage }: { onMessage: Msg }) {
  const [isPublic, setIsPublic] = useState(false);
  const [saving, setSaving] = useState(false);
  const [playlistUrl, setPlaylistUrl] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    const r = await api<{ error?: string; url?: string; count?: number }>("/api/admin/spotify/playlist", { method: "POST", body: JSON.stringify({ public: isPublic }) });
    setSaving(false);
    if (r.ok && r.data.url) {
      setPlaylistUrl(r.data.url);
      onMessage({ kind: "ok", text: `Saved ${r.data.count} songs to Spotify` });
    } else onMessage({ kind: "error", text: r.data.error ?? "Couldn't save the playlist" });
  }

  const link = "rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/10";
  return (
    <div className="space-y-3 rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Export</span>
        <a href="/api/admin/export?type=history" className={link} download>
          ⬇ Play history (CSV)
        </a>
        <a href="/api/admin/export?type=leaderboard" className={link} download>
          ⬇ Leaderboard (CSV)
        </a>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={saving}
          onClick={save}
          className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save tonight's playlist to Spotify"}
        </button>
        <label className="flex items-center gap-2 text-xs text-zinc-300">
          <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} className="h-3.5 w-3.5 accent-emerald-400" />
          Public
        </label>
        {playlistUrl && (
          <a href={playlistUrl} target="_blank" rel="noreferrer" className="text-xs font-medium text-emerald-400 hover:text-emerald-300">
            Open playlist ↗
          </a>
        )}
      </div>
      <p className="text-[11px] text-zinc-500">
        Exports and the playlist include every song played this event, even after clearing the list. Each song appears once in the playlist.
      </p>
    </div>
  );
}
