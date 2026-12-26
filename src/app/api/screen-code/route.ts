import { getEventConfig } from "@/lib/event-config";
import { CODE_PERIOD_MS, getScreenCode, isScreenKey } from "@/lib/screen-code";
import type { ScreenCodeStatus } from "@/lib/types";

/** Current song code for the projector. Only browsers with the screen key get the code itself. */
export async function GET(req: Request) {
  const key = req.headers.get("x-screen-key");
  const { requireScreenCode } = await getEventConfig();
  const paired = requireScreenCode && (await isScreenKey(key));
  const status: ScreenCodeStatus = {
    enabled: requireScreenCode,
    current: paired ? { ...(await getScreenCode()), periodMs: CODE_PERIOD_MS } : null,
  };
  return Response.json(status, { headers: { "Cache-Control": "no-store" } });
}
