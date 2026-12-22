import { logAdmin } from "@/lib/audit";
import { getEventConfig, updateEventConfig } from "@/lib/event-config";
import { refreshLeaderboard } from "@/lib/playback";
import { publishState } from "@/lib/queue";
import { jsonError, requireAdmin } from "@/lib/session";

export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  return Response.json(await getEventConfig());
}

/** Update X (queueCap), N (rateLimitCount), T (rateLimitWindowSec) and guardrails. */
export async function PATCH(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const before = await getEventConfig();
    const config = await updateEventConfig(body);
    const changed = (Object.keys(config) as (keyof typeof config)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(config[k]));
    if (changed.length) await logAdmin(admin, "settings.update", `Changed settings: ${changed.join(", ")}`);
    await refreshLeaderboard().catch((err) => console.error("[admin] leaderboard refresh failed", err));
    await publishState();
    return Response.json(config);
  } catch (err) {
    return jsonError(400, err instanceof Error ? err.message : "Invalid config");
  }
}
