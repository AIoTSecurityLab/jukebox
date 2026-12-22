import { getEventConfig } from "@/lib/event-config";
import { getRateLimitStatus } from "@/lib/queue";
import { requireUser } from "@/lib/session";

/** The signed-in user plus their current rate-limit window (drives the cooldown timer). */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const config = await getEventConfig();
  const limits = await getRateLimitStatus(user.id, config, user.role === "admin");
  return Response.json({ user, limits });
}
