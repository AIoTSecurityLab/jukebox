import { logAdmin } from "@/lib/audit";
import { publish } from "@/lib/bus";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/session";

/**
 * Timeout: stop a user requesting songs for a while without banning them.
 * Body: { minutes } (1-1440), or { minutes: 0 } to end the timeout early.
 */
export async function PATCH(req: Request, ctx: RouteContext<"/api/admin/users/[userId]/timeout">) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { userId } = await ctx.params;
  const { minutes } = (await req.json().catch(() => ({}))) as { minutes?: number };
  if (!Number.isInteger(minutes) || minutes! < 0 || minutes! > 1440) return jsonError(400, "minutes must be an integer from 0 to 1440");

  const target = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, discordUsername: true, role: true } });
  if (!target) return jsonError(404, "User not found");
  if (minutes && target.role === "admin") return jsonError(409, "Admins can't be timed out");

  const timeoutUntil = minutes ? new Date(Date.now() + minutes * 60_000) : null;
  await prisma.user.update({ where: { id: userId }, data: { timeoutUntil } });
  const name = target.discordUsername ?? target.name;
  await logAdmin(admin, minutes ? "user.timeout" : "user.timeout_end", minutes ? `Timed out ${name} for ${minutes} min` : `Ended ${name}'s timeout`);
  await publish({ type: "users", userId });
  return Response.json({ id: userId, timeoutUntil: timeoutUntil?.getTime() ?? null });
}
