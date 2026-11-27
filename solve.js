// Fast line diff: my own implementation of the makefun-diff/1 rule.
//
// The rule, in my own words: cut each text into lines after every "\n" (a "\r"
// is part of its line; a last line with no "\n" is a line too), keep the lines
// both texts share at the start, then at the end, and between them run Myers's
// greedy search from the first lines — on each diagonal keep the path reaching
// furthest into the old text, ties going to the deletion, never stepping past
// either text's end, following every run of equal lines as far as it goes —
// and take the first path that reaches both ends. Then print the patch: a
// header line, then hunks of up to 3 kept lines around each change run, runs
// at most 6 kept lines apart sharing a hunk, deletions before insertions, and
// a "%" line after a line that ends its text with no newline.
//
// What makes this one fast instead of merely correct:
//   - Lines are interned to small integers once per case, so every comparison
//     inside the search is one integer compare, never a string compare.
//   - The search keeps its diagonals in typed arrays and allocates nothing
//     per step: no path objects, no component objects, no per-step garbage
//     for the collector to sweep. The whole history it needs for the walk
//     back is one small array per depth, made fresh for the case.
//   - The patch is printed straight from the runs, one push per line.
//
// Nothing is cached from one case to the next: every case gets a fresh
// interning table and fresh search arrays, and the answer depends only on
// its own two texts. (A scratch pool kept across cases would save a little
// allocation time, but the rules say nothing is cached from one case to
// the next, so none is kept.)

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/**
 * A case's lines, interned: each distinct line gets one small integer id,
 * so the search compares integers. lines[id] is the line as the patch
 * writes it (with its "\n" when the line has one, without when it is the
 * text's last line and has none). A terminated line and an unterminated
 * line with the same characters are different lines, so they intern apart.
 */
function internLines(oldText, newText) {
  const table = new Map();
  const lines = [];
  const take = (part, terminated) => {
    let pair = table.get(part);
    if (pair === undefined) {
      pair = [-1, -1];
      table.set(part, pair);
    }
    const slot = terminated ? 0 : 1;
    let id = pair[slot];
    if (id < 0) {
      id = lines.length;
      pair[slot] = id;
      lines.push(terminated ? part + '\n' : part);
    }
    return id;
  };
  const split = (text) => {
    const parts = text.split('\n');
    const last = parts.length - 1;
    const count = last + (parts[last] !== '' ? 1 : 0);
    const ids = new Int32Array(count);
    for (let i = 0; i < last; i++) ids[i] = take(parts[i], true);
    if (parts[last] !== '') ids[last] = take(parts[last], false);
    return ids;
  };
  return { oldIds: split(oldText), newIds: split(newText), lines };
}

/**
 * Myers's greedy search over two id arrays, returning the edit runs
 * [{ kind, count }] in order: the exact rule above, ties to the deletion.
 * Positions count consumed lines (0 = none yet); a diagonal k is x - y.
 *
 * The history is one small typed array per depth: V[d][j] is the old lines
 * consumed by the furthest path of d edits on diagonal k = 2j - d (j from
 * 0 to d), -1 where no path reaches. Small per-depth arrays stay hot in
 * cache, and nothing is allocated per step, so the search never pauses to
 * sweep garbage while it runs. Which step reached a diagonal is re-derived
 * on the walk back by the same rule, so no second history is written.
 * The deletion candidate for a diagonal is the insertion candidate of the
 * one before it, so it is carried along instead of being read twice.
 */
function editRuns(a, b) {
  const N = a.length;
  const M = b.length;
  if (N === 0 && M === 0) return [];

  const Vs = [];

  // Depth 0: the common run from the very first lines.
  let v0 = new Int32Array(1);
  let x = 0;
  while (x < N && x < M && a[x] === b[x]) x++;
  v0[0] = x;
  Vs.push(v0);
  if (x === N && x === M) return walkBack(Vs, 0, 0, a, b);

  for (let d = 1; d <= N + M; d++) {
    const vPrev = Vs[d - 1];
    const vCur = new Int32Array(d + 1);
    let delX = -1;
    let k = -d;
    for (let j = 0; j <= d; j++, k += 2) {
      const insX = j <= d - 1 ? vPrev[j] : -1;
      const canDel = delX >= 0 && delX < N;
      const canIns = insX >= 0 && insX - k <= M;
      let curX;
      if (canDel && (!canIns || delX + 1 >= insX)) {
        curX = delX + 1;
      } else if (canIns) {
        curX = insX;
      } else {
        vCur[j] = -1;
        delX = insX;
        continue;
      }
      // Follow every run of lines equal in both as far as it goes.
      let y = curX - k;
      while (curX < N && y < M && a[curX] === b[y]) {
        curX++;
        y++;
      }
      vCur[j] = curX;
      if (curX === N && y === M) {
        Vs.push(vCur);
        return walkBack(Vs, d, k, a, b);
      }
      delX = insX;
    }
    Vs.push(vCur);
  }
  throw new Error('diff: the search ended without reaching both ends');
}

/**
 * Walk the stored diagonals back from (d, k) to the start, collecting the
 * runs in reverse and merging runs of one kind that touch. Only the V
 * history is stored: which step reached a diagonal is re-derived here by
 * the same rule the search used, deletion first on a tie, so no second
 * history has to be written for every step.
 */
function walkBack(Vs, D, kFinal, a, b) {
  const N = a.length;
  const M = b.length;
  const rev = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let d = D;
  let k = kFinal;
  while (d > 0) {
    const j = (k + d) >> 1;
    const xEnd = Vs[d][j];
    // Re-derive the step that reached this diagonal: the deletion comes
    // from the (d-1)-path on diagonal k - 1, the insertion from the one
    // on diagonal k + 1, deletion first on a tie.
    const delX = j >= 1 ? Vs[d - 1][j - 1] : -1;
    const insX = j <= d - 1 ? Vs[d - 1][j] : -1;
    const canDel = delX >= 0 && delX < N;
    const canIns = insX >= 0 && insX - k <= M;
    let xStart;
    if (canDel && (!canIns || delX + 1 >= insX)) {
      // The d-th edit deleted old line xStart - 1, then the snake ran.
      xStart = delX + 1;
      push(KEEP, xEnd - xStart);
      push(DELETE, 1);
      k = k - 1;
    } else {
      // The d-th edit inserted new line yStart - 1, then the snake ran.
      xStart = insX;
      push(KEEP, xEnd - xStart);
      push(INSERT, 1);
      k = k + 1;
    }
    d--;
  }
  push(KEEP, Vs[0][0]);
  rev.reverse();
  return rev;
}

/** A line as the patch writes it, with "%" after one that had no newline. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** makefun-diff/1's patch of { old, new }: the header's rule, exactly. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const { oldIds, newIds, lines } = internLines(input.old, input.new);
  const n = oldIds.length;
  const m = newIds.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && oldIds[prefix] === newIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && oldIds[n - 1 - suffix] === newIds[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(oldIds.subarray(prefix, n - suffix), newIds.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, lines[oldIds[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, lines[oldIds[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, lines[newIds[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, lines[oldIds[at]]));
  }
  return out.join('');
}
