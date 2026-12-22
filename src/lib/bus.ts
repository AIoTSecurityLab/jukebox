import { BUS_CHANNEL } from "./keys";
import { redis } from "./redis";
import type { BusMessage } from "./types";

/**
 * Cross-process event bus. Route handlers and the worker publish here; the
 * Socket.io server (server.ts) subscribes and fans messages out to browsers.
 */
export async function publish(msg: BusMessage) {
  await redis.publish(BUS_CHANNEL, JSON.stringify(msg));
}
