import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import type { DiscordProfile as BaseDiscordProfile } from "better-auth/social-providers";
import { env } from "./env";
import { prisma } from "./prisma";

/** Discord's profile plus our guild-membership flag (true when no gate is configured). */
type DiscordProfile = BaseDiscordProfile & { inGuild?: boolean };

async function isGuildMember(accessToken: string, guildId: string) {
  // GET /users/@me/guilds returns at most 200 guilds per page.
  let after = "0";
  for (let page = 0; page < 5; page++) {
    const res = await fetch(`https://discord.com/api/users/@me/guilds?limit=200&after=${after}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return false;
    const guilds = (await res.json()) as { id: string }[];
    if (guilds.some((g) => g.id === guildId)) return true;
    if (guilds.length < 200) return false;
    after = guilds[guilds.length - 1].id;
  }
  return false;
}

function avatarUrl(p: DiscordProfile) {
  if (p.avatar) {
    const ext = p.avatar.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${p.id}/${p.avatar}.${ext}`;
  }
  const idx = p.discriminator === "0" ? Number(BigInt(p.id) >> BigInt(22)) % 6 : parseInt(p.discriminator) % 5;
  return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

/**
 * Promote `userId` to admin if (and only if) no admin exists yet. The advisory
 * transaction lock serializes concurrent first logins so exactly one wins.
 */
export async function bootstrapFirstAdmin(userId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7243001)`;
    const admins = await tx.user.count({ where: { role: "admin" } });
    if (admins === 0) {
      await tx.user.update({ where: { id: userId }, data: { role: "admin" } });
      console.log(`[auth] bootstrapped first admin: ${userId}`);
    }
  });
}

export const auth = betterAuth({
  baseURL: env.appUrl,
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  trustedOrigins: [env.appUrl],
  socialProviders: {
    discord: {
      clientId: process.env.DISCORD_CLIENT_ID ?? "",
      clientSecret: process.env.DISCORD_CLIENT_SECRET ?? "",
      // "identify" + "email" are Better-Auth defaults; we add "guilds" for the server gate.
      scope: ["guilds"],
      // The default ("none") silently re-approves the browser's current Discord account,
      // so people could never switch. Always stop on Discord's page, which has "Not you?".
      prompt: "consent",
      // Fetch the profile ourselves so the guild check happens *before* a user row exists.
      async getUserInfo(token) {
        if (!token.accessToken) return null;
        const res = await fetch("https://discord.com/api/users/@me", {
          headers: { Authorization: `Bearer ${token.accessToken}` },
        });
        if (!res.ok) return null;
        const profile = (await res.json()) as DiscordProfile;
        const guildId = env.discordGuildId;
        profile.inGuild = guildId ? await isGuildMember(token.accessToken, guildId) : true;
        return {
          user: {
            name: profile.global_name || profile.username,
            email: profile.email ?? `${profile.id}@users.discord.invalid`,
            emailVerified: profile.verified ?? false,
            image: avatarUrl(profile),
            discordUsername: profile.username,
          },
          data: profile,
        };
      },
    },
  },
  user: {
    additionalFields: {
      role: { type: "string", required: false, defaultValue: "user", input: false },
      isBanned: { type: "boolean", required: false, defaultValue: false, input: false },
      discordUsername: { type: "string", required: false, input: false },
    },
    validateUserInfo({ source }) {
      const profile = source.oauth?.profile as DiscordProfile | undefined;
      if (source.oauth?.providerId === "discord" && profile && profile.inGuild === false) {
        return { error: "not_in_guild", errorDescription: "You must be a member of the hackathon Discord server." };
      }
    },
  },
  account: {
    accountLinking: { enabled: false },
  },
  databaseHooks: {
    user: {
      create: {
        // Runs after the user row is committed; first user ever becomes admin.
        after: async (user) => {
          await bootstrapFirstAdmin(user.id);
        },
      },
    },
    session: {
      create: {
        // Banned users can't obtain new sessions.
        before: async (session) => {
          const u = await prisma.user.findUnique({ where: { id: session.userId }, select: { isBanned: true } });
          if (u?.isBanned) return false;
        },
      },
    },
  },
});

export type Session = typeof auth.$Infer.Session;
