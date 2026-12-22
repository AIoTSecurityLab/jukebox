"use client";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

const ERRORS: Record<string, string> = {
  not_in_guild: "You need to join the hackathon Discord server before you can sign in.",
  banned: "Your account has been banned by an organizer.",
  unable_to_create_session: "Sign-in was blocked. Your account may be banned.",
  access_denied: "Discord sign-in was cancelled.",
};

export function Landing({ error }: { error?: string }) {
  const [loading, setLoading] = useState(false);
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-8 px-6">
      <div className="space-y-3">
        <p className="text-5xl" aria-hidden>
          📻
        </p>
        <h1 className="text-4xl font-bold tracking-tight text-white">Hackathon Jukebox</h1>
        <p className="text-zinc-400">Request songs, upvote the queue, and control the vibe at the venue. Sign in with Discord to join.</p>
      </div>
      {error && (
        <p className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">{ERRORS[error] ?? `Sign-in failed (${error}).`}</p>
      )}
      <button
        type="button"
        disabled={loading}
        onClick={async () => {
          setLoading(true);
          await authClient.signIn.social({ provider: "discord", callbackURL: "/", errorCallbackURL: "/" });
        }}
        className="flex items-center justify-center gap-3 rounded-xl bg-[#5865F2] px-5 py-3.5 font-semibold text-white transition hover:bg-[#4752c4] disabled:opacity-60"
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.6 1.3a18.3 18.3 0 0 0-5.5 0L8.6 3a19.7 19.7 0 0 0-4.9 1.5C.6 9.1-.3 13.6.1 18.1a19.9 19.9 0 0 0 6 3l1.3-2.1a12.9 12.9 0 0 1-2-1l.5-.4a14.2 14.2 0 0 0 12.2 0l.5.4c-.6.4-1.3.7-2 1l1.3 2.1a19.8 19.8 0 0 0 6-3c.5-5.2-.8-9.7-3.6-13.7ZM8.3 15.3c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Zm7.4 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Z" />
        </svg>
        {loading ? "Redirecting…" : "Sign in with Discord"}
      </button>
      <p className="text-xs text-zinc-500">We only read your Discord username, avatar and server list (to check membership).</p>
    </main>
  );
}
