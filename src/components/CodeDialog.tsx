"use client";
import { useEffect, useRef, useState } from "react";

/** Asks for the rotating code from the venue screen before a song is added. */
export function CodeDialog({
  songTitle,
  error,
  busy,
  onSubmit,
  onClose,
}: {
  songTitle: string;
  error: string | null;
  busy: boolean;
  onSubmit: (code: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState("");

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby="code-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-white/10 bg-zinc-900 p-5 text-white backdrop:bg-black/70"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(code);
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <h2 id="code-title" className="text-lg font-semibold">
            Enter the code on the venue screen
          </h2>
          <p className="text-sm text-zinc-400">
            It changes every 30 seconds. Needed to add “{songTitle}”.
          </p>
        </div>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          placeholder="000000"
          aria-label="6-digit code"
          aria-invalid={!!error}
          aria-describedby={error ? "code-error" : undefined}
          className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-center font-mono text-3xl tracking-[0.3em] text-white placeholder:text-zinc-700 focus:border-amber-400/60 focus:outline-none"
        />
        {error && (
          <p id="code-error" role="alert" className="text-sm text-red-300">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="flex-1 rounded-lg border border-white/10 px-4 py-2 text-sm text-zinc-200 hover:bg-white/10">
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || code.length !== 6}
            className="flex-1 rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-black hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? "Adding…" : "Add song"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
