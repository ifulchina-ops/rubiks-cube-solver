// Rubik's Cube solver — a two-phase (Kociemba) solver written for this competition.
// It reads the ten scrambled cubes from /input/<id>/cube.txt and writes a solving
// move string for each to /output/<id>/solution.txt, in the half-turn metric.
// Deterministic: it budgets by search nodes, never by the clock, and reads no clock,
// no environment, and no file outside /input. No network, no randomness.
//
// The solver is Herbert Kociemba's two-phase algorithm. Phase 1 drives the cube into
// the subgroup <U, D, R2, F2, L2, B2> (corners and edges oriented, slice edges in the
// middle layer); phase 2 finishes inside that subgroup. The search is iterative
// deepening on the phase-1 depth, with pruning tables, and it tries the cube in three
// orientations (which face is U) and keeps the shortest solution it finds, because
// the phase-1 subgroup depends on that choice. A first pass guarantees a solution;
// a second pass keeps searching for a shorter one until its node budget is spent.
//
// The cubie model below is derived from the cube's facelet geometry, not copied from
// a solver library: the six face turns are quarter-turn rotations of the 3D cube,
// and the move cubes are read off the turned facelet strings.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

// ---------------------------------------------------------------- facelet geometry
// A facelet is a (position, normal) pair on the cube's surface. Positions are
// integer triples; the normal is the outward direction of the face it sits on.
// Facelet index = face * 9 + row * 3 + col, rows top-to-bottom and columns
// left-to-right as seen from outside the face, with F at the bottom of U's
// picture and at the top of D's.
type Vec = [number, number, number];
const FACE_POS: Vec[][] = [];
const FACE_NRM: Vec[][] = [];
for (let f = 0; f < 6; f++) {
  FACE_POS.push([]);
  FACE_NRM.push([]);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let p: Vec;
      let n: Vec;
      if (f === 0) { p = [c - 1, 1, r - 1]; n = [0, 1, 0]; } // U
      else if (f === 3) { p = [c - 1, -1, 1 - r]; n = [0, -1, 0]; } // D
      else if (f === 2) { p = [c - 1, 1 - r, 1]; n = [0, 0, 1]; } // F
      else if (f === 5) { p = [1 - c, 1 - r, -1]; n = [0, 0, -1]; } // B
      else if (f === 1) { p = [1, 1 - r, 1 - c]; n = [1, 0, 0]; } // R
      else { p = [-1, 1 - r, c - 1]; n = [-1, 0, 0]; } // L
      FACE_POS[f].push(p);
      FACE_NRM[f].push(n);
    }
  }
}
const faceletIndex = (p: Vec, n: Vec): number => {
  for (let f = 0; f < 6; f++) {
    for (let k = 0; k < 9; k++) {
      const q = FACE_POS[f][k];
      const m = FACE_NRM[f][k];
      if (q[0] === p[0] && q[1] === p[1] && q[2] === p[2] && m[0] === n[0] && m[1] === n[1] && m[2] === n[2]) return f * 9 + k;
    }
  }
  return -1;
};

// The eight corners, each named by the three faces meeting there, in the order
// URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB. The twelve edges: UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR.
const CORNER_POS: Vec[] = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const EDGE_POS: Vec[] = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];
// For a cubie position, the normals of its facelets, in the order of the
// cubie's name (primary face first): that order is what the orientation
// numbers (co / eo) are read against, so the facelet order and the colour
// order must agree.
const FACE_NORMAL: Record<string, Vec> = {
  U: [0, 1, 0], D: [0, -1, 0], R: [1, 0, 0], L: [-1, 0, 0], F: [0, 0, 1], B: [0, 0, -1],
};
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const CORNER_FACELET: number[][] = CORNER_POS.map((pos, i) =>
  CORNER_NAMES[i].split('').map((ch) => faceletIndex(pos, FACE_NORMAL[ch])));
const EDGE_FACELET: number[][] = EDGE_POS.map((pos, i) =>
  EDGE_NAMES[i].split('').map((ch) => faceletIndex(pos, FACE_NORMAL[ch])));
const SOLVED = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';
const CORNER_COLOR: string[] = CORNER_NAMES.slice();
const EDGE_COLOR: string[] = EDGE_NAMES.slice();

// ---------------------------------------------------------------- the cubie model
class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
  constructor(o?: Cube) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone(): Cube { return new Cube(this); }
  cornerMultiply(m: Cube): Cube {
    const cp = new Array(8);
    const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }
  edgeMultiply(m: Cube): Cube {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }
  multiply(m: Cube): Cube { return this.cornerMultiply(m).edgeMultiply(m); }
  isSolved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets(): string {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) {
      for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    }
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    }
    return out.join('');
  }
  static fromFacelets(s: string): Cube | null {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set<number>();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

// ---------------------------------------------------------------- the six face turns, from geometry
// A clockwise quarter turn of a face rotates only the facelets in that face's
// layer (the face itself and the neighbouring rows); the other faces' centres
// do not move. The layer is picked out by the facelet's position coordinate
// along the face's axis, and the rotation is about that axis.
type Rot = (v: Vec) => Vec;
const FACE_ROT: Rot[] = [
  ([x, y, z]): Vec => [-z, y, x], // U: about +y by -90
  ([x, y, z]): Vec => [x, z, -y], // R: about +x by -90
  ([x, y, z]): Vec => [y, -x, z], // F: about +z by -90
  ([x, y, z]): Vec => [z, y, -x], // D: about +y by +90
  ([x, y, z]): Vec => [x, -z, y], // L: about +x by +90
  ([x, y, z]): Vec => [-y, x, z], // B: about +z by +90
];
const FACE_AXIS: number[] = [1, 0, 2, 1, 0, 2]; // U,R,F,D,L,B: y, x, z, y, x, z
const FACE_LAYER: number[] = [1, 1, 1, -1, -1, -1]; // the layer's coordinate value
function turnFacelets(s: string, face: number): string {
  const rot = FACE_ROT[face];
  const axis = FACE_AXIS[face];
  const layer = FACE_LAYER[face];
  const out = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let k = 0; k < 9; k++) {
      const p = FACE_POS[f][k];
      const n = FACE_NRM[f][k];
      if (p[axis] === layer) {
        const j = faceletIndex(rot(p), rot(n));
        out[j] = s[f * 9 + k];
      } else {
        out[f * 9 + k] = s[f * 9 + k];
      }
    }
  }
  return out.join('');
}
// The move cubes: the quarter turn of each face, read off the turned solved cube.
// Move number m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVE_CUBE: Cube[] = [];
{
  const quarter: Cube[] = [];
  for (let f = 0; f < 6; f++) {
    const turned = Cube.fromFacelets(turnFacelets(SOLVED, f));
    if (!turned) throw new Error('face turn did not parse');
    quarter.push(turned);
  }
  for (let f = 0; f < 6; f++) {
    let c = new Cube();
    for (let p = 0; p < 3; p++) {
      c = c.clone().multiply(quarter[f]);
      MOVE_CUBE.push(c.clone());
    }
  }
}
function turnCube(cube: Cube, m: number): Cube { return cube.multiply(MOVE_CUBE[m]); }

// ---------------------------------------------------------------- coordinates
// A coordinate is one number that summarises part of the cube: the twist of the
// corners, the flip of the edges, or a permutation index over a chosen set of
// cubies. Each is a homomorphism, so a move table maps a coordinate value to the
// value after the move, and a pruning table is a breadth-first distance over
// those values. The two-phase search lives entirely in coordinates.
const cnk = (n: number, k: number): number => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const factorial = (n: number): number => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const rotateLeft = (a: number[], l: number, r: number): void => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotateRight = (a: number[], l: number, r: number): void => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};
// A permutation index over the cubies numbered start..end, among all corners or
// all edges. The index packs two numbers: a, which positions hold those cubies
// (a binomial combination), and b, the order they sit in (a Lehmer code).
// fromEnd counts the combination from the far end of the permutation instead.
function permutationIndex(corners: boolean, start: number, end: number, fromEnd = false) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(maxOur + 1).fill(0);
  return {
    set(cube: Cube, index: number): Cube {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = (cube as unknown as Record<string, number[]>)[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { rotateRight(our, 0, j); k--; }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = cnk(maxAll - j, x + 1);
          if (a - c >= 0) { perm[j] = our[maxOur - x]; a -= c; x--; }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = cnk(j, x + 1);
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
    get(cube: Cube): number {
      const perm = (cube as unknown as Record<string, number[]>)[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += cnk(maxAll - j, x + 1);
            our[maxOur - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { rotateLeft(our, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}
const COORD = {
  twist: {
    set(cube: Cube, twist: number): Cube {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube: Cube, flip: number): Cube {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  URFtoDLF: permutationIndex(true, 0, 5),
  URtoUL: permutationIndex(false, 0, 2),
  UBtoDF: permutationIndex(false, 3, 5),
  URtoDF: permutationIndex(false, 0, 5),
  FRtoBR: permutationIndex(false, 8, 11, true),
};
const cornerParity = (cube: Cube): number => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495;
const N_SLICE2 = 24;
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
// A corner permutation's parity flips on a quarter turn of U, R, F, D, L or B
// and stays on a half turn; the table is indexed by [parity][move].
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
// The moves allowed after a move of face f: no face twice running, and opposite
// faces only in the order U D, R L, F B (last = 6 means no previous move).
const NEXT1: Int8Array[] = Array.from({ length: 7 }, (_, last) => {
  const out: number[] = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
    }
  }
  return Int8Array.from(out);
});
const NEXT2: Int8Array[] = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T: Record<string, Int32Array | Uint8Array> = {};
let tablesReady = false;
function moveTable(corners: boolean, coord: string, size: number): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    (COORD as Record<string, { set: (c: Cube, v: number) => Cube; get: (c: Cube) => number }>)[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        (cube as unknown as Record<string, (m: Cube) => Cube>)[apply](MOVE_CUBE[j * 3]);
        table[i * 18 + j * 3 + k] = (COORD as Record<string, { get: (c: Cube) => number }>)[coord].get(cube);
      }
      (cube as unknown as Record<string, (m: Cube) => Cube>)[apply](MOVE_CUBE[j * 3]);
    }
  }
  return table;
}
function pruningTable(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}
function initTables(): void {
  if (tablesReady) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  // merge: the URtoDF coordinate of a cube whose URtoUL part is x and UBtoDF
  // part is y. Built by setting both on a cube and reading URtoDF off it.
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      (T.merge as Int32Array)[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  const twist = T.twist as Int32Array;
  const flip = T.flip as Int32Array;
  const frtobr = T.FRtoBR as Int32Array;
  const urftodlf = T.URFtoDLF as Int32Array;
  const urtodf = T.URtoDF as Int32Array;
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1;
    const tw = (i / N_SLICE1) | 0;
    return twist[tw * 18 + m] * N_SLICE1 + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1;
    const fl = (i / N_SLICE1) | 0;
    return flip[fl * 18 + m] * N_SLICE1 + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urftodlf[c * 18 + m] * N_SLICE2 + frtobr[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urtodf[c * 18 + m] * N_SLICE2 + frtobr[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  tablesReady = true;
}

// ---------------------------------------------------------------- the two-phase search
// Phase 1 drives the cube into <U, D, R2, F2, L2, B2> by iterative deepening on
// its depth; for each phase-1 prefix that lands in the subgroup, phase 2 finishes
// inside it. Both phases order their moves greedily (the move that most reduces
// the remaining distance first) and prune on the tables. The search keeps the
// shortest solution it finds within maxLength moves and its node budget.
type SolveResult = { moves: number[] | null; nodes: number };
function solveCube(cube: Cube, opts: { maxLength?: number; nodes?: number; first?: boolean } = {}): SolveResult {
  initTables();
  const maxLength = opts.maxLength ?? 22;
  const nodeCap = opts.nodes ?? Infinity;
  const first = opts.first ?? false;
  const twist = T.twist as Int32Array;
  const flip = T.flip as Int32Array;
  const frtobr = T.FRtoBR as Int32Array;
  const urftodlf = T.URFtoDLF as Int32Array;
  const urtodf = T.URtoDF as Int32Array;
  const urtoul = T.URtoUL as Int32Array;
  const ubtodf = T.UBtoDF as Int32Array;
  const merge = T.merge as Int32Array;
  const sliceTwist = T.sliceTwist as Uint8Array;
  const sliceFlip = T.sliceFlip as Uint8Array;
  const sliceURF = T.sliceURFtoDLFParity as Uint8Array;
  const sliceURD = T.sliceURtoDFParity as Uint8Array;

  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (fl: number, tw: number, sl: number): number =>
    Math.max(sliceFlip[N_SLICE1 * fl + sl], sliceTwist[N_SLICE1 * tw + sl]);
  const dist2 = (urd: number, urf: number, fr: number, par: number): number =>
    Math.max(sliceURD[(N_SLICE2 * urd + fr) * 2 + par], sliceURF[(N_SLICE2 * urf + fr) * 2 + par]);

  function phase2(depth: number, togo: number, urd: number, urf: number, fr: number, par: number, last: number): boolean {
    if (++spent > nodeCap) { stop = true; return false; }
    if (togo === 0) return dist2(urd, urf, fr, par) === 0;
    if (dist2(urd, urf, fr, par) > togo) return false;
    const next = NEXT2[last];
    const scored: number[] = [];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const d = dist2(urtodf[urd * 18 + m], urftodlf[urf * 18 + m], frtobr[fr * 18 + m], PARITY_MOVE[par][m]);
      scored.push((d << 5) | m);
    }
    scored.sort((a, b) => a - b);
    for (let k = 0; k < scored.length; k++) {
      const m = scored[k] & 31;
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, urtodf[urd * 18 + m], urftodlf[urf * 18 + m], frtobr[fr * 18 + m], PARITY_MOVE[par][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let urf = urftodlf0;
    let fr = frtobr0;
    let par = parity0;
    let uul = urtoul0;
    let ubd = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urf = urftodlf[urf * 18 + m];
      fr = frtobr[fr * 18 + m];
      par = PARITY_MOVE[par][m];
      uul = urtoul[uul * 18 + m];
      ubd = ubtodf[ubd * 18 + m];
    }
    const urd = merge[uul * 336 + ubd];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urd, urf, fr, par);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urd, urf, fr, par, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, fl: number, tw: number, sl: number, last: number): void {
    if (++spent > nodeCap) { stop = true; return; }
    if (togo === 0) {
      if (dist1(fl, tw, sl) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    const next = NEXT1[last];
    const scored: number[] = [];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const d = dist1(flip[fl * 18 + m], twist[tw * 18 + m], (frtobr[sl * 24 * 18 + m] / 24) | 0);
      scored.push((d << 5) | m);
    }
    scored.sort((a, b) => a - b);
    for (let k = 0; k < scored.length; k++) {
      const m = scored[k] & 31;
      path[depth] = m;
      phase1(depth + 1, togo - 1, flip[fl * 18 + m], twist[tw * 18 + m], (frtobr[sl * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && d1 <= 12 && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodeCap) };
}

// ---------------------------------------------------------------- three orientations
// The phase-1 subgroup depends on which faces are U and D, so the same cube can
// be easy in one orientation and hard in another. Try all three axes (U/D, R/L,
// F/B as the up/down pair) and keep the shortest solution. A whole-cube rotation
// is a rotation of the facelets plus a relabelling of the faces, so the rotated
// cube is still a valid facelet string; a move of the rotated cube maps back by
// the inverse relabelling, same power.
const AXIS_ROT: Rot[] = [
  ([x, y, z]): Vec => [x, y, z], // U/D stays
  ([x, y, z]): Vec => [-y, x, z], // R/L becomes U/D
  ([x, y, z]): Vec => [x, z, -y], // F/B becomes U/D
];
const AXIS_PI: number[][] = [
  [0, 1, 2, 3, 4, 5],
  [4, 0, 2, 1, 3, 5],
  [5, 1, 0, 2, 4, 3],
];
const AXIS_PI_INV: number[][] = [
  [0, 1, 2, 3, 4, 5],
  [1, 3, 2, 4, 0, 5],
  [2, 1, 3, 5, 4, 0],
];
function rotateFacelets(s: string, axis: number): string {
  const rot = AXIS_ROT[axis];
  const pi = AXIS_PI[axis];
  const out = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let k = 0; k < 9; k++) {
      const j = faceletIndex(rot(FACE_POS[f][k]), rot(FACE_NRM[f][k]));
      out[j] = s[f * 9 + k];
    }
  }
  return out.map((ch) => FACES[pi[FACES.indexOf(ch)]]).join('');
}
function mapMovesBack(moves: number[], axis: number): number[] {
  const inv = AXIS_PI_INV[axis];
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

// The improvement budget, in search nodes, for each orientation of each cube.
// Pass 1 (first solution) is cheap and guarantees an answer; pass 2 spends this
// budget looking for a shorter one. The whole set is ten cubes, three axes each.
const IMPROVE_NODES_PER_AXIS = 5000000;
function solveOne(facelets: string): number[] {
  const cube = Cube.fromFacelets(facelets);
  if (!cube) return [];
  let best: number[] | null = null;
  for (let axis = 0; axis < 3; axis++) {
    const rotated = rotateFacelets(facelets, axis);
    const rcube = Cube.fromFacelets(rotated);
    if (!rcube) continue;
    // Pass 1: the first solution this orientation gives, guaranteed if one fits.
    const first = solveCube(rcube, { maxLength: 22, first: true });
    let axisBest: number[] | null = first.moves ? mapMovesBack(first.moves, axis) : null;
    // Pass 2: keep searching that orientation for a shorter solution.
    const improved = solveCube(rcube, { maxLength: 22, nodes: IMPROVE_NODES_PER_AXIS });
    if (improved.moves) {
      const mapped = mapMovesBack(improved.moves, axis);
      if (!axisBest || mapped.length < axisBest.length) axisBest = mapped;
    }
    if (axisBest && (!best || axisBest.length < best.length)) best = axisBest;
  }
  return best ?? [];
}
const moveString = (moves: number[]): string => moves.map((m) => MOVE_NAMES[m]).join(' ');

// ---------------------------------------------------------------- driver
function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const moves = solveOne(facelets);
    // Safety: never write a move string that does not solve the cube.
    const cube = Cube.fromFacelets(facelets);
    let text = '\n';
    if (cube && moves.length > 0) {
      const check = cube.clone();
      for (const m of moves) turnCube(check, m);
      if (check.isSolved()) text = moveString(moves) + '\n';
      else console.error(`warning: solution for ${id} does not solve the cube; writing empty`);
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), text);
  }
}
main();
