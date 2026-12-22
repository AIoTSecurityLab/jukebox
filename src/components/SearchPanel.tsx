"use client";
import { useEffect, useRef, useState } from "react";
import type { RateLimitStatus, SpotifyTrackSummary } from "@/lib/types";
import { AlbumArt } from "./Avatar";
import { api, formatCountdown, formatDuration } from "./format";
import { useTicker } from "./useJukebox";

interface Props {
  isAdmin: boolean;
  limits: RateLimitStatus | null;
  onLimits: (l: RateLimitStatus) => void;
  onMessage: (msg: { kind: "ok" | "error"; text: string }) => void;
}

export function SearchPanel({ isAdmin, limits, onLimits, onMessage }: Props) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SpotifyTrackSummary[]>([]);
  const [hidden, setHidden] = useState(0);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [target, setTarget] = useState<"admin" | "user">("admin");
  const abortRef = useRef<AbortController | null>(null);
  const t = useTicker(1000);

  // Debounced search
  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) return;
    const id = setTimeout(async () => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setLoading(true);
      try {
        const res = await fetch(`/api/spotify/search?q=${encodeURIComponent(query)}`, { signal: ac.signal });
        const data = await res.json();
        if (!res.ok) onMessage({ kind: "error", text: data.error ?? "Search failed" });
        else {
          setResults(data.tracks);
          setHidden(data.hidden ?? 0);
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError") onMessage({ kind: "error", text: "Search failed" });
      } finally {
        if (abortRef.current === ac) setLoading(false);
      }
    }, 350);
    return () => clearTimeout(id);
  }, [q, onMessage]);

  const active = q.trim().length >= 2;
  const shown = active ? results : [];
  const cooldownMs = limits?.nextSlotAt && t ? limits.nextSlotAt - t : 0;
  const coolingDown = !isAdmin && cooldownMs > 0;

  async function add(track: SpotifyTrackSummary) {
    setAdding(track.id);
    const res = await api<{ error?: string; limits?: RateLimitStatus; target?: string }>("/api/queue", {
      method: "POST",
      body: JSON.stringify({ trackId: track.id, target: isAdmin ? target : undefined }),
    });
    setAdding(null);
    if (res.data.limits) onLimits(res.data.limits);
    if (res.ok) {
      onMessage({ kind: "ok", text: `Added “${track.title}”${res.data.target === "admin" ? " to organizer picks" : ""}` });
      setQ("");
    } else {
      onMessage({ kind: "error", text: res.data.error ?? "Could not add track" });
    }
  }

  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Request a song</h2>
        {limits && !isAdmin && (
          <span className={`font-mono text-xs ${coolingDown ? "text-amber-300" : "text-zinc-500"}`}>
            {coolingDown
              ? `next request in ${formatCountdown(cooldownMs)}`
              : `${Math.max(0, limits.limit - limits.used)}/${limits.limit} requests left · ${formatCountdown(limits.windowSec * 1000)} window`}
          </span>
        )}
      </div>

      {isAdmin && (
        <div className="flex gap-1 rounded-lg bg-white/5 p-1 text-xs">
          {(["admin", "user"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setTarget(v)}
              className={`flex-1 rounded-md px-2 py-1.5 font-medium transition ${target === v ? "bg-fuchsia-500 text-white" : "text-zinc-400 hover:text-white"}`}
            >
              {v === "admin" ? "Organizer queue (priority)" : "Community queue"}
            </button>
          ))}
        </div>
      )}

      <div className="relative">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search Spotify for a track or artist…"
          className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-base text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
          autoComplete="off"
          enterKeyHint="search"
        />
        {loading && <span className="absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin rounded-full border-2 border-amber-400 border-t-transparent" />}
      </div>

      {shown.length > 0 && (
        <ul className="divide-y divide-white/5 overflow-hidden rounded-xl border border-white/10 bg-black/40">
          {shown.map((r) => (
            <li key={r.id} className="flex items-center gap-3 p-2 pr-3">
              <AlbumArt src={r.art} size={44} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="truncate text-sm font-medium text-white">{r.title}</p>
                  {r.explicit && <span className="rounded bg-zinc-700 px-1 text-[9px] font-bold text-zinc-300">E</span>}
                </div>
                <p className="truncate text-xs text-zinc-400">
                  {r.artist} · {formatDuration(r.durationMs)}
                </p>
              </div>
              <button
                type="button"
                disabled={adding !== null || coolingDown}
                onClick={() => add(r)}
                className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-black transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {adding === r.id ? "Adding…" : "Add"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {active && hidden > 0 && <p className="text-xs text-zinc-500">{hidden} result(s) hidden by event rules (too long or explicit).</p>}
    </section>
  );
}
