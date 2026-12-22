import { publishState, vote } from "@/lib/queue";
import { jsonError, requireUser } from "@/lib/session";

async function handle(req: Request, ctx: RouteContext<"/api/queue/[entryId]/vote">, direction: "up" | "down") {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const { entryId } = await ctx.params;
  const res = await vote(entryId, user.id, direction);
  if (!res.ok) return jsonError(404, "That track is no longer votable (it may be locked in as up next)");
  if (res.changed) await publishState();
  return Response.json({ votes: res.votes, voted: direction === "up" });
}

/** Upvote (idempotent: one vote per user per entry). */
export function POST(req: Request, ctx: RouteContext<"/api/queue/[entryId]/vote">) {
  return handle(req, ctx, "up");
}

/** Remove your upvote. */
export function DELETE(req: Request, ctx: RouteContext<"/api/queue/[entryId]/vote">) {
  return handle(req, ctx, "down");
}
