import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { redis } from "./redis";

/** Random keys kept in Redis that pair a device (venue screen, speaker PC) with the jukebox. */
const newSecret = () => randomBytes(24).toString("base64url");

export async function getSecret(redisKey: string): Promise<string> {
  const existing = await redis.get(redisKey);
  if (existing) return existing;
  // NX + re-read, so concurrent first calls agree on one key.
  await redis.set(redisKey, newSecret(), "NX");
  return (await redis.get(redisKey))!;
}

export async function rotateSecret(redisKey: string): Promise<string> {
  const value = newSecret();
  await redis.set(redisKey, value);
  return value;
}

export function safeEqual(a: string, b: string) {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export async function isSecret(redisKey: string, candidate: unknown): Promise<boolean> {
  return typeof candidate === "string" && !!candidate && safeEqual(candidate, await getSecret(redisKey));
}
