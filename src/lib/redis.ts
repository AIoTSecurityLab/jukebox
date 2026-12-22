import Redis from "ioredis";
import { env } from "./env";

/**
 * Atomic queue operations. Every mutation of queue state goes through one of
 * these scripts so capacity, rate limits, dedupe and vote bookkeeping can never
 * interleave between concurrent requests.
 */

// KEYS: 1 admin_queue, 2 user_queue, 3 rl:{event}:{user}, 4 uris, 5 track:{entryId}
// ARGV: 1 nowMs, 2 windowMs, 3 limitN, 4 cap, 5 entryId, 6 target(admin|user),
//       7 uri, 8 bypass(1|0), 9 score, 10.. hash field/value pairs
const ADD_SCRIPT = `
if redis.call('SISMEMBER', KEYS[4], ARGV[7]) == 1 then
  return {'duplicate'}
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
for i = 10, #ARGV do fields[#fields + 1] = ARGV[i] end
redis.call('HSET', KEYS[5], unpack(fields))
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

// KEYS: 1 admin_queue, 2 user_queue, 3 uris
// ARGV: 1 key prefix "event:{id}:"
// Admin picks always drain first; otherwise the lowest score (most votes,
// then oldest) community entry wins.
const POP_SCRIPT = `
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
redis.call('DEL', tkey, ARGV[1] .. 'voters:' .. id)
local out = {id, source}
for i = 1, #data do out[#out + 1] = data[i] end
return out
`;

// KEYS: 1 admin_queue, 2 user_queue, 3 uris
// ARGV: 1 key prefix, 2 entryId
const REMOVE_SCRIPT = `
local removed = redis.call('LREM', KEYS[1], 0, ARGV[2]) + redis.call('ZREM', KEYS[2], ARGV[2])
local tkey = ARGV[1] .. 'track:' .. ARGV[2]
local uri = redis.call('HGET', tkey, 'uri')
if uri then redis.call('SREM', KEYS[3], uri) end
redis.call('DEL', tkey, ARGV[1] .. 'voters:' .. ARGV[2])
return removed
`;

type Arg = string | number;
export type JukeboxRedis = Redis & {
  jbAdd(...args: Arg[]): Promise<string[]>;
  jbVote(...args: Arg[]): Promise<string[]>;
  jbPop(...args: Arg[]): Promise<string[] | null>;
  jbRemove(...args: Arg[]): Promise<number>;
};

function create(): JukeboxRedis {
  const client = new Redis(env.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 3 });
  client.defineCommand("jbAdd", { numberOfKeys: 5, lua: ADD_SCRIPT });
  client.defineCommand("jbVote", { numberOfKeys: 3, lua: VOTE_SCRIPT });
  client.defineCommand("jbPop", { numberOfKeys: 3, lua: POP_SCRIPT });
  client.defineCommand("jbRemove", { numberOfKeys: 3, lua: REMOVE_SCRIPT });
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
