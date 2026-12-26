// OHIOCHESS: bàn 10x8 (thêm cột a và j). x = còn xoài (tốt) hoặc còn khiên (hyper rook 'h')
const F = 'abcdefghij', VAL = { p:100, n:320, b:330, r:500, h:700, q:900, k:20000, shield:300 };
const idx = s => (8 - +s.slice(1)) * 10 + F.indexOf(s[0]);
const sq = i => F[i % 10] + (8 - Math.floor(i / 10));
const ORTH = [[1,0],[-1,0],[0,1],[0,-1]], DIAG = [[1,1],[1,-1],[-1,1],[-1,-1]], JUMP = [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]];
const on = (f, r, lo) => f >= lo && f < 10 - lo && r >= 0 && r < 8;
function startState({ mango = true, rook = true } = {}) {
  const lo = rook ? 0 : 1;
  const b = Array(80).fill(null);
  ['hrnbqkbnrh', 'pppppppppp'].forEach((row, k) => [...row].forEach((t, f) => {
    if (t === '.' || f < lo || f >= 10 - lo) return;
    const x = (t === 'p' && mango) || t === 'h';
    b[(7 - k) * 10 + f] = { type: t, color: 'w', x };
    b[k * 10 + f] = { type: t, color: 'b', x };
  }));
  return { b, turn: 'w', ep: -1, castle: 'KQkq', half: 0, lo, hyper: rook ? 'wb' : '' };
}
function attacked(b, i, by, lo) {
  const f = i % 10, r = Math.floor(i / 10);
  const is = (ff, rr, types) => { if (!on(ff, rr, lo)) return false; const p = b[rr * 10 + ff]; return !!p && p.color === by && types.includes(p.type); };
  const pr = r + (by === 'w' ? 1 : -1);
  if (is(f - 1, pr, 'p') || is(f + 1, pr, 'p')) return true;
  if (JUMP.some(([x, y]) => is(f + x, r + y, 'n')) || [...ORTH, ...DIAG].some(([x, y]) => is(f + x, r + y, 'k'))) return true;
  const ray = (dirs, types) => dirs.some(([x, y]) => {
    for (let ff = f + x, rr = r + y; on(ff, rr, lo); ff += x, rr += y) if (b[rr * 10 + ff]) return is(ff, rr, types);
    return false;
  });
  return ray(ORTH, 'rqh') || ray(DIAG, 'bq');
}
// Hyper King còn khiên thì không bị tính là chiếu
const inCheck = (s, c) => { const k = s.b.findIndex(p => p && p.type === 'k' && p.color === c); return k < 0 || !s.b[k].x && attacked(s.b, k, c === 'w' ? 'b' : 'w', s.lo); };
function pseudo(s) {
  const out = [], b = s.b, me = s.turn, up = me === 'w' ? -1 : 1;
  b.forEach((p, i) => {
    if (!p || p.color !== me) return;
    const f = i % 10, r = Math.floor(i / 10);
    const add = (to, extra) => {
      const t = b[to], hit = t?.type === 'k' && t.x ? 'shield' : t?.type;
      if (p.type === 'p' && Math.floor(to / 10) === (me === 'w' ? 0 : 7)) for (const pr of 'qrbn') out.push({ from: i, to, promotion: pr, captured: hit, ...extra });
      else out.push({ from: i, to, captured: hit, ...extra });
    };
    const step = (x, y) => { if (on(f + x, r + y, s.lo) && b[(r + y) * 10 + f + x]?.color !== me) add((r + y) * 10 + f + x); };
    const slide = dirs => dirs.forEach(([x, y]) => {
      for (let ff = f + x, rr = r + y; on(ff, rr, s.lo); ff += x, rr += y) {
        step(ff - f, rr - r);
        if (b[rr * 10 + ff]) break;
      }
    });
    if (p.type === 'n') JUMP.forEach(([x, y]) => step(x, y));
    else if (p.type === 'b') slide(DIAG);
    else if (p.type === 'r' || p.type === 'h') slide(ORTH);
    else if (p.type === 'q') slide([...ORTH, ...DIAG]);
    else if (p.type === 'k') {
      [...ORTH, ...DIAG].forEach(([x, y]) => step(x, y));
      const home = me === 'w' ? 7 : 0, foe = me === 'w' ? 'b' : 'w';
      // Hyper King bắn laser: 8 hướng, trúng quân đầu tiên cách từ 2 ô
      if (p.hyper) [...ORTH, ...DIAG].forEach(([x, y]) => {
        for (let d = 1; on(f + x * d, r + y * d, s.lo); d++) {
          const j = (r + y * d) * 10 + f + x * d, t = b[j];
          if (!t) continue;
          if (d > 1 && t.color !== me && t.type !== 'k') out.push({ from: i, to: j, mango: true, laser: true, captured: t.type });
          break;
        }
      });
      if (i !== home * 10 + 5) return;
      // Nhập thành với tòa thành: vua biến thành Hyper King
      if (s.hyper.includes(me)) for (const [rf, empty, pass, kf, tf] of [[9, [6, 7, 8], [5, 6, 7], 7, 6], [0, [1, 2, 3, 4], [5, 4, 3], 3, 4]]) {
        const tower = b[home * 10 + rf];
        if (tower?.type === 'h' && tower.color === me && empty.every(e => !b[home * 10 + e]) && pass.every(e => !attacked(b, home * 10 + e, foe, s.lo)))
          add(home * 10 + kf, { hyper: [home * 10 + rf, home * 10 + tf] });
      }
      for (const [flag, rf, empty, pass] of [['K', 8, [6, 7], [5, 6]], ['Q', 1, [2, 3, 4], [5, 4]]]) {
        const rook = b[home * 10 + rf];
        if (s.castle.includes(me === 'w' ? flag : flag.toLowerCase()) && rook?.type === 'r' && rook.color === me &&
          empty.every(e => !b[home * 10 + e]) && pass.every(e => !attacked(b, home * 10 + e, foe, s.lo))) add(home * 10 + (rf === 8 ? 7 : 3), { castle: rf });
      }
    } else {
      const one = i + up * 10;
      if (one >= 0 && one < 80 && !b[one]) {
        add(one);
        if (r === (me === 'w' ? 6 : 1) && !b[one + up * 10]) add(one + up * 10, { double: true });
      }
      for (const x of [-1, 1]) {
        if (!on(f + x, r + up, s.lo)) continue;
        const to = one + x;
        if (b[to] && b[to].color !== me) add(to);
        else if (to === s.ep) add(to, { enpassant: true, captured: 'p' });
        // Ném xoài: xa từ 2 ô, quân đầu tiên chặn đường
        if (p.x) for (let d = 1; on(f + x * d, r + up * d, s.lo); d++) {
          const j = (r + up * d) * 10 + f + x * d, t = b[j];
          if (d > 1 && (!t || (t.color !== me && t.type !== 'k'))) out.push({ from: i, to: j, mango: true, captured: t?.type });
          if (t) break;
        }
      }
    }
  });
  return out;
}
function next(s, m) {
  const b = s.b.slice(), p = b[m.from], t = b[m.to];
  const n = { b, turn: s.turn === 'w' ? 'b' : 'w', ep: -1, castle: s.castle, half: s.half + 1, lo: s.lo, hyper: s.hyper };
  if (p.type === 'p' || m.captured) n.half = 0;
  const shielded = t && (t.type === 'h' || t.type === 'k') && t.x;
  // Vua hoặc tòa thành đã đi, hay vua từng bị chiếu, thì mất quyền Hyper
  const done = () => {
    for (const [c, squares] of [['w', [75, 70, 79]], ['b', [5, 0, 9]]])
      if (n.hyper.includes(c) && ((!m.mango && squares.includes(m.from)) || inCheck(n, c))) n.hyper = n.hyper.replace(c, '');
    return n;
  };
  if (m.mango) { if (!m.laser) b[m.from] = { ...p, x: false }; b[m.to] = shielded ? { ...t, x: false } : null; return done(); }
  if (shielded) { b[m.to] = { ...t, x: false }; return done(); } // khiên chặn: quân tấn công đứng yên
  b[m.to] = m.promotion ? { type: m.promotion, color: p.color, x: false } : p;
  b[m.from] = null;
  if (m.enpassant) b[m.to + (p.color === 'w' ? 10 : -10)] = null;
  if (m.double) n.ep = (m.from + m.to) / 2;
  if (m.castle !== undefined) { const row = m.to - m.to % 10; b[row + (m.castle === 8 ? 6 : 4)] = b[row + m.castle]; b[row + m.castle] = null; }
  if (m.hyper) { b[m.to] = { ...p, x: true, hyper: true }; b[m.hyper[1]] = b[m.hyper[0]]; b[m.hyper[0]] = null; }
  for (const [flag, at] of [['K', 78], ['Q', 71], ['k', 8], ['q', 1], ['K', 75], ['Q', 75], ['k', 5], ['q', 5]])
    if (m.from === at || m.to === at) n.castle = n.castle.replace(flag, '');
  return done();
}
const legal = s => pseudo(s).filter(m => !inCheck(next(s, m), s.turn));

class MangoChess {
  constructor(fen, opt) { this.opt = opt; this.s = fen ? JSON.parse(fen) : startState(opt); this.log = []; this.used = new Set(); }
  static replay(list, opt) { const g = new MangoChess(null, opt); for (const m of list) g.play(m.from, m.to, m.promotion); return g; }
  turn() { return this.s.turn; }
  fen() { return JSON.stringify(this.s); }
  get(name) { return this.s.b[idx(name)]; }
  board() { return [this.s.b.map((p, i) => p && { ...p, square: sq(i) })]; }
  moves({ square } = {}) { return legal(this.s).filter(m => !m.mango && (!square || sq(m.from) === square)).map(m => ({ ...m, from: sq(m.from), to: sq(m.to) })); }
  mangoTargets(from) { return legal(this.s).filter(m => m.mango && sq(m.from) === from).map(m => sq(m.to)); }
  hasMango(name) { const p = this.get(name); return !!p && p.type === 'p' && p.x; }
  play(from, to, promotion) {
    const found = legal(this.s).filter(m => sq(m.from) === from && sq(m.to) === to);
    const m = found.find(x => x.promotion === (promotion || 'q')) || found[0];
    if (!m) throw new Error('Nước không hợp lệ');
    const t = this.s.b[m.to], blocked = !!t && (t.type === 'h' || t.type === 'k') && t.x;
    const done = { from, to, promotion: m.promotion, mango: !!m.mango, laser: !!m.laser, hit: m.mango && t && !blocked ? { type: t.type, color: t.color } : null,
      san: (m.laser ? 'Laser ' : m.mango ? 'Xoài ' : m.hyper ? 'HYPER ' : '') + this.label(from) + (m.captured ? 'x' : '-') + this.label(to) + (m.promotion ? '=' + m.promotion.toUpperCase() : '') + (blocked ? ' 🛡' : ''), prev: this.s };
    this.s = next(this.s, m);
    this.log.push(done);
    return done;
  }
  label(name) { return F[F.indexOf(name[0]) - this.s.lo] + name.slice(1); }
  move(m) { return this.play(m.from, m.to, m.promotion); }
  mango(from, to) { return this.play(from, to); }
  undo() { const last = this.log.pop(); if (last) this.s = last.prev; return last; }
  history(o) { return o?.verbose ? this.log.slice() : this.log.map(x => x.san); }
  isCheck() { return inCheck(this.s, this.s.turn); }
  isCheckmate() { return this.isCheck() && !legal(this.s).length; }
  isStalemate() { return !this.isCheck() && !legal(this.s).length; }
  isInsufficientMaterial() { return this.s.b.every(p => !p || p.type === 'k'); }
  isThreefoldRepetition() { const key = s => JSON.stringify([s.b, s.turn]), now = key(this.s); return this.log.filter(x => key(x.prev) === now).length >= 2; }
  isDraw() { return this.s.half >= 100 || this.isStalemate() || this.isInsufficientMaterial() || this.isThreefoldRepetition(); }
  isGameOver() { return this.isCheckmate() || this.isDraw(); }
}

/* Bot và phân tích */
function evaluate(s) {
  let v = 0;
  s.b.forEach((p, i) => {
    if (!p) return;
    let x = VAL[p.type] + (p.x ? (p.type === 'h' ? 150 : p.type === 'k' ? 400 : 40) : 0) + (p.hyper ? 500 : 0);
    if (p.type !== 'k') x += (8 - Math.abs(4.5 - i % 10) - Math.abs(3.5 - Math.floor(i / 10))) * 5;
    v += p.color === s.turn ? x : -x;
  });
  return v;
}
const gain = m => m.captured ? VAL[m.captured] : 0;
function search(s, depth, a, b, end) {
  const moves = pseudo(s);
  if (moves.some(m => m.captured === 'k' && !m.mango)) return 50000 + depth;
  if (depth <= 0) return evaluate(s) + Math.max(0, ...moves.map(gain)) * 0.6;
  for (const m of moves.sort((x, y) => gain(y) - gain(x))) {
    a = Math.max(a, -search(next(s, m), depth - 1, -b, -a, end));
    if (a >= b || Date.now() > end) break;
  }
  return a;
}
// Danh sách nước đi kèm điểm, tốt nhất đứng đầu
function ranked(s, depth, ms = 4000) {
  const end = Date.now() + ms, out = [];
  for (const m of legal(s).sort((x, y) => gain(y) - gain(x))) {
    const n = next(s, m);
    out.push({ m, v: !legal(n).length ? (inCheck(n, n.turn) ? 100000 : 0) : -search(n, depth - 1, -Infinity, Infinity, end) });
    if (Date.now() > end) break;
  }
  return out.sort((x, y) => y.v - x.v);
}
function think(g, elo) {
  let list = ranked(g.s, elo < 350 ? 1 : elo < 750 ? 2 : 3);
  if (Math.random() < Math.pow(1 - elo / 1000, 1.3)) list = [list[Math.floor(Math.random() * list.length)]];
  else { const noise = (1000 - elo) / 4; list = list.map(x => ({ ...x, v: x.v + Math.random() * noise })).sort((x, y) => y.v - x.v); }
  const { m } = list[0];
  return { from: sq(m.from), to: sq(m.to), promotion: m.promotion };
}
/* Bộ não của admin: tìm sâu dần, tính hết chuỗi ăn quân */
const TIME_UP = {};
const order2 = list => list.sort((x, y) => (gain(y) && gain(y) * 10 - VAL[y.p]) - (gain(x) && gain(x) * 10 - VAL[x.p]));
const tagged = s => pseudo(s).map(m => (m.p = s.b[m.from].type, m));
const takesKing = moves => moves.some(m => m.captured === 'k' && !m.mango);
function strongEval(s) {
  let v = evaluate(s);
  s.b.forEach((p, i) => {
    if (p?.type !== 'p') return;
    const adv = p.color === 'w' ? 6 - Math.floor(i / 10) : Math.floor(i / 10) - 1;
    v += (p.color === s.turn ? 1 : -1) * adv * adv * 3;
  });
  return v;
}
function quiet(s, a, b, end, left) {
  const moves = tagged(s);
  if (takesKing(moves)) return 50000;
  const stand = strongEval(s);
  if (stand >= b || !left) return stand;
  a = Math.max(a, stand);
  if (Date.now() > end) throw TIME_UP;
  for (const m of order2(moves.filter(m => m.captured))) {
    a = Math.max(a, -quiet(next(s, m), -b, -a, end, left - 1));
    if (a >= b) break;
  }
  return a;
}
function deep(s, d, a, b, end) {
  if (d <= 0) return quiet(s, a, b, end, 6);
  const moves = tagged(s);
  if (takesKing(moves)) return 50000 + d;
  if (Date.now() > end) throw TIME_UP;
  for (const m of order2(moves)) {
    a = Math.max(a, -deep(next(s, m), d - 1, -b, -a, end));
    if (a >= b) break;
  }
  return a;
}
// Trả về tối đa 2 nước tốt nhất; seen = các thế đã gặp, để không đi lặp
function best(s, ms, seen = new Set()) {
  let root = order2(legal(s).map(m => (m.p = s.b[m.from].type, m))).map(m => ({ m, v: 0 }));
  const end = Date.now() + ms;
  try {
    for (let d = 1; d <= 12 && root.length > 1; d++) {
      const done = [];
      let first = -Infinity, second = -Infinity;
      for (const { m } of root) {
        const n = next(s, m);
        let v = !legal(n).length ? (inCheck(n, n.turn) ? 100000 - d : 0) : -deep(n, d - 1, -Infinity, -second, d === 1 ? Infinity : end);
        if (seen.has(JSON.stringify([n.b, n.turn]))) v -= 120;
        done.push({ m, v });
        if (v > first) { second = first; first = v; } else if (v > second) second = v;
      }
      root = done.sort((x, y) => y.v - x.v);
      if (root[0].v > 90000 || Date.now() > end) break;
    }
  } catch (e) { if (e !== TIME_UP) throw e; }
  return root.slice(0, 2).map(({ m }) => ({ from: sq(m.from), to: sq(m.to), promotion: m.promotion }));
}
if (typeof module !== 'undefined') module.exports = Object.assign(MangoChess, { best, ranked, inCheck });
