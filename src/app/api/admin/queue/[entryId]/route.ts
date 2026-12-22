import { getUpNext, publishState, removeEntry, setUpNext } from "@/lib/queue";
import { jsonError, requireAdmin } from "@/lib/session";

/** Remove an entry from either queue (or clear the locked up-next slot). */
export async function DELETE(req: Request, ctx: RouteContext<"/api/admin/queue/[entryId]">) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;
  const { entryId } = await ctx.params;

  const upNext = await getUpNext();
  if (upNext?.entryId === entryId) {
    await setUpNext(null);
    await publishState();
    return Response.json({
      removed: true,
      note: upNext.queuedOnSpotify ? "Removed here, but it's already in Spotify's queue. Skip it in Spotify if it comes on." : undefined,
    });
  }

  const removed = await removeEntry(entryId);
  if (!removed) return jsonError(404, "Entry not found");
  await publishState();
  return Response.json({ removed: true });
}
