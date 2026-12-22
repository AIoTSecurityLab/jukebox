import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { requireAdmin } from "@/lib/session";
import { connectHost } from "@/lib/spotify";

export async function GET(req: Request) {
  const user = await requireAdmin(req);
  if (user instanceof Response) return user;

  const url = new URL(req.url);
  const jar = await cookies();
  const expected = jar.get("spotify_oauth_state")?.value;
  jar.delete("spotify_oauth_state");
  const back = (status: string) => Response.redirect(`${env.appUrl}/admin?spotify=${status}`, 302);

  if (url.searchParams.get("error")) return back("denied");
  const code = url.searchParams.get("code");
  if (!code || !expected || url.searchParams.get("state") !== expected) return back("invalid_state");

  try {
    await connectHost(code);
    return back("connected");
  } catch (err) {
    console.error("[spotify:callback]", err);
    return back("error");
  }
}
