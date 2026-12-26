import { logAdmin } from "@/lib/audit";
import { requireAdmin } from "@/lib/session";
import { disconnectHost, getHostStatus, getSpotifyCooldowns } from "@/lib/spotify";

export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const [status, cooldowns] = await Promise.all([getHostStatus(), getSpotifyCooldowns()]);
  return Response.json({ ...status, cooldowns });
}

export async function DELETE(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  await disconnectHost();
  await logAdmin(admin, "spotify.disconnect", "Disconnected the Spotify host account");
  return Response.json({ connected: false });
}
