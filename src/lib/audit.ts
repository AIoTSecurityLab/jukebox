import { publish } from "./bus";
import { env } from "./env";
import { prisma } from "./prisma";
import type { AppUser } from "./session";

/**
 * Records an admin action in the activity log. Never throws: a logging
 * failure must not undo or block the action itself.
 */
export async function logAdmin(admin: AppUser, action: string, summary: string) {
  try {
    await prisma.adminAction.create({
      data: { eventId: env.eventId, adminId: admin.id, adminName: admin.discordUsername ?? admin.name, action, summary },
    });
    await publish({ type: "log" });
  } catch (err) {
    console.error("[audit] failed to log admin action", err);
  }
}

/** “Title” by Artist, for log lines. */
export const songLabel = (t: { title: string; artist: string }) => `“${t.title}” by ${t.artist}`;
