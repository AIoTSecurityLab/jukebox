import { cookies } from "next/headers";
import { logAdmin } from "@/lib/audit";
import { env } from "@/lib/env";
import { requireAdmin } from "@/lib/session";
import { connectHost, SpotifyError } from "@/lib/spotify";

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
    const me = await connectHost(code);
    await logAdmin(user, "spotify.connect", `Connected Spotify account ${me.display_name ?? me.id}`);
    return back("connected");
  } catch (err) {
    if (err instanceof SpotifyError && err.status === 429) {
      console.warn(`[spotify:callback] rate limited, retry in ${err.retryAfterSec ?? 5}s`);
      return back("rate_limited");
    }
    console.error("[spotify:callback]", err);
    return back("error");
  }
}
