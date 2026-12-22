import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/session";

/** Directory of everyone who has signed in. */
export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (admin instanceof Response) return admin;

  const users = await prisma.user.findMany({
    orderBy: [{ role: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      image: true,
      discordUsername: true,
      role: true,
      isBanned: true,
      tracksSubmitted: true,
      timeoutUntil: true,
      createdAt: true,
      accounts: { where: { providerId: "discord" }, select: { accountId: true } },
    },
  });

  return Response.json({
    users: users.map(({ accounts, ...u }) => ({ ...u, discordId: accounts[0]?.accountId ?? null })),
  });
}
