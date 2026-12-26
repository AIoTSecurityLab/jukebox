"use client";
import { useEffect, useState } from "react";
import type { ScreenCodeStatus } from "@/lib/types";
import { api } from "./format";
import { useTicker } from "./useJukebox";

const STORAGE_KEY = "jukebox:screen-key";
/** Also re-check this often, so settings changes and new links show up. */
const MAX_POLL_MS = 10_000;

/** Takes the key from the link (/screen#key=…), remembers it, and hides it from the address bar. */
function readScreenKey(): string | null {
  const fromLink = new URLSearchParams(window.location.hash.slice(1)).get("key");
  if (fromLink) {
    localStorage.setItem(STORAGE_KEY, fromLink);
    window.history.replaceState(null, "", window.location.pathname);
  }
  return localStorage.getItem(STORAGE_KEY);
}

type View = { kind: "off" } | { kind: "unpaired" } | { kind: "offline" } | { kind: "code"; code: string; expiresAt: number; periodMs: number };

/** The rotating song code on the projector. */
export function ScreenCode() {
  const [view, setView] = useState<View>({ kind: "off" });
  const t = useTicker(500);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      let next: View = { kind: "offline" };
      let delay = 2000;
      try {
        const r = await api<ScreenCodeStatus>("/api/screen-code", { headers: { "x-screen-key": readScreenKey() ?? "" } });
        if (r.ok) {
          const { enabled, current } = r.data;
          delay = MAX_POLL_MS;
          if (!enabled) next = { kind: "off" };
          else if (!current) next = { kind: "unpaired" };
          else {
            next = { kind: "code", code: current.code, expiresAt: Date.now() + current.expiresInMs, periodMs: current.periodMs };
            delay = Math.min(MAX_POLL_MS, current.expiresInMs + 50);
          }
        }
      } catch {
        // Server unreachable: retry soon.
      }
      if (!live) return;
      setView(next);
      timer = setTimeout(load, delay);
    }
    load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  if (view.kind === "off") return null;
  if (view.kind === "unpaired") {
    return <p className="max-w-[34vw] text-right text-[0.9vw] text-zinc-400">Requests need the code on the venue screen. Organizers: open this page with the link in Admin → Event settings.</p>;
  }
  if (view.kind === "offline") return <p className="text-[1vw] text-zinc-400">Song code: reconnecting…</p>;

  const left = t ? Math.max(0, Math.min(1, (view.expiresAt - t) / view.periodMs)) : 1;
  return (
    <div className="flex items-center gap-[1vw]">
      <p className="text-right text-[1vw] leading-tight text-zinc-300">
        Song code
        <br />
        <span className="text-zinc-500">type it to request</span>
      </p>
      <div>
        <p className="font-mono text-[3.2vw] font-bold leading-none tracking-wider text-amber-300">
          {view.code.slice(0, 3)} {view.code.slice(3)}
        </p>
        <div className="mt-[0.5vw] h-1 overflow-hidden rounded-full bg-white/15">
          <div className="h-full bg-amber-400" style={{ width: `${left * 100}%` }} />
        </div>
      </div>
    </div>
  );
}
