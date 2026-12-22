import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { requireAdmin } from "@/lib/session";
import { hostAuthorizeUrl } from "@/lib/spotify";

/** Admin-only: starts the Spotify OAuth flow for the venue host account. */
export async function GET(req: Request) {
  const user = await requireAdmin(req);
  if (user instanceof Response) return user;
  const state = randomBytes(16).toString("hex");
  (await cookies()).set("spotify_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: new URL(req.url).protocol === "https:",
    maxAge: 600,
    path: "/",
  });
  return Response.redirect(hostAuthorizeUrl(state), 302);
}
