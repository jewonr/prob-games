// 구슬 주머니 내기: 서버가 들고 있는 게임 규칙
// 모두 동시에 내기를 걸고, 걸린 내기는 구슬을 뽑기 전까지 서로 보이지 않는다.

export const COLORS = ['#ff7a59', '#7c5cff', '#00a6a6', '#e05297'];
export const MAX_PLAYERS = 4;
export const TOTAL = 12;
export const DRAWS_PER_BAG = 9;
const START_CHIPS = 20;
const MAX_BET = 5;
const ORDER = ['red', 'blue', 'yellow', 'green'];
const FIRST_BAG = { name: '기본 주머니', set: { red: 6, blue: 4, yellow: 2 } };
const OTHER_BAGS = [
  { name: '초록 한 알 주머니', set: { red: 6, blue: 3, yellow: 2, green: 1 } },
  { name: '쌍둥이 주머니', set: { red: 4, blue: 4, yellow: 3, green: 1 } },
  { name: '똑같이 셋씩 주머니', set: { red: 3, blue: 3, yellow: 3, green: 3 } },
  { name: '고루고루 주머니', set: { red: 4, blue: 3, yellow: 3, green: 2 } },
];

export function init() {
  return {
    phase: 'lobby',             // lobby → bet → result → (bet | end) → lobby
    opts: { bags: 2, helper: false },
    players: [],                // { id, name, color, chips, good, total }
    bags: [],
    bagIdx: -1,
    bag: null,                  // { name, init, left, drawn, drawNo }
    bets: {},                   // 자리 번호 → { color, amt }
    lastDraw: null,             // { id, color, p, rows }
    history: [],
    eventId: 0,
  };
}

const seatOf = (s, id) => s.players.findIndex((p) => p.id === id);
const colorsIn = (bag) => ORDER.filter((c) => bag.init[c]);
const leftTotal = (bag) => colorsIn(bag).reduce((n, c) => n + bag.left[c], 0);
const mult = (bag, c) => TOTAL / bag.init[c];
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const frac = (a, b) => { if (a === 0) return '0'; const g = gcd(a, b); return b / g === 1 ? `${a / g}` : `${a / g}/${b / g}`; };

export function join(s, id, name) {
  const i = seatOf(s, id);
  if (i >= 0) { s.players[i].name = name; return null; }
  if (s.phase !== 'lobby' || s.players.length >= MAX_PLAYERS) return null;
  const used = new Set(s.players.map((p) => p.color));
  s.players.push({ id, name, color: COLORS.find((c) => !used.has(c)), chips: START_CHIPS, good: 0, total: 0 });
  return null;
}

function startGame(s) {
  const others = OTHER_BAGS.slice().sort(() => Math.random() - 0.5);
  s.bags = [FIRST_BAG, ...others].slice(0, s.opts.bags);
  s.bagIdx = -1;
  s.history = [];
  s.players.forEach((p) => { p.chips = START_CHIPS; p.good = 0; p.total = 0; });
  nextBag(s);
}

function nextBag(s) {
  s.bagIdx += 1;
  const b = s.bags[s.bagIdx];
  s.bag = { name: b.name, init: { ...b.set }, left: { ...b.set }, drawn: [], drawNo: 0 };
  startRound(s);
}

function startRound(s) {
  s.phase = 'bet';
  s.bets = {};
  s.lastDraw = null;
}

function draw(s) {
  const bag = s.bag;
  const lt = leftTotal(bag);
  let r = Math.floor(Math.random() * lt);
  let picked = null;
  for (const c of colorsIn(bag)) {
    if (r < bag.left[c]) { picked = c; break; }
    r -= bag.left[c];
  }
  const before = { ...bag.left };
  const rows = [];
  for (const [seat, b] of Object.entries(s.bets)) {
    const p = s.players[seat];
    const ev = (before[b.color] * mult(bag, b.color)) / lt;
    p.total += 1;
    if (ev > 1 + 1e-9) p.good += 1;
    let d;
    if (b.color === picked) { p.chips += b.amt * mult(bag, picked); d = b.amt * mult(bag, picked) - b.amt; } else d = -b.amt;
    rows.push({ seat: Number(seat), color: b.color, amt: b.amt, d, ev });
  }
  bag.left[picked] -= 1;
  bag.drawn.push(picked);
  bag.drawNo += 1;
  s.lastDraw = { id: ++s.eventId, color: picked, p: frac(before[picked], lt), rows };
  s.history.push({ bag: s.bagIdx + 1, no: bag.drawNo, init: { ...bag.init }, before, lt, color: picked });
  s.phase = 'result';
}

export function act(s, id, isHost, msg) {
  const me = seatOf(s, id);
  const p = s.players[me];

  switch (msg.type) {
    case 'opts': {
      if (!isHost || s.phase !== 'lobby') return '방장만 바꿀 수 있어요';
      if ([1, 2, 3].includes(msg.bags)) s.opts.bags = msg.bags;
      if (typeof msg.helper === 'boolean') s.opts.helper = msg.helper;
      return null;
    }
    case 'start': {
      if (!isHost || s.phase !== 'lobby') return '방장만 시작할 수 있어요';
      if (s.players.length < 2) return '2명 이상 있어야 해요';
      startGame(s);
      return null;
    }
    case 'leave': {
      if (s.phase !== 'lobby' || me < 0) return null;
      s.players.splice(me, 1);
      return null;
    }
    case 'bet': {
      if (s.phase !== 'bet' || me < 0) return '지금은 걸 수 없어요';
      const color = msg.color;
      if (!s.bag.init[color] || s.bag.left[color] <= 0) return '그 색 구슬은 남아 있지 않아요';
      const prev = s.bets[me];
      const wallet = p.chips + (prev ? prev.amt : 0); // 다시 걸면 먼저 건 칩을 돌려받고 계산
      const amt = Math.floor(Number(msg.amt));
      if (!(amt >= 1 && amt <= Math.min(MAX_BET, wallet))) return '칩 개수를 확인해 주세요';
      p.chips = wallet - amt;
      s.bets[me] = { color, amt };
      return null;
    }
    case 'unbet': {
      if (s.phase !== 'bet' || me < 0 || !s.bets[me]) return null;
      p.chips += s.bets[me].amt;
      delete s.bets[me];
      return null;
    }
    case 'draw': {
      if (!isHost || s.phase !== 'bet') return '방장만 뽑을 수 있어요';
      if (!Object.keys(s.bets).length) return '아무도 걸지 않았어요';
      draw(s);
      return null;
    }
    case 'next': {
      if (!isHost || s.phase !== 'result') return '방장만 다음 판을 열 수 있어요';
      if (s.players.every((x) => x.chips <= 0)) { s.phase = 'end'; return null; }
      if (s.bag.drawNo >= DRAWS_PER_BAG) {
        if (s.bagIdx + 1 < s.bags.length) nextBag(s);
        else s.phase = 'end';
        return null;
      }
      startRound(s);
      return null;
    }
    case 'again': {
      if (!isHost || s.phase !== 'end') return '방장만 할 수 있어요';
      startGame(s);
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

export function view(s, id, online) {
  const me = seatOf(s, id);
  const hideBets = s.phase === 'bet';
  return {
    phase: s.phase,
    opts: s.opts,
    me,
    players: s.players.map((p, i) => {
      const b = s.bets[i];
      return {
        name: p.name, color: p.color, chips: p.chips, good: p.good, total: p.total, online: online.has(p.id),
        canBet: p.chips > 0 || !!b,
        bet: b ? (hideBets && i !== me ? { hidden: true } : b) : null,
      };
    }),
    bagIdx: s.bagIdx,
    bagCount: s.bags.length,
    bag: s.bag,
    drawsPerBag: DRAWS_PER_BAG,
    lastDraw: s.lastDraw,
    history: s.phase === 'end' ? s.history : [],
  };
}
