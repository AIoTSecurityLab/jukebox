import { randomUUID } from "node:crypto";
import { keys, SPEAKER_CHANNEL, SPEAKER_REPLY_PREFIX } from "./keys";
import { redis } from "./redis";
import { SpotifyError, type PlayerSnapshot } from "./spotify";
import type { SpeakerCommand, SpeakerReply, SpeakerReport } from "./types";

/**
 * Server side of the speaker PC link. The helper (speaker/index.ts) runs next
 * to Spotify Soloist and keeps a socket open to server.ts, which stores its
 * reports in Redis and forwards commands published here by any process.
 */

/** Without a report for this long, the speaker PC counts as gone (it reports every 5s). */
const REPORT_TTL_MS = 15_000;
/** How long server.ts waits for the helper, and how long callers wait for server.ts. */
export const HELPER_TIMEOUT_MS = 4000;
const REPLY_TIMEOUT_MS = HELPER_TIMEOUT_MS + 500;

const text = (v: unknown, max = 300) => (typeof v === "string" ? v.slice(0, max) : "");
const ms = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/** Stores a report, stamped with our own clock (the speaker PC's may be off). */
export async function saveSpeakerReport(raw: unknown) {
  const r = (raw ?? {}) as Partial<SpeakerReport>;
  const p = r.player;
  const report: SpeakerReport = {
    ready: r.ready === true,
    deviceName: text(r.deviceName, 100),
    player:
      p && typeof p.uri === "string"
        ? {
            uri: text(p.uri),
            title: text(p.title),
            artist: text(p.artist),
            art: typeof p.art === "string" && p.art.startsWith("https://") ? p.art : null,
            durationMs: ms(p.durationMs),
            progressMs: ms(p.progressMs),
            isPlaying: p.isPlaying === true,
            advancing: p.advancing === true,
            contextUri: text(p.contextUri) || null,
          }
        : null,
  };
  await redis.set(keys().speakerReport, JSON.stringify({ at: Date.now(), report }), "PX", REPORT_TTL_MS);
}

/** The speaker PC's latest state, or null when it (or Soloist on it) isn't connected. */
export async function getSpeaker(): Promise<{ deviceName: string; player: PlayerSnapshot | null } | null> {
  const raw = await redis.get(keys().speakerReport);
  if (!raw) return null;
  const { at, report } = JSON.parse(raw) as { at: number; report: SpeakerReport };
  if (!report.ready) return null;
  if (!report.player) return { deviceName: report.deviceName, player: null };
  const { advancing, ...player } = report.player;
  const progressMs = player.progressMs + (advancing ? Date.now() - at : 0);
  return { deviceName: report.deviceName, player: { ...player, progressMs: Math.min(progressMs, player.durationMs) } };
}

/** Runs a command on the speaker PC. Throws SpotifyError if it fails or doesn't answer. */
export async function speakerCommand(command: SpeakerCommand): Promise<void> {
  const id = randomUUID();
  const receivers = await redis.publish(SPEAKER_CHANNEL, JSON.stringify({ id, command }));
  if (!receivers) throw new SpotifyError(503, "The jukebox server isn't ready to reach the speaker PC");
  const deadline = Date.now() + REPLY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const raw = await redis.getdel(SPEAKER_REPLY_PREFIX + id);
    if (raw) {
      const reply = JSON.parse(raw) as SpeakerReply;
      if (!reply.ok) throw new SpotifyError(503, `Speaker PC: ${reply.error}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new SpotifyError(503, "The speaker PC didn't answer");
}

export async function replyToSpeakerCommand(id: string, reply: SpeakerReply) {
  await redis.set(SPEAKER_REPLY_PREFIX + id, JSON.stringify(reply), "PX", 10_000);
}
