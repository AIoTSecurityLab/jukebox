import { getRecentPlays } from "@/lib/history";
import { requireUser } from "@/lib/session";

/** "Recently played": jukebox songs since the admin last cleared the list. */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const limit = Math.min(200, Math.max(1, Number(new URL(req.url).searchParams.get("limit")) || 50));
  return Response.json({ plays: await getRecentPlays(limit) });
}
