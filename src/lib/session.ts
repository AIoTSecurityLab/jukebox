import { headers as nextHeaders } from "next/headers";
import { auth } from "./auth";
import { prisma } from "./prisma";

export interface AppUser {
  id: string;
  name: string;
  image: string | null;
  role: "admin" | "user";
  discordUsername: string | null;
  /** Epoch ms until which the user can't request songs, or null. */
  timeoutUntil: number | null;
}

/**
 * Resolves the signed-in user. Role and ban status are always re-read from
 * PostgreSQL so promotions/bans take effect immediately.
 */
export async function getCurrentUser(h?: Headers): Promise<AppUser | null> {
  const session = await auth.api.getSession({ headers: h ?? (await nextHeaders()) });
  if (!session) return null;
  const u = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, name: true, image: true, role: true, isBanned: true, discordUsername: true, timeoutUntil: true },
  });
  if (!u || u.isBanned) return null;
  const timeoutUntil = u.timeoutUntil && u.timeoutUntil.getTime() > Date.now() ? u.timeoutUntil.getTime() : null;
  return { id: u.id, name: u.name, image: u.image, role: u.role === "admin" ? "admin" : "user", discordUsername: u.discordUsername, timeoutUntil };
}

export function jsonError(status: number, error: string, extra: Record<string, unknown> = {}) {
  return Response.json({ error, ...extra }, { status });
}

/** Returns the user, or a Response to send back immediately. */
export async function requireUser(req: Request): Promise<AppUser | Response> {
  const user = await getCurrentUser(req.headers);
  return user ?? jsonError(401, "Sign in with Discord first");
}

export async function requireAdmin(req: Request): Promise<AppUser | Response> {
  const user = await getCurrentUser(req.headers);
  if (!user) return jsonError(401, "Sign in with Discord first");
  if (user.role !== "admin") return jsonError(403, "Admins only");
  return user;
}
