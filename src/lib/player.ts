import { env } from "./env";
import { prisma } from "./prisma";
import { getSpeaker, speakerCommand } from "./speaker";
import * as webApi from "./spotify";
import type { PlayerSnapshot } from "./spotify";

/**
 * Playback control, whichever way the organizer picked in Event settings:
 *  - "api": Spotify Web API (counts toward the app's Spotify quota).
 *  - "soloist": Spotify Soloist on the speaker PC, through the helper. While
 *    that PC isn't connected, everything goes through the Web API instead.
 */
async function connectedSpeaker() {
  const speaker = await getSpeaker();
  if (!speaker) return null;
  const event = await prisma.event.findUnique({ where: { id: env.eventId }, select: { playbackMode: true } });
  return event?.playbackMode === "soloist" ? speaker : null;
}

export async function usingSoloist(): Promise<boolean> {
  return (await connectedSpeaker()) !== null;
}

export async function getCurrentlyPlaying(): Promise<PlayerSnapshot | null> {
  const speaker = await connectedSpeaker();
  return speaker ? speaker.player : webApi.getCurrentlyPlaying();
}

/** Append to Spotify's own queue (used only for the locked up-next track). */
export async function addToSpotifyQueue(uri: string) {
  if (await usingSoloist()) await speakerCommand({ type: "queue", uri });
  else await webApi.addToSpotifyQueue(uri);
}

/** Plays one track now, with repeat off (or it would loop forever). */
export async function playNow(uri: string) {
  if (await usingSoloist()) return speakerCommand({ type: "play", uri });
  await webApi.playNow(uri);
  await webApi.setRepeatOff().catch((err) => console.warn("[playback] could not turn repeat off", err?.message));
}

/** Plays a playlist/album on shuffle (the fallback when the queue is empty). */
export async function playContext(uri: string) {
  if (await usingSoloist()) await speakerCommand({ type: "play_context", uri });
  else await webApi.playContext(uri);
}

export async function resumePlayback() {
  if (await usingSoloist()) await speakerCommand({ type: "resume" });
  else await webApi.resumePlayback();
}

export async function pausePlayback() {
  if (await usingSoloist()) await speakerCommand({ type: "pause" });
  else await webApi.pausePlayback();
}

export async function skipToNext() {
  if (await usingSoloist()) await speakerCommand({ type: "next" });
  else await webApi.skipToNext();
}
