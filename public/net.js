// 서버와 이야기하는 공통 코드: 내 id, 이름, 실시간 상태 받기, 행동 보내기
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* 저장 안 되는 브라우저 */ } },
};

function makeId() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

// 방마다 내 id를 기억한다. 탭을 닫았다 다시 열어도 내 자리로 돌아온다.
// 한 컴퓨터에서 여러 명을 시험할 때는 주소 끝에 &p=2 처럼 붙이면 다른 사람이 된다.
export const myId = (() => {
  const q = new URLSearchParams(location.search);
  const key = `pg-id-${(q.get('room') || '').toUpperCase()}${q.get('p') ? `-${q.get('p')}` : ''}`;
  let id = store.get(key);
  if (!id || !/^[A-Za-z0-9_-]{12,40}$/.test(id)) {
    id = makeId();
    store.set(key, id);
  }
  return id;
})();

export const savedName = () => store.get('pg-name') || '';
export const saveName = (n) => store.set('pg-name', n);

export const roomCode = () => (new URLSearchParams(location.search).get('room') || '').toUpperCase();

async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let data = {};
  try { data = await res.json(); } catch (_) { /* */ }
  if (!res.ok) throw new Error(data.error || '서버와 연결이 잘 안 돼요');
  return data;
}

export const createRoom = (game) => post('/api/create', { game });
export const joinRoom = (room, name) => post('/api/join', { room, id: myId, name });
export const act = (room, type, extra = {}) => post('/api/act', { room, id: myId, type, ...extra });

export async function findRoom(code) {
  const res = await fetch(`/api/room?code=${encodeURIComponent(code)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '그런 방이 없어요');
  return data;
}

// 상태가 올 때마다 onState(state), 연결 상태가 바뀌면 onLink(true/false)
export function listen(room, onState, onLink) {
  const es = new EventSource(`/api/events?room=${encodeURIComponent(room)}&id=${myId}`);
  es.addEventListener('state', (e) => { onLink(true); onState(JSON.parse(e.data)); });
  es.onopen = () => onLink(true);
  es.onerror = () => onLink(false);
  return es;
}

// 화면 아래에 잠깐 뜨는 알림
export function toast(text) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99;padding:12px 18px;border-radius:12px;background:#222;color:#fff;font:600 15px/1.4 sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);max-width:calc(100% - 32px);text-align:center;transition:opacity .25s';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.style.opacity = '1';
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.style.opacity = '0'; }, 2600);
}

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
