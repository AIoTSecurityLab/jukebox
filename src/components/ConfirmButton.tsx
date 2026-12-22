"use client";
import { useEffect, useState } from "react";

/**
 * Destructive action with a two-step confirm: the first click arms it for a
 * few seconds, the second click runs it (no browser confirm() dialog).
 */
export function ConfirmButton({
  onConfirm,
  children,
  confirmLabel = "Click to confirm",
  className = "",
  disabled,
}: {
  onConfirm: () => Promise<void> | void;
  children: React.ReactNode;
  confirmLabel?: string;
  className?: string;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(id);
  }, [armed]);

  async function click() {
    if (!armed) return setArmed(true);
    setArmed(false);
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      disabled={disabled || busy}
      onClick={click}
      className={`shrink-0 rounded-lg border px-3 py-1.5 font-semibold transition disabled:opacity-50 ${
        armed ? "border-red-400 bg-red-500 text-white" : "border-red-400/30 text-red-300 hover:bg-red-500/10"
      } ${className}`}
    >
      {busy ? "Working…" : armed ? confirmLabel : children}
    </button>
  );
}
