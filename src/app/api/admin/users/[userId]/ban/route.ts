import { logAdmin } from "@/lib/audit";
import { publish } from "@/lib/bus";
import { prisma } from "@/lib/prisma";
import { getSnapshot, publishState, removeEntry } from "@/lib/queue";
import { jsonError, requireAdmin } from "@/lib/session";

/** Ban/unban. Body: { banned: boolean, purgeQueue?: boolean } */
export async function PATCH(req: Request, ctx: RouteContext<"/api/admin/users/[userId]/ban">) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { userId } = await ctx.params;
  const { banned, purgeQueue = true } = (await req.json().catch(() => ({}))) as { banned?: boolean; purgeQueue?: boolean };
  if (typeof banned !== "boolean") return jsonError(400, "banned must be a boolean");
  if (userId === admin.id) return jsonError(409, "You can't ban yourself");

  const target = await prisma.user.findUnique({ where: { id: userId } });
  if (!target) return jsonError(404, "User not found");
  if (banned && target.role === "admin") return jsonError(409, "Demote this admin before banning them");

  await prisma.user.update({ where: { id: userId }, data: { isBanned: banned } });

  if (banned) {
    await prisma.session.deleteMany({ where: { userId } });
    if (purgeQueue) {
      const snap = await getSnapshot();
      const theirs = [...snap.adminQueue, ...snap.userQueue].filter((e) => e.submittedById === userId);
      for (const e of theirs) await removeEntry(e.entryId);
      if (theirs.length) await publishState();
    }
    await publish({ type: "kick", userId });
  }
  await logAdmin(admin, banned ? "user.ban" : "user.unban", `${banned ? "Banned" : "Unbanned"} ${target.discordUsername ?? target.name}`);
  await publish({ type: "users" });
  return Response.json({ id: userId, isBanned: banned });
}
