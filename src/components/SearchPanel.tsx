"use client";
import { useEffect, useRef, useState } from "react";
import type { RateLimitStatus, SearchResult, UnavailableReason } from "@/lib/types";
import { AlbumArt } from "./Avatar";
import { CodeDialog } from "./CodeDialog";
import { api, formatCountdown, formatDuration } from "./format";
import { useTicker } from "./useJukebox";

interface Props {
  isAdmin: boolean;
  limits: RateLimitStatus | null;
  onLimits: (l: RateLimitStatus) => void;
  onMessage: (msg: { kind: "ok" | "error"; text: string }) => void;
  /** Epoch ms until which this user is timed out by an admin. */
  timeoutUntil?: number | null;
}

/**
 * Recent responses by normalized query, so backspacing or retyping doesn't
 * re-fetch. Kept short because availability badges (queued, playing…) change.
 */
const CLIENT_CACHE_MS = 30_000;
const searchCache = new Map<string, { at: number; tracks: SearchResult[]; notice: string | null }>();
const cacheKey = (q: string) => q.toLowerCase().trim().replace(/\s+/g, " ");

const BADGE: Record<UnavailableReason, string> = {
  playing: "bg-amber-400/15 text-amber-300",
  up_next: "bg-amber-400/15 text-amber-300",
  queued: "bg-sky-400/15 text-sky-300",
  recent: "bg-white/10 text-zinc-300",
  explicit: "bg-red-500/15 text-red-300",
  too_long: "bg-red-500/15 text-red-300",
};

export function SearchPanel({ isAdmin, limits, onLimits, onMessage, timeoutUntil }: Props) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [target, setTarget] = useState<"admin" | "user">("admin");
  /** Song waiting for the venue-screen code (the server asks for it when it's needed). */
  const [codeFor, setCodeFor] = useState<{ track: SearchResult; error: string | null } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** While Spotify is rate limiting us, don't send searches (it only extends the limit). */
  const busyUntilRef = useRef(0);
  const t = useTicker(1000);

  // Debounced search
  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) return;
    const key = cacheKey(query);
    const fresh = () => {
      const hit = searchCache.get(key);
      return hit && Date.now() - hit.at < CLIENT_CACHE_MS ? hit : null;
    };
    // Cached queries show at once; others wait out the debounce.
    const id = setTimeout(async () => {
      const hit = fresh();
      if (hit) {
        abortRef.current?.abort();
        setResults(hit.tracks);
        setNotice(hit.notice);
        return;
      }
      if (Date.now() < busyUntilRef.current) return;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setLoading(true);
      try {
        const res = await fetch(`/api/spotify/search?q=${encodeURIComponent(query)}`, { signal: ac.signal });
        const data = await res.json();
        if (res.status === 503 && data.retryAfterSec) {
          busyUntilRef.current = Date.now() + data.retryAfterSec * 1000;
          onMessage({ kind: "error", text: `${data.error ?? "Spotify is busy"} (about ${data.retryAfterSec}s)` });
        } else if (!res.ok) onMessage({ kind: "error", text: data.error ?? "Search failed" });
        else {
          searchCache.set(key, { at: Date.now(), tracks: data.tracks, notice: data.notice ?? null });
          if (searchCache.size > 100) searchCache.delete(searchCache.keys().next().value!);
          setResults(data.tracks);
          setNotice(data.notice ?? null);
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError") onMessage({ kind: "error", text: "Search failed" });
      } finally {
        if (abortRef.current === ac) setLoading(false);
      }
    }, fresh() ? 0 : 350);
    return () => clearTimeout(id);
  }, [q, onMessage]);

  const active = q.trim().length >= 2;
  const shown = active ? results : [];
  const cooldownMs = limits?.nextSlotAt && t ? limits.nextSlotAt - t : 0;
  const coolingDown = !isAdmin && cooldownMs > 0;
  const timeoutMs = !isAdmin && timeoutUntil && t ? timeoutUntil - t : 0;
  const timedOut = timeoutMs > 0;

  async function add(track: SearchResult, code?: string) {
    setAdding(track.id);
    const res = await api<{ error?: string; reason?: string; limits?: RateLimitStatus; target?: string }>("/api/queue", {
      method: "POST",
      body: JSON.stringify({ trackId: track.id, target: isAdmin ? target : undefined, code }),
    });
    setAdding(null);
    if (res.data.reason?.startsWith("code_")) {
      setCodeFor({ track, error: code ? (res.data.error ?? "Wrong code") : null });
      return;
    }
    setCodeFor(null);
    if (res.data.limits) onLimits(res.data.limits);
    if (res.ok) {
      // Badges are now out of date (this track is queued, the user's count changed).
      searchCache.clear();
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

      {timedOut && (
        <p className="rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          ⏳ An organizer gave you a timeout. You can request songs again in {formatCountdown(timeoutMs)}. You can still vote.
        </p>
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
            <li key={r.id} className={`flex items-center gap-3 p-2 pr-3 ${r.unavailable ? "opacity-70" : ""}`}>
              <AlbumArt src={r.art} size={44} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="truncate text-sm font-medium text-white">{r.title}</p>
                  {r.explicit && <span className="rounded bg-zinc-700 px-1 text-[9px] font-bold text-zinc-300">E</span>}
                </div>
                <p className="truncate text-xs text-zinc-400">
                  {r.artist} · {formatDuration(r.durationMs)}
                </p>
                {r.unavailable && (
                  <span className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${BADGE[r.unavailable.reason]}`}>{r.unavailable.label}</span>
                )}
              </div>
              <button
                type="button"
                disabled={adding !== null || coolingDown || timedOut || !!r.unavailable || (!!notice && !isAdmin)}
                title={r.unavailable?.label}
                onClick={() => add(r)}
                className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-black transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {adding === r.id ? "Adding…" : "Add"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {active && notice && !timedOut && <p className="text-xs text-amber-300">{notice}</p>}
      {codeFor && (
        <CodeDialog
          songTitle={codeFor.track.title}
          error={codeFor.error}
          busy={adding !== null}
          onSubmit={(code) => add(codeFor.track, code)}
          onClose={() => setCodeFor(null)}
        />
      )}
    </section>
  );
}
