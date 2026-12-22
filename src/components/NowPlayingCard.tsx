"use client";
import type { NowPlaying, SkipVoteState } from "@/lib/types";
import { AlbumArt, Avatar } from "./Avatar";
import { formatDuration } from "./format";
import { useProgress } from "./useJukebox";

interface SkipProps {
  /** Votes for the current track (ignored if they belong to another track). */
  votes: SkipVoteState | null;
  meId: string;
  busy: boolean;
  onToggle: (uri: string, voted: boolean) => void;
}

export function NowPlayingCard({ now, skip }: { now: NowPlaying | null; skip?: SkipProps }) {
  const progress = useProgress(now);
  if (!now) {
    return (
      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-sm text-zinc-400">
        Nothing playing right now. Request something below to get the party started.
      </section>
    );
  }
  const pct = now.durationMs ? (progress / now.durationMs) * 100 : 0;
  return (
    <section className="min-w-0 rounded-2xl border border-white/10 bg-gradient-to-br from-amber-500/10 to-fuchsia-500/5 p-4">
      <div className="mb-3 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-amber-300">
        <span className={`h-2 w-2 rounded-full ${now.isPlaying ? "animate-pulse bg-amber-400" : "bg-zinc-500"}`} />
        {now.isPlaying ? "Now playing" : "Paused"}
      </div>
      <div className="flex items-center gap-4">
        <AlbumArt src={now.art} size={72} />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-lg font-semibold leading-snug text-white" title={now.title}>
            {now.title}
          </p>
          <p className="line-clamp-1 text-sm text-zinc-300" title={now.artist}>
            {now.artist}
          </p>
          {!now.entry && now.fallback && <p className="mt-1 text-xs text-zinc-400">🎧 House playlist · request a song to take over</p>}
          {now.entry && (
            <p className="mt-1 flex items-center gap-1.5 text-xs text-zinc-400">
              <Avatar src={now.entry.submittedByAvatar} name={now.entry.submittedByName} size={16} />
              {now.entry.source === "admin" ? "Organizer pick" : `Requested by ${now.entry.submittedByName}`}
              {now.entry.source === "user" && now.entry.votes > 0 && <span>· ▲ {now.entry.votes}</span>}
            </p>
          )}
        </div>
      </div>
      <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/10">
        <div className="h-full rounded-full bg-amber-400 transition-[width] duration-500 ease-linear" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1 flex justify-between font-mono text-[11px] text-zinc-500">
        <span>{formatDuration(progress)}</span>
        <span>{formatDuration(now.durationMs)}</span>
      </div>
      {skip && <SkipVote now={now} {...skip} />}
    </section>
  );
}

function SkipVote({ now, votes, meId, busy, onToggle }: SkipProps & { now: NowPlaying }) {
  const current = votes?.uri === now.uri ? votes : null;
  if (!votes) return null; // vote-to-skip is off
  const count = current?.voters.length ?? 0;
  const needed = current?.needed ?? votes.needed;
  const voted = !!current?.voters.includes(meId);
  const pct = Math.min(100, (count / Math.max(1, needed)) * 100);
  return (
    <div className="mt-3 flex items-center gap-3">
      <button
        type="button"
        disabled={busy}
        aria-pressed={voted}
        onClick={() => onToggle(now.uri, voted)}
        className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
          voted ? "border-red-400 bg-red-500/20 text-red-200" : "border-white/15 text-zinc-300 hover:border-red-400/60 hover:text-red-200"
        }`}
      >
        {voted ? "✕ Voted to skip" : "⏭ Vote to skip"}
      </button>
      <div className="min-w-0 flex-1">
        <div className="h-1 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-red-400 transition-[width] duration-300" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-1 font-mono text-[11px] text-zinc-500">
          {count}/{needed} votes to skip
        </p>
      </div>
    </div>
  );
}
