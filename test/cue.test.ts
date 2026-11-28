import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solve, type SolverInput } from '../src/solver.ts';
import {
  buildCueCard,
  cueCardSignature,
  cueSelectionSignature,
  evaluateCue,
  planCue,
  CUE_MAX_CANDIDATES,
  CUE_MAX_ORDER,
  type CueDest,
} from '../src/cue.ts';

/** 独立的暴力对照：枚举所有补签子集，验证“最少枚数” */
function bruteMinAdded(order: number[], tagged: number[], candidates: number[]): number | null {
  const tag = new Set(tagged);
  const valid = (set: Set<number>): boolean => {
    const seen = new Map<string, CueDest>();
    let lastTag: number | null = null;
    for (let i = 0; i < order.length; i++) {
      const dest: CueDest = i + 1 < order.length ? order[i + 1]! : null;
      const key = `${order[i]}|${lastTag ?? 'none'}`;
      if (seen.has(key) && seen.get(key) !== dest) return false;
      if (!seen.has(key)) seen.set(key, dest);
      if (set.has(order[i]!)) lastTag = order[i]!;
    }
    return true;
  };
  const cand = candidates.filter((x) => !tag.has(x));
  for (let k = 0; k <= cand.length; k++) {
    let found = false;
    const rec = (start: number, need: number, chosen: number[]): void => {
      if (found) return;
      if (need === 0) {
        if (valid(new Set([...tag, ...chosen]))) found = true;
        return;
      }
      for (let i = start; i <= cand.length - need; i++) {
        chosen.push(cand[i]!);
        rec(i + 1, need - 1, chosen);
        chosen.pop();
      }
    };
    rec(0, k, []);
    if (found) return k;
  }
  return null;
}

function mulberry32(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('查法：当前行 + 最近离开的带签行，开头按无签；末尾去向为收尾', () => {
  const { entries, conflicts } = evaluateCue([1, 2, 1, 2], [2], 2);
  assert.equal(conflicts.length, 0);
  assert.deepEqual(
    entries.map((e) => [e.current, e.departedTag, e.dest]),
    [
      [1, null, 2],
      [1, 2, 2],
      [2, null, 1],
      [2, 2, null],
    ],
  );
  assert.deepEqual(entries[0]!.positions, [1]);
  assert.deepEqual(entries[3]!.positions, [4]);
});

test('无签时的歧义：同一当前行在开头与结尾去向不同', () => {
  const { conflicts } = evaluateCue([1, 2, 1, 2], [], 2);
  assert.equal(conflicts.length, 1);
  const c = conflicts[0]!;
  assert.equal(c.current, 2);
  assert.equal(c.departedTag, null);
  assert.deepEqual([c.a.position, c.a.dest], [2, 1]);
  assert.deepEqual([c.b.position, c.b.dest], [4, null]);
});

test('已贴签足够时补签 0 枚', () => {
  const r = planCue([1, 2, 1, 2], [2], [1], 2);
  assert.equal(r.ok, true);
  assert.deepEqual(r.added, []);
  assert.equal(r.conflicts.length, 0);
});

test('补签最少：一枚即可时不会选两枚', () => {
  const r = planCue([1, 2, 1, 2], [], [1, 2], 2);
  assert.equal(r.ok, true);
  assert.deepEqual(r.added, [2]);
  // 候选里的行没在次序中出现时不可能有用
  const r2 = planCue([1, 2, 1, 2], [], [2, 3], 3);
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.added, [2]);
});

test('候选不足时无解，并给出只用已贴签的两次演奏位置', () => {
  const r = planCue([1, 2, 1, 2], [], [1], 2);
  assert.equal(r.ok, false);
  assert.ok(r.reason);
  assert.equal(r.conflicts.length, 1);
  assert.deepEqual([r.conflicts[0]!.a.position, r.conflicts[0]!.b.position], [2, 4]);
  assert.deepEqual([r.conflicts[0]!.a.dest, r.conflicts[0]!.b.dest], [1, null]);
});

test('候选与已贴签重叠时自动剔除；贴签不能消除所有歧义时如实报无解', () => {
  // 第 2 行在第 2、5 个位置都是“离开签行 1 后到达”，但去向 3 与收尾不同，
  // 签 2 本身无法区分，属本质歧义 → 无解。
  const bad = planCue([1, 2, 3, 1, 2], [1], [1, 2, 3], 3);
  assert.equal(bad.ok, false);
  assert.ok(bad.conflicts[0]!.departedTag === 1);

  const ok = planCue([1, 2, 3, 1], [2], [1, 2, 3], 3);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.added, []);
});

test('候选超过 18 行或行号超过 120 视为无法计算', () => {
  const many = Array.from({ length: CUE_MAX_CANDIDATES + 1 }, (_, i) => i + 1);
  const r = planCue([1, 2], [], many, 30);
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /候选/);

  const longOrder = Array.from({ length: CUE_MAX_ORDER + 1 }, (_, i) => (i % 2) + 1);
  const r2 = planCue(longOrder, [], [1, 2], 2);
  assert.equal(r2.ok, false);
  assert.match(r2.error ?? '', /超过提示卡核对上限/);
});

test('提示卡签名随校样与选签变化', () => {
  const a = cueCardSignature('proof-a', [1], [2, 3]);
  assert.equal(a, cueCardSignature('proof-a', [1], [3, 2]));
  assert.notEqual(a, cueCardSignature('proof-b', [1], [2, 3]));
  assert.notEqual(a, cueCardSignature('proof-a', [1], [2]));
  assert.equal(cueSelectionSignature([3, 1, 1], [2]), cueSelectionSignature([1, 3], [2]));
});

test('提示卡与真实校样位置一致：标明组号、左右页与行号', () => {
  const input: SolverInput = {
    n: 6,
    linesPerPage: 2,
    turnBeats: 4,
    order: [3, 6, 5, 5, 2, 3, 1],
    rests: [4, 4, 4, 4, 4, 4],
  };
  const solved = solve(input);
  assert.equal(solved.ok, true);
  const proof = solved.proof!;
  assert.deepEqual(proof.groupLines, [
    [1, 2, 3, 4],
    [5, 6],
  ]);
  const card = buildCueCard(proof, [1, 4], [2, 3, 5, 6], 'sig');
  assert.equal(card.ok, true);
  assert.deepEqual(card.added, [5]);
  // 第 5 行在第 2 组左页
  assert.deepEqual(card.addedPlacements, [{ line: 5, group: 2, side: 'left' }]);
  assert.equal(card.entries.length, 7);
  assert.equal(cueCardSignature('sig', [1, 4], [2, 3, 5, 6]), cueCardSignature('sig', [4, 1], [6, 3, 5, 2]));
});

test('随机对拍：补签枚数与暴力枚举一致', () => {
  const rand = mulberry32(20261128);
  for (let trial = 0; trial < 400; trial++) {
    const n = 2 + Math.floor(rand() * 4); // 2..5
    const len = 2 + Math.floor(rand() * 7); // 2..8
    const order = Array.from({ length: len }, () => 1 + Math.floor(rand() * n));
    const tagged = Array.from({ length: n }, (_, i) => i + 1).filter(() => rand() < 0.25);
    const candidates = Array.from({ length: n }, (_, i) => i + 1).filter((x) => !tagged.includes(x));
    const expected = bruteMinAdded(order, tagged, candidates);
    const r = planCue(order, tagged, candidates, n);
    assert.equal(r.ok, expected !== null, `trial ${trial} ${JSON.stringify({ order, tagged })}`);
    if (expected !== null) {
      assert.equal(r.added.length, expected, `trial ${trial} ${JSON.stringify({ order, tagged, added: r.added })}`);
      // 方案确实能让查法唯一
      const check = evaluateCue(order, [...tagged, ...r.added], n);
      assert.equal(check.conflicts.length, 0);
    } else {
      assert.ok(r.conflicts.length >= 1, `trial ${trial} 无解时应给出歧义`);
    }
  }
});

test('24 行、120 个行号、18 个候选在预算内完成', () => {
  const n = 24;
  const order = Array.from({ length: 120 }, (_, k) => 1 + ((k * 7) % n));
  const candidates = Array.from({ length: 18 }, (_, k) => k + 1);
  const start = Date.now();
  const r = planCue(order, [], candidates, n);
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 2000, `耗时 ${elapsed}ms 过长`);
  // 结果要么找到方案且查法唯一，要么明确无解
  if (r.ok) {
    assert.equal(evaluateCue(order, r.added, n).conflicts.length, 0);
  } else {
    assert.ok(r.error !== null || r.conflicts.length >= 1);
  }
});
