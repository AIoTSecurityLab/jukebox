import { logAdmin } from "@/lib/audit";
import { publish } from "@/lib/bus";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/session";

class LastAdminError extends Error {}

/** Promote/demote. Body: { role: "admin" | "user" } */
export async function PATCH(req: Request, ctx: RouteContext<"/api/admin/users/[userId]/role">) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { userId } = await ctx.params;
  const { role } = (await req.json().catch(() => ({}))) as { role?: string };
  if (role !== "admin" && role !== "user") return jsonError(400, 'role must be "admin" or "user"');

  try {
    const updated = await prisma.$transaction(async (tx) => {
      // Same lock as the first-admin bootstrap so admin counts can't race.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7243001)`;
      const target = await tx.user.findUnique({ where: { id: userId } });
      if (!target) return null;
      if (target.isBanned && role === "admin") throw new Error("Unban this user before promoting them");
      if (target.role === "admin" && role === "user") {
        const admins = await tx.user.count({ where: { role: "admin" } });
        if (admins <= 1) throw new LastAdminError();
      }
      return tx.user.update({ where: { id: userId }, data: { role }, select: { id: true, role: true, name: true, discordUsername: true } });
    });
    if (!updated) return jsonError(404, "User not found");
    await logAdmin(admin, role === "admin" ? "user.promote" : "user.demote", `${role === "admin" ? "Made" : "Removed admin from"} ${updated.discordUsername ?? updated.name}${role === "admin" ? " an admin" : ""}`);
    await publish({ type: "users", userId });
    return Response.json({ id: updated.id, role: updated.role });
  } catch (err) {
    if (err instanceof LastAdminError) return jsonError(409, "You can't demote the last remaining admin");
    if (err instanceof Error) return jsonError(409, err.message);
    throw err;
  }
}
