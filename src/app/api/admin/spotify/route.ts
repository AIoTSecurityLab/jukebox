import { requireAdmin } from "@/lib/session";
import { disconnectHost, getHostStatus } from "@/lib/spotify";

export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  return Response.json(await getHostStatus());
}

export async function DELETE(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  await disconnectHost();
  return Response.json({ connected: false });
}
