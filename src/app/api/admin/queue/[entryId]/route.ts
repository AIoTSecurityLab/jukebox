import { getUpNext, moveEntry, publishState, removeEntry, type MoveAction } from "@/lib/queue";
import { removeUpNext } from "@/lib/playback";
import { jsonError, requireAdmin } from "@/lib/session";

/**
 * Remove an entry from either queue, or clear the up-next slot. Once up next
 * is in Spotify's queue it is locked: Spotify can't un-queue it, so removing
 * it here would only make the jukebox and Spotify disagree.
 */
export async function DELETE(req: Request, ctx: RouteContext<"/api/admin/queue/[entryId]">) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { entryId } = await ctx.params;

  if ((await getUpNext())?.entryId === entryId) {
    switch (await removeUpNext(entryId)) {
      case "removed":
        return Response.json({ removed: true });
      case "locked":
        return jsonError(409, "This track is already in Spotify's queue and is locked. Use Skip when it comes on.");
      case "busy":
        return jsonError(409, "A track change is in progress, try again in a second");
      case "not_up_next":
        break; // it just started playing or moved on; fall through to the queues
    }
  }

  const removed = await removeEntry(entryId);
  if (!removed) return jsonError(404, "Entry not found");
  await publishState();
  return Response.json({ removed: true });
}

const ACTIONS: MoveAction[] = ["promote", "demote", "up", "down"];

/**
 * Reorder. Body: { action: "promote" | "demote" | "up" | "down" }
 *  promote: community pick -> end of organizer picks; demote: the reverse;
 *  up/down: move an organizer pick one place.
 */
export async function PATCH(req: Request, ctx: RouteContext<"/api/admin/queue/[entryId]">) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { entryId } = await ctx.params;
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  if (!ACTIONS.includes(action as MoveAction)) return jsonError(400, "action must be promote, demote, up or down");

  const res = await moveEntry(entryId, action as MoveAction);
  if (res === "not_found") return jsonError(404, "That track isn't waiting in the queue any more");
  if (res === "edge") return Response.json({ moved: false });
  await publishState();
  return Response.json({ moved: true });
}
