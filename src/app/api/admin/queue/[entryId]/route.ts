import { getUpNext, publishState, removeEntry } from "@/lib/queue";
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
