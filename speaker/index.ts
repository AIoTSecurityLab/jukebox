/**
 * Speaker PC helper. Runs next to Spotify Soloist and links it to the jukebox:
 * reports what's playing and runs play/queue/skip/pause. It only connects
 * outwards, so nothing on this PC has to be opened to the network.
 *
 *   npm run speaker      (settings come from .env.speaker, see README)
 */
import { io } from "socket.io-client";
import type { SpeakerCommand, SpeakerReply } from "../src/lib/types";
import { Soloist } from "./soloist";

const HEARTBEAT_MS = 5000;

function setting(name: string) {
  const v = process.env[name]?.trim();
  if (v) return v;
  console.error(`[speaker] ${name} is missing. Copy the settings from Admin → Event settings → Playback into .env.speaker`);
  process.exit(1);
}

const server = new URL(setting("JUKEBOX_SERVER"));
const key = setting("SPEAKER_KEY");
const soloistUrl = process.env.SOLOIST_WS || "ws://127.0.0.1:9090";

if (server.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(server.hostname)) {
  console.error("[speaker] JUKEBOX_SERVER must start with https:// so the key isn't sent in the clear.");
  process.exit(1);
}

const socket = io(`${server.origin}/speaker`, { path: "/socket.io/", transports: ["websocket"], auth: { key } });

const report = () => {
  if (socket.connected) socket.emit("report", soloist.report());
};
const soloist = new Soloist(soloistUrl, report);

socket.on("connect", () => {
  console.log(`[speaker] connected to the jukebox at ${server.origin}`);
  report();
});
let lastError = "";
socket.on("connect_error", (err) => {
  if (err.message === "bad_key") {
    console.error("[speaker] The jukebox refused this SPEAKER_KEY. Copy the current one from the admin page.");
    process.exit(1);
  }
  if (err.message !== lastError) console.warn(`[speaker] can't reach the jukebox (${err.message}). Retrying…`);
  lastError = err.message;
});
socket.on("disconnect", (reason) => {
  lastError = "";
  if (reason === "io server disconnect") {
    console.error("[speaker] Disconnected: another speaker PC took over, or the key was replaced.");
    process.exit(1);
  }
  console.warn("[speaker] lost the jukebox connection. Retrying…");
});
socket.on("command", async (command: SpeakerCommand, ack: (r: SpeakerReply) => void) => {
  try {
    await soloist.run(command);
    console.log(`[speaker] ${command.type}${"uri" in command ? ` ${command.uri}` : ""}`);
    ack({ ok: true });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.warn(`[speaker] ${command.type} failed: ${error}`);
    ack({ ok: false, error });
  }
});

soloist.connect();
setInterval(report, HEARTBEAT_MS);
