/* ==========================================================================
   server.js - the optional shared leaderboard.

   Run this on ONE machine and everyone else plays against the same table:

       node server.js

   It serves the game itself as well as the API, so players just open
   http://<that machine>:3000 - same origin, nothing to configure.

   No dependencies: Node's own modules only. Accounts are stored in
   leaderboard.json beside this file, with passcodes kept as a scrypt hash
   and a per-account salt, never in the clear.

   This is a classroom leaderboard on a trusted network. It speaks plain HTTP,
   so a passcode is readable by anyone who can watch the traffic. Nobody
   should use a passcode here that they use anywhere else.
   ========================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const dir = path.resolve(process.env.BURGER_DATA_DIR || ROOT);
if (process.env.BURGER_DATA_DIR && (dir === ROOT || dir.startsWith(ROOT + path.sep))) {
  throw new Error('Mount BURGER_DATA_DIR outside the served game folder');
}
if (process.env.RENDER && !process.env.BURGER_DATA_DIR) {
  throw new Error('Set BURGER_DATA_DIR to a persistent disk before launching on Render');
}
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const STORE = path.join(dir, 'leaderboard.json');

const NAME_RE = /^[A-Za-z0-9 _-]{2,14}$/;
const PASS_MIN = 4;
const MAX_BODY = 8 * 1024;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

/* ---- storage ---------------------------------------------------------- */

const existing = fs.existsSync(STORE);
let data = existing ? JSON.parse(fs.readFileSync(STORE, 'utf8')) : { players: {} };
function validateBoard() {
  if (!data || !data.players || typeof data.players !== 'object' || Array.isArray(data.players))
    throw new Error('Invalid leaderboard. Restore a valid backup before starting.');
  Object.setPrototypeOf(data.players, null);
}
validateBoard();
function save() {
  const tmp = STORE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flush: true });
  fs.renameSync(tmp, STORE);
}

// A successful response must correspond to a committed change.
function commitPlayer(res, name, player) {
  const previous = data.players[name];
  data.players[name] = player;
  try { save(); return true; }
  catch (err) {
    if (previous) data.players[name] = previous;
    else delete data.players[name];
    console.error('Save failed', err.code);
    send(res, 503, { ok: false, error: 'SAVE FAILED - TRY AGAIN' });
    return false;
  }
}

const ttl = 30 * 86400;
function digest(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}
function sessionId(req) {
  const match = /(?:^|; *)bm_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '');
  return match && digest(match[1]);
}
function user(req) {
  const id = sessionId(req);
  if (!id) return null;
  return Object.keys(data.players).find(name =>
    (data.players[name].sessions || []).some(s => s.id === id && s.until > Date.now()));
}
function cookie(req, res, token) {
  const secure = process.env.RENDER || req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', 'bm_session=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
    (token ? ttl : 0) + (secure ? '; Secure' : ''));
}
function enter(req, res, name, p) {
  const token = crypto.randomBytes(32).toString('hex');
  const sessions = (p.sessions || []).filter(s => s.until > Date.now()).slice(-9);
  sessions.push({ id: digest(token), until: Date.now() + ttl * 1000 });
  if (!commitPlayer(res, name, { ...p, sessions })) return false;
  cookie(req, res, token);
  return true;
}

// Optional one-time import of the previous board into an empty disk.
const GIST_TOKEN = process.env.GIST_TOKEN || '';
const GIST_API = process.env.GIST_API || 'https://api.github.com';
const GIST_DESC = 'Burger Munch leaderboard (saved by server.js)';
const GIST_FILE = 'burger-munch-leaderboard.json';
let gistId = process.env.GIST_ID || null;
function gh(method, url, body) {
  return fetch(GIST_API + url, {
    method: method,
    headers: {
      'Authorization': 'Bearer ' + GIST_TOKEN,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'burger-munch-server',
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  }).then(function (r) {
    if (!r.ok) throw new Error('GitHub said ' + r.status);
    return r.json();
  });
}

/** Find the board's gist on the token's account, if it has one yet. */
async function findGist() {
  if (gistId) return gistId;
  for (let page = 1; page <= 10; page++) {
    const list = await gh('GET', '/gists?per_page=100&page=' + page);
    const hit = list.find(function (g) { return g.files && g.files[GIST_FILE]; });
    if (hit) { gistId = hit.id; return gistId; }
    if (list.length < 100) break;
  }
  return null;
}

async function initialise() {
  if (!existing && GIST_TOKEN) {
    const id = await findGist();
    if (!id) throw new Error('No legacy board found. Verify GIST_ID before starting.');
    const g = await gh('GET', '/gists/' + id);
    const f = g.files[GIST_FILE];
    if (!f || f.truncated) throw new Error('Import a complete leaderboard.json manually.');
    data = JSON.parse(f.content);
    validateBoard();
  }
  save();
}

function hash(pass, salt) {
  return new Promise(function (resolve, reject) {
    crypto.scrypt(pass, salt, SCRYPT.keylen, SCRYPT, function (err, key) {
      if (err) reject(err); else resolve(key.toString('hex'));
    });
  });
}

function sameHash(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  if (x.length !== y.length || !x.length) return false;
  return crypto.timingSafeEqual(x, y);
}

/* ---- a plain guard against passcode guessing -------------------------- */

const attempts = new Map();                // ip -> { n, until }
function throttled(ip) {
  const a = attempts.get(ip);
  if (!a) return false;
  if (Date.now() > a.until) { attempts.delete(ip); return false; }
  return a.n >= 10;
}
function noteFailure(ip) {
  const a = attempts.get(ip) || { n: 0, until: 0 };
  a.n++;
  a.until = Date.now() + 60000;
  attempts.set(ip, a);
}
function clearFailures(ip) { attempts.delete(ip); }

/* ---- helpers ---------------------------------------------------------- */

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too big')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ttf': 'font/ttf', '.json': 'application/json',
  '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8'
};

function serveFile(req, res) {
  let rel = decodeURIComponent((req.url.split('?')[0] || '/'));
  if (rel === '/') rel = '/index.html';
  if (rel === '/showcase' || rel === '/showcase/') rel = '/showcase.html';
  const full = path.join(ROOT, path.normalize(rel));
  // never serve outside the game folder, and never the score file
  if (!full.startsWith(ROOT + path.sep) || path.basename(full).startsWith('leaderboard.json')) {
    send(res, 404, { ok: false, error: 'not found' });
    return;
  }
  fs.readFile(full, function (err, buf) {
    if (err) { send(res, 404, { ok: false, error: 'not found' }); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full).toLowerCase()] || 'application/octet-stream' });
    res.end(buf);
  });
}

/* ---- live updates ----------------------------------------------------- */
/* Server-Sent Events: every open game keeps one connection here and is told
   the moment a score lands, so the in-game board moves without polling. */

const clients = new Map();                // response -> signed-in name, or null
const recent = [];                         // the last few runs, newest first
const RECENT_MAX = 12;

function push(res, event, payload) {
  try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n'); }
  catch (e) { clients.delete(res); }
}

function broadcast(event, payload) {
  clients.forEach(function (_, res) { push(res, event, payload); });
}

/** Names of signed-in players with the game open right now. */
function onlineNames() {
  const set = new Set();
  clients.forEach(function (name) { if (name) set.add(name); });
  return Array.from(set);
}

function presence() { broadcast('online', { online: clients.size, players: onlineNames() }); }

/* Runs in progress: each game reports its score every second or so while
   a run is on, and everyone watching sees it tick. A run that stops
   reporting (tab closed, phone locked) drops off after a few seconds. */
const runs = new Map();                    // name -> { name, score, map, mode, level, levels, lives, at }
const RUN_STALE = 12000;

function runList() {
  return Array.from(runs.values()).sort(function (a, b) { return b.score - a.score; });
}

function endRun(name) {
  if (runs.delete(name)) broadcast('run', { name: name, ended: true });
}

setInterval(function () {
  const now = Date.now();
  runs.forEach(function (r, name) { if (now - r.at > RUN_STALE) endRun(name); });
}, 4000).unref();

function openStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',             // stop proxies holding events back
    'Access-Control-Allow-Origin': '*'
  });
  res.write('retry: 3000\n\n');
  const who = new URL(req.url, 'http://x').searchParams.get('name');
  const name = who && data.players[who] ? who : null;
  clients.set(res, name);
  push(res, 'hello', { online: clients.size, players: onlineNames(), recent: recent, runs: runList() });
  presence();
  req.on('close', function () {
    clients.delete(res);
    // their last open tab went away mid-run: take the run off the board
    if (name && onlineNames().indexOf(name) === -1) endRun(name);
    presence();
  });
}

// a comment line every 20s keeps idle connections open through proxies
setInterval(function () {
  clients.forEach(function (_, res) {
    try { res.write(': ping\n\n'); } catch (e) { clients.delete(res); }
  });
}, 20000).unref();

/* ---- the API ---------------------------------------------------------- */

/** The best score anyone has ever set, on any map and mode. */
function record() {
  const top = rows()[0];
  if (!top || !top.score) return null;
  const parts = String(top.where || '|').split('|');
  return { name: top.name, score: top.score, map: parts[0], mode: parts[1] };
}

function rows(map, mode) {
  return Object.keys(data.players).map(function (name) {
    const p = data.players[name];
    const best = p.best || {};
    let score = 0;
    let where = null;
    if (map && mode) {
      score = best[map + '|' + mode] || 0;
    } else {
      Object.keys(best).forEach(function (k) {
        if (best[k] > score) { score = best[k]; where = k; }
      });
    }
    return { name: name, score: score, where: where, wins: p.wins || 0, played: p.played || 0 };
  }).sort(function (a, b) { return b.score - a.score || a.name.localeCompare(b.name); })
    .slice(0, 500);
}

const server = http.createServer(function (req, res) {
  const ip = req.socket.remoteAddress || 'unknown';
  const url = req.url.split('?')[0];

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    });
    res.end();
    return;
  }

  if (url === '/api/live' && req.method === 'GET') {
    openStream(req, res);
    return;
  }

  if (url === '/api/leaderboard' && req.method === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams;
    send(res, 200, { ok: true, rows: rows(q.get('map'), q.get('mode')), record: record(),
      players: Object.keys(data.players).length });
    return;
  }

  if (url === '/api/session' && req.method === 'GET') {
    const name = user(req);
    send(res, 200, name ? { ok: true, name, best: data.players[name].best || {} } : { ok: false });
    return;
  }
  if (url === '/api/logout' && req.method === 'POST') {
    const name = user(req);
    if (name) {
      const p = data.players[name];
      if (!commitPlayer(res, name, { ...p, sessions: p.sessions.filter(s => s.id !== sessionId(req)) })) return;
      endRun(name);
    }
    cookie(req, res, '');
    send(res, 200, { ok: true });
    return;
  }

  if (url === '/api/register' && req.method === 'POST') {
    readBody(req).then(function (b) {
      const name = String(b.name || '').trim();
      const pass = String(b.pass || '');
      if (!NAME_RE.test(name)) return send(res, 200, { ok: false, error: 'NAME MUST BE 2-14 LETTERS, NUMBERS, SPACE, - OR _' });
      if (pass.length < PASS_MIN) return send(res, 200, { ok: false, error: 'PASSCODE NEEDS AT LEAST 4 CHARACTERS' });
      if (data.players[name]) return send(res, 200, { ok: false, error: 'THAT NAME IS TAKEN' });
      const salt = crypto.randomBytes(16).toString('hex');
      hash(pass, salt).then(function (h) {
        if (data.players[name]) return send(res, 200, { ok: false, error: 'THAT NAME IS TAKEN' });
        if (!enter(req, res, name, { salt, hash: h, best: {}, wins: 0, played: 0, created: Date.now() })) return;
        console.log('new player:', name);
        const joined = { type: 'join', name: name, at: Date.now() };
        recent.unshift(joined);
        if (recent.length > RECENT_MAX) recent.length = RECENT_MAX;
        broadcast('player', joined);
        send(res, 200, { ok: true });
      });
    }).catch(function () { send(res, 400, { ok: false, error: 'BAD REQUEST' }); });
    return;
  }

  if (url === '/api/login' && req.method === 'POST') {
    if (throttled(ip)) { send(res, 429, { ok: false, error: 'TOO MANY TRIES - WAIT A MINUTE' }); return; }
    readBody(req).then(function (b) {
      const name = String(b.name || '').trim();
      const pass = String(b.pass || '');
      const p = data.players[name];
      // hash either way so a missing name does not answer faster
      const salt = p ? p.salt : crypto.randomBytes(16).toString('hex');
      hash(pass, salt).then(function (h) {
        if (!p || !sameHash(h, p.hash)) {
          noteFailure(ip);
          return send(res, 200, { ok: false, error: 'NAME OR PASSCODE IS WRONG' });
        }
        clearFailures(ip);
        const latest = data.players[name];
        if (!sameHash(h, latest.hash)) return send(res, 401, { ok: false, error: 'SIGN IN AGAIN' });
        if (!enter(req, res, name, latest)) return;
        broadcast('player', { type: 'signin', name: name, at: Date.now() });
        send(res, 200, { ok: true });
      });
    }).catch(function () { send(res, 400, { ok: false, error: 'BAD REQUEST' }); });
    return;
  }

  // set a new passcode, proving it is yours with the current one
  if (url === '/api/passcode' && req.method === 'POST') {
    if (throttled(ip)) { send(res, 429, { ok: false, error: 'TOO MANY TRIES - WAIT A MINUTE' }); return; }
    readBody(req).then(function (b) {
      const name = String(b.name || '').trim();
      const pass = String(b.pass || '');
      const next = String(b.next || '');
      const p = data.players[name];
      if (next.length < PASS_MIN) return send(res, 200, { ok: false, error: 'PASSCODE NEEDS AT LEAST 4 CHARACTERS' });
      const salt = p ? p.salt : crypto.randomBytes(16).toString('hex');
      hash(pass, salt).then(function (h) {
        if (!p || !sameHash(h, p.hash)) {
          noteFailure(ip);
          return send(res, 200, { ok: false, error: 'NAME OR PASSCODE IS WRONG' });
        }
        clearFailures(ip);
        const fresh = crypto.randomBytes(16).toString('hex');
        return hash(next, fresh).then(function (h2) {
          const latest = data.players[name];
          if (latest.hash !== p.hash) return send(res, 409, { ok: false, error: 'SIGN IN AGAIN' });
          if (!commitPlayer(res, name, { ...latest, salt: fresh, hash: h2, sessions: [] })) return;
          send(res, 200, { ok: true });
        });
      });
    }).catch(function () { send(res, 400, { ok: false, error: 'BAD REQUEST' }); });
    return;
  }

  if (url === '/api/run' && req.method === 'POST') {
    readBody(req).then(function (b) {
      const name = String(b.name || '').trim();
      if (!name || name !== user(req)) return send(res, 401, { ok: false, error: 'SIGN IN AGAIN' });
      if (!data.players[name]) return send(res, 200, { ok: false, error: 'NO SUCH PLAYER' });
      if (b.ended) { endRun(name); return send(res, 200, { ok: true }); }
      const num = function (v, max) { v = Math.round(Number(v)); return Number.isFinite(v) && v >= 0 ? Math.min(v, max) : 0; };
      const r = {
        name: name,
        score: num(b.score, 100000000),
        map: String(b.map || '?').slice(0, 24),
        mode: String(b.mode || '?').slice(0, 24),
        level: num(b.level, 999),
        levels: num(b.levels, 999),
        lives: num(b.lives, 99),
        started: (runs.get(name) || {}).started || Date.now(),
        at: Date.now()
      };
      runs.set(name, r);
      broadcast('run', r);
      send(res, 200, { ok: true });
    }).catch(function () { send(res, 400, { ok: false, error: 'BAD REQUEST' }); });
    return;
  }

  if (url === '/api/score' && req.method === 'POST') {
    readBody(req).then(function (b) {
      const name = String(b.name || '').trim();
      if (!name || name !== user(req)) return send(res, 401, { ok: false, error: 'SIGN IN AGAIN' });
      const score = Number(b.score);
      const p = structuredClone(data.players[name]);
      if (!p) return send(res, 200, { ok: false, error: 'NO SUCH PLAYER' });
      if (!Number.isFinite(score) || score < 0 || score > 100000000) {
        return send(res, 200, { ok: false, error: 'BAD SCORE' });
      }
      const map = String(b.map || '?').slice(0, 24);
      const mode = String(b.mode || '?').slice(0, 24);
      const slot = map + '|' + mode;
      const points = Math.round(score);
      p.best = p.best || {};
      const pb = !p.best[slot] || points > p.best[slot];
      if (pb) p.best[slot] = points;
      if (b.won) p.wins = (p.wins || 0) + 1;
      p.played = (p.played || 0) + 1;
      p.last = Date.now();
      if (!commitPlayer(res, name, p)) return;
      const board = rows(map, mode).filter(function (r) { return r.score > 0; });
      const rank = board.findIndex(function (r) { return r.name === name; }) + 1;
      const run = { name: name, score: points, map: map, mode: mode, won: !!b.won,
        pb: pb, rank: rank || null, at: p.last };
      recent.unshift(run);
      if (recent.length > RECENT_MAX) recent.length = RECENT_MAX;
      endRun(name);
      broadcast('score', run);
      send(res, 200, { ok: true, pb: pb, rank: rank || null });
    }).catch(function () { send(res, 400, { ok: false, error: 'BAD REQUEST' }); });
    return;
  }

  if (url.startsWith('/api/')) { send(res, 404, { ok: false, error: 'not found' }); return; }
  serveFile(req, res);
});

initialise().then(function () { server.listen(PORT, function () {
  console.log('Burger Munch leaderboard running.');
  console.log('  On this machine:  http://localhost:' + PORT);
  let nets = {};
  try { nets = require('os').networkInterfaces(); } catch { /* restricted runtime */ }
  Object.keys(nets).forEach(function (n) {
    (nets[n] || []).forEach(function (a) {
      if (a.family === 'IPv4' && !a.internal) {
        console.log('  On the network:   http://' + a.address + ':' + PORT);
      }
    });
  });
  console.log('\nScores are saved to ' + STORE);
});
});

