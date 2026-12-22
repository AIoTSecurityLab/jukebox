import { getUpNext, publishState, removeOwnEntry } from "@/lib/queue";
import { jsonError, requireUser } from "@/lib/session";

/** Withdraw one of your own requests while it's still waiting in the queue. */
export async function DELETE(req: Request, ctx: RouteContext<"/api/queue/[entryId]">) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const { entryId } = await ctx.params;

  if ((await getUpNext())?.entryId === entryId) return jsonError(409, "This song is locked in as up next and can't be removed");

  switch (await removeOwnEntry(entryId, user.id)) {
    case "removed":
      await publishState();
      return Response.json({ removed: true });
    case "not_yours":
      return jsonError(403, "You can only remove songs you added");
    case "not_found":
      return jsonError(404, "That song isn't in the queue any more");
  }
}
