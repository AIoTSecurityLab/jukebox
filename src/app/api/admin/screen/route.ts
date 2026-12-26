import { logAdmin } from "@/lib/audit";
import { getScreenKey, rotateScreenKey } from "@/lib/screen-code";
import { requireAdmin } from "@/lib/session";

const noStore = { headers: { "Cache-Control": "no-store" } };

/** Key for the venue screen link (/screen#key=…). */
export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  return Response.json({ key: await getScreenKey() }, noStore);
}

/** Replace the key: screens opened with the old link stop showing the code. */
export async function POST(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const key = await rotateScreenKey();
  await logAdmin(admin, "screen.new_link", "Created a new venue screen link");
  return Response.json({ key }, noStore);
}
