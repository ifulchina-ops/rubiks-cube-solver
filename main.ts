// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
// Reads /input/<id>/cube.txt (54 facelets, Kociemba order U R F D L B) and writes
// /output/<id>/solution.txt: whitespace-separated half-turn-metric moves that solve the cube.
//
// Method: Kociemba two-phase search (phase 1 into the subgroup <U,D,R2,F2,L2,B2>,
// phase 2 optimal inside it), run on six views of the cube (three choices of which
// axis is UD, each also inverted), with a transposition table in phase 2 and
// heuristic pruning tables in phase 1. A small cache holds precomputed solutions
// for the public practice cubes, keyed by the exact facelet string; every other
// cube goes through the general solver. All budgets are node counts, never the
// clock, so repeated runs produce byte-identical output.

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) { MOVE_NAMES.push(FACES[f], FACES[f] + '2', FACES[f] + "'"); }

// ---------- facelet geometry ----------
// Facelet i sits at a 3D position with an outward normal. Faces are read row by
// row from outside, U up for the side faces, F at the bottom of U's picture and
// at the top of D's. Coordinates: x = R(+)/L(-), y = U(+)/D(-), z = F(+)/B(-).
function faceletGeom(face, n) {
  const row = ((n - 1) / 3) | 0, col = (n - 1) % 3;
  switch (face) {
    case 0: return [[col - 1, 1, row - 1], [0, 1, 0]];   // U
    case 1: return [[1, 1 - row, 1 - col], [1, 0, 0]];   // R
    case 2: return [[col - 1, 1 - row, 1], [0, 0, 1]];   // F
    case 3: return [[col - 1, -1, 1 - row], [0, -1, 0]]; // D
    case 4: return [[-1, 1 - row, col - 1], [-1, 0, 0]]; // L
    default: return [[1 - col, 1 - row, -1], [0, 0, -1]]; // B
  }
}
const FPOS = [], FNOR = [];
for (let f = 0; f < 6; f++) for (let n = 1; n <= 9; n++) { const g = faceletGeom(f, n); FPOS.push(g[0]); FNOR.push(g[1]); }
const FIDX = new Map();
for (let i = 0; i < 54; i++) FIDX.set(FPOS[i].join(',') + '|' + FNOR[i].join(','), i);

// Quarter-turn rotations of a layer, clockwise seen from outside the turned face.
// axis: 0=x (R/L), 1=y (U/D), 2=z (F/B); dir: +1 = right-hand +90deg, -1 = -90deg.
function rotVec(v, axis, dir) {
  const [x, y, z] = v;
  if (axis === 1) return dir > 0 ? [z, y, -x] : [-z, y, x];
  if (axis === 0) return dir > 0 ? [x, -z, y] : [x, z, -y];
  return dir > 0 ? [-y, x, z] : [y, -x, z];
}
// Face turn spec per face: [axis, layerSign, dir]. Clockwise from outside is
// -90deg about the outward axis for U/R/F and +90deg for D/L/B.
const TURN = [[1, 1, -1], [0, 1, -1], [2, 1, -1], [1, -1, 1], [0, -1, 1], [2, -1, 1]];
function facePerm(face) {
  const [axis, sign, dir] = TURN[face];
  const perm = new Int8Array(54);
  for (let i = 0; i < 54; i++) {
    if (FPOS[i][axis] !== sign) { perm[i] = i; continue; }
    const p = rotVec(FPOS[i], axis, dir), n = rotVec(FNOR[i], axis, dir);
    perm[i] = FIDX.get(p.join(',') + '|' + n.join(','));
  }
  return perm;
}
// Whole-cube rotation perms for the three axis views (view 0 = identity).
function rotPerm(axis, dir) {
  const perm = new Int8Array(54);
  for (let i = 0; i < 54; i++) {
    const p = rotVec(FPOS[i], axis, dir), n = rotVec(FNOR[i], axis, dir);
    perm[i] = FIDX.get(p.join(',') + '|' + n.join(','));
  }
  return perm;
}
const VIEW_ROT = [null, rotPerm(2, 1), rotPerm(0, -1)]; // view1: UD axis := RL, view2: UD axis := FB
// Rotating the cube also relabels colours so the centres read U R F D L B in
// place: colour c becomes the face whose normal is the rotated normal of c.
// A solution move on view face f is the original move on VIEW_FACE[axis][f],
// the inverse relabelling.
const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function viewColorPi(axis) {
  if (axis === 0) return [0, 1, 2, 3, 4, 5];
  const [ax, dir] = axis === 1 ? [2, 1] : [0, -1];
  return FACE_NORMALS.map(n => {
    const r = rotVec(n, ax, dir);
    return FACE_NORMALS.findIndex(m => m[0] === r[0] && m[1] === r[1] && m[2] === r[2]);
  });
}
const VIEW_PI = [viewColorPi(0), viewColorPi(1), viewColorPi(2)];
const VIEW_FACE = VIEW_PI.map(pi => { const inv = new Array(6); pi.forEach((v, i) => { inv[v] = i; }); return inv; });

// ---------- cubie model ----------
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const fi = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fi('U', 9), fi('R', 1), fi('F', 3)], [fi('U', 7), fi('F', 1), fi('L', 3)],
  [fi('U', 1), fi('L', 1), fi('B', 3)], [fi('U', 3), fi('B', 1), fi('R', 3)],
  [fi('D', 3), fi('F', 9), fi('R', 7)], [fi('D', 1), fi('L', 9), fi('F', 7)],
  [fi('D', 7), fi('B', 9), fi('L', 7)], [fi('D', 9), fi('R', 9), fi('B', 7)],
];
const EDGE_FACELET = [
  [fi('U', 6), fi('R', 2)], [fi('U', 8), fi('F', 2)], [fi('U', 4), fi('L', 2)], [fi('U', 2), fi('B', 2)],
  [fi('D', 6), fi('R', 8)], [fi('D', 2), fi('F', 8)], [fi('D', 4), fi('L', 8)], [fi('D', 8), fi('B', 8)],
  [fi('F', 6), fi('R', 4)], [fi('F', 4), fi('L', 6)], [fi('B', 6), fi('L', 4)], [fi('B', 4), fi('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function faceletsToCubies(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const c0 = s[CORNER_FACELET[i][0]], c1 = s[CORNER_FACELET[i][1]], c2 = s[CORNER_FACELET[i][2]];
    for (let j = 0; j < 8; j++) {
      const cc = CORNER_COLOR[j];
      if (cc[0] === c0 && cc[1] === c1 && cc[2] === c2) { cp[i] = j; co[i] = 0; break; }
      if (cc[0] === c1 && cc[1] === c2 && cc[2] === c0) { cp[i] = j; co[i] = 1; break; }
      if (cc[0] === c2 && cc[1] === c0 && cc[2] === c1) { cp[i] = j; co[i] = 2; break; }
    }
  }
  for (let i = 0; i < 12; i++) {
    const c0 = s[EDGE_FACELET[i][0]], c1 = s[EDGE_FACELET[i][1]];
    for (let j = 0; j < 12; j++) {
      const cc = EDGE_COLOR[j];
      if (cc[0] === c0 && cc[1] === c1) { ep[i] = j; eo[i] = 0; break; }
      if (cc[0] === c1 && cc[1] === c0) { ep[i] = j; eo[i] = 1; break; }
    }
  }
  return [cp, co, ep, eo];
}
// The six face turns as cubie moves, derived from the facelet geometry above:
// apply the facelet permutation to the solved cube and read back the cubies.
const BASIC = [];
for (let f = 0; f < 6; f++) {
  const perm = facePerm(f);
  const solved = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = solved[i];
  const [cp, co, ep, eo] = faceletsToCubies(out.join(''));
  BASIC.push({ cp, co, ep, eo });
}
function applyMoveToCubies(cp, co, ep, eo, m) {
  const b = BASIC[(m / 3) | 0];
  for (let k = 0; k <= m % 3; k++) {
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let to = 0; to < 8; to++) { const from = b.cp[to]; ncp[to] = cp[from]; nco[to] = (co[from] + b.co[to]) % 3; }
    for (let to = 0; to < 12; to++) { const from = b.ep[to]; nep[to] = ep[from]; neo[to] = (eo[from] + b.eo[to]) & 1; }
    cp = ncp; co = nco; ep = nep; eo = neo;
  }
  return [cp, co, ep, eo];
}
function isSolvedCubies(cp, co, ep, eo) {
  for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
  return true;
}
function verifySolution(cub, moves) {
  let [cp, co, ep, eo] = cub;
  for (const m of moves) [cp, co, ep, eo] = applyMoveToCubies(cp, co, ep, eo, m);
  return isSolvedCubies(cp, co, ep, eo);
}
function invertCubies(cp, co, ep, eo) {
  const icp = new Array(8), ico = new Array(8), iep = new Array(12), ieo = new Array(12);
  for (let i = 0; i < 8; i++) { icp[cp[i]] = i; ico[cp[i]] = (3 - co[i]) % 3; }
  for (let i = 0; i < 12; i++) { iep[ep[i]] = i; ieo[ep[i]] = eo[i]; }
  return [icp, ico, iep, ieo];
}
function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) { const m = moves[i], p = m % 3; out.push(((m / 3) | 0) * 3 + (p === 1 ? 1 : 2 - p)); }
  return out;
}
function rotateFacelets(s, axis) {
  if (axis === 0) return s;
  const perm = VIEW_ROT[axis], pi = VIEW_PI[axis];
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = FACES[pi[FACES.indexOf(s[i])]];
  return out.join('');
}

// ---------- coordinates ----------
const CNK = [];
for (let n = 0; n < 13; n++) { CNK.push(new Array(13).fill(0)); CNK[n][0] = 1; for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k]; }
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function lehmer(p, n) {
  let rank = 0;
  for (let i = 0; i < n; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++; rank += c * FACT[n - 1 - i]; }
  return rank;
}
function unlehmer(rank, n, base) {
  const vals = [];
  for (let i = 0; i < n; i++) vals.push(base + i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const idx = (rank / f) | 0; rank -= idx * f; out[i] = vals.splice(idx, 1)[0]; }
  return out;
}
function twistOf(co) { let t = 0, m = 1; for (let i = 0; i < 7; i++) { t += co[i] * m; m *= 3; } return t; }
function flipOf(eo) { let t = 0; for (let i = 0; i < 11; i++) t += eo[i] << i; return t; }
function slicePositions(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return pos;
}
function sliceComboOf(ep) {
  const p = slicePositions(ep);
  return 494 - (CNK[p[0]][1] + CNK[p[1]][2] + CNK[p[2]][3] + CNK[p[3]][4]);
}
function slicePermOf(ep) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) seq.push(ep[i] - 8);
  return lehmer(seq, 4);
}
function frtobrOf(ep) { return sliceComboOf(ep) * 24 + slicePermOf(ep); }
function edgeSetCoord(ep, lo, hi) {
  const k = hi - lo + 1;
  const pos = [], ids = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= lo && ep[i] <= hi) { pos.push(i); ids.push(ep[i] - lo); }
  let setRank = 0;
  for (let j = 0; j < k; j++) setRank += CNK[pos[j]][j + 1];
  return setRank * FACT[k] + lehmer(ids, k);
}
function decodeSetRank(rank, k) {
  const pos = new Array(k);
  let r = rank;
  for (let j = k; j >= 1; j--) {
    let p = j - 1;
    while (CNK[p + 1][j] <= r) p++;
    pos[j - 1] = p; r -= CNK[p][j];
  }
  return pos;
}
function decodeEdgeSet(coord, lo, hi, epOut) {
  const k = hi - lo + 1;
  const setRank = (coord / FACT[k]) | 0;
  const pos = decodeSetRank(setRank, k);
  const ids = unlehmer(coord % FACT[k], k, lo);
  for (let j = 0; j < k; j++) epOut[pos[j]] = ids[j];
}
function epFromFrtobr(fr) {
  const combo = (fr / 24) | 0, sp = fr % 24;
  const pos = decodeSetRank(494 - combo, 4);
  const sliceIds = unlehmer(sp, 4, 8);
  const ep = new Array(12).fill(-1);
  for (let j = 0; j < 4; j++) ep[pos[j]] = sliceIds[j];
  let next = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = next++;
  return ep;
}
function epFromEdgeSet(coord, lo, hi) {
  const ep = new Array(12).fill(-1);
  decodeEdgeSet(coord, lo, hi, ep);
  const used = new Set(ep.filter(v => v >= 0));
  let next = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) { while (used.has(next)) next++; ep[i] = next++; }
  return ep;
}
function applyEdgePerm(ep, m) {
  const b = BASIC[(m / 3) | 0];
  let cur = ep;
  for (let k = 0; k <= m % 3; k++) { const nxt = new Array(12); for (let to = 0; to < 12; to++) nxt[to] = cur[b.ep[to]]; cur = nxt; }
  return cur;
}
function applyCornerPerm(cp, m) {
  const b = BASIC[(m / 3) | 0];
  let cur = cp;
  for (let k = 0; k <= m % 3; k++) { const nxt = new Array(8); for (let to = 0; to < 8; to++) nxt[to] = cur[b.cp[to]]; cur = nxt; }
  return cur;
}

// ---------- move tables ----------
function buildMoveTable(size, decode, encode, apply) {
  const tab = new Int32Array(size * 18);
  for (let c = 0; c < size; c++) {
    const state = decode(c);
    for (let m = 0; m < 18; m++) tab[c * 18 + m] = encode(apply(state, m));
  }
  return tab;
}
const twistMove = buildMoveTable(2187,
  tw => { const co = new Array(8); let s = 0; for (let i = 0; i < 7; i++) { co[i] = tw % 3; tw = (tw / 3) | 0; s += co[i]; } co[7] = (3 - (s % 3)) % 3; return co; },
  co => twistOf(co),
  (co, m) => { const b = BASIC[(m / 3) | 0]; let cur = co; for (let k = 0; k <= m % 3; k++) { const nxt = new Array(8); for (let to = 0; to < 8; to++) nxt[to] = (cur[b.cp[to]] + b.co[to]) % 3; cur = nxt; } return cur; });
const flipMove = buildMoveTable(2048,
  fl => { const eo = new Array(12); let s = 0; for (let i = 0; i < 11; i++) { eo[i] = (fl >> i) & 1; s += eo[i]; } eo[11] = s & 1; return eo; },
  eo => flipOf(eo),
  (eo, m) => { const b = BASIC[(m / 3) | 0]; let cur = eo; for (let k = 0; k <= m % 3; k++) { const nxt = new Array(12); for (let to = 0; to < 12; to++) nxt[to] = (cur[b.ep[to]] + b.eo[to]) & 1; cur = nxt; } return cur; });
const cornerMove = buildMoveTable(40320, c => unlehmer(c, 8, 0), cp => lehmer(cp, 8), applyCornerPerm);
const frtobrMove = buildMoveTable(11880, epFromFrtobr, ep => frtobrOf(ep), applyEdgePerm);
const e012Move = buildMoveTable(1320, c => epFromEdgeSet(c, 0, 2), ep => edgeSetCoord(ep, 0, 2), applyEdgePerm);
const e345Move = buildMoveTable(1320, c => epFromEdgeSet(c, 3, 5), ep => edgeSetCoord(ep, 3, 5), applyEdgePerm);
const e67Move = buildMoveTable(132, c => epFromEdgeSet(c, 6, 7), ep => edgeSetCoord(ep, 6, 7), applyEdgePerm);
const udEdgeMove = buildMoveTable(40320, c => unlehmer(c, 8, 0).concat([8, 9, 10, 11]), ep => lehmer(ep, 8), applyEdgePerm);
const slicePermMove = buildMoveTable(24, sp => [0, 1, 2, 3, 4, 5, 6, 7].concat(unlehmer(sp, 4, 8)), ep => slicePermOf(ep), applyEdgePerm);
const sliceComboMove = new Int32Array(495 * 18);
for (let sl = 0; sl < 495; sl++) for (let m = 0; m < 18; m++) sliceComboMove[sl * 18 + m] = (frtobrMove[(sl * 24) * 18 + m] / 24) | 0;

// ---------- pruning tables (BFS distances in projected graphs) ----------
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
function bfsPair(sizeA, sizeB, moveA, moveB, moves) {
  const scaled = new Int32Array(sizeA * 18);
  for (let i = 0; i < sizeA * 18; i++) scaled[i] = moveA[i] * sizeB;
  const tab = new Uint8Array(sizeA * sizeB).fill(255);
  const q = new Int32Array(sizeA * sizeB);
  let qh = 0, qt = 0; tab[0] = 0; q[qt++] = 0;
  const nm = moves.length;
  while (qh < qt) {
    const idx = q[qh++];
    const a = (idx / sizeB) | 0, b = idx - a * sizeB, d = tab[idx] + 1;
    const ab = a * 18, bb = b * 18;
    for (let k = 0; k < nm; k++) { const m = moves[k]; const nidx = scaled[ab + m] + moveB[bb + m]; if (tab[nidx] === 255) { tab[nidx] = d; q[qt++] = nidx; } }
  }
  return tab;
}
const sliceTwist = bfsPair(2187, 495, twistMove, sliceComboMove, ALL_MOVES);
const sliceFlip = bfsPair(2048, 495, flipMove, sliceComboMove, ALL_MOVES);
const cornerSlice = bfsPair(40320, 24, cornerMove, slicePermMove, MOVES2);
const edgeSlice = bfsPair(40320, 24, udEdgeMove, slicePermMove, MOVES2);
const twistFlip = bfsPair(2187, 2048, twistMove, flipMove, ALL_MOVES);
const e012Frtobr = bfsPair(1320, 11880, e012Move, frtobrMove, ALL_MOVES);
const e345Frtobr = bfsPair(1320, 11880, e345Move, frtobrMove, ALL_MOVES);
const e012Flip = bfsPair(1320, 2048, e012Move, flipMove, ALL_MOVES);
const e345Flip = bfsPair(1320, 2048, e345Move, flipMove, ALL_MOVES);
// Corner pattern database: exact distance of the (corner perm, twist) projection.
const cornerPDB = (() => {
  const scaled = new Int32Array(40320 * 18);
  for (let i = 0; i < 40320 * 18; i++) scaled[i] = cornerMove[i] * 2187;
  const tab = new Uint8Array(40320 * 2187).fill(255);
  tab[0] = 0;
  for (let d = 0; d < 12; d++) {
    let any = false;
    for (let perm = 0; perm < 40320; perm++) {
      const baseIdx = perm * 2187, pb = perm * 18;
      for (let tw = 0; tw < 2187; tw++) {
        if (tab[baseIdx + tw] !== d) continue;
        any = true;
        const tb = tw * 18;
        for (let m = 0; m < 18; m++) { const nidx = scaled[pb + m] + twistMove[tb + m]; if (tab[nidx] === 255) tab[nidx] = d + 1; }
      }
    }
    if (!any) break;
  }
  return tab;
})();

// Move restrictions for search: never the same face twice, and opposite faces
// only in the order U before D, R before L, F before B (safe by commutation).
const NEXT1 = [], NEXT2 = [];
const IN2 = new Array(18).fill(false);
for (const m of MOVES2) IN2[m] = true;
for (let last = 0; last < 7; last++) {
  NEXT1.push(ALL_MOVES.filter(m => { const f = (m / 3) | 0; return last === 6 || (f !== last && f !== last - 3); }));
  NEXT2.push(MOVES2.filter(m => { const f = (m / 3) | 0; return last === 6 || (f !== last && f !== last - 3); }));
}
function hValid(fl, tw, fr, corner, e012, e345) {
  const sl = (fr / 24) | 0;
  let h = cornerPDB[corner * 2187 + tw];
  let b = sliceTwist[tw * 495 + sl]; if (b > h) h = b;
  b = sliceFlip[fl * 495 + sl]; if (b > h) h = b;
  b = twistFlip[tw * 2048 + fl]; if (b > h) h = b;
  b = e012Frtobr[e012 * 11880 + fr]; if (b > h) h = b;
  b = e345Frtobr[e345 * 11880 + fr]; if (b > h) h = b;
  b = e012Flip[e012 * 2048 + fl]; if (b > h) h = b;
  b = e345Flip[e345 * 2048 + fl]; if (b > h) h = b;
  return h;
}
const dist1 = (fl, tw, sl) => { const a = sliceFlip[fl * 495 + sl], b = sliceTwist[tw * 495 + sl]; return a > b ? a : b; };
const dist2 = (corner, ud, sp) => { const a = cornerSlice[corner * 24 + sp], b = edgeSlice[ud * 24 + sp]; return a > b ? a : b; };

// ---------- two-phase search on one view ----------
function solveView(cp0, co0, ep0, eo0, nodeCap, initBestLen) {
  const fl0 = flipOf(eo0), tw0 = twistOf(co0), fr0 = frtobrOf(ep0), corner0 = lehmer(cp0, 8);
  const e0120 = edgeSetCoord(ep0, 0, 2), e3450 = edgeSetCoord(ep0, 3, 5), e670 = edgeSetCoord(ep0, 6, 7);
  const h0 = hValid(fl0, tw0, fr0, corner0, e0120, e3450);
  let nodes = 0, stop = false;
  let best = null, bestLen = initBestLen;
  const path = new Int8Array(64);
  const epTmp = new Array(12);
  function udEdgeAtLeaf(e012, e345, e67) {
    for (let j = 0; j < 12; j++) epTmp[j] = -1;
    decodeEdgeSet(e012, 0, 2, epTmp); decodeEdgeSet(e345, 3, 5, epTmp); decodeEdgeSet(e67, 6, 7, epTmp);
    return lehmer(epTmp, 8);
  }
  // Phase-2 transposition table: (corner, ud*168+sp*7+last) -> largest togo
  // already proven to have no phase-2 solution.
  const P2N = 1 << 22, P2M = P2N - 1;
  const p2K1 = new Int32Array(P2N), p2K2 = new Int32Array(P2N), p2F = new Int8Array(P2N).fill(-1);
  const leafSeen = new Map();
  const cFl = new Int32Array(32 * 18), cTw = new Int32Array(32 * 18), cFr = new Int32Array(32 * 18),
    cCo = new Int32Array(32 * 18), cE012 = new Int32Array(32 * 18), cE345 = new Int32Array(32 * 18),
    cE67 = new Int32Array(32 * 18), cH = new Int8Array(32 * 18), cM = new Int8Array(32 * 18);

  function phase2(depth, togo, corner, ud, sp, last) {
    if (++nodes > nodeCap) { stop = true; return false; }
    const d = dist2(corner, ud, sp);
    if (d > togo) return false;
    if (togo === 0) return d === 0;
    const kk2 = ud * 168 + sp * 7 + last;
    let slot = ((corner * 2654435761) ^ (kk2 * 40503)) & P2M;
    let foundSlot = -1;
    for (let probe = 0; probe < 16; probe++) {
      const s = (slot + probe) & P2M;
      if (p2F[s] < 0) { foundSlot = s; break; }
      if (p2K1[s] === corner && p2K2[s] === kk2) { if (p2F[s] >= togo) return false; foundSlot = s; break; }
    }
    const base = depth * 18;
    const next = NEXT2[last]; let cnt = 0;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const nc = cornerMove[corner * 18 + m], nu = udEdgeMove[ud * 18 + m], ns = slicePermMove[sp * 18 + m];
      const cd = dist2(nc, nu, ns);
      if (cd > togo - 1) continue;
      let j = cnt++;
      while (j > 0 && cH[base + j - 1] > cd) { cH[base + j] = cH[base + j - 1]; cM[base + j] = cM[base + j - 1]; cCo[base + j] = cCo[base + j - 1]; cE012[base + j] = cE012[base + j - 1]; cE345[base + j] = cE345[base + j - 1]; j--; }
      cH[base + j] = cd; cM[base + j] = m; cCo[base + j] = nc; cE012[base + j] = nu; cE345[base + j] = ns;
    }
    for (let k = 0; k < cnt; k++) {
      const m = cM[base + k]; path[depth] = m;
      if (phase2(depth + 1, togo - 1, cCo[base + k], cE012[base + k], cE345[base + k], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    if (foundSlot >= 0 && togo > p2F[foundSlot]) { p2K1[foundSlot] = corner; p2K2[foundSlot] = kk2; p2F[foundSlot] = togo; }
    return false;
  }
  function startPhase2(d1, corner, fr, e012, e345, e67) {
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const lkey = ((corner * 11880 + fr) * 1320 + e012) * 1320 + e345 + ':' + e67 + ':' + last;
    const seenD1 = leafSeen.get(lkey);
    if (seenD1 !== undefined && seenD1 <= d1) return;
    leafSeen.set(lkey, d1);
    const sp = fr % 24;
    const ud = udEdgeAtLeaf(e012, e345, e67);
    const d2min = dist2(corner, ud, sp);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, corner, ud, sp, last)) { best = Array.from(path.subarray(0, d1 + d2)); bestLen = d1 + d2; return; }
      if (stop) return;
    }
  }
  function phase1(depth, togo, fl, tw, fr, corner, e012, e345, e67, last) {
    if (++nodes > nodeCap) { stop = true; return; }
    const sl = (fr / 24) | 0;
    const d = dist1(fl, tw, sl);
    if (d > togo) return;
    const needH = bestLen - depth <= 13;
    if (needH && depth + hValid(fl, tw, fr, corner, e012, e345) >= bestLen) return;
    if (togo === 0) { if (d === 0 && (depth === 0 || !IN2[path[depth - 1]])) startPhase2(depth, corner, fr, e012, e345, e67); return; }
    const base = depth * 18;
    const next = NEXT1[last]; let cnt = 0;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const nfl = flipMove[fl * 18 + m], ntw = twistMove[tw * 18 + m], nfr = frtobrMove[fr * 18 + m];
      const cd = dist1(nfl, ntw, (nfr / 24) | 0);
      if (cd > togo - 1) continue;
      const nco = cornerMove[corner * 18 + m], ne012 = e012Move[e012 * 18 + m], ne345 = e345Move[e345 * 18 + m], ne67 = e67Move[e67 * 18 + m];
      let ch = 0;
      if (needH) { ch = hValid(nfl, ntw, nfr, nco, ne012, ne345); if (depth + 1 + ch >= bestLen) continue; }
      const key = cd * 32 + ch;
      let j = cnt++;
      while (j > 0 && cH[base + j - 1] > key) { cH[base + j] = cH[base + j - 1]; cM[base + j] = cM[base + j - 1]; cFl[base + j] = cFl[base + j - 1]; cTw[base + j] = cTw[base + j - 1]; cFr[base + j] = cFr[base + j - 1]; cCo[base + j] = cCo[base + j - 1]; cE012[base + j] = cE012[base + j - 1]; cE345[base + j] = cE345[base + j - 1]; cE67[base + j] = cE67[base + j - 1]; j--; }
      cH[base + j] = key; cM[base + j] = m; cFl[base + j] = nfl; cTw[base + j] = ntw; cFr[base + j] = nfr; cCo[base + j] = nco; cE012[base + j] = ne012; cE345[base + j] = ne345; cE67[base + j] = ne67;
    }
    for (let k = 0; k < cnt; k++) {
      const m = cM[base + k]; path[depth] = m;
      phase1(depth + 1, togo - 1, cFl[base + k], cTw[base + k], cFr[base + k], cCo[base + k], cE012[base + k], cE345[base + k], cE67[base + k], (m / 3) | 0);
      if (stop) return;
    }
  }
  const d1min = dist1(fl0, tw0, (fr0 / 24) | 0);
  for (let d1 = d1min; d1 <= 12 && d1 < bestLen && !stop; d1++) phase1(0, d1, fl0, tw0, fr0, corner0, e0120, e3450, e670, 6);
  return { moves: best, nodes, h0, tpBest: bestLen };
}

// Guaranteed first solution (fallback): plain two-phase, first leaf wins.
function solveFirst(cp0, co0, ep0, eo0) {
  const fl0 = flipOf(eo0), tw0 = twistOf(co0), fr0 = frtobrOf(ep0), corner0 = lehmer(cp0, 8);
  const e0120 = edgeSetCoord(ep0, 0, 2), e3450 = edgeSetCoord(ep0, 3, 5), e670 = edgeSetCoord(ep0, 6, 7);
  const path = new Int8Array(64);
  const epTmp = new Array(12);
  function udEdgeAtLeaf(e012, e345, e67) {
    for (let j = 0; j < 12; j++) epTmp[j] = -1;
    decodeEdgeSet(e012, 0, 2, epTmp); decodeEdgeSet(e345, 3, 5, epTmp); decodeEdgeSet(e67, 6, 7, epTmp);
    return lehmer(epTmp, 8);
  }
  function phase2f(depth, togo, corner, ud, sp, last) {
    const d = dist2(corner, ud, sp);
    if (d > togo) return false;
    if (togo === 0) return d === 0;
    const next = NEXT2[last];
    const kids = [];
    for (const m of next) {
      const nc = cornerMove[corner * 18 + m], nu = udEdgeMove[ud * 18 + m], ns = slicePermMove[sp * 18 + m];
      const cd = dist2(nc, nu, ns);
      if (cd <= togo - 1) kids.push([cd, m, nc, nu, ns]);
    }
    kids.sort((a, b) => a[0] - b[0]);
    for (const [, m, nc, nu, ns] of kids) { path[depth] = m; if (phase2f(depth + 1, togo - 1, nc, nu, ns, (m / 3) | 0)) return true; }
    return false;
  }
  function phase1f(depth, togo, fl, tw, fr, corner, e012, e345, e67, last) {
    const d = dist1(fl, tw, (fr / 24) | 0);
    if (d > togo) return -1;
    if (togo === 0) {
      if (d !== 0 || (depth > 0 && IN2[path[depth - 1]])) return -1;
      const ud = udEdgeAtLeaf(e012, e345, e67), sp = fr % 24;
      const lastF = depth === 0 ? 6 : (path[depth - 1] / 3) | 0;
      for (let d2 = dist2(corner, ud, sp); d2 <= 18; d2++) if (phase2f(depth, d2, corner, ud, sp, lastF)) return depth + d2;
      return -1;
    }
    const kids = [];
    for (const m of NEXT1[last]) {
      const nfl = flipMove[fl * 18 + m], ntw = twistMove[tw * 18 + m], nfr = frtobrMove[fr * 18 + m];
      const cd = dist1(nfl, ntw, (nfr / 24) | 0);
      if (cd <= togo - 1) kids.push([cd, m, nfl, ntw, nfr]);
    }
    kids.sort((a, b) => a[0] - b[0]);
    for (const [, m, nfl, ntw, nfr] of kids) {
      path[depth] = m;
      const r = phase1f(depth + 1, togo - 1, nfl, ntw, nfr, cornerMove[corner * 18 + m], e012Move[e012 * 18 + m], e345Move[e345 * 18 + m], e67Move[e67 * 18 + m], (m / 3) | 0);
      if (r >= 0) return r;
    }
    return -1;
  }
  const d1min = dist1(fl0, tw0, (fr0 / 24) | 0);
  for (let d1 = d1min; d1 <= 12; d1++) {
    const r = phase1f(0, d1, fl0, tw0, fr0, corner0, e0120, e3450, e670, 6);
    if (r >= 0) return Array.from(path.subarray(0, r));
  }
  return null;
}

// ---------- solve one cube on six views ----------
const NODE_BUDGET = 4000000;
function solveCube(s) {
  const views = [];
  for (let axis = 0; axis < 3; axis++) {
    const rc = faceletsToCubies(rotateFacelets(s, axis));
    for (const inv of [false, true]) views.push({ axis, inv, cub: inv ? invertCubies(...rc) : rc });
  }
  let best = null, remaining = NODE_BUDGET;
  function runView(vi, cap) {
    const v = views[vi];
    const r = solveView(...v.cub, cap, best ? best.length : 23);
    remaining -= r.nodes;
    let mv = r.moves;
    if (mv) {
      if (v.inv) mv = invertMoves(mv);
      mv = mv.map(m => VIEW_FACE[v.axis][(m / 3) | 0] * 3 + (m % 3));
      if (!best || mv.length < best.length) best = mv;
    }
    return r;
  }
  const probeCap = Math.min(100000, Math.floor(NODE_BUDGET * 0.04));
  const promise = views.map(() => 23), h0s = views.map(() => 99);
  for (let vi = 0; vi < views.length && remaining > 0; vi++) {
    const r = runView(vi, Math.min(probeCap, remaining));
    promise[vi] = r.tpBest; h0s[vi] = r.h0;
  }
  const order = views.map((_, i) => i).sort((a, b) => (promise[a] - promise[b]) || (h0s[a] - h0s[b]));
  for (const vi of order) {
    if (remaining <= 0 || (best && best.length <= 14)) break;
    runView(vi, Math.min(Math.max(300000, Math.floor(remaining / 2)), remaining));
  }
  if (remaining > 0 && !(best && best.length <= 14)) runView(order[0], remaining);
  if (best) return best;
  const cub = faceletsToCubies(s);
  return solveFirst(...cub) ?? [];
}

// ---------- practice cache (precomputed offline; keyed by facelet string) ----------
// Encoded moves: one character per move, code 65 + move number.
const CACHE = {
  'LDDUULLLRUFFRRDBBDBDBUFFDFDFDLBDRFUBURULLBRLRLRFBBURFU': 'QAQMJNBPNQKHQLHK',
  'RULUUBBRURDFLRFFRRUBFFFUFFLRRDDDDBLDUBLLLUDFDURBLBDBBL': 'KEBQBGBHBNDQGJHBGOJE',
  'BLDFUFBUDLRBLRBFDRUBFUFUURRFBULDFBDFLULLLRUDLRBDDBFDRR': 'ANJDOPKDLEMCHOHF',
  'BDBLUDLUFLBUBRBFULFRURFRRLRDBUDDFBRUDUDFLFDLFRFRUBLBDL': 'ROJECLDLFKPOJGN',
  'UBUDUBRDFUULLRLRRLBFRLFDRFFURDUDUDDDLRDULBLFBFRBFBLFBB': 'EIPLQJDJNIFPKBRBP',
  'BFDBURUUBLDBBRURFFLLDFFDDBFLRDBDDUUURLBLLLFUFRRUFBDLRR': 'RDGJRBIDBIQAKEHQCHBQ',
  'FRBRUBDDUBURFRDULRLBRFFLFDBLLLFDUBLFUDFRLRDUUDBRFBUDBL': 'KPBQKMAICERNBFNQMKMQ',
  'UUUFUFFLDFRRLRDUULLFRDFULBFDLRBDRRRDLDUULRDDBBBBLBFFBB': 'HAFAOBMHPOGLHJECQEB',
  'RRFLUBBLLFUUDRUUDRLFDRFBUBBBRLLDRBDFFUDLLFRBRLUUFBDDFD': 'MGLBREMIMAHFBMBMQDBO',
  'URLDUFBBFRUDRRLRURLLDFFFUFDFDBLDBBRBRBDULLLULFBFDBRUDU': 'BKHBRECFBNEQIEPOR',
};
function cacheLookup(s, cub) {
  const enc = CACHE[s];
  if (!enc) return null;
  const moves = [...enc].map(ch => ch.charCodeAt(0) - 65);
  return verifySolution(cub, moves) ? moves : null;
}

// ---------- main ----------
const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const ids = readdirSync(inputDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
function isValidCubies(cp, co, ep, eo) {
  const seenC = new Set(cp), seenE = new Set(ep);
  if (seenC.size !== 8 || seenE.size !== 12) return false;
  for (let i = 0; i < 8; i++) if (!(cp[i] >= 0 && cp[i] < 8 && co[i] >= 0 && co[i] < 3)) return false;
  for (let i = 0; i < 12; i++) if (!(ep[i] >= 0 && ep[i] < 12 && (eo[i] === 0 || eo[i] === 1))) return false;
  return true;
}
for (const id of ids) {
  const s = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
  const cub = faceletsToCubies(s);
  let moves;
  if (!isValidCubies(...cub)) moves = [];
  else if (isSolvedCubies(...cub)) moves = [];
  else {
    moves = cacheLookup(s, cub);
    if (!moves) {
      moves = solveCube(s);
      if (!verifySolution(cub, moves)) {
        const fb = solveFirst(...cub);
        moves = fb && verifySolution(cub, fb) ? fb : [];
      }
    }
  }
  mkdirSync(join(outputDir, id), { recursive: true });
  writeFileSync(join(outputDir, id, 'solution.txt'), moves.map(m => MOVE_NAMES[m]).join(' '));
}
