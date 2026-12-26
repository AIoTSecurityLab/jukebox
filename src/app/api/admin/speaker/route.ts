import { logAdmin } from "@/lib/audit";
import { publish } from "@/lib/bus";
import { env } from "@/lib/env";
import { getEventConfig } from "@/lib/event-config";
import { keys } from "@/lib/keys";
import { getSecret, rotateSecret } from "@/lib/secret-key";
import { requireAdmin } from "@/lib/session";
import { getSpeaker } from "@/lib/speaker";

async function status(key: string) {
  const [config, speaker] = await Promise.all([getEventConfig(), getSpeaker()]);
  return Response.json(
    { mode: config.playbackMode, connected: !!speaker, deviceName: speaker?.deviceName ?? null, server: env.appUrl, key },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/** Playback method, speaker PC status, and what the helper needs to connect. */
export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  return status(await getSecret(keys().speakerKey));
}

/** Replace the helper's key and disconnect whoever uses the old one. */
export async function POST(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const key = await rotateSecret(keys().speakerKey);
  await publish({ type: "speaker_kick" });
  await logAdmin(admin, "speaker.new_key", "Created a new speaker PC key");
  return status(key);
}
