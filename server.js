// 확률 게임방 서버: node server.js
// public/ 화면을 보내 주고, 방마다 게임 하나를 서버가 진행한다.
// 화면은 /api/events로 실시간 상태를 받고(SSE), /api/act로 행동을 보낸다.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as dice from './games/dice.js';
import * as marble from './games/marble.js';

const PORT = Number(process.env.PORT) || 3000;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const GAMES = { dice, marble };
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 O·0·I·1 빼기
const CODE = /^[A-Z0-9]{4}$/;
const ID = /^[A-Za-z0-9_-]{12,40}$/;
const MAX_ROOMS = 500;
const MAX_NAME = 8;
const IDLE_MS = 60 * 60 * 1000; // 아무도 없는 채로 1시간 지난 방은 지운다
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// ---------- 방 ----------
// rooms: 코드 → { code, game, host(id), s(게임 상태), clients(응답 → id), seen(마지막으로 사람이 있던 때) }
const rooms = new Map();

function newCode() {
  for (let k = 0; k < 50; k++) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}

const onlineIds = (r) => new Set(r.clients.values());

function pushState(r) {
  const online = onlineIds(r);
  const G = GAMES[r.game];
  for (const [res, id] of r.clients) {
    const v = G.view(r.s, id, online);
    v.code = r.code;
    v.isHost = id === r.host;
    v.hostSeat = r.s.players.findIndex((p) => p.id === r.host);
    v.hostOnline = online.has(r.host);
    res.write(`event: state\ndata: ${JSON.stringify(v)}\n\n`);
  }
}

// 방장이 방을 떠났으면 남은 사람에게 넘긴다
function fixHost(r) {
  if (r.s.players.some((p) => p.id === r.host)) return;
  const online = onlineIds(r);
  const next = r.s.players.find((p) => online.has(p.id)) || r.s.players[0];
  r.host = next ? next.id : null;
}

setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    if (r.clients.size) r.seen = now;
    else if (now - r.seen > IDLE_MS) rooms.delete(code);
  }
}, 5 * 60 * 1000).unref();

// ---------- 요청 ----------
function json(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 4096) { reject(new Error('too large')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) || {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const cleanName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

function getRoom(code) {
  code = String(code || '').toUpperCase();
  return CODE.test(code) ? rooms.get(code) : undefined;
}

async function api(req, res, pathname, query) {
  // 방 만들기
  if (pathname === '/api/create' && req.method === 'POST') {
    const body = await readJson(req);
    if (!GAMES[body.game]) return json(res, 400, { error: '게임을 골라 주세요' });
    if (rooms.size >= MAX_ROOMS) return json(res, 503, { error: '방이 너무 많아요. 잠시 뒤 다시 해 주세요' });
    const code = newCode();
    if (!code) return json(res, 503, { error: '방 코드를 만들지 못했어요' });
    rooms.set(code, { code, game: body.game, host: null, s: GAMES[body.game].init(), clients: new Map(), seen: Date.now() });
    return json(res, 200, { code });
  }

  // 방 찾기
  if (pathname === '/api/room' && req.method === 'GET') {
    const r = getRoom(query.get('code'));
    if (!r) return json(res, 404, { error: '그런 방이 없어요' });
    return json(res, 200, { code: r.code, game: r.game, phase: r.s.phase, players: r.s.players.length });
  }

  // 들어가기 (자리가 있으면 앉고, 없으면 구경)
  if (pathname === '/api/join' && req.method === 'POST') {
    const body = await readJson(req);
    const r = getRoom(body.room);
    if (!r) return json(res, 404, { error: '그런 방이 없어요' });
    if (!ID.test(body.id || '')) return json(res, 400, { error: 'bad id' });
    const name = cleanName(body.name);
    if (!name) return json(res, 400, { error: '이름을 적어 주세요' });
    GAMES[r.game].join(r.s, body.id, name);
    const seated = r.s.players.some((p) => p.id === body.id);
    if (!r.host && seated) r.host = body.id;
    pushState(r);
    return json(res, 200, { game: r.game, seated });
  }

  // 행동
  if (pathname === '/api/act' && req.method === 'POST') {
    const body = await readJson(req);
    const r = getRoom(body.room);
    if (!r) return json(res, 404, { error: '그런 방이 없어요' });
    if (!ID.test(body.id || '')) return json(res, 400, { error: 'bad id' });
    const id = body.id;
    const seated = r.s.players.some((p) => p.id === id);
    if (!seated) return json(res, 403, { error: '구경하는 중에는 할 수 없어요' });

    if (body.type === 'claimHost') {
      // 방장이 접속해 있지 않을 때만 넘겨받을 수 있다
      if (onlineIds(r).has(r.host) && r.host !== id) return json(res, 409, { error: '방장이 접속해 있어요' });
      r.host = id;
      pushState(r);
      return json(res, 200, { ok: true });
    }

    const err = GAMES[r.game].act(r.s, id, id === r.host, body);
    if (err) return json(res, 400, { error: err });
    fixHost(r);
    pushState(r);
    return json(res, 200, { ok: true });
  }

  // 실시간 상태
  if (pathname === '/api/events' && req.method === 'GET') {
    const r = getRoom(query.get('room'));
    const id = query.get('id') || '';
    if (!r) return json(res, 404, { error: '그런 방이 없어요' });
    if (!ID.test(id)) return json(res, 400, { error: 'bad id' });
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 1500\n\n');
    r.clients.set(res, id);
    r.seen = Date.now();
    if (!r.host && r.s.players.some((p) => p.id === id)) r.host = id;
    pushState(r);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      r.clients.delete(res);
      r.seen = Date.now();
      pushState(r);
    });
    return;
  }

  json(res, 404, { error: 'not found' });
}

function staticFile(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  if (!path.extname(rel)) rel += '.html'; // /dice → dice.html
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('없는 페이지예요'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://x');
  if (pathname.startsWith('/api/')) {
    return api(req, res, pathname, searchParams).catch(() => json(res, 400, { error: '요청을 읽지 못했어요' }));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  staticFile(req, res, pathname);
});

function lanUrls() {
  const urls = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) urls.push(`http://${a.address}:${PORT}`);
  }
  return urls;
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n${PORT}번 포트를 다른 프로그램이 쓰고 있어요. 다른 포트로 켜세요:\n\n  PORT=3001 node server.js\n`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, '0.0.0.0', () => {
  if (process.env.RENDER) return console.log(`확률 게임방 서버가 ${PORT}번 포트에서 켜졌어요.`);
  console.log('\n확률 게임방 서버가 켜졌어요.\n');
  console.log(`  이 컴퓨터:     http://localhost:${PORT}`);
  for (const url of lanUrls()) console.log(`  같은 와이파이: ${url}`);
  console.log('\n끄려면 Ctrl+C\n');
});
