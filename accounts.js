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
  return { key, name: u.name, elo: u.elo, session: token };
}
async function register(name, pass) {
  if (!/^\w{3,16}$/.test(name)) throw new Error('Tên gồm 3–16 chữ không dấu, số hoặc _');
  if (pass.length < 6 || pass.length > 72) throw new Error('Mật khẩu từ 6 đến 72 ký tự');
  const key = name.toLowerCase(), salt = crypto.randomBytes(16).toString('hex');
  const h = await hash(pass, salt);
  if (users.has(key)) throw new Error('Tên này đã có người dùng');
  users.set(key, { name, salt, hash: h, elo: 1, sessions: [] });
  return session(key);
}
async function login(name, pass) {
  const key = name.toLowerCase(), u = users.get(key);
  if (!u || (await hash(pass.slice(0, 72), u.salt)) !== u.hash) throw new Error('Sai tên hoặc mật khẩu');
  return session(key);
}
function resume(token) {
  const key = String(token).split('.')[0], u = users.get(key);
  return u?.sessions.includes(sha(String(token))) ? { key, name: u.name, elo: u.elo, session: token } : null;
}
function logout(token) {
  const a = resume(token);
  if (!a) return;
  const u = users.get(a.key);
  u.sessions = u.sessions.filter(s => s !== sha(token));
  save();
}
function setElo(key, elo) { const u = users.get(key); if (u) { u.elo = elo; save(); } }
const get = key => users.get(key);
module.exports = { load, register, login, resume, logout, setElo, get };
