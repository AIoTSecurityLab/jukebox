import { env } from "@/lib/env";
import { getEventConfig } from "@/lib/event-config";
import { leaderboardWhere } from "@/lib/playback";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/session";

/** RFC 4180 field; also defuses spreadsheet formulas (=, +, -, @). */
function cell(v: unknown) {
  let s = v == null ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (rows: unknown[][]) => "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";

/**
 * CSV download. ?type=history (every play this event, oldest first) or
 * ?type=leaderboard (full ranking, same rules as the projector).
 */
export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const type = new URL(req.url).searchParams.get("type");
  const cfg = await getEventConfig();
  const stamp = new Date().toISOString().slice(0, 10);
  let body: string;

  if (type === "history") {
    const plays = await prisma.playHistory.findMany({
      where: { eventId: env.eventId },
      orderBy: { queuedAt: "asc" },
      include: { submittedBy: { select: { name: true, discordUsername: true } } },
    });
    body = csv([
      ["played_at", "title", "artist", "spotify_uri", "source", "votes", "requested_by"],
      ...plays.map((p) => [
        p.queuedAt.toISOString(),
        p.title,
        p.artist,
        p.trackUri,
        p.source === "admin" ? "organizer" : "community",
        p.votes,
        p.submittedBy ? (p.submittedBy.discordUsername ?? p.submittedBy.name) : "",
      ]),
    ]);
  } else if (type === "leaderboard") {
    const groups = await prisma.playHistory.groupBy({
      by: ["submittedById"],
      where: leaderboardWhere(cfg),
      _count: { _all: true },
      _sum: { votes: true },
      orderBy: [{ _count: { submittedById: "desc" } }, { _sum: { votes: "desc" } }],
    });
    const users = await prisma.user.findMany({
      where: { id: { in: groups.map((g) => g.submittedById!) } },
      select: { id: true, name: true, discordUsername: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    body = csv([
      ["rank", "name", "discord_username", "songs_played", "total_upvotes"],
      ...groups.map((g, i) => {
        const u = byId.get(g.submittedById!);
        return [i + 1, u?.name ?? "(deleted user)", u?.discordUsername ?? "", g._count._all, g._sum.votes ?? 0];
      }),
    ]);
  } else return jsonError(400, "type must be history or leaderboard");

  const slug = cfg.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "jukebox";
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-${type}-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
