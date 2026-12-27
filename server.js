const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const fs = require('fs');
// Tìm file trong thư mục public trước, không có thì tìm ở ngoài cùng
function find(name) {
  const found = [path.join(__dirname, 'public', name), path.join(__dirname, name)].find(p => fs.existsSync(p));
  if (!found) {
    console.error('THIẾU FILE ' + name + '. Các file đang có:', fs.readdirSync(__dirname));
    process.exit(1);
  }
  return found;
}
const MangoChess = require(find('engine.js'));
const accounts = require('./accounts.js');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const page = find('index.html');
app.get('/', (req, res) => res.sendFile(page));

const START_MS = 10 * 60 * 1000; // thời gian mỗi bên
const rooms = new Map();

const other = c => (c === 'w' ? 'b' : 'w');

function newGame(room) {
  clearTimeout(room.flag);
  Object.assign(room, {
    seed: crypto.randomInt(1e9), time: { w: room.ms, b: room.ms },
    since: null, result: null, change: null, assisted: null, last: null, rematch: new Set()
  });
  room.chess = new MangoChess(null, { ...room.opt, seed: room.seed });
}

function timeNow(room) {
  const t = { ...room.time };
  if (room.since) {
    const turn = room.chess.turn();
    t[turn] = Math.max(0, t[turn] - (Date.now() - room.since));
  }
  return t;
}

const clampElo = v => Math.max(1, Math.min(4000, Math.round(+v) || 1));

// Chỉ ván người với người mới tính elo, và cả hai phải đã đi ít nhất 1 nước
function rate(room, winner) {
  const { w, b } = room.players;
  // Khách và tự đấu với chính mình không tính elo
  if (room.assisted || !w?.user || !b?.user || w.user === b.user || room.chess.history().length < 2) return;
  w.elo = accounts.get(w.user).elo; b.elo = accounts.get(b.user).elo;
  const expected = 1 / (1 + 10 ** ((b.elo - w.elo) / 200));
  let delta = Math.round(40 * ((winner === null ? 0.5 : winner === 'w' ? 1 : 0) - expected));
  // Thắng ván nào cũng được ít nhất 2 elo
  if (winner === 'w') delta = Math.max(2, delta);
  if (winner === 'b') delta = Math.min(-2, delta);
  const nw = clampElo(w.elo + delta), nb = clampElo(b.elo - delta);
  room.change = { w: nw - w.elo, b: nb - b.elo };
  w.elo = nw; b.elo = nb;
  accounts.setElo(w.user, nw); accounts.setElo(b.user, nb);
}

function finish(room, result) {
  if (room.result) return;
  rate(room, result.winner);
  if (room.chess.history().length >= 2) for (const c of ['w', 'b']) {
    const p = room.players[c];
    if (p?.user) accounts.record(p.user, { opp: room.players[other(c)]?.name || 'Khách', res: result.winner === null ? 'd' : result.winner === c ? 'w' : 'l', delta: room.change?.[c] || 0, at: Date.now() });
  }
  room.time = timeNow(room);
  room.since = null;
  room.result = result;
  clearTimeout(room.flag);
}

function send(code) {
  const room = rooms.get(code);
  if (!room) return;
  const c = room.chess;
  const state = {
    turn: c.turn(), check: c.isCheck(), last: room.last,
    history: c.history(), moves: c.log.map(({ from, to, promotion }) => ({ from, to, promotion })), time: timeNow(room), running: !!room.since,
    result: room.result, opt: { ...room.opt, seed: room.seed }, assisted: room.assisted,
    name: { w: room.players.w?.name, b: room.players.b?.name }, change: room.change,
    elo: { w: room.players.w?.elo, b: room.players.b?.elo }, rematch: [...room.rematch],
    players: { w: !!room.players.w?.id, b: !!room.players.b?.id },
    ready: !!(room.players.w && room.players.b)
  };
  for (const color of ['w', 'b']) {
    const p = room.players[color];
    if (p?.id) io.to(p.id).emit('state', state);
  }
  lobby();
}

// Phòng đang chờ người thứ hai
const openRooms = () => [...rooms].filter(([, r]) => r.players.w?.id && !r.players.b || r.players.b?.id && !r.players.w)
  .map(([code, r]) => ({ code, elo: (r.players.w || r.players.b).elo, name: (r.players.w || r.players.b).name, opt: r.opt, minutes: r.ms / 60000, busy: !!r.pending }));
const lobby = () => io.to('lobby').emit('rooms', openRooms());

io.on('connection', socket => {
  let code = null, color = null, asking = null;

  // Thông tin người chơi lấy từ tài khoản trên máy chủ, không tin dữ liệu từ trình duyệt
  const who = () => {
    const u = socket.data.user && accounts.get(socket.data.user);
    return u ? { user: socket.data.user, name: u.display || u.name, elo: u.elo } : { user: null, name: 'Khách', elo: 1 };
  };
  let tries = 0;
  // Admin bật trợ giúp trong ván online: đối thủ được báo và ván không tính elo
  socket.on('assist', () => {
    const room = rooms.get(code);
    if (!room || room.result || room.assisted || !socket.data.user || !accounts.card(socket.data.user).admin) return;
    room.assisted = color;
    send(code);
  });
  for (const type of ['register', 'login']) socket.on(type, async data => {
    try {
      if (++tries > 10) throw new Error('Thử quá nhiều lần, hãy tải lại trang sau ít phút');
      const a = await accounts[type](String(data?.name || ''), String(data?.pass || ''));
      signIn(a.key);
      socket.emit('auth', a);
    } catch (e) { socket.emit('authError', e.message); }
  });
  socket.on('resume', token => {
    const a = accounts.resume(token);
    signIn(a?.key);
    socket.emit('auth', a);
  });
  socket.on('logout', token => { accounts.logout(token); signIn(null); socket.emit('auth', null); });

  function signIn(key) {
    if (socket.data.user) socket.leave('user:' + socket.data.user);
    socket.data.user = key || null;
    if (key) socket.join('user:' + key);
  }
  const online = c => ({ ...c, online: io.sockets.adapter.rooms.has('user:' + c.key) });
  // Hồ sơ và bạn bè: phải đăng nhập
  socket.on('api', (req, done) => {
    if (typeof done !== 'function') return;
    const me = socket.data.user;
    try {
      if (!me) throw new Error('Bạn cần đăng nhập');
      const key = String(req?.key || '');
      const view = () => ({ ...online(accounts.detail(key)), relation: key === me ? 'self' : accounts.relation(me, key) });
      const social = () => { const s = accounts.social(me); return { friends: s.friends.map(online), requests: s.requests }; };
      if (req.type === 'edit') { accounts.edit(me, String(req.name || ''), String(req.bio || ''), req.avatar); done({ me: accounts.card(me) }); }
      else if (req.type === 'search') done({ results: accounts.search(String(req.q || '').slice(0, 20), me).map(online) });
      else if (req.type === 'view' && accounts.get(key)) done(view());
      else if (req.type === 'social') done(social());
      else if (req.type.startsWith('admin')) {
        if (!accounts.card(me).admin) throw new Error('Chỉ dành cho admin');
        if (req.type === 'adminElo') accounts.setElo(me, Math.max(1, Math.min(4000, Math.round(+req.elo) || 1)));
        done({ me: accounts.card(me), persistent: accounts.persistent });
      }
      else if (req.type === 'challenge') {
        const room = rooms.get(code);
        if (!room || !accounts.get(key) || accounts.relation(me, key) !== 'friend') throw new Error('Chỉ thách đấu được bạn bè');
        room.invited = key;
        io.to('user:' + key).emit('challenge', { code, name: who().name, minutes: room.ms / 60000 });
        done({});
      }
      else if (req.type === 'friend') {
        accounts.friend(me, key, req.action);
        io.to('user:' + key).emit('social');
        done(view());
      } else done({ error: 'Không tìm thấy' });
    } catch (e) { done({ error: e.message }); }
  });

  socket.on('list', () => { socket.join('lobby'); socket.emit('rooms', openRooms()); });

  // Hủy lời xin vào phòng
  function cancel() {
    const room = rooms.get(asking);
    asking = null;
    if (room?.pending?.id !== socket.id) return;
    room.pending = null;
    for (const k of ['w', 'b']) if (room.players[k]?.id) io.to(room.players[k].id).emit('request', null);
    lobby();
  }
  socket.on('cancel', cancel);

  socket.on('answer', ok => {
    const room = rooms.get(code), req = room?.pending;
    if (!req) return;
    room.pending = null;
    const free = ['w', 'b'].find(k => !room.players[k]);
    if (ok && free) {
      const token = crypto.randomUUID();
      room.players[free] = { user: req.user, name: req.name, elo: req.elo, id: null, token };
      io.to(req.id).emit('approved', { code, token });
    } else io.to(req.id).emit('problem', 'Chủ phòng đã từ chối.');
    lobby();
  });

  function enter(c, col, token, info) {
    code = c; color = col; asking = null;
    socket.leave('lobby');
    const room = rooms.get(code);
    clearTimeout(room.expire);
    room.players[color] = { ...info, ...room.players[color], id: socket.id, token };
    socket.emit('joined', { code, color, token });
    send(code);
    if (room.pending) socket.emit('request', { elo: room.pending.elo, name: room.pending.name });
  }

  socket.on('create', data => {
    if (code) return;
    let c;
    do c = crypto.randomBytes(3).toString('hex').toUpperCase(); while (rooms.has(c));
    const minutes = [1, 3, 5, 10, 15, 30].includes(+data?.minutes) ? +data.minutes : 10;
    const room = { players: {}, ms: minutes * 60000, opt: { mango: data?.mango !== false, rook: data?.rook !== false, crate: data?.crate !== false } };
    newGame(room);
    rooms.set(c, room);
    enter(c, Math.random() < 0.5 ? 'w' : 'b', crypto.randomUUID(), who());
  });

  socket.on('join', data => {
    if (code) return;
    const c = String(data?.code || '').trim().toUpperCase();
    const room = rooms.get(c);
    if (!room) return socket.emit('problem', 'Không tìm thấy phòng. Hãy kiểm tra mã hoặc tạo phòng mới.');
    // Vào lại ghế cũ sau khi tải lại trang hoặc mất mạng
    const old = ['w', 'b'].find(k => data.token && room.players[k]?.token === data.token);
    if (old) return enter(c, old, data.token);
    const free = ['w', 'b'].find(k => !room.players[k]);
    if (!free) return socket.emit('problem', 'Phòng đã đủ hai người.');
    const host = room.players.w || room.players.b;
    if (!host.id) return socket.emit('problem', 'Chủ phòng đang không kết nối.');
    // Người được thách đấu vào thẳng, chủ phòng đã đồng ý từ lúc mời
    if (room.invited && room.invited === socket.data.user) return enter(c, free, crypto.randomUUID(), who());
    if (room.pending && room.pending.id !== socket.id) return socket.emit('problem', 'Đang có người khác xin vào phòng này.');
    cancel();
    asking = c;
    room.pending = { id: socket.id, ...who() };
    io.to(host.id).emit('request', { elo: room.pending.elo, name: room.pending.name });
    socket.emit('waiting', c);
    lobby();
  });

  socket.on('move', m => {
    const room = rooms.get(code);
    if (!room || room.result || !room.players.w || !room.players.b) return;
    if (room.chess.turn() !== color) return;
    const time = timeNow(room);
    if (time[color] <= 0) return;
    let done;
    try {
      done = room.chess.mangoTargets(m.from).includes(m.to)
        ? room.chess.mango(m.from, m.to)
        : room.chess.move({ from: m.from, to: m.to, promotion: m.promotion });
    } catch { return send(code); }
    room.time = time;
    room.last = { from: done.from, to: done.to, mango: !!done.mango, laser: !!done.laser, hit: done.hit };
    room.since = Date.now();
    clearTimeout(room.flag);
    const c = room.chess;
    if (c.isCheckmate()) finish(room, { winner: color, why: 'Chiếu hết' });
    else if (c.isStalemate()) finish(room, { winner: null, why: 'Hết nước đi' });
    else if (c.isInsufficientMaterial()) finish(room, { winner: null, why: 'Không đủ quân để chiếu hết' });
    else if (c.isThreefoldRepetition()) finish(room, { winner: null, why: 'Lặp lại thế cờ 3 lần' });
    else if (c.isDraw()) finish(room, { winner: null, why: 'Luật 50 nước' });
    else {
      const turn = c.turn(), gameCode = code;
      room.flag = setTimeout(() => {
        finish(room, { winner: other(turn), why: 'Hết giờ' });
        send(gameCode);
      }, room.time[turn]);
    }
    send(code);
  });

  socket.on('resign', () => {
    const room = rooms.get(code);
    if (!room || room.result || !room.players.w || !room.players.b) return;
    finish(room, { winner: other(color), why: 'Đối thủ xin thua' });
    send(code);
  });

  socket.on('rematch', () => {
    const room = rooms.get(code);
    if (!room?.result) return;
    room.rematch.add(color);
    if (room.rematch.size === 2) {
      // Đổi màu quân cho ván mới
      const { w, b } = room.players;
      room.players = { w: b, b: w };
      newGame(room);
      for (const k of ['w', 'b']) {
        const p = room.players[k];
        const s = io.sockets.sockets.get(p.id);
        s?.emit('joined', { code, color: k, token: p.token });
        s?.data.setColor(k);
      }
    }
    send(code);
  });

  socket.data.setColor = k => { color = k; };

  socket.on('disconnect', () => {
    cancel();
    if (socket.data.user) accounts.seen(socket.data.user);
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players[color];
    if (p?.id !== socket.id) return;
    p.id = null;
    if (room.pending && !room.players.w?.id && !room.players.b?.id) {
      io.to(room.pending.id).emit('problem', 'Chủ phòng đã rời đi.');
      room.pending = null;
    }
    send(code);
    if (!room.players.w?.id && !room.players.b?.id) {
      const gameCode = code;
      room.expire = setTimeout(() => {
        clearTimeout(room.flag);
        rooms.delete(gameCode);
      }, 30 * 60 * 1000);
    }
  });
});

const PORT = process.env.PORT || 3000;
accounts.load().then(() => server.listen(PORT, () => console.log('Đang chạy ở cổng ' + PORT)))
  .catch(e => { console.error(e); process.exit(1); });
