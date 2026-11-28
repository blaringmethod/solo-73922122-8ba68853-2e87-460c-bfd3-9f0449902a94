import './style.css';
import { solve, evaluateProof, buildTransitions, type JumpReport, type Proof } from './solver.ts';
import { AppState, defaultState, loadState, saveState, buildInput, signatureOf, parseOrder } from './state.ts';
import {
  buildCueCard,
  cueSelectionSignature,
  CUE_MAX_CANDIDATES,
  CUE_MAX_ORDER,
  type CueCard,
  type CueDest,
} from './cue.ts';

const MAX_N = 24;
const app = document.querySelector<HTMLDivElement>('#app')!;
let state: AppState = loadState();
pruneCueSelection();

function h(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') el.className = v;
    else el.setAttribute(k, v);
  }
  for (const c of children) el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return el;
}

/** 当前演奏次序解析结果（非法时为 null） */
function currentOrder(): number[] | null {
  const { order, error } = parseOrder(state.orderText, state.n);
  return error ? null : order;
}

function isStale(): boolean {
  if (!state.proof || !state.proofSignature) return false;
  const parsed = buildInput(state);
  if (!parsed.input) return true;
  return signatureOf(state, parsed.input.order, parsed.input.rests) !== state.proofSignature;
}

/** 旧校样在当前参数下的复评（用于红色标注） */
function staleReports(): JumpReport[] | null {
  if (!state.proof) return null;
  const order = currentOrder();
  if (!order || order.some((x) => x < 1 || x > state.proof!.n)) return null;
  const rests = state.restInputs.slice(0, order.length - 1).map(Number);
  if (rests.some((r) => !Number.isFinite(r))) return null;
  return evaluateProof(state.proof, order, rests, state.turnBeats);
}

function render(): void {
  app.innerHTML = '';
  app.append(renderSetup(), renderSequence(), renderProofArea(), renderCueArea());
}

/* ---------------- 区块 1：行数与每页上限 ---------------- */

function renderSetup(): HTMLElement {
  const block = h('section', { className: 'card' });
  block.append(h('h2', {}, '一、谱面参数'));

  const row = h('div', { className: 'grid3' });

  const nWrap = h('label', {}, h('span', {}, '简谱行数（1–24）'));
  const nInput = h('input', { type: 'number', min: '1', max: String(MAX_N), value: String(state.n) }) as HTMLInputElement;
  nInput.addEventListener('change', () => {
    const v = Math.min(MAX_N, Math.max(1, Number(nInput.value) || 1));
    state.n = v;
    if (state.lineText.length < v) {
      state.lineText.push(...Array.from({ length: v - state.lineText.length }, () => ''));
    } else {
      state.lineText.length = v;
    }
    commit();
  });
  nWrap.append(nInput);

  const lWrap = h('label', {}, h('span', {}, '每页行数上限 L'));
  const lInput = h('input', { type: 'number', min: '1', max: '24', value: String(state.linesPerPage) }) as HTMLInputElement;
  lInput.addEventListener('change', () => {
    state.linesPerPage = Math.max(1, Number(lInput.value) || 1);
    commit();
  });
  lWrap.append(lInput);

  const tWrap = h('label', {}, h('span', {}, '翻一组所需拍数 T'));
  const tInput = h('input', { type: 'number', min: '0.1', step: '0.5', value: String(state.turnBeats) }) as HTMLInputElement;
  tInput.addEventListener('change', () => {
    state.turnBeats = Math.max(0.1, Number(tInput.value) || 4);
    commit();
  });
  tWrap.append(tInput);

  row.append(nWrap, lWrap, tWrap);
  block.append(row);

  // 每行简谱文本
  const linesBox = h('div', { className: 'line-editor' });
  state.lineText.forEach((text, idx) => {
    const lab = h('label', { className: 'line-row' }, h('span', { className: 'line-no' }, `第 ${idx + 1} 行`));
    const inp = h('input', { type: 'text', value: text, placeholder: '简谱内容（可选），如 1 2 3 5 |' }) as HTMLInputElement;
    inp.addEventListener('input', () => {
      state.lineText[idx] = inp.value;
      saveState(state);
    });
    lab.append(inp);
    linesBox.append(lab);
  });
  block.append(linesBox);
  return block;
}

/* ---------------- 区块 2：演奏次序与休止拍数 ---------------- */

function renderSequence(): HTMLElement {
  const block = h('section', { className: 'card' });
  block.append(h('h2', {}, '二、演奏次序与每次跳转的休止拍数'));

  const orderWrap = h('label', { className: 'order-label' }, h('span', {}, '按实际演奏次序输入行号（逗号或空格分隔）'));
  const orderInput = h('textarea', { rows: '2' }) as HTMLTextAreaElement;
  orderInput.value = state.orderText;
  orderInput.addEventListener('input', () => {
    state.orderText = orderInput.value;
    const order = currentOrder();
    const need = order ? order.length - 1 : 0;
    if (state.restInputs.length < need) {
      state.restInputs.push(...Array.from({ length: need - state.restInputs.length }, () => '0'));
    } else {
      state.restInputs.length = need;
    }
    saveState(state);
    render();
    // 恢复焦点到末尾
    const ta = app.querySelector<HTMLTextAreaElement>('.order-label textarea');
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
  });
  orderWrap.append(orderInput);
  block.append(orderWrap);

  const order = currentOrder();
  if (!order) {
    block.append(h('p', { className: 'hint warn' }, '演奏次序格式有误，请先修正。'));
  } else {
    const transitions = buildTransitions({
      n: state.n,
      linesPerPage: state.linesPerPage,
      order,
      rests: state.restInputs.map(Number),
      turnBeats: state.turnBeats,
    });

    const table = h('table', { className: 'rest-table' });
    table.append(h('thead', {}, h('tr', {},
      h('th', {}, '步'), h('th', {}, '从'), h('th', {}, '到'), h('th', {}, '类型'), h('th', {}, '休止拍数'))));
    const tbody = h('tbody');
    transitions.forEach((tr, i) => {
      const trEl = h('tr', { className: tr.sequential ? 'seq' : 'jump' });
      trEl.append(h('td', {}, String(i + 1)), h('td', {}, String(tr.from)), h('td', {}, String(tr.to)));
      trEl.append(h('td', {}, tr.sequential ? '顺序进行' : '跳转'));
      const tdRest = h('td');
      const restInp = h('input', {
        type: 'number',
        min: '0',
        step: '0.5',
        value: state.restInputs[i] ?? '0',
        'aria-label': `第 ${i + 1} 步休止拍数`,
      }) as HTMLInputElement;
      restInp.addEventListener('input', () => {
        state.restInputs[i] = restInp.value;
        saveState(state);
        // 不整页重绘以免打断输入；仅刷新旧样标注区
        refreshStaleMarks();
      });
      tdRest.append(restInp);
      trEl.append(tdRest);
      tbody.append(trEl);
    });
    table.append(tbody);
    block.append(h('p', { className: 'hint' }, '顺序进行（原谱相邻行）不需要翻页休止；跳转步的休止将用于翻页校验。'));
    block.append(table);
  }

  const btnRow = h('div', { className: 'btn-row' });
  const solveBtn = h('button', { className: 'primary' }, '试排（求最少组数）') as HTMLButtonElement;
  solveBtn.addEventListener('click', onSolve);
  const resetBtn = h('button', {}, '恢复示例数据') as HTMLButtonElement;
  resetBtn.addEventListener('click', () => {
    state = defaultState();
    commit();
  });
  btnRow.append(solveBtn, resetBtn);
  block.append(btnRow);

  if (state.lastMessage) {
    block.append(h('p', { className: `hint ${state.lastMessage.kind}` }, state.lastMessage.text));
  }
  return block;
}

function onSolve(): void {
  const parsed = buildInput(state);
  if (parsed.error || !parsed.input) {
    state.lastMessage = { kind: 'error', text: parsed.error ?? '输入有误。' };
    commit();
    return;
  }
  const result = solve(parsed.input);
  if (!result.ok || !result.proof) {
    state.lastMessage = {
      kind: 'error',
      text: `无解：${result.reason ?? '当前休止拍数下找不到可行排法。'}（旧校样保留，可对照核对）`,
    };
    commit();
    return;
  }
  state.proof = result.proof;
  state.proofSignature = signatureOf(state, parsed.input.order, parsed.input.rests);
  state.lastMessage = {
    kind: 'ok',
    text: `试排成功：共 ${result.proof.groups} 组（${result.proof.groups * 2} 个版面），所有跳转的休止都够用，可打印。搜索节点 ${result.nodes}。`,
  };
  commit();
}

/* ---------------- 区块 3：校样 ---------------- */

function renderProofArea(): HTMLElement {
  const wrap = h('section', { className: 'card proof-card' });
  wrap.append(h('h2', {}, '三、校样（两页一组摊开）'));

  if (!state.proof) {
    wrap.append(h('p', { className: 'hint' }, '尚未生成校样。填好参数后点击“试排”。'));
    return wrap;
  }

  const stale = isStale();
  if (stale) {
    const reports = staleReports();
    const failed = reports?.filter((r) => !r.ok) ?? [];
    const banner = h('div', { className: 'banner warn' });
    banner.append(h('strong', {}, '参数已改动，这是旧校样，不可打印。'));
    if (reports === null) {
      banner.append(h('span', {}, ' 当前演奏次序无法在旧排版上复评，请先修正输入后重新试排。'));
    } else if (failed.length === 0) {
      banner.append(h('span', {}, ' 旧排版上所有跳转在新拍数下仍来得及，但仍需重新试排确认后才可打印。'));
    } else {
      banner.append(h('span', {}, ` 以下 ${failed.length} 处跳转在旧排版上来不及翻（已在下表与版面中标红）：`));
      const ul = h('ul', { className: 'fail-list' });
      for (const f of failed) {
        ul.append(h('li', {}, `第 ${f.index + 1} 步：第 ${f.from} 行 → 第 ${f.to} 行，需翻 ${f.turns} 次共 ${f.neededBeats} 拍，休止只有 ${f.rest} 拍。`));
      }
      banner.append(ul);
    }
    wrap.append(banner);
  } else {
    wrap.append(h('div', { className: 'banner ok' }, '当前校样与参数一致，全部跳转通过，可打印。'));
  }

  wrap.append(renderJumpTable(stale));
  wrap.append(renderSpreads(stale));

  const btnRow = h('div', { className: 'btn-row' });
  const printBtn = h('button', { className: 'primary' }, '打印校样 / 另存 PDF') as HTMLButtonElement;
  if (stale) {
    printBtn.setAttribute('disabled', 'true');
    printBtn.title = '参数改动后必须重新试排成功才能打印';
  } else {
    printBtn.addEventListener('click', () => window.print());
  }
  btnRow.append(printBtn);
  wrap.append(btnRow);
  return wrap;
}

function renderJumpTable(stale: boolean): HTMLElement {
  const reports = stale ? staleReports() : state.proof!.jumps;
  const table = h('table', { className: 'jump-table' });
  table.append(h('thead', {}, h('tr', {},
    h('th', {}, '步'), h('th', {}, '从（组）'), h('th', {}, '到（组）'),
    h('th', {}, '翻页次数'), h('th', {}, '所需拍数'), h('th', {}, '休止拍数'), h('th', {}, '判定'))));
  const tbody = h('tbody');
  if (!reports) {
    tbody.append(h('tr', {}, h('td', { colspan: '7', className: 'hint warn' }, '无法复评')));
  } else if (reports.length === 0) {
    tbody.append(h('tr', {}, h('td', { colspan: '7', className: 'hint' }, '没有跳转步（全部顺序进行）。')));
  } else {
    for (const j of reports) {
      const trEl = h('tr', { className: j.ok ? '' : 'fail' });
      trEl.append(
        h('td', {}, String(j.index + 1)),
        h('td', {}, `${j.from}（第${j.fromGroup}组）`),
        h('td', {}, `${j.to}（第${j.toGroup}组）`),
        h('td', {}, String(j.turns)),
        h('td', {}, String(j.neededBeats)),
        h('td', {}, String(j.rest)),
        h('td', {}, j.ok ? '够用' : '来不及'),
      );
      tbody.append(trEl);
    }
  }
  table.append(tbody);
  return table;
}

function renderSpreads(stale: boolean): HTMLElement {
  const reports = stale ? staleReports() : state.proof!.jumps;
  const failSteps = new Set<number>((reports ?? []).filter((r) => !r.ok).map((r) => r.index));
  const box = h('div', { className: 'spreads' });

  state.proof!.spreads.forEach((spread) => {
    const spreadEl = h('div', { className: 'spread' });
    spreadEl.append(h('div', { className: 'spread-title' }, `第 ${spread.group} 组`));
    const pages = h('div', { className: 'pages' });
    for (const page of [spread.left, spread.right]) {
      const pageEl = h('div', { className: `page ${page.blank ? 'blank' : ''}` });
      pageEl.append(h('div', { className: 'page-side' }, page.side === 'left' ? '左页' : '右页'));
      if (page.blank) {
        pageEl.append(h('div', { className: 'blank-mark' }, '空 页'));
      } else {
        const ol = h('ol', { className: 'staff-lines' });
        for (const lineNo of page.lines) {
          const li = h('li', {}, h('span', { className: 'line-tag' }, `第${lineNo}行`));
          li.append(h('span', { className: 'staff-text' }, state.lineText[lineNo - 1] || '（无内容）'));
          ol.append(li);
        }
        pageEl.append(ol);
      }
      pages.append(pageEl);
    }
    spreadEl.append(pages);

    // 标出与本跨页相关的失败跳转
    const related = (reports ?? []).filter(
      (r) => !r.ok && (r.fromGroup === spread.group || r.toGroup === spread.group) && failSteps.has(r.index),
    );
    for (const f of related) {
      spreadEl.append(h('div', { className: 'jump-flag' },
        `⚠ 第${f.index + 1}步 ${f.from}→${f.to}：需 ${f.neededBeats} 拍，仅 ${f.rest} 拍`));
    }
    box.append(spreadEl);
  });
  return box;
}

/** 休止拍数输入时局部刷新标注，避免整页重绘抢走焦点 */
function refreshStaleMarks(): void {
  if (!state.proof) return;
  const card = app.querySelector('.proof-card');
  if (!card) return;
  const fresh = renderProofArea();
  card.replaceWith(fresh);
}

/* ---------------- 区块 4：提示卡 ---------------- */

/** 剪除越界/重复的贴签与候选，保证选签签名可稳定比较 */
function pruneCueSelection(): void {
  const seen = new Set<number>();
  state.cueTagged = state.cueTagged
    .filter((x) => Number.isInteger(x) && x >= 1 && x <= state.n && !seen.has(x) && (seen.add(x), true))
    .sort((a, b) => a - b);
  const tagged = new Set(state.cueTagged);
  const candSeen = new Set<number>();
  state.cueCandidates = state.cueCandidates
    .filter(
      (x) =>
        Number.isInteger(x) &&
        x >= 1 &&
        x <= state.n &&
        !tagged.has(x) &&
        !candSeen.has(x) &&
        (candSeen.add(x), true),
    )
    .sort((a, b) => a - b)
    .slice(0, CUE_MAX_CANDIDATES);
}

/** 提示卡与当前校样、选签是否相符（决定打印按钮是否可用） */
function cueCardMatchesCurrent(): boolean {
  if (!state.proof || !state.proofSignature || !state.cueCard) return false;
  if (isStale()) return false;
  const card = state.cueCard;
  return (
    card.proofSignature === state.proofSignature &&
    card.selectionSignature === cueSelectionSignature(state.cueTagged, state.cueCandidates) &&
    card.ok &&
    card.error === null
  );
}

function destLabel(proof: Proof, dest: CueDest): string {
  if (dest === null) return '收尾';
  const group = proof.groupLines.findIndex((lines) => lines.includes(dest));
  if (group < 0) return `第 ${dest} 行`;
  const idx = proof.groupLines[group]!.indexOf(dest);
  const side = idx < proof.linesPerPage ? '左页' : '右页';
  return `第 ${dest} 行（第 ${group + 1} 组 · ${side}）`;
}

function tagLabel(tag: number | null): string {
  return tag === null ? '无签' : `签行 ${tag}`;
}

/** 是否命中“同一查法 → 不同去向”的歧义 */
function findCueConflict(card: CueCard, current: number, departedTag: number | null) {
  return card.conflicts.find((c) => c.current === current && c.departedTag === departedTag) ?? null;
}

function renderCueArea(): HTMLElement {
  const wrap = h('section', { className: 'card cue-card' });
  wrap.append(h('h2', {}, '四、提示卡（当前行 + 最近离开的带签行 → 下一行 / 收尾）'));

  if (!state.proof) {
    wrap.append(h('p', { className: 'hint' }, '先试排出校样，再勾选已贴签行与候选补签行，然后生成提示卡。'));
    return wrap;
  }

  const proof = state.proof;
  const stale = isStale();
  if (stale) {
    wrap.append(h('div', { className: 'banner warn' }, '校样已过期：提示卡与当前校样不相符，不可打印。请先重新试排。'));
  }

  // —— 选签区 ——
  const selectBox = h('div', { className: 'cue-select' });
  selectBox.append(h('p', { className: 'hint' }, '勾出已经贴签的行；再选最多 18 行作为可补签的候选。计算时会穷举候选组合，取补签枚数最少的方案。'));

  const candidateCount = state.cueCandidates.length;
  const tagGrid = h('div', { className: 'tag-grid' });
  for (let line = 1; line <= proof.n; line++) {
    const isTagged = state.cueTagged.includes(line);
    const isCandidate = state.cueCandidates.includes(line);
    const row = h('div', { className: 'tag-row' });
    const placement = proof.groupLines.findIndex((lines) => lines.includes(line));
    const sideIdx = placement >= 0 ? proof.groupLines[placement]!.indexOf(line) : -1;
    const side = sideIdx >= 0 && sideIdx < proof.linesPerPage ? '左' : '右';
    row.append(h('span', { className: 'tag-line' }, `第 ${line} 行`));
    row.append(h('span', { className: 'tag-loc' }, placement >= 0 ? `第${placement + 1}组${side}页` : ''));

    const tagLabelEl = h('label', { className: 'tag-check' });
    const tagBox = h('input', { type: 'checkbox', 'data-role': 'tagged', 'data-line': String(line) }) as HTMLInputElement;
    tagBox.checked = isTagged;
    tagBox.setAttribute('aria-label', `第 ${line} 行已贴签`);
    tagBox.addEventListener('change', () => {
      if (tagBox.checked) {
        if (!state.cueTagged.includes(line)) state.cueTagged.push(line);
        state.cueCandidates = state.cueCandidates.filter((x) => x !== line);
      } else {
        state.cueTagged = state.cueTagged.filter((x) => x !== line);
      }
      noteCueSelectionChanged();
      commit();
    });
    tagLabelEl.append(tagBox, document.createTextNode('已贴签'));
    row.append(tagLabelEl);

    const candLabelEl = h('label', { className: 'tag-check' });
    const candBox = h('input', { type: 'checkbox', 'data-role': 'candidate', 'data-line': String(line) }) as HTMLInputElement;
    candBox.checked = isCandidate;
    candBox.setAttribute('aria-label', `第 ${line} 行可补签`);
    candBox.disabled = isTagged || (!isCandidate && candidateCount >= CUE_MAX_CANDIDATES);
    candBox.title = isTagged
      ? '已贴签的行不再作为候选'
      : !isCandidate && candidateCount >= CUE_MAX_CANDIDATES
        ? `候选最多 ${CUE_MAX_CANDIDATES} 行`
        : '';
    candBox.addEventListener('change', () => {
      if (candBox.checked) {
        if (!state.cueCandidates.includes(line) && state.cueCandidates.length < CUE_MAX_CANDIDATES) {
          state.cueCandidates.push(line);
        }
      } else {
        state.cueCandidates = state.cueCandidates.filter((x) => x !== line);
      }
      noteCueSelectionChanged();
      commit();
    });
    candLabelEl.append(candBox, document.createTextNode('可补签'));
    row.append(candLabelEl);
    tagGrid.append(row);
  }
  selectBox.append(tagGrid);
  selectBox.append(h('p', { className: 'hint' }, `候选 ${candidateCount} / ${CUE_MAX_CANDIDATES} 行；行号数 ${proof.order.length} / ${CUE_MAX_ORDER}。`));

  const btnRow = h('div', { className: 'btn-row' });
  const computeBtn = h('button', { className: 'primary' }, '计算提示卡（补签最少）') as HTMLButtonElement;
  computeBtn.addEventListener('click', () => onComputeCue(proof));
  const resetBtn = h('button', {}, '清空贴签与候选') as HTMLButtonElement;
  resetBtn.addEventListener('click', () => {
    state.cueTagged = [];
    state.cueCandidates = [];
    noteCueSelectionChanged();
    commit();
  });
  btnRow.append(computeBtn, resetBtn);
  if (stale) {
    computeBtn.disabled = true;
    computeBtn.title = '校样过期，请先重新试排';
  }
  selectBox.append(btnRow);

  if (state.cueMessage) {
    selectBox.append(h('p', { className: `hint ${state.cueMessage.kind}` }, state.cueMessage.text));
  }
  wrap.append(selectBox);

  const card = state.cueCard;
  if (!card) {
    wrap.append(h('p', { className: 'hint' }, '尚未生成提示卡。勾选后点击“计算提示卡”。'));
    return wrap;
  }

  wrap.append(renderCueCardBody(card, proof));
  return wrap;
}

/** 选签改动：保留旧卡作对照，但立即标为不相符、不可打印，等待重算 */
function noteCueSelectionChanged(): void {
  if (state.cueCard) {
    state.cueMessage = { kind: 'info', text: '选签已改动：上方旧卡与当前选签不相符，不可打印；请点击“计算提示卡”重算。' };
  } else {
    state.cueMessage = null;
  }
}

function onComputeCue(proof: Proof): void {
  if (isStale() || !state.proofSignature) {
    state.cueMessage = { kind: 'error', text: '校样与当前参数不符，请先重新试排后再计算提示卡。' };
    commit();
    return;
  }
  const card = buildCueCard(proof, state.cueTagged, state.cueCandidates, state.proofSignature);
  state.cueCard = card;
  if (card.error) {
    state.cueMessage = { kind: 'error', text: card.error };
  } else if (!card.ok) {
    state.cueMessage = {
      kind: 'error',
      text: `无解：${card.reason ?? '候选补签无法消除歧义。'}可改选候选签位或调整试排后重算。`,
    };
  } else if (card.added.length === 0) {
    state.cueMessage = { kind: 'ok', text: '只用已贴签即可让每种查法唯一，无需补签。' };
  } else {
    state.cueMessage = {
      kind: 'ok',
      text: `补签最少方案：${card.added.length} 枚（${card.added.map((x) => `第 ${x} 行`).join('、')}），已核对 ${card.tried} 种候选组合。`,
    };
  }
  commit();
}

function renderCueCardBody(card: CueCard, proof: Proof): HTMLElement {
  const body = h('div', { className: 'cue-card-body' });
  const printable = cueCardMatchesCurrent();

  if (card.error) {
    body.append(h('div', { className: 'banner warn' }, `提示卡无法生成：${card.error}`));
    return body;
  }

  if (!card.ok) {
    body.append(h('div', { className: 'banner warn' }, `无解：${card.reason ?? ''} 校样没有可用的提示卡，不可打印。`));
    body.append(h('p', { className: 'hint' }, '以下为“只用已贴签”时同一查法对应不同去向的两次演奏位置（可供改选签位或重新试排）：'));
    const table = h('table', { className: 'conflict-table' });
    table.append(h('thead', {}, h('tr', {},
      h('th', {}, '当前行'), h('th', {}, '最近离开的带签行'),
      h('th', {}, '演奏位置 1'), h('th', {}, '去向 1'),
      h('th', {}, '演奏位置 2'), h('th', {}, '去向 2'))));
    const tbody = h('tbody');
    for (const c of card.conflicts) {
      const trEl = h('tr', { className: 'fail' });
      trEl.append(
        h('td', {}, `第 ${c.current} 行`),
        h('td', {}, tagLabel(c.departedTag)),
        h('td', {}, `第 ${c.a.position} 个行号`),
        h('td', {}, destLabel(proof, c.a.dest)),
        h('td', {}, `第 ${c.b.position} 个行号`),
        h('td', {}, destLabel(proof, c.b.dest)),
      );
      tbody.append(trEl);
    }
    if (card.conflicts.length === 0) {
      tbody.append(h('tr', {}, h('td', { colspan: '6', className: 'hint' }, '当前选签下没有可展示的歧义明细。')));
    }
    table.append(tbody);
    body.append(table);
    body.append(h('p', { className: 'hint warn' }, '改完签位或试排参数后可点击“计算提示卡”重算；两者相符且无解时仍不可打印。'));
    return body;
  }

  // —— 补签清单 ——
  if (!printable) {
    body.append(h('div', { className: 'banner warn' }, '这份结果与当前校样或选签已不相符，不可打印；请重新计算。'));
  }
  body.append(h('div', { className: 'banner ok' },
    card.added.length === 0
      ? `提示卡可用：只用 ${card.tagged.length} 枚已贴签，无需补签。`
      : `提示卡可用：补签 ${card.added.length} 枚（已贴签 ${card.tagged.length} 枚全部沿用）。`));

  if (card.added.length > 0) {
    const tagTable = h('table', { className: 'added-table' });
    tagTable.append(h('thead', {}, h('tr', {},
      h('th', {}, '补签组号'), h('th', {}, '页'), h('th', {}, '行号'))));
    const tbody = h('tbody');
    for (const p of card.addedPlacements) {
      tbody.append(h('tr', {},
        h('td', {}, `第 ${p.group} 组`),
        h('td', {}, p.side === 'left' ? '左页' : '右页'),
        h('td', {}, `第 ${p.line} 行`),
      ));
    }
    tagTable.append(tbody);
    body.append(tagTable);
  }

  // —— 每种查法的去向 ——
  const lookupTable = h('table', { className: 'cue-table' });
  lookupTable.append(h('thead', {}, h('tr', {},
    h('th', {}, '当前行'), h('th', {}, '最近离开的带签行'), h('th', {}, '去向'), h('th', {}, '出现位置'))));
  const lookupBody = h('tbody');
  for (const entry of card.entries) {
    const trEl = h('tr', { className: findCueConflict(card, entry.current, entry.departedTag) ? 'fail' : '' });
    trEl.append(
      h('td', {}, `第 ${entry.current} 行`),
      h('td', {}, tagLabel(entry.departedTag)),
      h('td', {}, destLabel(proof, entry.dest)),
      h('td', {}, entry.positions.map((p) => `第 ${p} 个`).join('、')),
    );
    lookupBody.append(trEl);
  }
  lookupTable.append(lookupBody);
  body.append(lookupTable);

  // —— 操作区 ——
  const btnRow = h('div', { className: 'btn-row no-print' });
  const printBtn = h('button', { className: 'primary' }, '打印校样与提示卡') as HTMLButtonElement;
  if (!printable) {
    printBtn.disabled = true;
    printBtn.title = '提示卡需与当前校样和选签相符、且计算成功才可打印';
  } else {
    printBtn.addEventListener('click', () => {
      document.body.classList.add('print-with-cue');
      window.print();
      document.body.classList.remove('print-with-cue');
    });
  }
  btnRow.append(printBtn);
  body.append(btnRow);
  return body;
}

function commit(): void {
  pruneCueSelection();
  saveState(state);
  render();
}

render();