"use client";
import { useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type { JukeboxState, NowPlaying } from "@/lib/types";

interface Options {
  onKicked?: () => void;
  onMeChanged?: () => void;
  onUsersChanged?: () => void;
  /** An admin reset request limits: re-read your own. */
  onLimitsChanged?: () => void;
  /** "Recently played" was cleared. */
  onHistoryChanged?: () => void;
  /** Admin activity log has a new entry (admins only). */
  onLogChanged?: () => void;
}

/** Live queue state over Socket.io. The server pushes a full snapshot on connect and on every change. */
export function useJukebox(opts: Options = {}) {
  const [state, setState] = useState<JukeboxState | null>(null);
  const [now, setNow] = useState<NowPlaying | null>(null);
  const [connected, setConnected] = useState(false);
  // Bumped on bus events, so any component can refetch (even ones mounted later).
  const [historyVersion, setHistoryVersion] = useState(0);
  const [logVersion, setLogVersion] = useState(0);

  useEffect(() => {
    const socket: Socket = io({ path: "/socket.io/", transports: ["websocket", "polling"] });
    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));
    socket.on("state", (s: JukeboxState) => {
      setState(s);
      setNow(s.nowPlaying);
    });
    socket.on("now", (n: NowPlaying | null) => setNow(n));
    socket.on("kicked", () => opts.onKicked?.());
    socket.on("me:changed", () => opts.onMeChanged?.());
    socket.on("users:changed", () => opts.onUsersChanged?.());
    socket.on("limits:changed", () => opts.onLimitsChanged?.());
    socket.on("history:changed", () => {
      setHistoryVersion((v) => v + 1);
      opts.onHistoryChanged?.();
    });
    socket.on("log:changed", () => {
      setLogVersion((v) => v + 1);
      opts.onLogChanged?.();
    });
    return () => {
      socket.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { state, now, connected, historyVersion, logVersion };
}

/**
 * Re-renders every `ms` milliseconds; returns Date.now(), or 0 before the
 * first client tick (so prerendering never reads the clock).
 */
export function useTicker(ms = 1000) {
  const [t, setT] = useState(0);
  useEffect(() => {
    const tick = () => setT(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, ms);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [ms]);
  return t;
}

/** Interpolated playback position for smooth progress bars between polls. */
export function useProgress(now: NowPlaying | null) {
  const t = useTicker(500);
  if (!now) return 0;
  if (t === 0) return now.progressMs;
  const p = now.isPlaying ? now.progressMs + (t - now.fetchedAt) : now.progressMs;
  return Math.max(0, Math.min(now.durationMs, p));
}
