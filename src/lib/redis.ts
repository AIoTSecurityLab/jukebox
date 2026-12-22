import Redis from "ioredis";
import { env } from "./env";

/**
 * Atomic queue operations. Every mutation of queue state goes through one of
 * these scripts so capacity, rate limits, dedupe and vote bookkeeping can never
 * interleave between concurrent requests.
 */

// KEYS: 1 admin_queue, 2 user_queue, 3 rl:{event}:{user}, 4 uris, 5 track:{entryId},
//       6 user_counts
// ARGV: 1 nowMs, 2 windowMs, 3 limitN, 4 cap, 5 entryId, 6 target(admin|user),
//       7 uri, 8 bypass(1|0), 9 score, 10 maxPerUser (0 = off), 11 userId,
//       12.. hash field/value pairs
const ADD_SCRIPT = `
if redis.call('SISMEMBER', KEYS[4], ARGV[7]) == 1 then
  return {'duplicate'}
end
local maxPerUser = tonumber(ARGV[10])
if ARGV[8] ~= '1' and maxPerUser > 0 then
  local mine = tonumber(redis.call('HGET', KEYS[6], ARGV[11]) or '0')
  if mine >= maxPerUser then
    return {'user_full', tostring(mine)}
  end
end
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local used = 0
if ARGV[8] ~= '1' then
  local total = redis.call('LLEN', KEYS[1]) + redis.call('ZCARD', KEYS[2])
  if total >= tonumber(ARGV[4]) then
    return {'full', tostring(total)}
  end
  redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', now - window)
  used = redis.call('ZCARD', KEYS[3])
  if used >= limit then
    local oldest = redis.call('ZRANGE', KEYS[3], 0, 0, 'WITHSCORES')
    local retry = tonumber(oldest[2]) + window - now
    return {'rate_limited', tostring(retry)}
  end
  redis.call('ZADD', KEYS[3], now, ARGV[5])
  redis.call('PEXPIRE', KEYS[3], window)
  used = used + 1
end
local fields = {}
for i = 12, #ARGV do fields[#fields + 1] = ARGV[i] end
redis.call('HSET', KEYS[5], unpack(fields))
redis.call('HINCRBY', KEYS[6], ARGV[11], 1)
redis.call('SADD', KEYS[4], ARGV[7])
if ARGV[6] == 'admin' then
  redis.call('RPUSH', KEYS[1], ARGV[5])
else
  redis.call('ZADD', KEYS[2], ARGV[9], ARGV[5])
end
return {'ok', tostring(used)}
`;

// KEYS: 1 user_queue, 2 voters:{entryId}, 3 track:{entryId}
// ARGV: 1 entryId, 2 userId, 3 up|down
// Score is recomputed from scratch (never ZINCRBY) so float drift can't break
// FIFO tie-breaking:  score = -votes + created_at_ms / 1e13
const VOTE_SCRIPT = `
if not redis.call('ZSCORE', KEYS[1], ARGV[1]) then
  return {'not_found'}
end
local changed
if ARGV[3] == 'up' then
  changed = redis.call('SADD', KEYS[2], ARGV[2])
  if changed == 1 then redis.call('HINCRBY', KEYS[3], 'votes', 1) end
else
  changed = redis.call('SREM', KEYS[2], ARGV[2])
  if changed == 1 then redis.call('HINCRBY', KEYS[3], 'votes', -1) end
end
local votes = tonumber(redis.call('HGET', KEYS[3], 'votes') or '0')
local created = tonumber(redis.call('HGET', KEYS[3], 'createdAt') or '0')
local score = -votes + created / 1e13
redis.call('ZADD', KEYS[1], string.format('%.17g', score), ARGV[1])
return {'ok', tostring(votes), tostring(changed)}
`;

// Shared Lua: give back a user's queue slot when their entry leaves the queues.
const RELEASE_SLOT = `
local function release_slot(counts, user)
  if not user then return end
  if redis.call('HINCRBY', counts, user, -1) <= 0 then redis.call('HDEL', counts, user) end
end
`;

// KEYS: 1 admin_queue, 2 user_queue, 3 uris, 4 user_counts
// ARGV: 1 key prefix "event:{id}:"
// Admin picks always drain first; otherwise the lowest score (most votes,
// then oldest) community entry wins.
const POP_SCRIPT = RELEASE_SLOT + `
local id = redis.call('LPOP', KEYS[1])
local source = 'admin'
if not id then
  local r = redis.call('ZPOPMIN', KEYS[2])
  if #r == 0 then return nil end
  id = r[1]
  source = 'user'
end
local tkey = ARGV[1] .. 'track:' .. id
local data = redis.call('HGETALL', tkey)
local uri = redis.call('HGET', tkey, 'uri')
if uri then redis.call('SREM', KEYS[3], uri) end
release_slot(KEYS[4], redis.call('HGET', tkey, 'submittedById'))
redis.call('DEL', tkey, ARGV[1] .. 'voters:' .. id)
local out = {id, source}
for i = 1, #data do out[#out + 1] = data[i] end
return out
`;

// KEYS: 1 admin_queue, 2 user_queue, 3 uris, 4 user_counts
// ARGV: 1 key prefix, 2 entryId
const REMOVE_SCRIPT = RELEASE_SLOT + `
local removed = redis.call('LREM', KEYS[1], 0, ARGV[2]) + redis.call('ZREM', KEYS[2], ARGV[2])
if removed == 0 then return 0 end
local tkey = ARGV[1] .. 'track:' .. ARGV[2]
local uri = redis.call('HGET', tkey, 'uri')
if uri then redis.call('SREM', KEYS[3], uri) end
release_slot(KEYS[4], redis.call('HGET', tkey, 'submittedById'))
redis.call('DEL', tkey, ARGV[1] .. 'voters:' .. ARGV[2])
return removed
`;

// KEYS: 1 admin_queue, 2 user_queue, 3 track:{entryId}
// ARGV: 1 entryId, 2 action (promote|demote|up|down)
//  promote: community -> end of organizer picks;  demote: organizer -> community
//  up/down: swap with the neighbour inside the organizer picks
const MOVE_SCRIPT = `
local id, action = ARGV[1], ARGV[2]
if action == 'promote' then
  if redis.call('ZREM', KEYS[2], id) == 0 then return 'not_found' end
  redis.call('RPUSH', KEYS[1], id)
  redis.call('HSET', KEYS[3], 'source', 'admin')
  return 'ok'
end
if action == 'demote' then
  if redis.call('LREM', KEYS[1], 0, id) == 0 then return 'not_found' end
  local votes = tonumber(redis.call('HGET', KEYS[3], 'votes') or '0')
  local created = tonumber(redis.call('HGET', KEYS[3], 'createdAt') or '0')
  redis.call('ZADD', KEYS[2], string.format('%.17g', -votes + created / 1e13), id)
  redis.call('HSET', KEYS[3], 'source', 'user')
  return 'ok'
end
local list = redis.call('LRANGE', KEYS[1], 0, -1)
local idx
for i, v in ipairs(list) do if v == id then idx = i break end end
if not idx then return 'not_found' end
local other = action == 'up' and idx - 1 or idx + 1
if other < 1 or other > #list then return 'edge' end
redis.call('LSET', KEYS[1], other - 1, id)
redis.call('LSET', KEYS[1], idx - 1, list[other])
return 'ok'
`;

type Arg = string | number;
export type JukeboxRedis = Redis & {
  jbAdd(...args: Arg[]): Promise<string[]>;
  jbVote(...args: Arg[]): Promise<string[]>;
  jbPop(...args: Arg[]): Promise<string[] | null>;
  jbRemove(...args: Arg[]): Promise<number>;
  jbMove(...args: Arg[]): Promise<string>;
};

function create(): JukeboxRedis {
  const client = new Redis(env.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 3 });
  client.defineCommand("jbAdd", { numberOfKeys: 6, lua: ADD_SCRIPT });
  client.defineCommand("jbVote", { numberOfKeys: 3, lua: VOTE_SCRIPT });
  client.defineCommand("jbPop", { numberOfKeys: 4, lua: POP_SCRIPT });
  client.defineCommand("jbRemove", { numberOfKeys: 4, lua: REMOVE_SCRIPT });
  client.defineCommand("jbMove", { numberOfKeys: 3, lua: MOVE_SCRIPT });
  client.on("error", (err) => console.error("[redis]", err.message));
  return client as JukeboxRedis;
}

const g = globalThis as unknown as { __redis?: JukeboxRedis };
export const redis: JukeboxRedis = g.__redis ?? (g.__redis = create());

/** A fresh connection for SUBSCRIBE (a subscribed connection can't run other commands). */
export function createSubscriber(): Redis {
  const sub = new Redis(env.redisUrl);
  sub.on("error", (err) => console.error("[redis:sub]", err.message));
  return sub;
}
