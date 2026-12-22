import { env } from "./env";
import { prisma } from "./prisma";
import type { EventConfig } from "./types";

export async function getEventConfig(eventId: string = env.eventId): Promise<EventConfig> {
  const e = await prisma.event.upsert({ where: { id: eventId }, update: {}, create: { id: eventId } });
  return {
    id: e.id,
    name: e.name,
    queueCap: e.queueCap,
    rateLimitCount: e.rateLimitCount,
    rateLimitWindowSec: e.rateLimitWindowSec,
    maxDurationSec: e.maxDurationSec,
    allowExplicit: e.allowExplicit,
  };
}

const LIMITS = {
  queueCap: [1, 1000],
  rateLimitCount: [1, 100],
  rateLimitWindowSec: [1, 86400],
  maxDurationSec: [30, 3600],
} as const;

/** Validates and applies a partial config update from the admin console. */
export async function updateEventConfig(input: Record<string, unknown>): Promise<EventConfig> {
  const data: Partial<Omit<EventConfig, "id">> = {};
  for (const [field, [min, max]] of Object.entries(LIMITS) as [keyof typeof LIMITS, readonly [number, number]][]) {
    if (input[field] === undefined) continue;
    const n = Number(input[field]);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${field} must be an integer between ${min} and ${max}`);
    data[field] = n;
  }
  if (input.allowExplicit !== undefined) data.allowExplicit = Boolean(input.allowExplicit);
  if (input.name !== undefined) {
    const name = String(input.name).trim();
    if (!name || name.length > 80) throw new Error("name must be 1-80 characters");
    data.name = name;
  }
  await getEventConfig();
  await prisma.event.update({ where: { id: env.eventId }, data });
  return getEventConfig();
}
