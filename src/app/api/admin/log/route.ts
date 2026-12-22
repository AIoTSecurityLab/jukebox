import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/session";
import type { AdminActionItem } from "@/lib/types";

/** Activity log: the latest admin actions for this event. */
export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const rows = await prisma.adminAction.findMany({ where: { eventId: env.eventId }, orderBy: { createdAt: "desc" }, take: 200 });
  const actions: AdminActionItem[] = rows.map((r) => ({ id: r.id, adminName: r.adminName, action: r.action, summary: r.summary, createdAt: r.createdAt.getTime() }));
  return Response.json({ actions });
}
