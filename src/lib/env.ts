/**
 * Central place for runtime configuration. Values are read lazily so that
 * `next build` can import modules without every secret being present.
 */
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export const env = {
  get appUrl() {
    return (process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  },
  get eventId() {
    return process.env.EVENT_ID ?? "main";
  },
  get redisUrl() {
    return process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
  },
  get discordClientId() {
    return required("DISCORD_CLIENT_ID");
  },
  get discordClientSecret() {
    return required("DISCORD_CLIENT_SECRET");
  },
  /** Optional: only members of this Discord server may sign in. */
  get discordGuildId() {
    return process.env.DISCORD_GUILD_ID || undefined;
  },
  get spotifyClientId() {
    return required("SPOTIFY_CLIENT_ID");
  },
  get spotifyClientSecret() {
    return required("SPOTIFY_CLIENT_SECRET");
  },
  get spotifyRedirectUri() {
    return process.env.SPOTIFY_REDIRECT_URI ?? `${env.appUrl}/api/spotify/callback`;
  },
  /** Spotify market used for search / track lookups (ISO 3166-1 alpha-2). */
  get spotifyMarket() {
    return process.env.SPOTIFY_MARKET || "US";
  },
  /**
   * Max uncached catalog calls (search + track lookups) per 30s, app-wide.
   * Spotify rate-limits per app, so this keeps headroom for the playback worker.
   */
  get spotifyCatalogBudget() {
    const n = Number(process.env.SPOTIFY_CATALOG_BUDGET);
    return Number.isFinite(n) && n > 0 ? n : 60;
  },
};
