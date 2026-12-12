// 成本卡导入写库（店主 2026-12-12，docs/COST_CARDS.md 第 12 节）：命令行 import-cost-cards 用，默认只预览，--apply 才写。
// 导成餐饮板块的原料（ERP 里已有同名、计量单位一样的沿用）与一个部门（默认出品部）的快捷成本卡（CC31、CC32）：
//   每张卡照建卡的写法插入一张卡与原料行，随即作废（原因「导入为快捷成本卡」，不算进哪一天的成本、不进当日汇总与看板），
//   快捷成本卡指着它（cost_card_quicks.card_id；卡删了照旧能带，迁移 886 的约定）；同名的快捷成本卡换成新卡（CC26）。
// 重跑同一份表：原料都已建好、快捷成本卡的原料与用量没变的跳过，不重复建。
// 加锁（docs/LOCKING.md「成本卡」）：导入的咨询锁（同一家店同时只跑一份）→ 餐饮板块在用的原料按 id 升序 FOR SHARE
// （与建卡、改价、删除原料同一方向）→ 新建原料 → 每张卡：单号计数 → 插入卡与原料行 → 作废 → 快捷成本卡（按「板块 + 部门 + 品名」换卡）。
// 整份一个事务：有一处不对整份不写。

import { randomUUID } from 'node:crypto';
import { departmentName } from '@shared/positions';
import { yuanText } from '@shared/cost-cards';
import type { Db } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { nextDocNo, setTxTimeouts } from '../../lib/tx';
import { insertCard, markQuick } from '../cost-cards';
import { businessDate } from '../frontdesk/index';
import { CostImportParseError, planCostCardImport, sameCost, type CostImportPlan, type ExistingItem, type PlannedCard, type RawCard } from './parse';

export { CostImportParseError, readCostCardBook } from './parse';

/** 导到哪个板块：厨房的成本卡都是餐饮 */
const BOARD = 'dining';
/** 导入用的卡随即作废的原因（卡本身不算进哪一天的成本，只给快捷成本卡带原料） */
export const IMPORT_VOID_REASON = '导入为快捷成本卡';

export type QuickStatus = 'new' | 'replace' | 'same';

export interface CostImportPreview {
  plan: CostImportPlan;
  /** 每张卡（与 plan.cards 同序）：新建快捷成本卡、换成新卡、原料与用量没变跳过 */
  quicks: QuickStatus[];
  dept: string | null;
}

export interface CostImportResult {
  itemsCreated: number;
  itemsReused: number;
  quicksCreated: number;
  quicksReplaced: number;
  quicksSame: number;
}

type ItemRow = { id: number; name: string; unit: ExistingItem['unit']; pcLabel: string; sizeMilli: number; priceCents: number };

/** 餐饮板块在用的原料（写入时 FOR SHARE：导入期间别人改不了价、删不了，与建卡同一方向） */
async function loadItems(db: Db, lock: boolean): Promise<ExistingItem[]> {
  const rows = await db<ItemRow[]>`
    SELECT id, btrim(name) AS name, unit, pc_label, size_milli, price_cents FROM cost_items
    WHERE store_id = ${currentStoreId()} AND board = ${BOARD} AND deleted_at IS NULL
    ORDER BY id ${lock ? db`FOR SHARE` : db``}`;
  return rows.map((r) => ({ id: Number(r.id), name: r.name, unit: r.unit, pcLabel: r.pcLabel, sizeMilli: Number(r.sizeMilli), priceCents: Number(r.priceCents) }));
}

/** 这个部门在用的快捷成本卡：品名 → 那张卡的原料与用量（「原料:用量」按原料排好） */
async function loadQuicks(db: Db, dept: string | null): Promise<Map<string, string>> {
  const rows = await db<{ name: string; lines: string | null }[]>`
    SELECT btrim(q.name) AS name, string_agg(l.item_id || ':' || l.qty_milli, ',' ORDER BY l.item_id) AS lines
    FROM cost_card_quicks q LEFT JOIN cost_card_item_lines l ON l.card_id = q.card_id
    WHERE q.store_id = ${currentStoreId()} AND q.board = ${BOARD} AND coalesce(q.dept, '') = ${dept ?? ''} AND q.removed_at IS NULL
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

/** 预览：只读，算出要建的原料、每张卡，与 ERP 里已有的对上 */
export async function previewCostCardImport(db: Db, raw: RawCard[], dept: string | null): Promise<CostImportPreview> {
  const plan = planCostCardImport(raw, await loadItems(db, false));
  return { plan, quicks: quickStatuses(plan, await loadQuicks(db, dept)), dept };
}

/** 写入（一个事务）：锁住以后重新算一遍，与预览一样才写 */
export async function applyCostCardImport(deps: Deps, raw: RawCard[], opts: { operatorId: number; dept: string | null; fileName: string; sha256: string }): Promise<CostImportResult> {
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`yuzu.cost_card_import:${currentStoreId()}`}, 0))`;
    const plan = planCostCardImport(raw, await loadItems(tx, true));
    if (plan.errors.length) throw new CostImportParseError(`表里有 ${plan.errors.length} 处不对，整份没有导入：${plan.errors.slice(0, 5).join('；')}`);
    const statuses = quickStatuses(plan, await loadQuicks(tx, opts.dept));
    const actor = { actor: { id: opts.operatorId } };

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
      await writeAudit(tx, { staffId: opts.operatorId, action: 'cost_item', targetType: 'cost_item', targetId: row!.id, detail: { ...body, import: opts.fileName, source: it.source } });
    }

    const date = await businessDate(tx, deps, new Date());
    for (const [i, card] of plan.cards.entries()) {
      if (statuses[i] === 'same') continue;
      const lines = card.lines.map((l) => ({ itemId: ids[l.item]!, qtyMilli: l.qtyMilli, priceCents: plan.items[l.item]!.priceCents, cents: l.cents }));
      const cardNo = await nextDocNo(tx, 'cost_card', 'CB', date);
      const requestHash = hashRequest({ import: opts.sha256, board: BOARD, name: card.name, lines: lines.map((l) => [l.itemId, l.qtyMilli]) });
      const id = await insertCard(
        tx,
        { cardNo, board: BOARD, name: card.name, date, total: card.totalCents, clientKey: randomUUID(), requestHash, createdBy: opts.operatorId, dept: opts.dept },
        lines,
      );
      await tx`UPDATE cost_cards SET voided_at = now(), voided_by = ${opts.operatorId}, void_reason = ${IMPORT_VOID_REASON}, void_key = ${randomUUID()} WHERE id = ${id}`;
      await markQuick(tx, { id, board: BOARD, dept: opts.dept, name: card.name }, actor);
    }

    const result: CostImportResult = {
      itemsCreated: plan.items.filter((it) => !it.existing).length,
      itemsReused: plan.items.filter((it) => it.existing).length,
      quicksCreated: statuses.filter((s) => s === 'new').length,
      quicksReplaced: statuses.filter((s) => s === 'replace').length,
      quicksSame: statuses.filter((s) => s === 'same').length,
    };
    await writeAudit(tx, {
      staffId: opts.operatorId,
      action: 'cost_card_import',
      targetType: 'cost_card_import',
      detail: { fileName: opts.fileName, sha256: opts.sha256, board: BOARD, dept: opts.dept, cards: plan.cards.length, ...result },
    });
    return result;
  });
}

// ───────────────────────── 预览的文字（命令行打印） ─────────────────────────

const yuan = (c: number) => `¥${yuanText(c)}`;
const listOf = (names: string[], max = 12) => (names.length > max ? `${names.slice(0, max).join('、')} 等 ${names.length} 样` : names.join('、'));

/** 与表格的总成本差多少才列出来（分） */
const DIFF_CENTS = 5;

/** 对不上的原因：表里「原料成本」的求和漏了行，或者按采购价算与师傅估的整数不一样 */
function diffReason(card: PlannedCard, plan: CostImportPlan): string {
  const sheetLines = card.lines.reduce((n, l) => n + (l.sheetCents ?? 0), 0);
  if (card.sheetRawCents !== null && Math.abs(card.sheetRawCents - sheetLines) > 1) {
    return `表里「原料成本」的求和漏了行：写的 ${yuan(card.sheetRawCents)}，各行加起来 ${yuan(sheetLines)}`;
  }
  const off = card.lines.filter((l) => l.sheetCents !== null && Math.abs(l.cents - l.sheetCents) >= DIFF_CENTS);
  if (!off.length) return '';
  return `按购入价钱算，表里是估的整数：${off.map((l) => `${plan.items[l.item]!.name} ${yuan(l.sheetCents!)} → ${yuan(l.cents)}`).join('、')}`;
}

/** 预览打印成几行字 */
export function costImportReport(p: CostImportPreview): string[] {
  const { plan } = p;
  const out: string[] = [];
  out.push(`认出 ${plan.cards.length} 张成本卡：${plan.sheets.map((s) => `「${s.name}」${s.cards} 张`).join('、')}`);
  out.push(`导到：餐饮板块 · ${p.dept ? departmentName(p.dept) : '不限部门'}的快捷成本卡（建单页上方点一下带出原料与用量；不算进任何一天的成本）`);
  const fresh = plan.items.filter((it) => !it.existing);
  const reused = plan.items.filter((it) => it.existing);
  out.push(`原料 ${plan.items.length} 样：新建 ${fresh.length} 样，沿用 ERP 里已有的 ${reused.length} 样`);
  const byFrom = (f: string) => fresh.filter((it) => it.priceFrom === f);
  const fromCard = byFrom('card');
  if (fromCard.length) out.push(`  · 半成品 ${fromCard.length} 样，采购价是本表那张卡的总成本：${listOf(fromCard.map((it) => `${it.name}（${it.fromCard}）`))}`);
  const derived = byFrom('derived');
  if (derived.length) out.push(`  · 表里只写了成本、按成本反推采购价的 ${derived.length} 样（以后在「填单换价」改成真实采购价）：${listOf(derived.map((it) => it.name))}`);
  const none = byFrom('none');
  if (none.length)
    out.push(
      `  · 表里没写价格、按 0 建的 ${none.length} 样（外联部在「填单换价」补）：${listOf(
        none.map((it) => it.name),
        30,
      )}`,
    );
  const renamed = plan.items.filter((it) => it.renamed);
  if (renamed.length)
    out.push(
      `  · 改了名字的 ${renamed.length} 样（同名不同价或与 ERP 里的单位不同）：${listOf(
        renamed.map((it) => `${it.name}`),
        30,
      )}`,
    );
  const repriced = reused.filter((it) => it.sheet && !sameCost(it.sheet, it.existing!));
  if (repriced.length) out.push(`  · 沿用的原料里 ${repriced.length} 样 ERP 现价与表里不同，按 ERP 现价算：${listOf(repriced.map((it) => it.name))}`);
  const count = (s: QuickStatus) => p.quicks.filter((x) => x === s).length;
  out.push(`快捷成本卡 ${plan.cards.length} 张：新建 ${count('new')} 张，同名的换成新卡 ${count('replace')} 张，原料与用量没变跳过 ${count('same')} 张`);
  const surcharged = plan.cards.filter((c) => c.surchargeBp > 0);
  if (surcharged.length) {
    const bps = [...new Set(surcharged.map((c) => c.surchargeBp))].map((bp) => `${bp / 100}%`).join(' / ');
    out.push(`  · ${surcharged.length} 张每张多一行「损耗及调味料」（原料成本的 ${bps}，与表格的总成本一致）`);
  }
  const merged = plan.cards.filter((c) => c.merged.length);
  if (merged.length) out.push(`  · 同一样原料写了两行、合成一行：${merged.map((c) => `${c.name}（${c.merged.join('、')}）`).join('、')}`);
  const dupNames = plan.cards.filter((c) => c.name !== c.title);
  if (dupNames.length) out.push(`  · 菜名重复、加了编号：${dupNames.map((c) => `${c.sheet} 第 ${c.row} 行 → ${c.name}`).join('、')}`);
  const diffs = plan.cards.filter((c) => c.sheetTotalCents !== null && Math.abs(c.totalCents - c.sheetTotalCents) >= DIFF_CENTS);
  out.push(diffs.length ? `合计与表格的总成本差 ${yuan(DIFF_CENTS)} 以上的 ${diffs.length} 张：` : '每张卡的合计都与表格的总成本一致（差不到 ¥0.05）');
  for (const c of diffs) {
    const why = diffReason(c, plan);
    out.push(`  ${c.sheet} 第 ${c.row} 行「${c.name}」：表格 ${yuan(c.sheetTotalCents!)} → 导入 ${yuan(c.totalCents)}${why ? `（${why}）` : ''}`);
  }
  for (const e of plan.errors) out.push(`✗ ${e}`);
  return out;
}
