/**
 * Production/dev entrypoint for the `web` service: Next.js + Socket.io on one
 * HTTP server. Socket.io receives cross-process events from the Redis bus
 * (published by route handlers and the playback worker) and fans them out.
 */
import { createServer } from "node:http";
import next from "next";
import { Server } from "socket.io";
import { auth } from "./src/lib/auth";
import { env } from "./src/lib/env";
import { BUS_CHANNEL, keys, SPEAKER_CHANNEL } from "./src/lib/keys";
import { prisma } from "./src/lib/prisma";
import { getSnapshot } from "./src/lib/queue";
import { createSubscriber, redis } from "./src/lib/redis";
import { isSecret } from "./src/lib/secret-key";
import { HELPER_TIMEOUT_MS, replyToSpeakerCommand, saveSpeakerReport } from "./src/lib/speaker";
import type { BusMessage, SpeakerCommand, SpeakerReply } from "./src/lib/types";

const port = parseInt(process.env.PORT || "3000", 10);
// Not HOSTNAME: Docker sets that to the container id.
const hostname = process.env.BIND_HOST || "0.0.0.0";
const dev = process.env.NODE_ENV !== "production";

async function main() {
  const httpServer = createServer();
  const app = next({ dev, hostname, port, httpServer });
  const handle = app.getRequestHandler();
  await app.prepare();
  // Auth cookies and OAuth redirect URIs are bound to one origin, so send
  // loopback aliases (localhost vs 127.0.0.1 vs [::1]) to the canonical one.
  const canonical = new URL(env.appUrl);
  const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

  httpServer.on("request", (req, res) => {
    // Socket.io handles its own path via its own listener.
    if (req.url?.startsWith("/socket.io/")) return;
    const host = req.headers.host ?? "";
    const reqHostname = host.replace(/:\d+$/, "");
    if (host !== canonical.host && loopback.has(reqHostname) && loopback.has(canonical.hostname)) {
      res.writeHead(307, { Location: `${canonical.origin}${req.url ?? "/"}` });
      res.end();
      return;
    }
    handle(req, res);
  });

  const io = new Server(httpServer, {
    path: "/socket.io/",
    serveClient: false,
    // Leave other upgrade requests (e.g. Next.js HMR) alone.
    destroyUpgrade: false,
  });

  // Identify the user from the Better-Auth session cookie (anonymous sockets
  // are allowed so the projector screen works without signing in).
  io.use(async (socket, nextFn) => {
    try {
      const cookie = socket.handshake.headers.cookie;
      if (cookie) {
        const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
        if (session) {
          const u = await prisma.user.findUnique({
            where: { id: session.user.id },
            select: { id: true, role: true, isBanned: true },
          });
          if (u && !u.isBanned) socket.data.user = { id: u.id, role: u.role };
        }
      }
    } catch (err) {
      console.error("[socket] auth failed", err);
    }
    nextFn();
  });

  // Signed-in users with the app open: the base for the vote-to-skip threshold.
  const onlineKey = keys().online;
  const openSockets = new Map<string, number>();
  await redis.del(onlineKey).catch(() => {});

  io.on("connection", async (socket) => {
    const user = socket.data.user as { id: string; role: string } | undefined;
    if (user) {
      socket.join(`user:${user.id}`);
      if (user.role === "admin") socket.join("admins");
      openSockets.set(user.id, (openSockets.get(user.id) ?? 0) + 1);
      redis.sadd(onlineKey, user.id).catch(() => {});
      socket.on("disconnect", () => {
        const n = (openSockets.get(user.id) ?? 1) - 1;
        if (n > 0) openSockets.set(user.id, n);
        else {
          openSockets.delete(user.id);
          redis.srem(onlineKey, user.id).catch(() => {});
        }
      });
    }
    try {
      socket.emit("state", await getSnapshot());
    } catch (err) {
      console.error("[socket] initial snapshot failed", err);
    }
  });

  // The speaker PC's helper (speaker/index.ts). Only the newest one is used.
  const speakers = io.of("/speaker");
  speakers.use((socket, nextFn) => {
    isSecret(keys().speakerKey, socket.handshake.auth.key).then(
      (ok) => nextFn(ok ? undefined : new Error("bad_key")),
      () => nextFn(new Error("unavailable")),
    );
  });
  speakers.on("connection", (socket) => {
    console.log("[speaker] helper connected");
    for (const other of speakers.sockets.values()) if (other.id !== socket.id) other.disconnect();
    socket.on("report", (report: unknown) => {
      if (socket.connected) saveSpeakerReport(report).catch((err) => console.error("[speaker] could not save report", err));
    });
    socket.on("disconnect", () => console.log("[speaker] helper disconnected"));
  });

  async function forwardToSpeaker(raw: string) {
    const { id, command } = JSON.parse(raw) as { id: string; command: SpeakerCommand };
    const socket = [...speakers.sockets.values()].at(-1);
    let reply: SpeakerReply = { ok: false, error: "not connected" };
    if (socket) {
      try {
        reply = await socket.timeout(HELPER_TIMEOUT_MS).emitWithAck("command", command);
      } catch {
        reply = { ok: false, error: "no answer" };
      }
    }
    await replyToSpeakerCommand(id, reply);
  }

  const sub = createSubscriber();
  await sub.subscribe(BUS_CHANNEL, SPEAKER_CHANNEL);
  sub.on("message", (channel, raw) => {
    if (channel === SPEAKER_CHANNEL) {
      forwardToSpeaker(raw).catch((err) => console.error("[speaker] command failed", err));
      return;
    }
    let msg: BusMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.type) {
      case "state":
        io.emit("state", msg.state);
        break;
      case "now":
        io.emit("now", msg.now);
        break;
      case "kick":
        io.to(`user:${msg.userId}`).emit("kicked");
        io.in(`user:${msg.userId}`).disconnectSockets(true);
        break;
      case "users":
        io.to("admins").emit("users:changed");
        if (msg.userId) io.to(`user:${msg.userId}`).emit("me:changed");
        if (msg.all) io.emit("limits:changed");
        break;
      case "history":
        io.emit("history:changed");
        break;
      case "log":
        io.to("admins").emit("log:changed");
        break;
      case "speaker_kick":
        speakers.disconnectSockets(true);
        redis.del(keys().speakerReport).catch(() => {});
        break;
    }
  });

  httpServer.listen(port, hostname, () => {
    console.log(`> Jukebox web ready on http://${hostname}:${port} (${dev ? "dev" : "production"})`);
  });

  const shutdown = async () => {
    io.close();
    await sub.quit().catch(() => {});
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
