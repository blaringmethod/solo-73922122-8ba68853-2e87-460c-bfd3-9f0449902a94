/**
 * 提示卡（cue card）核心逻辑
 *
 * 演奏中乐手只知道两件事：
 *   1. 当前行号；
 *   2. 最近一次离开的“带签行”（已贴签或本次补签的行），开头还没有离开任何签行，记为“无签”。
 * 凭这两项查下一步：下一行行号，或“收尾”。
 *
 * 同一种查法（当前行 + 最近离开的带签行）只能对应一个去向，否则台上的乐手无法判断，
 * 提示卡不可用。谱务先勾出已贴签的行，再从至多 18 行候选里挑可补签的行；
 * 求解器在候选中穷举，找出“补签枚数最少”的组合（0 枚也算）。
 *
 * 若所有候选组合都消不掉歧义，则退回到“只用已贴签”的状态，
 * 指出同一查法对应不同去向的两次演奏位置，便于谱务定位问题。
 */

import type { Proof } from './solver.ts';

export const CUE_MAX_ORDER = 120;
export const CUE_MAX_CANDIDATES = 18;

export type CueDest = number | null; // null 表示“收尾”

export interface CueEntry {
  current: number;
  departedTag: number | null;
  dest: CueDest;
  /** 该查法在演奏次序中出现的位置（1 起；位置 i 表示次序中的第 i 个行号） */
  positions: number[];
}

export interface CueConflictSide {
  /** 演奏位置（1 起） */
  position: number;
  dest: CueDest;
}

export interface CueConflict {
  current: number;
  departedTag: number | null;
  /** 两次演奏位置：同一查法，不同去向 */
  a: CueConflictSide;
  b: CueConflictSide;
}

export interface CueTagPlacement {
  line: number;
  /** 1 起组号 */
  group: number;
  side: 'left' | 'right';
}

export interface CueCard {
  createdAt: number;
  orderLength: number;
  proofSignature: string;
  selectionSignature: string;
  /** 生成时沿用（已贴）的签行 */
  tagged: number[];
  /** 生成时选中的候选行 */
  candidates: number[];
  /** 求出的补签行（最少枚数） */
  added: number[];
  addedPlacements: CueTagPlacement[];
  entries: CueEntry[];
  ok: boolean;
  /** 输入本身无法计算（如次序超长、候选超限）时给出原因；此时不生成可打印卡片 */
  error: string | null;
  /** 无解时：只用已贴签时的歧义明细 */
  conflicts: CueConflict[];
  reason: string | null;
  /** 穷举时实际核对的候选组合数（含空集） */
  tried: number;
}

interface Bucket {
  current: number;
  departedTag: number | null;
  dests: Map<number, { dest: CueDest; positions: number[] }>;
}

function destKey(dest: CueDest): number {
  return dest === null ? 0 : dest;
}

function sortUniqueLines(lines: number[], n: number): number[] {
  return [...new Set(lines.filter((x) => Number.isInteger(x) && x >= 1 && x <= n))].sort((a, b) => a - b);
}

/** 按演奏次序核对所有查法；返回去重后的查法表和歧义明细 */
export function evaluateCue(
  order: number[],
  taggedLines: Iterable<number>,
  n: number,
): { entries: CueEntry[]; conflicts: CueConflict[] } {
  const tag = new Uint8Array(n + 2);
  for (const line of taggedLines) {
    if (Number.isInteger(line) && line >= 1 && line <= n) tag[line] = 1;
  }

  const buckets = new Map<number, Bucket>();
  let lastTag = 0; // 0 = 无签
  order.forEach((current, idx) => {
    const departedTag = lastTag === 0 ? null : lastTag;
    const dest: CueDest = idx + 1 < order.length ? order[idx + 1] : null;
    const key = current * (n + 2) + lastTag;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { current, departedTag, dests: new Map() };
      buckets.set(key, bucket);
    }
    const dk = destKey(dest);
    const group = bucket.dests.get(dk);
    if (group) group.positions.push(idx + 1);
    else bucket.dests.set(dk, { dest, positions: [idx + 1] });
    if (tag[current]) lastTag = current;
  });

  const entries: CueEntry[] = [];
  const conflicts: CueConflict[] = [];
  for (const bucket of buckets.values()) {
    const groups = [...bucket.dests.values()];
    for (const group of groups) {
      entries.push({
        current: bucket.current,
        departedTag: bucket.departedTag,
        dest: group.dest,
        positions: [...group.positions],
      });
    }
    if (groups.length > 1) {
      // 同一查法有多个去向：取最早出现的前两个不同去向作为示例
      const first = groups[0]!;
      const second = groups[1]!;
      conflicts.push({
        current: bucket.current,
        departedTag: bucket.departedTag,
        a: { position: first.positions[0]!, dest: first.dest },
        b: { position: second.positions[0]!, dest: second.dest },
      });
    }
  }

  entries.sort(
    (x, y) =>
      x.current - y.current ||
      (x.departedTag ?? -1) - (y.departedTag ?? -1) ||
      (x.dest ?? Number.MAX_SAFE_INTEGER) - (y.dest ?? Number.MAX_SAFE_INTEGER),
  );
  conflicts.sort((x, y) => x.a.position - y.a.position);
  return { entries, conflicts };
}

/** 快速判定一组签位下查法是否唯一（供候选组合穷举使用） */
function makeValidator(order: number[], n: number): (tag: Uint8Array) => boolean {
  const size = (n + 2) * (n + 2);
  const stamp = new Int32Array(size);
  const seenDest = new Int32Array(size);
  let version = 0;
  return (tag: Uint8Array): boolean => {
    version++;
    let lastTag = 0;
    const m = order.length;
    for (let i = 0; i < m; i++) {
      const current = order[i]!;
      const dest = i + 1 < m ? order[i + 1]! : 0; // 0 表示收尾
      const key = current * (n + 2) + lastTag;
      if (stamp[key] !== version) {
        stamp[key] = version;
        seenDest[key] = dest;
      } else if (seenDest[key] !== dest) {
        return false;
      }
      if (tag[current]) lastTag = current;
    }
    return true;
  };
}

export interface CuePlan {
  ok: boolean;
  added: number[];
  entries: CueEntry[];
  conflicts: CueConflict[];
  /** 输入无法计算（超长、越界等）时的原因 */
  error: string | null;
  /** 计算完成但无解时的说明 */
  reason: string | null;
  tried: number;
}

/**
 * 在候选行中找出枚数最少、且能让查法唯一的补签组合。
 * 已贴签一律沿用；候选行只对“之后还有查法位置”的行有意义，其余会被忽略。
 */
export function planCue(
  order: number[],
  taggedInput: number[],
  candidateInput: number[],
  n: number,
): CuePlan {
  if (!Number.isInteger(n) || n < 1) {
    return { ok: false, added: [], entries: [], conflicts: [], error: '行数无效。', reason: null, tried: 0 };
  }
  if (!Array.isArray(order) || order.length < 1) {
    return { ok: false, added: [], entries: [], conflicts: [], error: '演奏次序为空。', reason: null, tried: 0 };
  }
  if (order.length > CUE_MAX_ORDER) {
    return {
      ok: false,
      added: [],
      entries: [],
      conflicts: [],
      error: `演奏次序有 ${order.length} 个行号，超过提示卡核对上限 ${CUE_MAX_ORDER} 个。`,
      reason: null,
      tried: 0,
    };
  }
  if (order.some((x) => !Number.isInteger(x) || x < 1 || x > n)) {
    return { ok: false, added: [], entries: [], conflicts: [], error: '演奏次序含越界行号。', reason: null, tried: 0 };
  }

  const tagged = sortUniqueLines(taggedInput, n);
  const candidates = sortUniqueLines(candidateInput, n).filter((x) => !tagged.includes(x));
  if (candidates.length > CUE_MAX_CANDIDATES) {
    return {
      ok: false,
      added: [],
      entries: [],
      conflicts: [],
      error: `候选补签行有 ${candidates.length} 行，超过上限 ${CUE_MAX_CANDIDATES} 行。`,
      reason: null,
      tried: 0,
    };
  }

  const tag = new Uint8Array(n + 2);
  for (const line of tagged) tag[line] = 1;
  const validate = makeValidator(order, n);

  if (validate(tag)) {
    const { entries } = evaluateCue(order, tagged, n);
    return { ok: true, added: [], entries, conflicts: [], error: null, reason: null, tried: 1 };
  }

  // 签位只影响“离开该行之后”的查法：
  // - 从未出现的行永远不是当前行，签了也不会被读到；
  // - 只在最后一个位置出现的行，签上之后已没有下一次查法。
  const useful = candidates.filter((line) => order.indexOf(line) < order.length - 1);

  let tried = 1; // 已核对空集
  const picked: number[] = [];

  function search(start: number, need: number): boolean {
    if (need === 0) {
      for (const line of picked) tag[line] = 1;
      tried++;
      const ok = validate(tag);
      for (const line of picked) tag[line] = 0;
      return ok;
    }
    for (let i = start; i <= useful.length - need; i++) {
      picked.push(useful[i]!);
      if (search(i + 1, need - 1)) return true;
      picked.pop();
    }
    return false;
  }

  for (let k = 1; k <= useful.length; k++) {
    const found = search(0, k);
    if (found) {
      const added = [...picked].sort((a, b) => a - b);
      const allTags = [...tagged, ...added];
      const { entries } = evaluateCue(order, allTags, n);
      return { ok: true, added, entries, conflicts: [], error: null, reason: null, tried };
    }
  }

  // 无解：按需求退回“只用已贴签”的状态定位两次演奏位置
  const { conflicts } = evaluateCue(order, tagged, n);
  const reason =
    useful.length === 0
      ? `没有可用于补签的候选行，只用已贴签仍有 ${conflicts.length} 种查法存在歧义。`
      : `已穷尽候选行的全部 ${tried} 种补签组合，仍无法让每种查法只有一个去向。`;
  return { ok: false, added: [], entries: [], conflicts, error: null, reason, tried };
}

/** 行号在校样中的组号与左右页 */
export function tagPlacement(proof: Proof, line: number): CueTagPlacement | null {
  for (let gi = 0; gi < proof.groupLines.length; gi++) {
    const idx = proof.groupLines[gi]!.indexOf(line);
    if (idx >= 0) {
      return { line, group: gi + 1, side: idx < proof.linesPerPage ? 'left' : 'right' };
    }
  }
  return null;
}

function normalizeLines(lines: number[]): number[] {
  return [...new Set(lines.filter((x) => Number.isInteger(x) && x >= 1))].sort((a, b) => a - b);
}

/** 选签签名：已贴签 + 候选签位（与顺序无关；已贴签行不算候选） */
export function cueSelectionSignature(tagged: number[], candidates: number[]): string {
  const taggedNorm = normalizeLines(tagged);
  const taggedSet = new Set(taggedNorm);
  return JSON.stringify({
    tagged: taggedNorm,
    candidates: normalizeLines(candidates).filter((x) => !taggedSet.has(x)),
  });
}

/** 卡片签名：校样签名 + 选签签名 */
export function cueCardSignature(proofSignature: string, tagged: number[], candidates: number[]): string {
  return JSON.stringify({ proof: proofSignature, selection: cueSelectionSignature(tagged, candidates) });
}

/** 用当前校样与选签生成提示卡（含最小补签方案或歧义明细） */
export function buildCueCard(
  proof: Proof,
  tagged: number[],
  candidates: number[],
  proofSignature: string,
): CueCard {
  // 与 UI 使用同一套上限判断；越界行号在校样里也不会出现
  const taggedNorm = sortUniqueLines(tagged, proof.n);
  const candidateNorm = sortUniqueLines(candidates, proof.n).filter((x) => !taggedNorm.includes(x));
  const plan = planCue(proof.order, taggedNorm, candidateNorm, proof.n);
  const addedPlacements = plan.added
    .map((line) => tagPlacement(proof, line))
    .filter((p): p is CueTagPlacement => p !== null);

  return {
    createdAt: Date.now(),
    orderLength: proof.order.length,
    proofSignature,
    selectionSignature: cueSelectionSignature(taggedNorm, candidateNorm),
    tagged: taggedNorm,
    candidates: candidateNorm,
    added: plan.added,
    addedPlacements,
    entries: plan.entries,
    ok: plan.ok,
    error: plan.error,
    conflicts: plan.conflicts,
    reason: plan.reason,
    tried: plan.tried,
  };
}
