import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { keys } from "./keys";
import { redis } from "./redis";

/**
 * Rotating code shown on the venue screen. Song requests must include it, so
 * only people who can see the screen can add songs.
 *
 * /screen is public, so the code is only given to browsers holding the screen
 * key (from the link in the admin console). Codes are derived from that key:
 * replacing it cuts off old screens and old codes together.
 */
export const CODE_PERIOD_MS = 30_000;
/** Tries per user per minute (a correct code clears the count). */
const MAX_ATTEMPTS = 5;
const ATTEMPT_WINDOW_SEC = 60;

const newKey = () => randomBytes(24).toString("base64url");

export async function getScreenKey(): Promise<string> {
  const key = keys().screenKey;
  const existing = await redis.get(key);
  if (existing) return existing;
  // NX + re-read, so concurrent first calls agree on one key.
  await redis.set(key, newKey(), "NX");
  return (await redis.get(key))!;
}

/** Invalidates every paired screen and the current code. */
export async function rotateScreenKey(): Promise<string> {
  const value = newKey();
  await redis.set(keys().screenKey, value);
  return value;
}

function safeEqual(a: string, b: string) {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export async function isScreenKey(candidate: string | null): Promise<boolean> {
  return !!candidate && safeEqual(candidate, await getScreenKey());
}

function codeFor(screenKey: string, period: number) {
  const n = createHmac("sha256", screenKey).update(String(period)).digest().readUInt32BE(0);
  return String(n % 1_000_000).padStart(6, "0");
}

export async function getScreenCode(now = Date.now()) {
  const period = Math.floor(now / CODE_PERIOD_MS);
  return { code: codeFor(await getScreenKey(), period), expiresInMs: (period + 1) * CODE_PERIOD_MS - now };
}

export type CodeCheck = { ok: true } | { ok: false; reason: "code_required" | "code_invalid" | "code_locked"; retryAfterSec?: number };

/** The previous code is accepted too, so one that rotates while being typed still works. */
export async function checkScreenCode(userId: string, input: unknown, now = Date.now()): Promise<CodeCheck> {
  const code = typeof input === "string" ? input.replace(/\s/g, "") : "";
  if (!code) return { ok: false, reason: "code_required" };

  // Count the try before checking it, so parallel guesses can't slip past the limit.
  const attemptsKey = keys().codeAttempts(userId);
  const res = await redis.multi().set(attemptsKey, 0, "EX", ATTEMPT_WINDOW_SEC, "NX").incr(attemptsKey).exec();
  if (Number(res?.[1]?.[1] ?? Infinity) > MAX_ATTEMPTS) {
    return { ok: false, reason: "code_locked", retryAfterSec: Math.max(1, await redis.ttl(attemptsKey)) };
  }

  const screenKey = await getScreenKey();
  const period = Math.floor(now / CODE_PERIOD_MS);
  const ok = [period, period - 1].some((p) => safeEqual(code, codeFor(screenKey, p)));
  if (!ok) return { ok: false, reason: "code_invalid" };
  await redis.del(attemptsKey);
  return { ok: true };
}
