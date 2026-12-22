"use client";
import { useState } from "react";
import type { JukeboxState, QueueEntry } from "@/lib/types";
import { AlbumArt, Avatar } from "./Avatar";
import { api, formatDuration } from "./format";

interface Props {
  state: JukeboxState;
  meId?: string;
  /** Show remove buttons (admin console). */
  canRemove?: boolean;
  onError?: (msg: string) => void;
}

export function QueueList({ state, meId, canRemove, onError }: Props) {
  const [busy, setBusy] = useState<string | null>(null);

  async function toggleVote(e: QueueEntry) {
    if (!meId) return;
    setBusy(e.entryId);
    const voted = e.voters.includes(meId);
    const res = await api<{ error?: string }>(`/api/queue/${e.entryId}/vote`, { method: voted ? "DELETE" : "POST" });
    if (!res.ok) onError?.(res.data.error ?? "Vote failed");
    setBusy(null);
  }

  async function remove(e: QueueEntry) {
    setBusy(e.entryId);
    const res = await api<{ error?: string; note?: string }>(`/api/admin/queue/${e.entryId}`, { method: "DELETE" });
    if (!res.ok) onError?.(res.data.error ?? "Remove failed");
    else if (res.data.note) onError?.(res.data.note);
    setBusy(null);
  }

  const empty = !state.upNext && state.adminQueue.length === 0 && state.userQueue.length === 0;

  return (
    <section className="min-w-0 space-y-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-400">Queue</h2>
        <span className="shrink-0 font-mono text-xs text-zinc-500">
          {state.total}/{state.queueCap} slots
        </span>
      </div>

      {empty && <p className="rounded-xl border border-dashed border-white/10 p-6 text-center text-sm text-zinc-500">The queue is empty.</p>}

      {state.upNext && (
        <ul>
          <Row
            entry={state.upNext}
            badge={<Badge tone="amber">{state.upNext.queuedOnSpotify ? "🔒 Up next · in Spotify queue" : "🔒 Up next"}</Badge>}
            // Once it's in Spotify's queue it can't be taken back out, so it's locked.
            onRemove={canRemove && !state.upNext.queuedOnSpotify ? () => remove(state.upNext!) : undefined}
            busy={busy === state.upNext.entryId}
          />
        </ul>
      )}

      {state.adminQueue.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-medium text-fuchsia-300">Organizer picks · play first</h3>
          <ul className="space-y-2">
            {state.adminQueue.map((e) => (
              <Row key={e.entryId} entry={e} badge={<Badge tone="fuchsia">Organizer</Badge>} onRemove={canRemove ? () => remove(e) : undefined} busy={busy === e.entryId} />
            ))}
          </ul>
        </div>
      )}

      {state.userQueue.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-medium text-zinc-400">Community queue · upvote to bump</h3>
          <ol className="space-y-2">
            {state.userQueue.map((e, i) => {
              const voted = !!meId && e.voters.includes(meId);
              return (
                <Row
                  key={e.entryId}
                  entry={e}
                  position={i + 1}
                  busy={busy === e.entryId}
                  onRemove={canRemove ? () => remove(e) : undefined}
                  vote={
                    <button
                      type="button"
                      disabled={!meId || busy === e.entryId}
                      onClick={() => toggleVote(e)}
                      aria-pressed={voted}
                      aria-label={voted ? "Remove upvote" : "Upvote"}
                      className={`flex w-12 shrink-0 flex-col items-center rounded-lg border px-2 py-1 text-xs font-semibold transition ${
                        voted
                          ? "border-amber-400 bg-amber-400 text-black"
                          : "border-white/15 text-zinc-300 hover:border-amber-400/60 hover:text-amber-300"
                      } disabled:opacity-50`}
                    >
                      <span aria-hidden>▲</span>
                      <span className="font-mono">{e.votes}</span>
                    </button>
                  }
                />
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

function Badge({ children, tone }: { children: React.ReactNode; tone: "amber" | "fuchsia" }) {
  const cls = tone === "amber" ? "bg-amber-400/15 text-amber-300" : "bg-fuchsia-400/15 text-fuchsia-300";
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${cls}`}>{children}</span>;
}

function Row({
  entry,
  badge,
  vote,
  position,
  onRemove,
  busy,
}: {
  entry: QueueEntry;
  badge?: React.ReactNode;
  vote?: React.ReactNode;
  position?: number;
  onRemove?: () => void;
  busy?: boolean;
}) {
  return (
    <li className="flex items-center gap-3 rounded-xl border border-white/5 bg-white/[0.03] p-2 pr-3">
      {position !== undefined && <span className="w-5 text-right font-mono text-xs text-zinc-500">{position}</span>}
      <AlbumArt src={entry.art} size={44} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="truncate text-sm font-medium text-white" title={entry.title}>
            {entry.title}
          </p>
          {entry.explicit && <span className="rounded bg-zinc-700 px-1 text-[9px] font-bold text-zinc-300">E</span>}
        </div>
        <p className="truncate text-xs text-zinc-400" title={entry.artist}>
          {entry.artist}
        </p>
        <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
          <Avatar src={entry.submittedByAvatar} name={entry.submittedByName} size={14} />
          <span className="truncate">{entry.submittedByName}</span>
          <span>· {formatDuration(entry.durationMs)}</span>
          {badge}
        </p>
      </div>
      {onRemove && (
        <button type="button" onClick={onRemove} disabled={busy} className="shrink-0 rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50">
          Remove
        </button>
      )}
      {vote}
    </li>
  );
}
