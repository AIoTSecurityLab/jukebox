"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import type { AppUser } from "@/lib/session";
import type { RateLimitStatus } from "@/lib/types";
import { api } from "./format";
import { Header } from "./Header";
import { NowPlayingCard } from "./NowPlayingCard";
import { QueueList } from "./QueueList";
import { RecentlyPlayed } from "./RecentlyPlayed";
import { SearchPanel } from "./SearchPanel";
import { Toast, type ToastMsg } from "./Toast";
import { useJukebox } from "./useJukebox";

export function AttendeeApp({ user }: { user: AppUser }) {
  const router = useRouter();
  const [limits, setLimits] = useState<RateLimitStatus | null>(null);
  const [toast, setToast] = useState<ToastMsg>(null);
  const [tab, setTab] = useState<"queue" | "history">("queue");
  const { state, now, connected, historyVersion } = useJukebox({
    onKicked: async () => {
      await authClient.signOut().catch(() => {});
      router.replace("/?error=banned");
      router.refresh();
    },
    onMeChanged: () => location.reload(),
    onLimitsChanged: () => api<{ limits: RateLimitStatus }>("/api/me").then((r) => r.ok && setLimits(r.data.limits)),
  });

  const message = useCallback((m: { kind: "ok" | "error"; text: string }) => setToast({ ...m, id: Date.now() }), []);
  const clearToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    api<{ limits: RateLimitStatus }>("/api/me").then((r) => r.ok && setLimits(r.data.limits));
  }, []);

  // Celebrate when one of your songs gets locked in as up next (once per entry).
  const announced = useRef<Set<string>>(new Set());
  const upNext = state?.upNext;
  useEffect(() => {
    if (!upNext || upNext.submittedById !== user.id || announced.current.has(upNext.entryId)) return;
    announced.current.add(upNext.entryId);
    message({ kind: "ok", text: `🎉 Your song “${upNext.title}” is up next!` });
  }, [upNext, user.id, message]);

  const [skipBusy, setSkipBusy] = useState(false);
  async function toggleSkip(uri: string, voted: boolean) {
    setSkipBusy(true);
    const r = await api<{ error?: string; skipped?: boolean }>("/api/skip-vote", { method: voted ? "DELETE" : "POST", body: JSON.stringify({ uri }) });
    setSkipBusy(false);
    if (!r.ok) message({ kind: "error", text: r.data.error ?? "Vote failed" });
    else if (r.data.skipped) message({ kind: "ok", text: "The crowd has spoken. Skipped! ⏭" });
  }

  // When a cooldown expires, refresh the window from the server.
  useEffect(() => {
    if (!limits?.nextSlotAt) return;
    const id = setTimeout(
      () => api<{ limits: RateLimitStatus }>("/api/me").then((r) => r.ok && setLimits(r.data.limits)),
      Math.max(0, limits.nextSlotAt - Date.now()) + 250,
    );
    return () => clearTimeout(id);
  }, [limits?.nextSlotAt]);

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-24">
      <Header user={user} title={state?.eventName ?? "Jukebox"} connected={connected} />
      <div className="space-y-6">
        <NowPlayingCard now={now} skip={state ? { votes: state.skipVotes, meId: user.id, busy: skipBusy, onToggle: toggleSkip } : undefined} />
        <SearchPanel isAdmin={user.role === "admin"} limits={limits} onLimits={setLimits} onMessage={message} timeoutUntil={user.timeoutUntil} />
        <div className="flex gap-1 rounded-xl bg-white/5 p-1 text-sm" role="tablist">
          {(
            [
              ["queue", `Queue${state ? ` (${state.total + (state.upNext ? 1 : 0)})` : ""}`],
              ["history", "Recently played"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`flex-1 rounded-lg px-3 py-2 font-medium transition ${tab === id ? "bg-white text-black" : "text-zinc-400 hover:text-white"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === "history" ? (
          <RecentlyPlayed nowUri={now?.uri ?? null} version={historyVersion} onMessage={message} />
        ) : state ? (
          <QueueList state={state} meId={user.id} onError={(text) => message({ kind: "error", text })} />
        ) : (
          <p className="text-sm text-zinc-500">Connecting…</p>
        )}
      </div>
      <Toast msg={toast} onDone={clearToast} />
    </div>
  );
}
