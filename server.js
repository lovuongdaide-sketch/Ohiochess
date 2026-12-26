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
    chess: new MangoChess(), time: { w: START_MS, b: START_MS },
    since: null, result: null, change: null, last: null, rematch: new Set()
  });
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
  if (!w || !b || room.chess.history().length < 2) return;
  const expected = 1 / (1 + 10 ** ((b.elo - w.elo) / 400));
  const delta = Math.round(40 * ((winner === null ? 0.5 : winner === 'w' ? 1 : 0) - expected));
  const nw = clampElo(w.elo + delta), nb = clampElo(b.elo - delta);
  room.change = { w: nw - w.elo, b: nb - b.elo };
  w.elo = nw; b.elo = nb;
}

function finish(room, result) {
  if (room.result) return;
  rate(room, result.winner);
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
    result: room.result, change: room.change,
    elo: { w: room.players.w?.elo, b: room.players.b?.elo }, rematch: [...room.rematch],
    players: { w: !!room.players.w?.id, b: !!room.players.b?.id },
    ready: !!(room.players.w && room.players.b)
  };
  for (const color of ['w', 'b']) {
    const p = room.players[color];
    if (!p?.id) continue;
    const moves = !room.result && state.ready && c.turn() === color
      ? c.moves({ verbose: true }).map(m => ({ from: m.from, to: m.to, promotion: m.promotion }))
      : [];
    io.to(p.id).emit('state', { ...state, moves });
  }
}

io.on('connection', socket => {
  let code = null, color = null;

  function enter(c, col, token, elo) {
    code = c; color = col;
    const room = rooms.get(code);
    clearTimeout(room.expire);
    room.players[color] = { elo: clampElo(elo), ...room.players[color], id: socket.id, token };
    socket.emit('joined', { code, color, token });
    send(code);
  }

  socket.on('create', data => {
    if (code) return;
    let c;
    do c = crypto.randomBytes(3).toString('hex').toUpperCase(); while (rooms.has(c));
    const room = { players: {} };
    newGame(room);
    rooms.set(c, room);
    enter(c, Math.random() < 0.5 ? 'w' : 'b', crypto.randomUUID(), data?.elo);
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
    enter(c, free, crypto.randomUUID(), data.elo);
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
    room.last = { from: done.from, to: done.to, mango: !!done.mango, hit: done.hit };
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
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players[color];
    if (p?.id !== socket.id) return;
    p.id = null;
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
server.listen(PORT, () => console.log('Đang chạy ở cổng ' + PORT));
