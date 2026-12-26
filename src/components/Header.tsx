"use client";
import Link from "next/link";
import { authClient } from "@/lib/auth-client";
import type { AppUser } from "@/lib/session";
import { Avatar } from "./Avatar";

export function Header({ user, title, connected }: { user: AppUser; title: string; connected: boolean }) {
  return (
    <header className="flex items-center gap-3 py-4">
      <Link href="/" className="flex min-w-0 flex-1 items-center gap-2">
        <span className="text-xl" aria-hidden>
          📻
        </span>
        <span className="truncate font-semibold tracking-tight text-white">{title}</span>
        <span title={connected ? "Live" : "Reconnecting…"} className={`h-2 w-2 shrink-0 rounded-full ${connected ? "bg-emerald-400" : "bg-red-500"}`} />
      </Link>
      <nav className="flex items-center gap-3 text-xs">
        <Link href="/screen" className="text-zinc-400 hover:text-white">
          Screen
        </Link>
        {user.role === "admin" && (
          <Link href="/admin" className="rounded-md bg-fuchsia-500/15 px-2 py-1 font-medium text-fuchsia-300 hover:bg-fuchsia-500/25">
            Admin
          </Link>
        )}
        <Avatar src={user.image} name={user.name} size={26} />
        <button
          type="button"
          onClick={async () => {
            await authClient.signOut();
            window.location.reload();
          }}
          className="whitespace-nowrap rounded-md border border-white/10 px-2 py-1 font-medium text-zinc-300 hover:bg-white/10 hover:text-white"
        >
          Log out
        </button>
      </nav>
    </header>
  );
}
