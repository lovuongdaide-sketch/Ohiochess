// Tài khoản: lưu trên Upstash Redis nếu có cấu hình, không thì lưu vào users.json
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { UPSTASH_REDIS_REST_URL: URL_, UPSTASH_REDIS_REST_TOKEN: KEY } = process.env;
const FILE = path.join(__dirname, 'users.json');
const users = new Map();
let chain = Promise.resolve();

async function redis(command) {
  const res = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + KEY }, body: JSON.stringify(command) });
  if (!res.ok) throw new Error('Database lỗi ' + res.status);
  return (await res.json()).result;
}
async function load() {
  const text = URL_ ? await redis(['GET', 'ohiochess:users']) : fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : null;
  for (const [k, v] of JSON.parse(text || '[]')) users.set(k, v);
  console.log(URL_ ? 'Lưu tài khoản trên Upstash' : 'CẢNH BÁO: lưu tài khoản vào file, sẽ mất khi Render khởi động lại');
}
function save() {
  chain = chain.then(async () => {
    const text = JSON.stringify([...users]);
    if (URL_) await redis(['SET', 'ohiochess:users', text]);
    else fs.writeFileSync(FILE, text);
  }).catch(e => console.error('Không lưu được tài khoản:', e.message));
}
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const hash = (pass, salt) => new Promise((ok, no) => crypto.scrypt(pass, salt, 32, (e, k) => (e ? no(e) : ok(k.toString('hex')))));
function session(key) {
  const u = users.get(key), token = key + '.' + crypto.randomBytes(24).toString('hex');
  u.sessions = [...u.sessions.slice(-4), sha(token)];
  save();
  return { ...card(key), session: token };
}
async function register(name, pass) {
  if (!/^\w{3,16}$/.test(name)) throw new Error('Tên gồm 3–16 chữ không dấu, số hoặc _');
  if (pass.length < 6 || pass.length > 72) throw new Error('Mật khẩu từ 6 đến 72 ký tự');
  const key = name.toLowerCase(), salt = crypto.randomBytes(16).toString('hex');
  const h = await hash(pass, salt);
  if (users.has(key) || taken(key)) throw new Error('Tên này đã có người dùng');
  users.set(key, { name, salt, hash: h, elo: 1, sessions: [], joined: Date.now() });
  return session(key);
}
async function login(name, pass) {
  const key = name.toLowerCase(), u = users.get(key);
  if (!u || (await hash(pass.slice(0, 72), u.salt)) !== u.hash) throw new Error('Sai tên hoặc mật khẩu');
  return session(key);
}
function resume(token) {
  const key = String(token).split('.')[0], u = users.get(key);
  return u?.sessions.includes(sha(String(token))) ? { ...card(key), session: token } : null;
}
function logout(token) {
  const a = resume(token);
  if (!a) return;
  const u = users.get(a.key);
  u.sessions = u.sessions.filter(s => s !== sha(token));
  save();
}
function setElo(key, elo) { const u = users.get(key); if (u) { u.elo = elo; u.peak = Math.max(u.peak || 1, elo); save(); } }
function record(key, game) {
  const u = users.get(key);
  if (!u) return;
  u.stats = u.stats || { w: 0, l: 0, d: 0 };
  u.stats[game.res]++;
  u.games = [game, ...(u.games || [])].slice(0, 20);
  save();
}
function seen(key) { const u = users.get(key); if (u) { u.seen = Date.now(); save(); } }
function detail(key) {
  const u = users.get(key);
  return { ...card(key), stats: u.stats || { w: 0, l: 0, d: 0 }, games: u.games || [], peak: Math.max(u.peak || 1, u.elo), joined: u.joined, seen: u.seen, friendCount: (u.friends || []).length };
}
const get = key => users.get(key);

// name = tên hiển thị (đổi được), id = tên đăng nhập gốc (mã định danh, không đổi)
function card(key) {
  const u = users.get(key);
  return { key, id: u.name, name: u.display || u.name, elo: u.elo, bio: u.bio || '', avatar: u.avatar || 0 };
}
const low = t => t.normalize('NFC').toLowerCase();
const taken = (name, me) => [...users].some(([k, u]) => k !== me && (k === low(name) || low(u.display || '') === low(name)));
function edit(key, display, bio, avatar) {
  display = display.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!/^[\p{L}\p{N} _.-]{2,20}$/u.test(display)) throw new Error('Tên hiển thị gồm 2–20 chữ, số, khoảng trắng, _ . -');
  if (taken(display, key)) throw new Error('Tên này đã có người dùng');
  Object.assign(users.get(key), { display, bio: bio.trim().slice(0, 200), avatar: [0, 1, 2, 3, 4, 5].includes(avatar) ? avatar : 0 });
  save();
}
function search(q, me) {
  q = low(q.trim().replace(/^@/, ''));
  return q ? [...users].filter(([k, u]) => k !== me && (k.includes(q) || low(u.display || '').includes(q))).slice(0, 10).map(([k]) => card(k)) : [];
}
const without = (list = [], k) => list.filter(x => x !== k);
function relation(me, other) {
  const u = users.get(me);
  return u.friends?.includes(other) ? 'friend' : u.requests?.includes(other) ? 'incoming' : users.get(other).requests?.includes(me) ? 'sent' : 'none';
}
function friend(me, other, action) {
  const a = users.get(me), b = users.get(other);
  if (!b || me === other) throw new Error('Không tìm thấy người chơi');
  const link = () => { a.friends = [...without(a.friends, other), other]; b.friends = [...without(b.friends, me), me]; };
  const clear = () => { a.requests = without(a.requests, other); b.requests = without(b.requests, me); };
  const now = relation(me, other);
  if (action === 'add' && now === 'none') b.requests = [...(b.requests || []), me].slice(-50);
  else if ((action === 'accept' || action === 'add') && now === 'incoming') { link(); clear(); }
  else if (action === 'remove') { a.friends = without(a.friends, other); b.friends = without(b.friends, me); clear(); }
  save();
}
const social = key => ({ friends: (users.get(key).friends || []).map(card), requests: (users.get(key).requests || []).map(card) });
module.exports = { record, seen, detail, card, edit, search, relation, friend, social, load, register, login, resume, logout, setElo, get };
