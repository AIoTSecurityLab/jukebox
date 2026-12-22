"use client";
import { useEffect } from "react";

export type ToastMsg = { kind: "ok" | "error"; text: string; id: number } | null;

export function Toast({ msg, onDone }: { msg: ToastMsg; onDone: () => void }) {
  useEffect(() => {
    if (!msg) return;
    const id = setTimeout(onDone, 3500);
    return () => clearTimeout(id);
  }, [msg, onDone]);
  if (!msg) return null;
  return (
    <div
      role="status"
      className={`fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-xl px-4 py-3 text-sm font-medium shadow-2xl sm:inset-x-auto sm:right-4 ${
        msg.kind === "ok" ? "bg-emerald-500 text-black" : "bg-red-500 text-white"
      }`}
    >
      {msg.text}
    </div>
  );
}
