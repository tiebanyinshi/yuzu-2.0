// 成本卡导入写库（店主 2026-12-12，docs/COST_CARDS.md 第 12 节）：命令行 import-cost-cards 与 ERP「成本卡」页的「导入成本卡表」（第 12.2 节，web.ts）共用；
// 别的地方从 index.ts 引用（docs/CONVENTIONS.md：领域文件夹只通过 index.ts 对外）。
// 导成餐饮板块的原料（ERP 里已有同名、计量单位一样的沿用）与一个部门（默认出品部）的快捷成本卡（CC31、CC32）：
//   每张卡照建卡的写法插入一张卡与原料行，随即作废（原因「导入为快捷成本卡」，不算进哪一天的成本、不进当日汇总与看板），
//   快捷成本卡指着它（cost_card_quicks.card_id；卡删了照旧能带，迁移 886 的约定）；同名的快捷成本卡换成新卡（CC26）。
// 重跑同一份表：原料都已建好、快捷成本卡的原料与用量没变的跳过，不重复建。
// 预览算出一个摘要（planHash：文件摘要 + 部门 + 算出来的原料、每张卡与快捷成本卡的去向）；页面生效时带回，锁住以后重新算一遍，
// 对不上（预览以后有人改了原料的价、建了同名的快捷成本卡，或文件换过）就拒绝、请重新预览。命令行不带，锁住以后算的为准。
// 加锁（docs/LOCKING.md「成本卡」）：（页面）操作编号的咨询锁 → 导入的咨询锁（同一家店同时只跑一份）→ 餐饮板块在用的原料按 id 升序 FOR SHARE
// （与建卡、改价、删除原料同一方向）→ 新建原料 → 每张卡：单号计数 → 插入卡与原料行 → 作废 → 快捷成本卡（按「板块 + 部门 + 品名」换卡）
// → 导入记录（cost_card_imports，迁移 888）。整份一个事务：有一处不对整份不写。

import { createHash, randomUUID } from 'node:crypto';
import { departmentName } from '@shared/positions';
import { COST_BOARD_LABELS, COST_BOARDS, yuanText, type CostBoard } from '@shared/cost-cards';
import { COST_IMPORT_DIFF_CENTS, type CostCardImportResult, type CostImportQuickStatus, type CostImportSummary } from '@shared/cost-card-import';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { conflict, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { nextDocNo, withTx } from '../../lib/tx';
import { insertCard, markQuick } from '../cost-cards';
import { businessDate } from '../frontdesk/index';
import { planCostCardImport, sameCost, type CostImportPlan, type ExistingItem, type PlannedCard, type RawCard } from '../../spreadsheets/cost-card-import/parse';

/** 默认导到哪个板块：厨房的成本卡都是餐饮（第四次优化起页面可选板块，各部门按标准模板填好再导，docs/COST_CARDS.md 第 13 节） */
export const DEFAULT_IMPORT_BOARD: CostBoard = 'dining';

/** 命令行的 --board：不写是餐饮，写错了说清能写什么 */
export function importBoardArg(v: string | undefined): CostBoard {
  const b = v ?? DEFAULT_IMPORT_BOARD;
  if (!(COST_BOARDS as readonly string[]).includes(b)) throw new Error(`没有「${b}」这个板块（--board 写 dining 餐饮、ent 娱乐、kangmei 康美、daily 每日用品）`);
  return b as CostBoard;
}
/** 导入用的卡随即作废的原因（卡本身不算进哪一天的成本，只给快捷成本卡带原料） */
export const IMPORT_VOID_REASON = '导入为快捷成本卡';

export type QuickStatus = CostImportQuickStatus;

export interface CostImportPreview {
  plan: CostImportPlan;
  /** 每张卡（与 plan.cards 同序）：新建快捷成本卡、换成新卡、原料与用量没变跳过 */
  quicks: QuickStatus[];
  board: CostBoard;
  dept: string | null;
  /** 预览的摘要：页面生效时带回，锁住以后重新算的对不上就拒绝 */
  planHash: string;
}

/** 导入了什么（导入记录的那一行；重提时原样返回） */
export type CostImportRecord = Omit<CostCardImportResult, 'replayed'>;

type ItemRow = { id: number; name: string; unit: ExistingItem['unit']; pcLabel: string; sizeMilli: number; priceCents: number };

/** 这个板块在用的原料（写入时 FOR SHARE：导入期间别人改不了价、删不了，与建卡同一方向） */
async function loadItems(db: Db, board: CostBoard, lock: boolean): Promise<ExistingItem[]> {
  const rows = await db<ItemRow[]>`
    SELECT id, btrim(name) AS name, unit, pc_label, size_milli, price_cents FROM cost_items
    WHERE store_id = ${currentStoreId()} AND board = ${board} AND deleted_at IS NULL
    ORDER BY id ${lock ? db`FOR SHARE` : db``}`;
  return rows.map((r) => ({ id: Number(r.id), name: r.name, unit: r.unit, pcLabel: r.pcLabel, sizeMilli: Number(r.sizeMilli), priceCents: Number(r.priceCents) }));
}

/** 这个部门在用的快捷成本卡：品名 → 那张卡的原料与用量（「原料:用量」按原料排好） */
async function loadQuicks(db: Db, board: CostBoard, dept: string | null): Promise<Map<string, string>> {
  const rows = await db<{ name: string; lines: string | null }[]>`
    SELECT btrim(q.name) AS name, string_agg(l.item_id || ':' || l.qty_milli, ',' ORDER BY l.item_id) AS lines
    FROM cost_card_quicks q LEFT JOIN cost_card_item_lines l ON l.card_id = q.card_id
    WHERE q.store_id = ${currentStoreId()} AND q.board = ${board} AND coalesce(q.dept, '') = ${dept ?? ''} AND q.removed_at IS NULL
    GROUP BY q.id, q.name`;
  return new Map(rows.map((r) => [r.name, r.lines ?? '']));
}

/** 一张卡的原料与用量（原料都已在 ERP 里才算得出来；有要新建的原料就一定不一样） */
function linesKey(card: PlannedCard, plan: CostImportPlan): string | null {
  const ids = card.lines.map((l) => ({ id: plan.items[l.item]!.existing?.id, qty: l.qtyMilli }));
  if (ids.some((x) => x.id === undefined)) return null;
  return ids
    .sort((a, b) => a.id! - b.id!)
    .map((x) => `${x.id}:${x.qty}`)
    .join(',');
}

function quickStatuses(plan: CostImportPlan, quicks: Map<string, string>): QuickStatus[] {
  return plan.cards.map((c) => {
    const had = quicks.get(c.name);
    if (had === undefined) return 'new';
    return linesKey(c, plan) === had ? 'same' : 'replace';
  });
}

/** 预览的摘要：同一家店、同一份文件、同一个板块与部门，算出来的原料（含沿用的 ERP 原料与它的现价）、每张卡与快捷成本卡的去向都一样才一样 */
function planHashOf(plan: CostImportPlan, quicks: readonly QuickStatus[], board: CostBoard, dept: string | null, sha256: string): string {
  return createHash('sha256')
    .update(JSON.stringify({ v: 1, store: currentStoreId(), board, dept, sha256, plan, quicks }))
    .digest('hex');
}

/** 预览：只读，算出要建的原料、每张卡，与 ERP 里已有的对上（sha256：文件的摘要，进预览的摘要） */
export async function previewCostCardImport(db: Db, raw: RawCard[], dept: string | null, sha256: string, board: CostBoard = DEFAULT_IMPORT_BOARD): Promise<CostImportPreview> {
  const plan = planCostCardImport(raw, await loadItems(db, board, false));
  const quicks = quickStatuses(plan, await loadQuicks(db, board, dept));
  return { plan, quicks, board, dept, planHash: planHashOf(plan, quicks, board, dept, sha256) };
}

export interface CostImportOptions {
  operatorId: number;
  /** 导到哪个板块（原料建在这个板块、快捷成本卡记在这个板块）；默认餐饮 */
  board?: CostBoard;
  dept: string | null;
  fileName: string;
  sha256: string;
  /** 这次导入的操作编号与原请求的摘要（记在导入记录上；命令行每次另起一个编号） */
  clientKey: string;
  requestHash: string;
  /** 页面带回的预览摘要：锁住以后重新算的对不上就拒绝；命令行不带 */
  planHash?: string;
  ip?: string;
}

type ImportRow = Omit<CostImportRecord, 'deptName'>;
const importColumns = (db: Db) => db`id, file_name, board, dept, cards, items_created, items_reused, quicks_created, quicks_replaced, quicks_same, created_at`;
const recordOf = (r: ImportRow): CostImportRecord => ({ ...r, deptName: departmentName(r.dept) });

/** 同一个操作编号导过的那一次（没有为空）：页面原样重提时返回它 */
export async function importByKey(db: Db, clientKey: string): Promise<{ record: CostImportRecord; requestHash: string } | null> {
  const [row] = await db<(ImportRow & { requestHash: string })[]>`SELECT ${importColumns(db)}, request_hash FROM cost_card_imports WHERE client_key = ${clientKey}`;
  if (!row) return null;
  const { requestHash, ...record } = row;
  return { record: recordOf(record), requestHash };
}

/**
 * 写入（在调用方的事务里）：导入的咨询锁 → 原料 FOR SHARE、锁住以后重新算一遍（与页面的预览对不上拒绝）→ 新建原料 → 每张卡与快捷成本卡
 * → 导入记录与审计。表里有一处不对整份不写
 */
export async function runCostCardImport(tx: Tx, deps: Deps, raw: RawCard[], opts: CostImportOptions): Promise<CostImportRecord> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`yuzu.cost_card_import:${currentStoreId()}`}, 0))`;
  const BOARD = opts.board ?? DEFAULT_IMPORT_BOARD;
  const plan = planCostCardImport(raw, await loadItems(tx, BOARD, true));
  if (plan.errors.length) {
    throw unprocessable('IMPORT_INVALID', `表里有 ${plan.errors.length} 处不对，整份没有导入：${plan.errors.slice(0, 5).join('；')}`, { errors: plan.errors.slice(0, 50) });
  }
  const statuses = quickStatuses(plan, await loadQuicks(tx, BOARD, opts.dept));
  if (opts.planHash !== undefined && planHashOf(plan, statuses, BOARD, opts.dept, opts.sha256) !== opts.planHash) {
    throw conflict('IMPORT_STALE', '预览以后原料的价、快捷成本卡有变化（或文件换过），这份没有导入；请重新预览，核对后再生效');
  }
  const actor = { actor: { id: opts.operatorId }, ip: opts.ip };

  const ids: number[] = [];
  for (const it of plan.items) {
    if (it.existing) {
      ids.push(it.existing.id);
      continue;
    }
    const body = { board: BOARD, name: it.name, unit: it.unit, pack: it.pack, sizeMilli: it.sizeMilli, pcLabel: it.pcLabel, priceCents: it.priceCents };
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO cost_items (board, name, unit, pack, size_milli, pc_label, price_cents, client_key, request_hash, created_by)
      VALUES (${BOARD}, ${it.name}, ${it.unit}, ${it.pack}, ${it.sizeMilli}, ${it.pcLabel}, ${it.priceCents}, ${randomUUID()}, ${hashRequest(body)}, ${opts.operatorId})
      RETURNING id`;
    ids.push(Number(row!.id));
    await writeAudit(tx, {
      staffId: opts.operatorId,
      action: 'cost_item',
      targetType: 'cost_item',
      targetId: row!.id,
      detail: { ...body, import: opts.fileName, source: it.source },
      ip: opts.ip,
    });
  }

  const date = await businessDate(tx, deps, new Date());
  for (const [i, card] of plan.cards.entries()) {
    if (statuses[i] === 'same') continue;
    const lines = card.lines.map((l) => ({ itemId: ids[l.item]!, qtyMilli: l.qtyMilli, priceCents: plan.items[l.item]!.priceCents, cents: l.cents }));
    const cardNo = await nextDocNo(tx, 'cost_card', 'CB', date);
    const requestHash = hashRequest({ import: opts.sha256, board: BOARD, name: card.name, lines: lines.map((l) => [l.itemId, l.qtyMilli]) });
    const id = await insertCard(tx, { cardNo, board: BOARD, name: card.name, date, total: card.totalCents, clientKey: randomUUID(), requestHash, createdBy: opts.operatorId, dept: opts.dept }, lines);
    await tx`UPDATE cost_cards SET voided_at = now(), voided_by = ${opts.operatorId}, void_reason = ${IMPORT_VOID_REASON}, void_key = ${randomUUID()} WHERE id = ${id}`;
    await markQuick(tx, { id, board: BOARD, dept: opts.dept, name: card.name }, actor);
  }

  const counts = {
    cards: plan.cards.length,
    itemsCreated: plan.items.filter((it) => !it.existing).length,
    itemsReused: plan.items.filter((it) => it.existing).length,
    quicksCreated: statuses.filter((s) => s === 'new').length,
    quicksReplaced: statuses.filter((s) => s === 'replace').length,
    quicksSame: statuses.filter((s) => s === 'same').length,
  };
  const [row] = await tx<ImportRow[]>`
    INSERT INTO cost_card_imports (client_key, request_hash, file_name, file_sha256, board, dept, cards, items_created, items_reused,
                                   quicks_created, quicks_replaced, quicks_same, created_by)
    VALUES (${opts.clientKey}, ${opts.requestHash}, ${opts.fileName}, ${opts.sha256}, ${BOARD}, ${opts.dept}, ${counts.cards}, ${counts.itemsCreated},
            ${counts.itemsReused}, ${counts.quicksCreated}, ${counts.quicksReplaced}, ${counts.quicksSame}, ${opts.operatorId})
    RETURNING ${importColumns(tx)}`;
  const record = recordOf(row!);
  await writeAudit(tx, {
    staffId: opts.operatorId,
    action: 'cost_card_import',
    targetType: 'cost_card_import',
    targetId: record.id,
    detail: {
      fileName: opts.fileName,
      sha256: opts.sha256,
      board: BOARD,
      dept: opts.dept,
      clientKey: opts.clientKey,
      ...counts,
      summary: `导入成本卡表（${opts.fileName}）：${counts.cards} 张卡导成${opts.dept ? departmentName(opts.dept) : '不限部门'}的快捷成本卡，新建 ${counts.quicksCreated} 张、换成新卡 ${counts.quicksReplaced} 张、没变跳过 ${counts.quicksSame} 张；原料新建 ${counts.itemsCreated} 样、沿用 ${counts.itemsReused} 样`,
    },
    ip: opts.ip,
  });
  return record;
}

/** 命令行写入（一个事务）：锁住以后重新算一遍，以锁住以后的为准；导入记录另起一个操作编号 */
export async function applyCostCardImport(
  deps: Deps,
  raw: RawCard[],
  opts: { operatorId: number; board?: CostBoard; dept: string | null; fileName: string; sha256: string },
): Promise<CostImportRecord> {
  const board = opts.board ?? DEFAULT_IMPORT_BOARD;
  // 餐饮（原来的默认）不进摘要：与加板块以前的写法一样
  const requestHash = hashRequest({ via: 'cli', fileSha256: opts.sha256, fileName: opts.fileName, dept: opts.dept, ...(board === DEFAULT_IMPORT_BOARD ? {} : { board }) });
  return withTx(deps.sql, async (tx) => {
    return runCostCardImport(tx, deps, raw, { ...opts, clientKey: randomUUID(), requestHash });
  });
}

// ───────────────────────── 预览的摘要（命令行打印、页面列出，同一份） ─────────────────────────

const yuan = (c: number) => `¥${yuanText(c)}`;
const listOf = (names: string[], max = 12) => (names.length > max ? `${names.slice(0, max).join('、')} 等 ${names.length} 样` : names.join('、'));

/** 对不上的原因：表里「原料成本」的求和漏了行，或者按采购价算与师傅估的整数不一样 */
function diffReason(card: PlannedCard, plan: CostImportPlan): string {
  const sheetLines = card.lines.reduce((n, l) => n + (l.sheetCents ?? 0), 0);
  if (card.sheetRawCents !== null && Math.abs(card.sheetRawCents - sheetLines) > 1) {
    return `表里「原料成本」的求和漏了行：写的 ${yuan(card.sheetRawCents)}，各行加起来 ${yuan(sheetLines)}`;
  }
  const off = card.lines.filter((l) => l.sheetCents !== null && Math.abs(l.cents - l.sheetCents) >= COST_IMPORT_DIFF_CENTS);
  if (!off.length) return '';
  return `按购入价钱算，表里是估的整数：${off.map((l) => `${plan.items[l.item]!.name} ${yuan(l.sheetCents!)} → ${yuan(l.cents)}`).join('、')}`;
}

/** 预览的摘要：认出几张卡、原料新建与沿用、价钱是怎么来的、快捷成本卡的去向、与表格对不上的几张 */
export function costImportSummary(p: CostImportPreview): CostImportSummary {
  const { plan } = p;
  const fresh = plan.items.filter((it) => !it.existing);
  const reused = plan.items.filter((it) => it.existing);
  const byFrom = (f: string) => fresh.filter((it) => it.priceFrom === f);
  const count = (s: QuickStatus) => p.quicks.filter((x) => x === s).length;
  const surcharged = plan.cards.filter((c) => c.surchargeBp > 0);
  return {
    board: p.board,
    dept: p.dept,
    deptName: p.dept ? departmentName(p.dept) : '不限部门',
    sheets: plan.sheets,
    cards: plan.cards.length,
    items: { total: plan.items.length, created: fresh.length, reused: reused.length },
    semi: byFrom('card').map((it) => ({ name: it.name, fromCard: it.fromCard ?? '' })),
    derived: byFrom('derived').map((it) => it.name),
    unpriced: byFrom('none').map((it) => it.name),
    renamed: plan.items.filter((it) => it.renamed).map((it) => ({ name: it.name, sourceName: it.sourceName, reason: it.renamed! })),
    repriced: reused.filter((it) => it.sheet && !sameCost(it.sheet, it.existing!)).map((it) => it.name),
    quicks: { created: count('new'), replaced: count('replace'), same: count('same') },
    replacedNames: plan.cards.filter((_, i) => p.quicks[i] === 'replace').map((c) => c.name),
    surcharge: surcharged.length ? { cards: surcharged.length, rates: [...new Set(surcharged.map((c) => c.surchargeBp))].map((bp) => `${bp / 100}%`).join(' / ') } : null,
    merged: plan.cards.filter((c) => c.merged.length).map((c) => ({ card: c.name, items: c.merged })),
    renumbered: plan.cards.filter((c) => c.name !== c.title).map((c) => ({ sheet: c.sheet, row: c.row, name: c.name })),
    diffs: plan.cards
      .filter((c) => c.sheetTotalCents !== null && Math.abs(c.totalCents - c.sheetTotalCents) >= COST_IMPORT_DIFF_CENTS)
      .map((c) => ({ sheet: c.sheet, row: c.row, name: c.name, sheetCents: c.sheetTotalCents!, importCents: c.totalCents, reason: diffReason(c, plan) })),
    errors: plan.errors,
    list: plan.cards.map((c, i) => ({ sheet: c.sheet, row: c.row, name: c.name, lines: c.lines.length, totalCents: c.totalCents, status: p.quicks[i]! })),
  };
}

/** 预览打印成几行字（命令行） */
export function costImportReport(p: CostImportPreview): string[] {
  const s = costImportSummary(p);
  const out: string[] = [];
  out.push(`认出 ${s.cards} 张成本卡：${s.sheets.map((x) => `「${x.name}」${x.cards} 张`).join('、')}`);
  out.push(`导到：${COST_BOARD_LABELS[s.board]}板块 · ${s.deptName}的快捷成本卡（建单页「快捷成本卡」里点一下带出原料与用量；不算进任何一天的成本）`);
  out.push(`原料 ${s.items.total} 样：新建 ${s.items.created} 样，沿用 ERP 里已有的 ${s.items.reused} 样`);
  if (s.semi.length) out.push(`  · 半成品 ${s.semi.length} 样，采购价是本表那张卡的总成本：${listOf(s.semi.map((it) => `${it.name}（${it.fromCard}）`))}`);
  if (s.derived.length) out.push(`  · 表里只写了成本、按成本反推采购价的 ${s.derived.length} 样（以后在「填单换价」改成真实采购价）：${listOf(s.derived)}`);
  if (s.unpriced.length) out.push(`  · 表里没写价格、按 0 建的 ${s.unpriced.length} 样（外联部在「填单换价」补）：${listOf(s.unpriced, 30)}`);
  if (s.renamed.length)
    out.push(
      `  · 改了名字的 ${s.renamed.length} 样（同名不同价或与 ERP 里的单位不同）：${listOf(
        s.renamed.map((it) => it.name),
        30,
      )}`,
    );
  if (s.repriced.length) out.push(`  · 沿用的原料里 ${s.repriced.length} 样 ERP 现价与表里不同，按 ERP 现价算：${listOf(s.repriced)}`);
  out.push(`快捷成本卡 ${s.cards} 张：新建 ${s.quicks.created} 张，同名的换成新卡 ${s.quicks.replaced} 张，原料与用量没变跳过 ${s.quicks.same} 张`);
  if (s.replacedNames.length) out.push(`  · 换成新卡（覆盖原来那张快捷成本卡）：${listOf(s.replacedNames, 30)}`);
  if (s.surcharge) out.push(`  · ${s.surcharge.cards} 张每张多一行「损耗及调味料」（原料成本的 ${s.surcharge.rates}，与表格的总成本一致）`);
  if (s.merged.length) out.push(`  · 同一样原料写了两行、合成一行：${s.merged.map((c) => `${c.card}（${c.items.join('、')}）`).join('、')}`);
  if (s.renumbered.length) out.push(`  · 菜名重复、加了编号：${s.renumbered.map((c) => `${c.sheet} 第 ${c.row} 行 → ${c.name}`).join('、')}`);
  out.push(s.diffs.length ? `合计与表格的总成本差 ${yuan(COST_IMPORT_DIFF_CENTS)} 以上的 ${s.diffs.length} 张：` : '每张卡的合计都与表格的总成本一致（差不到 ¥0.05）');
  for (const d of s.diffs) out.push(`  ${d.sheet} 第 ${d.row} 行「${d.name}」：表格 ${yuan(d.sheetCents)} → 导入 ${yuan(d.importCents)}${d.reason ? `（${d.reason}）` : ''}`);
  for (const e of s.errors) out.push(`✗ ${e}`);
  return out;
}
