// Knightmare Monitor: in-memory Upstash-REST-compatible Redis shim.
// Replaces redis + redis-rest containers on CashSurface (no Docker).
// Bind localhost only; bearer token required. Snapshot persistence to JSON.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.KM_REDIS_PORT || 8079);
const HOST = process.env.KM_REDIS_HOST || '127.0.0.1';
const TOKEN = process.env.REDIS_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const SNAP = process.env.KM_REDIS_SNAPSHOT || path.join(process.cwd(), 'redis-snapshot.json');
const MAX_BYTES = Number(process.env.KM_REDIS_MAX_BYTES || 256 * 1024 * 1024);

// key -> {t:'s'|'h'|'set'|'l'|'z', v:any, exp:number|null, at:number}
const store = new Map();
let approxBytes = 0;
const sizeOf = (k, e) => k.length + JSON.stringify(e.v)?.length || 0;

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
    const now = Date.now();
    for (const [k, e] of Object.entries(raw)) {
      if (e.exp && e.exp <= now) continue;
      if (e.t === 'set') e.v = new Set(e.v);
      if (e.t === 'z') e.v = new Map(e.v);
      e.at = now;
      store.set(k, e);
      approxBytes += sizeOf(k, e);
    }
    console.log(`[redis-shim] loaded ${store.size} keys, ~${(approxBytes/1048576).toFixed(1)}MB`);
  } catch { console.log('[redis-shim] no snapshot, starting empty'); }
}
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const out = {};
      for (const [k, e] of store) {
        if (e.exp && e.exp <= Date.now()) continue;
        out[k] = { t: e.t, exp: e.exp, v: e.t === 'set' ? [...e.v] : e.t === 'z' ? [...e.v] : e.v };
      }
      fs.writeFileSync(SNAP + '.tmp', JSON.stringify(out));
      fs.renameSync(SNAP + '.tmp', SNAP);
    } catch (err) { console.error('[redis-shim] snapshot failed', err.message); }
  }, 5000);
  saveTimer.unref?.();
}
function evictIfNeeded() {
  if (approxBytes <= MAX_BYTES) return;
  const entries = [...store.entries()].sort((a, b) => a[1].at - b[1].at);
  for (const [k, e] of entries) {
    if (approxBytes <= MAX_BYTES * 0.9) break;
    approxBytes -= sizeOf(k, e);
    store.delete(k);
  }
  console.log(`[redis-shim] evicted to ~${(approxBytes/1048576).toFixed(1)}MB, ${store.size} keys`);
}
function getEntry(k, create) {
  let e = store.get(k);
  if (e && e.exp && e.exp <= Date.now()) { approxBytes -= sizeOf(k, e); store.delete(k); e = undefined; }
  if (!e && create) {
    e = create;
    store.set(k, e);
  }
  if (e) e.at = Date.now();
  return e;
}
function setEntry(k, e) {
  const old = store.get(k);
  if (old) approxBytes -= sizeOf(k, old);
  e.at = Date.now();
  store.set(k, e);
  approxBytes += sizeOf(k, e);
  evictIfNeeded();
  scheduleSave();
}
const wrongType = () => { throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value'); };
function typed(k, t, init) {
  const e = getEntry(k);
  if (e && e.t !== t) wrongType();
  if (!e && init !== undefined) { const n = { t, v: init, exp: null }; setEntry(k, n); return n; }
  return e;
}
const S = (x) => (x === null || x === undefined ? null : String(x));

function exec(rawCmd) {
  if (!Array.isArray(rawCmd) || !rawCmd.length) throw new Error('ERR empty command');
  const cmd = String(rawCmd[0]).toUpperCase();
  const a = rawCmd.slice(1).map((x) => (x === null || x === undefined ? '' : String(x)));
  switch (cmd) {
    case 'PING': return a[0] ?? 'PONG';
    case 'ECHO': return a[0] ?? '';
    case 'AUTH': case 'SELECT': case 'RESET': return 'OK';
    case 'INFO': return '# Server\r\nredis_version:7.0.0-shim\r\n';
    case 'DBSIZE': return store.size;
    case 'FLUSHDB': case 'FLUSHALL': store.clear(); approxBytes = 0; scheduleSave(); return 'OK';
    case 'GET': { const e = typed(a[0], 's'); return e ? e.v : null; }
    case 'MGET': return a.map((k) => { const e = getEntry(k); return e && e.t === 's' ? e.v : null; });
    case 'SET': {
      const [k, v, ...opts] = a;
      let exp = null, nx = false, xx = false, keepTtl = false, getOld = false;
      for (let i = 0; i < opts.length; i++) {
        const o = opts[i].toUpperCase();
        if (o === 'EX') exp = Date.now() + Number(opts[++i]) * 1000;
        else if (o === 'PX') exp = Date.now() + Number(opts[++i]);
        else if (o === 'EXAT') exp = Number(opts[++i]) * 1000;
        else if (o === 'PXAT') exp = Number(opts[++i]);
        else if (o === 'NX') nx = true;
        else if (o === 'XX') xx = true;
        else if (o === 'KEEPTTL') keepTtl = true;
        else if (o === 'GET') getOld = true;
      }
      const old = getEntry(k);
      if (nx && old) return getOld ? (old.t === 's' ? old.v : null) : null;
      if (xx && !old) return null;
      if (keepTtl && old) exp = old.exp;
      setEntry(k, { t: 's', v, exp });
      return getOld ? (old && old.t === 's' ? old.v : null) : 'OK';
    }
    case 'MSET': for (let i = 0; i + 1 < a.length; i += 2) setEntry(a[i], { t: 's', v: a[i + 1], exp: null }); return 'OK';
    case 'SETEX': setEntry(a[0], { t: 's', v: a[2], exp: Date.now() + Number(a[1]) * 1000 }); return 'OK';
    case 'PSETEX': setEntry(a[0], { t: 's', v: a[2], exp: Date.now() + Number(a[1]) }); return 'OK';
    case 'SETNX': if (getEntry(a[0])) return 0; setEntry(a[0], { t: 's', v: a[1], exp: null }); return 1;
    case 'GETDEL': { const e = typed(a[0], 's'); if (e) { approxBytes -= sizeOf(a[0], e); store.delete(a[0]); scheduleSave(); } return e ? e.v : null; }
    case 'GETSET': { const e = typed(a[0], 's'); const old = e ? e.v : null; setEntry(a[0], { t: 's', v: a[1], exp: null }); return old; }
    case 'APPEND': { const e = typed(a[0], 's', ''); e.v += a[1]; setEntry(a[0], e); return e.v.length; }
    case 'STRLEN': { const e = typed(a[0], 's'); return e ? e.v.length : 0; }
    case 'DEL': case 'UNLINK': { let n = 0; for (const k of a) { const e = getEntry(k); if (e) { approxBytes -= sizeOf(k, e); store.delete(k); n++; } } if (n) scheduleSave(); return n; }
    case 'EXISTS': return a.filter((k) => getEntry(k)).length;
    case 'TYPE': { const e = getEntry(a[0]); return e ? { s: 'string', h: 'hash', set: 'set', l: 'list', z: 'zset' }[e.t] : 'none'; }
    case 'EXPIRE': case 'PEXPIRE': case 'EXPIREAT': case 'PEXPIREAT': {
      const e = getEntry(a[0]); if (!e) return 0;
      const flag = (a[2] || '').toUpperCase();
      if (flag === 'NX' && e.exp) return 0;
      if (flag === 'XX' && !e.exp) return 0;
      const now = Date.now();
      e.exp = cmd === 'EXPIRE' ? now + Number(a[1]) * 1000 : cmd === 'PEXPIRE' ? now + Number(a[1]) : cmd === 'EXPIREAT' ? Number(a[1]) * 1000 : Number(a[1]);
      scheduleSave(); return 1;
    }
    case 'TTL': case 'PTTL': { const e = getEntry(a[0]); if (!e) return -2; if (!e.exp) return -1; const ms = e.exp - Date.now(); return cmd === 'TTL' ? Math.ceil(ms / 1000) : ms; }
    case 'PERSIST': { const e = getEntry(a[0]); if (!e || !e.exp) return 0; e.exp = null; scheduleSave(); return 1; }
    case 'INCR': case 'DECR': case 'INCRBY': case 'DECRBY': case 'INCRBYFLOAT': {
      const e = typed(a[0], 's', '0');
      const delta = cmd === 'INCR' ? 1 : cmd === 'DECR' ? -1 : cmd === 'DECRBY' ? -Number(a[1]) : Number(a[1]);
      const val = (parseFloat(e.v) || 0) + delta;
      e.v = cmd === 'INCRBYFLOAT' ? String(val) : String(Math.trunc(val));
      setEntry(a[0], e);
      return cmd === 'INCRBYFLOAT' ? e.v : Math.trunc(val);
    }
    case 'KEYS': {
      const rx = new RegExp('^' + a[0].replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      return [...store.keys()].filter((k) => getEntry(k) && rx.test(k));
    }
    case 'SCAN': {
      let pattern = '*', count = 1000;
      for (let i = 1; i < a.length; i++) { const o = a[i].toUpperCase(); if (o === 'MATCH') pattern = a[++i]; else if (o === 'COUNT') count = Number(a[++i]); }
      const rx = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      const keys = [...store.keys()].filter((k) => getEntry(k) && rx.test(k)).slice(0, count);
      return ['0', keys];
    }
    // Hash
    case 'HSET': case 'HMSET': { const e = typed(a[0], 'h', {}); let added = 0; for (let i = 1; i + 1 < a.length; i += 2) { if (!(a[i] in e.v)) added++; e.v[a[i]] = a[i + 1]; } setEntry(a[0], e); return cmd === 'HMSET' ? 'OK' : added; }
    case 'HSETNX': { const e = typed(a[0], 'h', {}); if (a[1] in e.v) return 0; e.v[a[1]] = a[2]; setEntry(a[0], e); return 1; }
    case 'HGET': { const e = typed(a[0], 'h'); return e && a[1] in e.v ? e.v[a[1]] : null; }
    case 'HMGET': { const e = typed(a[0], 'h'); return a.slice(1).map((f) => (e && f in e.v ? e.v[f] : null)); }
    case 'HGETALL': { const e = typed(a[0], 'h'); return e ? Object.entries(e.v).flat() : []; }
    case 'HDEL': { const e = typed(a[0], 'h'); if (!e) return 0; let n = 0; for (const f of a.slice(1)) if (f in e.v) { delete e.v[f]; n++; } setEntry(a[0], e); return n; }
    case 'HEXISTS': { const e = typed(a[0], 'h'); return e && a[1] in e.v ? 1 : 0; }
    case 'HKEYS': { const e = typed(a[0], 'h'); return e ? Object.keys(e.v) : []; }
    case 'HVALS': { const e = typed(a[0], 'h'); return e ? Object.values(e.v) : []; }
    case 'HLEN': { const e = typed(a[0], 'h'); return e ? Object.keys(e.v).length : 0; }
    case 'HINCRBY': case 'HINCRBYFLOAT': { const e = typed(a[0], 'h', {}); const val = (parseFloat(e.v[a[1]]) || 0) + Number(a[2]); e.v[a[1]] = cmd === 'HINCRBY' ? String(Math.trunc(val)) : String(val); setEntry(a[0], e); return cmd === 'HINCRBY' ? Math.trunc(val) : e.v[a[1]]; }
    case 'HSCAN': { const e = typed(a[0], 'h'); return ['0', e ? Object.entries(e.v).flat() : []]; }
    // Set
    case 'SADD': { const e = typed(a[0], 'set', new Set()); let n = 0; for (const m of a.slice(1)) if (!e.v.has(m)) { e.v.add(m); n++; } setEntry(a[0], e); return n; }
    case 'SREM': { const e = typed(a[0], 'set'); if (!e) return 0; let n = 0; for (const m of a.slice(1)) if (e.v.delete(m)) n++; setEntry(a[0], e); return n; }
    case 'SMEMBERS': { const e = typed(a[0], 'set'); return e ? [...e.v] : []; }
    case 'SISMEMBER': { const e = typed(a[0], 'set'); return e && e.v.has(a[1]) ? 1 : 0; }
    case 'SCARD': { const e = typed(a[0], 'set'); return e ? e.v.size : 0; }
    case 'SPOP': { const e = typed(a[0], 'set'); if (!e || !e.v.size) return null; const m = [...e.v][0]; e.v.delete(m); setEntry(a[0], e); return m; }
    case 'SRANDMEMBER': { const e = typed(a[0], 'set'); return e && e.v.size ? [...e.v][0] : null; }
    case 'SSCAN': { const e = typed(a[0], 'set'); return ['0', e ? [...e.v] : []]; }
    case 'SINTER': case 'SUNION': case 'SDIFF': {
      const sets = a.map((k) => { const e = typed(k, 'set'); return e ? e.v : new Set(); });
      if (!sets.length) return [];
      let out = [...sets[0]];
      if (cmd === 'SINTER') out = out.filter((m) => sets.every((s) => s.has(m)));
      else if (cmd === 'SUNION') out = [...new Set(sets.flatMap((s) => [...s]))];
      else out = out.filter((m) => !sets.slice(1).some((s) => s.has(m)));
      return out;
    }
    // List
    case 'LPUSH': case 'RPUSH': { const e = typed(a[0], 'l', []); for (const m of a.slice(1)) cmd === 'LPUSH' ? e.v.unshift(m) : e.v.push(m); setEntry(a[0], e); return e.v.length; }
    case 'LPOP': case 'RPOP': { const e = typed(a[0], 'l'); if (!e || !e.v.length) return null; const count = a[1] ? Number(a[1]) : null; const take = () => (cmd === 'LPOP' ? e.v.shift() : e.v.pop()); if (count === null) { const v = take(); setEntry(a[0], e); return v; } const out = []; while (out.length < count && e.v.length) out.push(take()); setEntry(a[0], e); return out; }
    case 'LRANGE': { const e = typed(a[0], 'l'); if (!e) return []; let [s, en] = [Number(a[1]), Number(a[2])]; if (s < 0) s = Math.max(0, e.v.length + s); if (en < 0) en = e.v.length + en; return e.v.slice(s, en + 1); }
    case 'LLEN': { const e = typed(a[0], 'l'); return e ? e.v.length : 0; }
    case 'LINDEX': { const e = typed(a[0], 'l'); if (!e) return null; const i = Number(a[1]) < 0 ? e.v.length + Number(a[1]) : Number(a[1]); return e.v[i] ?? null; }
    case 'LTRIM': { const e = typed(a[0], 'l'); if (!e) return 'OK'; let [s, en] = [Number(a[1]), Number(a[2])]; if (s < 0) s = Math.max(0, e.v.length + s); if (en < 0) en = e.v.length + en; e.v = e.v.slice(s, en + 1); setEntry(a[0], e); return 'OK'; }
    case 'LREM': { const e = typed(a[0], 'l'); if (!e) return 0; const before = e.v.length; e.v = e.v.filter((x) => x !== a[2]); setEntry(a[0], e); return before - e.v.length; }
    case 'LSET': { const e = typed(a[0], 'l'); if (!e) throw new Error('ERR no such key'); const i = Number(a[1]) < 0 ? e.v.length + Number(a[1]) : Number(a[1]); e.v[i] = a[2]; setEntry(a[0], e); return 'OK'; }
    // Sorted set
    case 'ZADD': {
      const e = typed(a[0], 'z', new Map());
      let i = 1, nx = false, xx = false, incr = false;
      while (i < a.length && /^(NX|XX|GT|LT|CH|INCR)$/i.test(a[i])) { const o = a[i].toUpperCase(); if (o === 'NX') nx = true; if (o === 'XX') xx = true; if (o === 'INCR') incr = true; i++; }
      let added = 0, last = null;
      for (; i + 1 < a.length; i += 2) {
        const score = Number(a[i]), member = a[i + 1], exists = e.v.has(member);
        if (nx && exists) continue;
        if (xx && !exists) continue;
        const val = incr && exists ? e.v.get(member) + score : score;
        if (!exists) added++;
        e.v.set(member, val); last = val;
      }
      setEntry(a[0], e);
      return incr ? (last === null ? null : String(last)) : added;
    }
    case 'ZREM': { const e = typed(a[0], 'z'); if (!e) return 0; let n = 0; for (const m of a.slice(1)) if (e.v.delete(m)) n++; setEntry(a[0], e); return n; }
    case 'ZSCORE': { const e = typed(a[0], 'z'); return e && e.v.has(a[1]) ? String(e.v.get(a[1])) : null; }
    case 'ZCARD': { const e = typed(a[0], 'z'); return e ? e.v.size : 0; }
    case 'ZINCRBY': { const e = typed(a[0], 'z', new Map()); const val = (e.v.get(a[2]) || 0) + Number(a[1]); e.v.set(a[2], val); setEntry(a[0], e); return String(val); }
    case 'ZRANGE': case 'ZREVRANGE': {
      const e = typed(a[0], 'z'); if (!e) return [];
      // Supports ZRANGE key start stop [WITHSCORES] and ZRANGE key min max BYSCORE [LIMIT off cnt] [WITHSCORES]
      const upper = a.map((x) => x.toUpperCase());
      let items = [...e.v.entries()].sort((x, y) => x[1] - y[1] || (x[0] < y[0] ? -1 : 1));
      if (cmd === 'ZREVRANGE') items.reverse();
      if (upper.includes('BYSCORE') || upper.includes('BYLEX')) {
        const parseB = (s) => s === '-inf' ? -Infinity : s === '+inf' || s === 'inf' ? Infinity : Number(s.replace(/^\(/, ''));
        let [min, max] = [parseB(a[1]), parseB(a[2])];
        if (upper.includes('REV')) [min, max] = [max, min];
        items = items.filter(([, s]) => s >= min && s <= max);
        const li = upper.indexOf('LIMIT');
        if (li >= 0) { const off = Number(a[li + 1]), cnt = Number(a[li + 2]); items = items.slice(off, cnt < 0 ? undefined : off + cnt); }
      } else {
        let [s, en] = [Number(a[1]), Number(a[2])];
        if (s < 0) s = Math.max(0, items.length + s);
        if (en < 0) en = items.length + en;
        items = items.slice(s, en + 1);
      }
      return upper.includes('WITHSCORES') ? items.flatMap(([m, s]) => [m, String(s)]) : items.map(([m]) => m);
    }
    case 'ZRANGEBYSCORE': case 'ZREVRANGEBYSCORE': {
      const e = typed(a[0], 'z'); if (!e) return [];
      const parseB = (s) => s === '-inf' ? -Infinity : s === '+inf' || s === 'inf' ? Infinity : Number(s.replace(/^\(/, ''));
      let [min, max] = cmd === 'ZRANGEBYSCORE' ? [parseB(a[1]), parseB(a[2])] : [parseB(a[2]), parseB(a[1])];
      let items = [...e.v.entries()].filter(([, s]) => s >= min && s <= max).sort((x, y) => x[1] - y[1]);
      if (cmd === 'ZREVRANGEBYSCORE') items.reverse();
      const upper = a.map((x) => x.toUpperCase());
      const li = upper.indexOf('LIMIT');
      if (li >= 0) { const off = Number(a[li + 1]), cnt = Number(a[li + 2]); items = items.slice(off, cnt < 0 ? undefined : off + cnt); }
      return upper.includes('WITHSCORES') ? items.flatMap(([m, s]) => [m, String(s)]) : items.map(([m]) => m);
    }
    case 'ZCOUNT': { const e = typed(a[0], 'z'); if (!e) return 0; const min = a[1] === '-inf' ? -Infinity : Number(a[1]); const max = a[2] === '+inf' ? Infinity : Number(a[2]); return [...e.v.values()].filter((s) => s >= min && s <= max).length; }
    case 'ZREMRANGEBYSCORE': { const e = typed(a[0], 'z'); if (!e) return 0; const min = a[1] === '-inf' ? -Infinity : Number(a[1]); const max = a[2] === '+inf' ? Infinity : Number(a[2]); let n = 0; for (const [m, s] of [...e.v]) if (s >= min && s <= max) { e.v.delete(m); n++; } setEntry(a[0], e); return n; }
    case 'ZREMRANGEBYRANK': { const e = typed(a[0], 'z'); if (!e) return 0; const items = [...e.v.entries()].sort((x, y) => x[1] - y[1]); let [s, en] = [Number(a[1]), Number(a[2])]; if (s < 0) s = Math.max(0, items.length + s); if (en < 0) en = items.length + en; let n = 0; for (const [m] of items.slice(s, en + 1)) { e.v.delete(m); n++; } setEntry(a[0], e); return n; }
    case 'ZPOPMIN': case 'ZPOPMAX': { const e = typed(a[0], 'z'); if (!e || !e.v.size) return []; const items = [...e.v.entries()].sort((x, y) => x[1] - y[1]); const count = a[1] ? Number(a[1]) : 1; const picked = cmd === 'ZPOPMIN' ? items.slice(0, count) : items.slice(-count).reverse(); for (const [m] of picked) e.v.delete(m); setEntry(a[0], e); return picked.flatMap(([m, s]) => [m, String(s)]); }
    // Geo (stored as zset of "lon,lat" member encoding via hash side-channel)
    case 'GEOADD': { const e = typed(a[0], 'h', {}); let n = 0; for (let i = 1; i + 2 < a.length; i += 3) { if (!(a[i + 2] in e.v)) n++; e.v[a[i + 2]] = `${a[i]},${a[i + 1]}`; } setEntry(a[0], e); return n; }
    case 'GEOPOS': { const e = typed(a[0], 'h'); return a.slice(1).map((m) => (e && e.v[m] ? e.v[m].split(',') : null)); }
    case 'EVAL': {
      // Known upstream scripts, matched by content (seed lock family).
      const script = a[0] || '';
      const numKeys = Number(a[1] || 0);
      const keys = a.slice(2, 2 + numKeys);
      const argv = a.slice(2 + numKeys);
      const holder = () => { const e = getEntry(keys[0]); return e && e.t === 's' ? e.v : null; };
      if (script.includes("redis.call('DEL', KEYS[1])") && numKeys === 1) {
        // compare-and-delete
        if (holder() === argv[0]) { const e = getEntry(keys[0]); approxBytes -= sizeOf(keys[0], e); store.delete(keys[0]); scheduleSave(); return 1; }
        return 0;
      }
      if (script.includes("redis.call('MSET'") && numKeys === 3) {
        // seed lock fenced pair
        const cur = holder();
        if (cur !== argv[0]) return [0, cur || ''];
        exec(['PEXPIRE', keys[0], argv[1]]);
        exec(['MSET', keys[1], argv[2], keys[2], argv[3]]);
        exec(['EXPIRE', keys[1], argv[4]]);
        exec(['EXPIRE', keys[2], argv[4]]);
        return [1, ''];
      }
      if (script.includes("redis.call('SET', KEYS[2]") && numKeys === 2) {
        // seed lock fenced set
        const cur = holder();
        if (cur !== argv[0]) return [0, cur || ''];
        exec(['PEXPIRE', keys[0], argv[1]]);
        if (argv[3] === '' || argv[3] === undefined) exec(['SET', keys[1], argv[2]]);
        else exec(['SET', keys[1], argv[2], 'EX', argv[3]]);
        return [1, ''];
      }
      if (script.includes("redis.call('PEXPIRE', KEYS[1], ARGV[2])") && numKeys === 1) {
        // seed lock renew
        const cur = holder();
        if (cur !== argv[0]) return [0, cur || ''];
        exec(['PEXPIRE', keys[0], argv[1]]);
        return [1, ''];
      }

      if (script.includes('unpack(ARGV, 3)') && numKeys === 2) {
        if (holder() !== argv[0]) return null;
        return exec([argv[1], keys[1], ...argv.slice(2)]);
      }
      if (numKeys === 5 && script.includes("redis.call('set', KEYS[5]")) {
        if (holder() !== argv[0]) return null;
        exec(['SET', keys[1], argv[1], 'EX', argv[3]]);
        exec(['SET', keys[2], argv[2], 'EX', argv[3]]);
        exec(['SET', keys[3], argv[1], 'EX', argv[4]]);
        exec(['SET', keys[4], argv[2], 'EX', argv[4]]);
        return 'OK';
      }
      if (numKeys === 2 && script.includes("redis.call('set', KEYS[2], ARGV[2], 'EX', ARGV[3])")) {
        if (holder() !== argv[0]) return 0;
        return exec(['SET', keys[1], argv[1], 'EX', argv[2]]);
      }
      if (numKeys === 1 && script.includes("redis.call('set', KEYS[1], ARGV[2], 'EX', ARGV[3])")) {
        const cur = holder() || '';
        if (cur !== argv[0]) return 0;
        return exec(['SET', keys[0], argv[1], 'EX', argv[2]]);
      }
      // Intentional: @upstash/ratelimit detects rejection and falls back to
      // fixed-window INCR+EXPIRE (same as upstream redis-rest proxy behavior).
      console.log(`[redis-shim] unsupported EVAL (${script.length} chars): ${script.slice(0, 120).replace(/\n/g, ' ')}`);
      throw new Error('Command not allowed: EVAL');
    }
    case 'EVALSHA': case 'SCRIPT':
      throw new Error('Command not allowed: EVALSHA');
    case 'PUBLISH': return 0;
    case 'TIME': { const now = Date.now(); return [String(Math.floor(now / 1000)), String((now % 1000) * 1000)]; }
    default: throw new Error(`ERR unknown command '${cmd}'`);
  }
}

load();
const server = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'Unauthorized' });
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/') return send(200, { result: 'PONG' });
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 32 * 1024 * 1024) req.destroy(); });
  req.on('end', () => {
    try {
      if (req.method === 'POST' && (url.pathname === '/pipeline' || url.pathname === '/multi-exec')) {
        const cmds = JSON.parse(body || '[]');
        return send(200, cmds.map((c) => { try { return { result: exec(c) }; } catch (e) { return { error: e.message }; } }));
      }
      if (req.method === 'POST' && url.pathname === '/') {
        return send(200, { result: exec(JSON.parse(body || '[]')) });
      }
      // GET /cmd/arg1/arg2 style
      const parts = url.pathname.slice(1).split('/').map(decodeURIComponent).filter(Boolean);
      if (parts.length) return send(200, { result: exec(parts) });
      return send(404, { error: 'not found' });
    } catch (e) { return send(400, { error: e.message }); }
  });
});
server.listen(PORT, HOST, () => console.log(`[redis-shim] listening ${HOST}:${PORT}, snapshot ${SNAP}`));
process.on('SIGTERM', () => process.exit(0));
