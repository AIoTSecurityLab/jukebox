import type { SpeakerCommand, SpeakerReport } from "../src/lib/types";

/** Client for Spotify Soloist's local WebSocket API. */

interface Entity {
  uri: string;
  decorations?: {
    identity?: { name?: string };
    visual_identity?: { cover?: { url: string; size: string }[] };
    creators?: { entity: Entity }[];
    playback?: { duration_ms?: number };
  };
}
interface Position {
  position_ms: number;
  timestamp_ms: number;
  speed: number;
}
interface PlaybackState {
  status: "idle" | "playing" | "paused" | "buffering";
  item: Entity | null;
  context: { uri: string } | null;
  position: Position | null;
  is_active: boolean;
}
type Event = { type: string; [key: string]: unknown };

const RETRY_MS = 3000;
const COMMAND_TIMEOUT_MS = 1500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Soloist {
  private ws: WebSocket | null = null;
  private loggedIn = false;
  private active = false;
  private deviceName = "";
  private state: PlaybackState | null = null;
  private queued: string[] = [];
  private pending: { command: string; done: (error?: string) => void } | null = null;
  /** Soloist's replies carry no id, so commands run one at a time. */
  private chain: Promise<unknown> = Promise.resolve();
  private lastProblem = "";

  constructor(
    private url: string,
    private onChange: () => void,
  ) {}

  connect() {
    const ws = new WebSocket(this.url);
    ws.onopen = () => {
      this.ws = ws;
      this.lastProblem = "";
      console.log(`[speaker] connected to Soloist at ${this.url}`);
      this.send("get_auth_state");
      this.send("get_state");
      this.send("get_queue");
    };
    ws.onmessage = (e) => {
      let event: Event;
      try {
        event = JSON.parse(String(e.data));
      } catch {
        return;
      }
      this.handle(event);
    };
    // "close" also follows a failed connection attempt.
    ws.onclose = () => {
      const problem = "Soloist isn't running (or was started without --ws). Retrying…";
      if (this.lastProblem !== problem) console.warn(`[speaker] ${problem}`);
      this.lastProblem = problem;
      this.ws = null;
      this.loggedIn = this.active = false;
      this.state = null;
      this.queued = [];
      this.pending?.done("Soloist disconnected");
      this.onChange();
      setTimeout(() => this.connect(), RETRY_MS);
    };
    ws.onerror = () => {};
  }

  private handle(event: Event) {
    switch (event.type) {
      case "auth_state":
        this.loggedIn = event.logged_in === true;
        this.active = event.is_active === true;
        this.deviceName = String(event.device_name ?? "");
        if (!this.loggedIn) console.warn("[speaker] Soloist isn't paired yet: pick it in the Spotify app's device list.");
        break;
      case "device_changed":
        this.active = event.is_active === true;
        break;
      case "playback_state":
        this.state = event as unknown as PlaybackState;
        this.active = this.state.is_active;
        break;
      case "position_sync":
        if (this.state) this.state.position = event.position as Position;
        break;
      case "queue_changed":
        this.queued = ((event.upcoming ?? []) as { source: string; item: Entity }[]).filter((q) => q.source === "queue").map((q) => q.item.uri);
        return;
      case "command_result":
        if (this.pending && this.pending.command === event.command) this.pending.done();
        return;
      case "error":
        if (this.pending) this.pending.done(String(event.message ?? "unknown error"));
        else console.warn(`[speaker] Soloist: ${event.message}`);
        return;
      default:
        return;
    }
    this.onChange();
  }

  /** What the jukebox server needs to know right now. */
  report(): SpeakerReport {
    return { ready: !!this.ws && this.loggedIn, deviceName: this.deviceName, player: this.player() };
  }

  private player(): SpeakerReport["player"] {
    const s = this.state;
    // When another device is playing, this one has nothing to show.
    if (!this.active || !s?.item || s.status === "idle") return null;
    const info = s.item.decorations;
    const covers = info?.visual_identity?.cover ?? [];
    const pos = s.position ?? { position_ms: 0, timestamp_ms: 0, speed: 0 };
    const advancing = s.status === "playing" && pos.speed > 0;
    return {
      uri: s.item.uri,
      title: info?.identity?.name ?? "Unknown",
      artist: (info?.creators ?? []).map((c) => c.entity.decorations?.identity?.name ?? "").filter(Boolean).join(", "),
      art: (covers.find((c) => c.size === "default") ?? covers[0])?.url ?? null,
      durationMs: info?.playback?.duration_ms ?? 0,
      // Worked out here, because only this PC shares a clock with Soloist.
      progressMs: Math.max(0, pos.position_ms + (advancing ? (Date.now() - pos.timestamp_ms) * pos.speed : 0)),
      isPlaying: s.status === "playing" || s.status === "buffering",
      advancing,
      contextUri: s.context?.uri ?? null,
    };
  }

  private send(command: string, fields: Record<string, unknown> = {}) {
    this.ws?.send(JSON.stringify({ type: "command", command, ...fields }));
  }

  private call(command: string, fields?: Record<string, unknown>): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.ws) return reject(new Error("Soloist isn't running"));
      const done = (error?: string) => {
        clearTimeout(timer);
        this.pending = null;
        if (error) reject(new Error(error));
        else resolve();
      };
      const timer = setTimeout(() => done("Soloist didn't answer"), COMMAND_TIMEOUT_MS);
      this.pending = { command, done };
      this.send(command, fields);
    });
  }

  run(command: SpeakerCommand): Promise<void> {
    const result = this.chain.then(() => this.execute(command));
    this.chain = result.catch(() => {});
    return result;
  }

  private async execute(command: SpeakerCommand) {
    if (!this.loggedIn) throw new Error("Soloist isn't paired with a Spotify account");
    switch (command.type) {
      case "play":
        await this.takeOver();
        await this.repeatOff();
        return this.call("play", { uri: command.uri });
      case "play_context":
        await this.takeOver();
        await this.repeatOff();
        await this.call("set_shuffle", { enabled: true }).catch(() => {});
        return this.call("play", { uri: command.uri });
      case "queue":
        // A retry after a lost reply must not queue the song twice.
        if (this.queued.includes(command.uri)) return;
        return this.call("add_to_queue", { uri: command.uri });
      case "resume":
        await this.takeOver();
        return this.call("play");
      case "pause":
        return this.call("pause");
      case "next":
        return this.call("skip_next");
      default:
        throw new Error("Unknown command (update the helper)");
    }
  }

  /** Makes this PC the playing device if Spotify is currently on another one. */
  private async takeOver() {
    if (this.active) return;
    await this.call("activate");
    for (let i = 0; i < 20 && !this.active; i++) await sleep(50);
  }

  private async repeatOff() {
    await this.call("set_repeat_track", { enabled: false }).catch(() => {});
    await this.call("set_repeat_context", { enabled: false }).catch(() => {});
  }
}
