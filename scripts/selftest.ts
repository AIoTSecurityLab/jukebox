/**
 * Integration self-test for the queue engine against real Redis + PostgreSQL.
 * Uses a throwaway EVENT_ID and cleans up after itself:
 *
 *   npm run selftest
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.EVENT_ID = `selftest-${randomUUID().slice(0, 8)}`;

async function main() {
  const { addTrack, getSnapshot, moveEntry, popNext, removeEntry, vote, getRateLimitStatus } = await import("../src/lib/queue");
  const { redis } = await import("../src/lib/redis");
  const { prisma } = await import("../src/lib/prisma");
  const { bootstrapFirstAdmin } = await import("../src/lib/auth");
  const { keys } = await import("../src/lib/keys");
  type Cfg = import("../src/lib/types").EventConfig;

  const cfg: Cfg = {
    id: process.env.EVENT_ID!,
    name: "selftest",
    queueCap: 5,
    rateLimitCount: 2,
    rateLimitWindowSec: 60,
    maxDurationSec: 600,
    allowExplicit: true,
    replayCooldownMin: 0,
    maxQueuedPerUser: 0,
    skipVotePercent: 30,
    fallbackPlaylist: null,
    blockedTerms: [],
    playbackMode: "api",
    requireScreenCode: true,
    hideAdminsFromLeaderboard: false,
    leaderboardResetAt: null,
    historyClearedAt: null,
  };
  const track = (n: number) => ({
    id: `track${n}xxxxxxxx`,
    uri: `spotify:track:track${n}`,
    title: `Track ${n}`,
    artist: "Tester",
    album: "Album",
    art: null,
    durationMs: 180_000,
    explicit: false,
  });
  const who = (id: string) => ({ id, name: id, image: null });
  const add = (user: string, n: number, target: "admin" | "user" = "user", bypass = false) =>
    addTrack({ submitter: who(user), track: track(n), target, bypassLimits: bypass, config: cfg });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const pass = (msg: string) => console.log(`  ✓ ${msg}`);

  try {
    console.log(`event ${cfg.id}`);

    // --- Rate limit: N=2 per window
    const a1 = await add("alice", 1);
    await sleep(3);
    const a2 = await add("alice", 2);
    const a3 = await add("alice", 3);
    assert.ok(a1.ok && a2.ok);
    assert.ok(!a3.ok && a3.reason === "rate_limited" && a3.retryAfterMs! > 55_000);
    const rl = await getRateLimitStatus("alice", cfg, false);
    assert.equal(rl.used, 2);
    assert.ok(rl.nextSlotAt && rl.nextSlotAt > Date.now());
    pass("sliding-window rate limit blocks the (N+1)th add and reports retry time");

    // --- Dedupe
    const dup = await add("bob", 1);
    assert.ok(!dup.ok && dup.reason === "duplicate");
    pass("duplicate URIs are rejected");

    // --- Votes & ordering
    await sleep(3);
    const b1 = await add("bob", 4);
    assert.ok(b1.ok);
    // order by FIFO now: track1, track2, track4
    let snap = await getSnapshot(cfg);
    assert.deepEqual(snap.userQueue.map((e) => e.title), ["Track 1", "Track 2", "Track 4"]);
    pass("equal votes keep FIFO order");

    const e4 = b1.entryId;
    const e2 = a2.ok ? a2.entryId : "";
    await vote(e4, "u1", "up");
    await vote(e4, "u2", "up");
    const again = await vote(e4, "u2", "up");
    assert.ok(again.ok && !again.changed && again.votes === 2);
    await vote(e2, "u1", "up");
    snap = await getSnapshot(cfg);
    assert.deepEqual(snap.userQueue.map((e) => [e.title, e.votes]), [
      ["Track 4", 2],
      ["Track 2", 1],
      ["Track 1", 0],
    ]);
    assert.deepEqual(snap.userQueue[0].voters.sort(), ["u1", "u2"]);
    pass("upvotes bump tracks; one vote per user is enforced");

    await vote(e4, "u1", "down");
    snap = await getSnapshot(cfg);
    // Track 2 (1 vote, older) ties Track 4 (1 vote, newer) -> Track 2 first
    assert.deepEqual(snap.userQueue.map((e) => [e.title, e.votes]), [
      ["Track 2", 1],
      ["Track 4", 1],
      ["Track 1", 0],
    ]);
    pass("unvote works and ties break by submission time");

    // --- Cap: X=5, admin bypasses
    await add("carol", 5);
    await sleep(3);
    await add("carol", 6);
    const full = await add("dave", 7);
    assert.ok(!full.ok && full.reason === "full");
    const adm = await add("admin", 8, "admin", true);
    assert.ok(adm.ok);
    pass("global queue cap enforced; admin picks bypass it");

    // --- Pop order: admin first, then highest-voted
    const p1 = await popNext();
    const p2 = await popNext();
    assert.equal(p1?.title, "Track 8");
    assert.equal(p1?.source, "admin");
    assert.equal(p2?.title, "Track 2");
    assert.equal(await redis.exists(keys().voters(p2!.entryId)), 0);
    pass("admin queue drains before community queue; popped entries are cleaned up");

    const v = await vote(p2!.entryId, "u9", "up");
    assert.ok(!v.ok);
    pass("popped (locked) entries can no longer be voted on");

    // --- Remove
    snap = await getSnapshot(cfg);
    assert.ok(await removeEntry(snap.userQueue[0].entryId));
    const after = await getSnapshot(cfg);
    assert.equal(after.total, snap.total - 1);
    const readd = await add("erin", Number(snap.userQueue[0].title.split(" ")[1]));
    assert.ok(readd.ok, "removed track can be re-added");
    pass("admin removal frees the slot and the URI");

    // --- Concurrency: parallel votes from many users
    const target = after.userQueue[0].entryId;
    await Promise.all(Array.from({ length: 50 }, (_, i) => vote(target, `voter${i}`, "up")));
    const s2 = await getSnapshot(cfg);
    assert.equal(s2.userQueue.find((e) => e.entryId === target)?.votes, 50 + after.userQueue[0].votes);
    pass("50 concurrent votes are all counted exactly once");

    // --- Per-user cap on waiting tracks
    const capCfg: Cfg = { ...cfg, maxQueuedPerUser: 1, queueCap: 100, rateLimitCount: 100 };
    const addAs = (user: string, n: number, target: "admin" | "user" = "user", bypass = false) =>
      addTrack({ submitter: who(user), track: track(n), target, bypassLimits: bypass, config: capCfg });
    const c1 = await addAs("frank", 40);
    const c2 = await addAs("frank", 41);
    assert.ok(c1.ok);
    assert.ok(!c2.ok && c2.reason === "user_full");
    assert.ok(await removeEntry(c1.entryId));
    const c3 = await addAs("frank", 41);
    assert.ok(c3.ok, "slot frees up after removal");
    pass("per-user cap blocks a second waiting track and frees the slot on removal");

    // --- Admin reordering
    const m1 = await addAs("admin1", 50, "admin", true);
    const m2 = await addAs("admin1", 51, "admin", true);
    assert.ok(m1.ok && m2.ok);
    assert.equal(await moveEntry(m2.entryId, "up"), "ok");
    let order = (await getSnapshot(capCfg)).adminQueue.map((e) => e.entryId);
    assert.ok(order.indexOf(m2.entryId) < order.indexOf(m1.entryId));
    assert.equal(await moveEntry(c3.entryId, "promote"), "ok");
    let ms = await getSnapshot(capCfg);
    assert.equal(ms.adminQueue.at(-1)?.entryId, c3.entryId);
    assert.equal(ms.adminQueue.at(-1)?.source, "admin");
    assert.equal(await moveEntry(c3.entryId, "demote"), "ok");
    ms = await getSnapshot(capCfg);
    assert.ok(ms.userQueue.some((e) => e.entryId === c3.entryId && e.source === "user"));
    order = ms.adminQueue.map((e) => e.entryId);
    assert.equal(await moveEntry(order[0], "up"), "edge");
    pass("organizer picks reorder, and entries promote/demote between queues");

    // --- Venue screen code
    const { CODE_PERIOD_MS, checkScreenCode, getScreenCode, getScreenKey, isScreenKey, rotateScreenKey } = await import("../src/lib/screen-code");
    const t0 = Date.now();
    const { code } = await getScreenCode(t0);
    assert.match(code, /^\d{6}$/);
    const reasonOf = async (user: string, input: unknown, at: number) => {
      const r = await checkScreenCode(user, input, at);
      return r.ok ? "ok" : r.reason;
    };
    assert.equal(await reasonOf("gina", undefined, t0), "code_required");
    assert.equal(await reasonOf("gina", code, t0), "ok");
    assert.equal(await reasonOf("gina", code, t0 + CODE_PERIOD_MS), "ok");
    assert.equal(await reasonOf("gina", code, t0 + 2 * CODE_PERIOD_MS), "code_invalid");
    pass("screen code is required, survives one rotation, then expires");

    const guesses = await Promise.all(Array.from({ length: 12 }, () => reasonOf("mallory", "nope", t0)));
    assert.equal(guesses.filter((r) => r === "code_invalid").length, 5);
    assert.equal(await reasonOf("mallory", code, t0), "code_locked");
    assert.equal(await reasonOf("hank", code, t0), "ok");
    pass("guessing locks that user out, even in parallel, without affecting others");

    const oldKey = await getScreenKey();
    assert.ok(await isScreenKey(oldKey));
    await rotateScreenKey();
    assert.ok(!(await isScreenKey(oldKey)) && !(await isScreenKey(null)));
    assert.equal(await reasonOf("hank", code, t0), "code_invalid");
    pass("a new screen link revokes the old key and its codes");

    // --- Worker polling
    const { nextPollDelay } = await import("../src/lib/poll-delay");
    const poll = { settling: false, queuedOnSpotify: false, startAtEnd: true, pollMs: 10_000, lockMs: 15_000, endMs: 1500 };
    const playing = (remainingMs: number) => ({ isPlaying: true, remainingMs });
    // Simulate a 3.5 min song: the lock window is never missed and calls stay low.
    let left = 210_000;
    let polls = 0;
    let lockedAt = 0;
    while (left > poll.endMs) {
      if (left <= poll.lockMs && !lockedAt) lockedAt = left;
      left -= nextPollDelay({ ...poll, player: playing(left), queuedOnSpotify: lockedAt > 0 });
      polls++;
    }
    assert.ok(lockedAt > 14_000, `locked with ${lockedAt}ms left`);
    assert.ok(polls <= 30, `${polls} polls`);
    assert.equal(nextPollDelay({ ...poll, player: playing(3000) }), 1500);
    assert.equal(nextPollDelay({ ...poll, player: playing(2100) }), 600);
    assert.equal(nextPollDelay({ ...poll, player: null, startAtEnd: false }), 30_000);
    pass(`worker needs only ${polls} polls for a 3.5 min song and still locks the next one on time`);

    // --- First-user admin bootstrap race
    const existingAdmins = await prisma.user.count({ where: { role: "admin" } });
    if (existingAdmins === 0) {
      const ids = Array.from({ length: 8 }, () => `selftest-${randomUUID()}`);
      await prisma.user.createMany({ data: ids.map((id) => ({ id, name: id, email: `${id}@test.invalid` })) });
      try {
        await Promise.all(ids.map((id) => bootstrapFirstAdmin(id)));
        const admins = await prisma.user.count({ where: { id: { in: ids }, role: "admin" } });
        assert.equal(admins, 1);
        pass("8 simultaneous first logins produce exactly one admin");
      } finally {
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
    } else {
      console.log("  - skipped first-admin race test (database already has an admin)");
    }

    console.log("\nAll self-tests passed.");
  } finally {
    const found = await redis.keys(`*${cfg.id}*`);
    if (found.length) await redis.del(...found);
    await redis.quit();
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
