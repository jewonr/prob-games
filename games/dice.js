// 수상한 주사위 탐정: 서버가 들고 있는 게임 규칙
// 범인 눈(face)과 확률(probs)은 사건이 끝날 때까지 서버 밖으로 나가지 않는다.

export const COLORS = ['#b3261e', '#2b5d9b', '#2f7a47', '#7d4aa6'];
export const MAX_PLAYERS = 4;
const DIFFS = { easy: { p: 1 / 3, frac: '1/3' }, normal: { p: 1 / 4, frac: '1/4' }, hard: { p: 1 / 5, frac: '1/5' } };
const COIN_OPTS = [6, 10, 15];
const LOG_MAX = 40;

export function init() {
  return {
    phase: 'lobby',            // lobby → play → reveal → (play | lobby)
    opts: { diff: 'normal', coins: 10 },
    players: [],               // { id, name, color, coins, out, wins }
    caseNo: 0,
    cur: 0,
    counts: [0, 0, 0, 0, 0, 0],
    total: 0,
    recent: [],
    log: [],
    face: 0,
    probs: [],
    solvedBy: -1,
    lastRoll: null,            // { id, who, results }
    lastVerdict: null,         // { id, who, face, ok }
    eventId: 0,
  };
}

const seatOf = (s, id) => s.players.findIndex((p) => p.id === id);
const log = (s, text) => { s.log.unshift(text); if (s.log.length > LOG_MAX) s.log.pop(); };

export function join(s, id, name) {
  const i = seatOf(s, id);
  if (i >= 0) { s.players[i].name = name; return null; }
  if (s.phase !== 'lobby' || s.players.length >= MAX_PLAYERS) return null; // 구경꾼으로 들어온다
  const used = new Set(s.players.map((p) => p.color));
  s.players.push({ id, name, color: COLORS.find((c) => !used.has(c)), coins: 0, out: false, wins: 0 });
  return null;
}

function rollOnce(s) {
  const r = Math.random();
  let acc = 0;
  for (let f = 1; f <= 6; f++) {
    acc += s.probs[f - 1];
    if (r < acc) return f;
  }
  return 6;
}

function newCase(s) {
  const d = DIFFS[s.opts.diff];
  s.caseNo += 1;
  s.face = 1 + Math.floor(Math.random() * 6);
  const other = (1 - d.p) / 5;
  s.probs = [1, 2, 3, 4, 5, 6].map((f) => (f === s.face ? d.p : other));
  s.players.forEach((p) => { p.coins = s.opts.coins; p.out = false; });
  s.cur = (s.caseNo - 1) % s.players.length; // 사건마다 먼저 하는 사람을 바꾼다
  s.counts = [0, 0, 0, 0, 0, 0];
  s.total = 0;
  s.recent = [];
  s.log = [];
  s.solvedBy = -1;
  s.lastRoll = null;
  s.lastVerdict = null;
  s.phase = 'play';
  log(s, `사건 No.${String(s.caseNo).padStart(3, '0')} 수사 시작! 범인 눈은 ${d.frac} 확률로 나와요.`);
}

function nextTurn(s) {
  const n = s.players.length;
  for (let k = 1; k <= n; k++) {
    const j = (s.cur + k) % n;
    if (!s.players[j].out) { s.cur = j; return; }
  }
}

// 반환: 오류 문장(없으면 null)
export function act(s, id, isHost, msg) {
  const me = seatOf(s, id);
  const p = s.players[me];
  const myTurn = s.phase === 'play' && me === s.cur;

  switch (msg.type) {
    case 'opts': {
      if (!isHost || s.phase !== 'lobby') return '방장만 바꿀 수 있어요';
      if (msg.diff in DIFFS) s.opts.diff = msg.diff;
      if (COIN_OPTS.includes(msg.coins)) s.opts.coins = msg.coins;
      return null;
    }
    case 'start': {
      if (!isHost || s.phase !== 'lobby') return '방장만 시작할 수 있어요';
      if (s.players.length < 2) return '탐정이 2명 이상 있어야 해요';
      s.players.forEach((x) => { x.wins = 0; });
      s.caseNo = 0;
      newCase(s);
      return null;
    }
    case 'leave': {
      if (s.phase !== 'lobby' || me < 0) return null;
      s.players.splice(me, 1);
      return null;
    }
    case 'roll': {
      if (!myTurn) return '내 차례가 아니에요';
      const times = msg.n === 5 ? 5 : 1;
      const cost = times === 5 ? 3 : 1;
      if (p.coins < cost) return '코인이 모자라요';
      p.coins -= cost;
      const results = Array.from({ length: times }, () => rollOnce(s));
      results.forEach((f) => { s.counts[f - 1]++; s.total++; s.recent.unshift(f); });
      s.recent = s.recent.slice(0, 60);
      s.lastRoll = { id: ++s.eventId, who: me, results };
      log(s, `<b>${esc(p.name)}</b> ${times}번 굴림 → ${results.join(', ')}`);
      nextTurn(s);
      return null;
    }
    case 'pass': {
      if (!myTurn) return '내 차례가 아니에요';
      if (p.coins === 0) return '코인이 없으면 범인을 지목해야 해요';
      log(s, `<b>${esc(p.name)}</b> 기록을 지켜봄`);
      nextTurn(s);
      return null;
    }
    case 'accuse': {
      if (!myTurn) return '내 차례가 아니에요';
      const face = Number(msg.face);
      if (!(face >= 1 && face <= 6)) return '눈을 골라 주세요';
      const ok = face === s.face;
      s.lastVerdict = { id: ++s.eventId, who: me, face, ok };
      if (ok) {
        p.wins += 1;
        s.solvedBy = me;
        s.phase = 'reveal';
        log(s, `<b>${esc(p.name)}</b> ${face}번 눈 지목 → 정답!`);
      } else {
        p.out = true;
        log(s, `<b>${esc(p.name)}</b> ${face}번 눈 지목 → 오답, 수사 제외`);
        if (s.players.every((x) => x.out)) s.phase = 'reveal';
        else nextTurn(s);
      }
      return null;
    }
    case 'skip': {
      if (!isHost || s.phase !== 'play') return '방장만 차례를 넘길 수 있어요';
      log(s, `방장이 <b>${esc(s.players[s.cur].name)}</b>의 차례를 넘김`);
      nextTurn(s);
      return null;
    }
    case 'next': {
      if (!isHost || s.phase !== 'reveal') return '방장만 다음 사건을 열 수 있어요';
      newCase(s);
      return null;
    }
    case 'lobby': {
      if (!isHost || s.phase === 'lobby') return '방장만 할 수 있어요';
      s.phase = 'lobby';
      return null;
    }
    default:
      return '알 수 없는 행동이에요';
  }
}

// 사람마다 보내는 화면 정보 (id는 비밀 열쇠 역할이라 보내지 않는다)
export function view(s, id, online) {
  const reveal = s.phase === 'reveal';
  return {
    phase: s.phase,
    opts: s.opts,
    diffFrac: DIFFS[s.opts.diff].frac,
    me: seatOf(s, id),
    players: s.players.map((p) => ({ name: p.name, color: p.color, coins: p.coins, out: p.out, wins: p.wins, online: online.has(p.id) })),
    caseNo: s.caseNo,
    cur: s.cur,
    counts: s.counts,
    total: s.total,
    recent: s.recent.slice(0, 30),
    log: s.log,
    solvedBy: s.solvedBy,
    lastRoll: s.lastRoll,
    lastVerdict: s.lastVerdict,
    secret: reveal ? { face: s.face, probs: s.probs } : null,
  };
}

function esc(t) {
  return String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
