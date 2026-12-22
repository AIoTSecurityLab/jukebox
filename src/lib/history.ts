import { env } from "./env";
import { getEventConfig } from "./event-config";
import { prisma } from "./prisma";
import type { HistoryItem, QueueSource } from "./types";

/** Plays since the admin last cleared the list, newest first. */
export async function getRecentPlays(limit = 50): Promise<HistoryItem[]> {
  const cfg = await getEventConfig();
  const rows = await prisma.playHistory.findMany({
    where: { eventId: env.eventId, ...(cfg.historyClearedAt ? { queuedAt: { gt: new Date(cfg.historyClearedAt) } } : {}) },
    orderBy: { queuedAt: "desc" },
    take: limit,
    include: { submittedBy: { select: { name: true, discordUsername: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    uri: r.trackUri,
    title: r.title,
    artist: r.artist,
    art: r.art,
    source: r.source as QueueSource,
    votes: r.votes,
    submittedByName: r.submittedBy ? (r.submittedBy.discordUsername ?? r.submittedBy.name) : null,
    playedAt: r.queuedAt.getTime(),
  }));
}
