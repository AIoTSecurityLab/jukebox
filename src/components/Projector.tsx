"use client";
import { QRCodeSVG } from "qrcode.react";
import { useSyncExternalStore } from "react";
import { AlbumArt, Avatar } from "./Avatar";
import { formatDuration } from "./format";
import { ScreenCode } from "./ScreenCode";
import { useJukebox, useProgress } from "./useJukebox";

const noopSubscribe = () => () => {};

/** Big-screen view for the venue projector. Works without signing in. */
export function Projector() {
  const { state, now, connected } = useJukebox();
  const progress = useProgress(now);
  const origin = useSyncExternalStore(
    noopSubscribe,
    () => window.location.origin,
    () => "",
  );

  const board = state?.leaderboard;
  const hasBoard = !!board && (board.topDjs.length > 0 || !!board.topTrack);
  // Make room for the leaderboard when there is one.
  const upcoming = state ? [...(state.upNext ? [state.upNext] : []), ...state.adminQueue, ...state.userQueue].slice(0, hasBoard ? 3 : 5) : [];
  const pct = now?.durationMs ? (progress / now.durationMs) * 100 : 0;

  return (
    <main className="relative flex h-dvh w-full flex-col overflow-hidden bg-black p-[3vw] text-white">
      {now?.art && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={now.art} alt="" aria-hidden className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-25 blur-3xl" />
      )}
      <div className="relative flex items-center justify-between">
        <h1 className="text-[2.2vw] font-bold tracking-tight">📻 {state?.eventName ?? "Hackathon Jukebox"}</h1>
        <div className="flex items-center gap-[1.5vw]">
          <ScreenCode />
          <span className={`h-3 w-3 rounded-full ${connected ? "bg-emerald-400" : "bg-red-500"}`} />
        </div>
      </div>

      <div className="relative mt-[2vw] grid flex-1 grid-cols-[1.3fr_1fr] gap-[4vw]">
        <section className="flex flex-col justify-center">
          {now ? (
            <>
              <AlbumArt src={now.art} size={420} className="!h-[min(28vw,40vh)] !w-[min(28vw,40vh)] rounded-2xl shadow-2xl" />
              <p className="mt-[2vw] text-[1vw] font-semibold uppercase tracking-[0.3em] text-amber-300">{now.isPlaying ? "Now playing" : "Paused"}</p>
              <p className="mt-2 line-clamp-2 text-[3.4vw] font-bold leading-tight">{now.title}</p>
              <p className="text-[1.8vw] text-zinc-300">{now.artist}</p>
              {now.entry && (
                <p className="mt-3 flex items-center gap-2 text-[1.2vw] text-zinc-300">
                  <Avatar src={now.entry.submittedByAvatar} name={now.entry.submittedByName} size={32} />
                  {now.entry.source === "admin" ? "Organizer pick" : `Requested by ${now.entry.submittedByName}`}
                </p>
              )}
              {!now.entry && now.fallback && <p className="mt-3 text-[1.2vw] text-zinc-400">🎧 House playlist · scan to request a song</p>}
              {state?.skipVotes && state.skipVotes.uri === now.uri && state.skipVotes.voters.length > 0 && (
                <p className="mt-2 font-mono text-[1vw] text-red-300">
                  ⏭ {state.skipVotes.voters.length}/{state.skipVotes.needed} votes to skip
                </p>
              )}
              <div className="mt-[2vw] h-2 w-full max-w-[40vw] overflow-hidden rounded-full bg-white/15">
                <div className="h-full bg-amber-400 transition-[width] duration-500 ease-linear" style={{ width: `${pct}%` }} />
              </div>
              <div className="mt-2 flex max-w-[40vw] justify-between font-mono text-[1vw] text-zinc-400">
                <span>{formatDuration(progress)}</span>
                <span>{formatDuration(now.durationMs)}</span>
              </div>
            </>
          ) : (
            <p className="text-[3vw] font-bold text-zinc-400">Waiting for the first track…</p>
          )}
        </section>

        <section className="flex flex-col">
          <h2 className="text-[1vw] font-semibold uppercase tracking-[0.3em] text-zinc-400">Up next</h2>
          <ol className="mt-[1.2vw] space-y-[1vw]">
            {upcoming.map((e, i) => (
              <li key={e.entryId} className="flex items-center gap-[1vw]">
                <AlbumArt src={e.art} size={64} className="!h-[4vw] !w-[4vw]" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[1.4vw] font-semibold">{e.title}</p>
                  <p className="truncate text-[1vw] text-zinc-400">
                    {e.artist} · {e.source === "admin" ? "organizer" : e.submittedByName}
                  </p>
                </div>
                {i === 0 && state?.upNext?.entryId === e.entryId ? (
                  <span className="text-[1vw] text-amber-300">🔒</span>
                ) : (
                  e.source === "user" && <span className="font-mono text-[1.3vw] text-amber-300">▲{e.votes}</span>
                )}
              </li>
            ))}
            {upcoming.length === 0 && <li className="text-[1.4vw] text-zinc-500">Queue is empty — scan to add a song!</li>}
          </ol>

          {hasBoard && (
            <div className="mt-[2vw]">
              <h2 className="text-[1vw] font-semibold uppercase tracking-[0.3em] text-zinc-400">Top DJs tonight</h2>
              <ol className="mt-[0.8vw] space-y-[0.5vw]">
                {board.topDjs.slice(0, 3).map((d, i) => (
                  <li key={d.userId} className="flex items-center gap-[0.8vw] text-[1.2vw]">
                    <span className="w-[1.6vw] text-center">{["🥇", "🥈", "🥉"][i]}</span>
                    <Avatar src={d.image} name={d.name} size={32} />
                    <span className="min-w-0 flex-1 truncate font-semibold">{d.name}</span>
                    <span className="font-mono text-[1vw] text-zinc-400">
                      {d.plays} played · ▲{d.votes}
                    </span>
                  </li>
                ))}
              </ol>
              {board.topTrack && (
                <p className="mt-[0.8vw] truncate text-[1vw] text-zinc-400">
                  ❤️ Most loved: <span className="font-semibold text-white">{board.topTrack.title}</span> · ▲{board.topTrack.votes}
                  {board.topTrack.submittedByName && ` · ${board.topTrack.submittedByName}`}
                </p>
              )}
            </div>
          )}

          <div className="mt-auto flex items-end gap-[1.5vw] pt-[1vw]">
            {origin && (
              <div className="rounded-xl bg-white p-[0.8vw]">
                <QRCodeSVG value={origin} size={512} className="!h-[10vw] !w-[10vw]" />
              </div>
            )}
            <div>
              <p className="text-[1.6vw] font-bold">Scan to request &amp; vote</p>
              <p className="font-mono text-[1.1vw] text-zinc-400">{origin.replace(/^https?:\/\//, "")}</p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
