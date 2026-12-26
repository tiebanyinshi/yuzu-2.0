// 申购走哪条路（店主 2026-12-25 DA7，docs/DEPT_ASSETS.md 第 7 节，迁移 1117）：
//   · auto 不用审批：每一行都是物料档案里已有的常规物资，部门现有 + 在路上 + 这次要的不超过免审批天数的用量（不够一整包装的按一整包装算）；
//     提交就通过，不要主管确认、不要采购审核，库管按留好的发货，没货的进采购；
//   · gmo 总经办批：有一样超过了，提单人写原因，进审批中心「申购（超量）」，总经办岗位的人（没有可批的就是店主）批了才算数；
//   · standard 照旧：有手填的新品、单位换不成库存单位、部门备用金付款、零采转来的、免审批天数填了 0 的。
// 只跳过主管确认与采购审核：询价门槛、部门日额度、预算、急采、下单审批都不在这里，照旧。
// 近 28 天没有用量的不按天数拦（刚开始用，用途照填）。用量取部门小仓的耗用（与部门小仓的可用天数同一个口径）。
// 加锁：需求单（刚建好或已锁）→ 物料按 id 升序（留货同一把）→ 审批单。锁住物料以后再算，两个人同时替一个部门提也不会都按「没超」过。

import type { RequestLimitItem, RequestReviewRoute } from '@shared/request-route';
import type { Db, Tx } from '../db';
import type { Actor, Deps } from '../lib/context';
import { conflict, forbidden, unprocessable } from '../lib/errors';
import { setTxTimeouts } from '../lib/tx';
import { approveCurrent, returnCurrent, submitForApproval, usableApprovers, type ActOptions, type ApprovalPlan } from './approvals';
import {
  departmentWarehouse,
  heldTotalSql,
  holdRequestLines,
  loadInventorySettings,
  loadPurchaseRules,
  lockStock,
  logApproval,
  requestLineIssuedSql,
  requestLineStoppedSql,
  settleRequestHolds,
  usageByMaterial,
  usageSince,
} from './inventory';
import { notify } from './oa';
import { enterStockCheck } from './request-stock';
import { systemAutoStaffId } from './system-staff';

export interface RouteLine {
  materialId: number | null;
  qtyMilli: number;
  unit: string;
  name: string;
}
export interface RouteDecision {
  route: RequestReviewRoute;
  note: string;
  overReason: string;
}

interface LimitRow {
  id: number;
  name: string;
  inventoryUnit: string;
  purchaseUnit: string;
  factorMilli: number;
  decimals: number;
  stockMilli: number;
  heldMilli: number;
  freeDays: number | null;
}

/** 部门这些物料在路上的（库存单位）：近 90 天提的、还没发齐也没终止的申购。更早没了结的旧单不算，免得一直占着额度 */
async function onTheWay(db: Db, departmentId: number, materialIds: number[], exceptRequestId: number | null): Promise<Map<number, number>> {
  const rows = await db<{ materialId: number; qty: number }[]>`
    SELECT x.material_id, sum(CASE WHEN x.unit = m.inventory_unit THEN x.left_milli
                                   WHEN x.unit = m.purchase_unit THEN ceil(x.left_milli::numeric * m.purchase_factor_milli / 1000) ELSE 0 END)::bigint AS qty
    FROM (SELECT l.material_id, l.unit, greatest(0, l.qty_milli - ${requestLineStoppedSql(db)} - ${requestLineIssuedSql(db)}) AS left_milli
          FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
          WHERE r.department_id = ${departmentId} AND r.status IN ('submitted', 'approved') AND r.created_at > now() - interval '90 days'
            AND l.material_id IN ${db(materialIds)} ${exceptRequestId ? db`AND r.id <> ${exceptRequestId}` : db``}
            -- 采购单已经关掉、没到齐的不会再到
            AND NOT EXISTS (SELECT 1 FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id
                            JOIN purchase_orders po ON po.id = pl.po_id WHERE x.request_line_id = l.id AND po.status = 'closed')) x
    JOIN materials m ON m.id = x.material_id GROUP BY x.material_id`;
  return new Map(rows.map((r) => [Number(r.materialId), Number(r.qty)]));
}

/** 逐样算：部门现有、在路上、这次要、近 28 天日均、免审批最多多少、超没超。有一行不是常规物资返回 null */
export async function requestLimits(
  db: Db,
  timezone: string,
  departmentId: number,
  lines: readonly RouteLine[],
  opts: { exceptRequestId?: number | null } = {},
): Promise<{ items: RequestLimitItem[]; regular: boolean }> {
  const ids = [...new Set(lines.flatMap((l) => (l.materialId === null ? [] : [l.materialId])))];
  if (!ids.length) return { items: [], regular: false };
  const rules = await loadPurchaseRules(db);
  const windowDays = Math.max(1, (await loadInventorySettings(db)).usageWindowDays);
  const mats = new Map(
    (
      await db<LimitRow[]>`
        SELECT m.id, m.name, m.inventory_unit, m.purchase_unit, m.purchase_factor_milli AS factor_milli, m.decimals, m.stock_milli, ${heldTotalSql(db)} AS held_milli,
               m.request_free_days AS free_days
        FROM materials m WHERE m.id IN ${db(ids)} AND m.active AND m.tracked`
    ).map((m) => [Number(m.id), m]),
  );
  const wh = await departmentWarehouse(db, departmentId);
  const used = wh ? await usageByMaterial(db, wh.id, usageSince(timezone, windowDays)) : new Map<number, number>();
  const stockRows = wh ? await db<{ materialId: number; stockMilli: number }[]>`SELECT material_id, stock_milli FROM warehouse_stock WHERE warehouse_id = ${wh.id} AND material_id IN ${db(ids)}` : [];
  const onHand = new Map(stockRows.map((r) => [Number(r.materialId), Number(r.stockMilli)]));
  const coming = await onTheWay(db, departmentId, ids, opts.exceptRequestId ?? null);
  let regular = lines.every((l) => l.materialId !== null);
  const want = new Map<number, number>();
  for (const l of lines) {
    const m = l.materialId === null ? undefined : mats.get(l.materialId);
    const factor = Number(m?.factorMilli ?? 0);
    const base = !m ? null : l.unit === m.inventoryUnit ? l.qtyMilli : l.unit === m.purchaseUnit && factor > 0 ? Math.ceil((l.qtyMilli * factor) / 1000) : null;
    if (base === null) regular = false;
    else want.set(l.materialId!, (want.get(l.materialId!) ?? 0) + base);
  }
  const items = [...want].map(([id, wantMilli]): RequestLimitItem => {
    const m = mats.get(id)!;
    const usedMilli = Number(used.get(id) ?? 0);
    const freeDays = m.freeDays ?? rules.approvalFreeDays;
    const have = Math.max(0, onHand.get(id) ?? 0) + (coming.get(id) ?? 0);
    // 不够一整包装的按一整包装：一个月用不完一箱的，也得买得了一箱
    const limitMilli = usedMilli > 0 && freeDays > 0 ? Math.max(Math.floor((usedMilli * freeDays) / windowDays), Number(m.factorMilli)) : null;
    return {
      materialId: id,
      name: m.name,
      inventoryUnit: m.inventoryUnit,
      onHandMilli: Math.max(0, onHand.get(id) ?? 0),
      onTheWayMilli: coming.get(id) ?? 0,
      wantMilli,
      dailyMilli: usedMilli > 0 ? Math.round(usedMilli / windowDays) : null,
      freeDays,
      limitMilli,
      over: limitMilli !== null && have + wantMilli > limitMilli,
      coverDays: usedMilli > 0 ? Math.round(((have + wantMilli) * windowDays) / usedMilli) : null,
      centralMilli: Math.max(0, Number(m.stockMilli) - Number(m.heldMilli)),
    };
  });
  return { items, regular };
}

const overText = (i: RequestLimitItem) => `「${i.name}」加上现有的和在路上的，够用 ${i.coverDays} 天，超过 ${i.freeDays} 天`;

export function routeOf(items: readonly RequestLimitItem[], regular: boolean, enabled: boolean): { route: RequestReviewRoute; note: string } {
  if (!enabled || !regular) return { route: 'standard', note: '' };
  const over = items.filter((i) => i.over);
  if (over.length) return { route: 'gmo', note: `${over.slice(0, 3).map(overText).join('；')}${over.length > 3 ? '等' : ''}，由总经办批`.slice(0, 300) };
  const fresh = items.filter((i) => i.limitMilli === null);
  return { route: 'auto', note: `常规物资，不用审批${fresh.length ? `（${fresh.length} 样还没有用量，不按天数算）` : ''}` };
}

/** 提交时定走哪条路：锁住物料以后算，要在写明细之前调。超量又没写原因的拒绝，告诉哪几样超了 */
export async function decideRoute(
  tx: Tx,
  timezone: string,
  o: { departmentId: number; actor: Actor; lines: readonly RouteLine[]; overReason?: string; note?: string; allowed?: boolean; overToStandard?: boolean; exceptRequestId?: number | null },
): Promise<RouteDecision> {
  const standard: RouteDecision = { route: 'standard', note: '', overReason: '' };
  // 写明细之前先把物料锁齐：明细的外键会给物料加共享锁，留货时再升级成排他锁，就会和同时开的领料单、扣料单互相等
  await lockStock(
    tx,
    o.lines.flatMap((l) => (l.materialId === null ? [] : [l.materialId])),
  );
  if (o.allowed === false || o.lines.some((l) => l.materialId === null)) return standard;
  if ((await loadPurchaseRules(tx)).approvalFreeDays <= 0) return standard;
  const { items, regular } = await requestLimits(tx, timezone, o.departmentId, o.lines, { exceptRequestId: o.exceptRequestId });
  const r = routeOf(items, regular, true);
  if (r.route !== 'gmo') return { ...r, overReason: '' };
  if (o.overToStandard) return standard;
  // 店主自己提的不用再找人批
  if (o.actor.role === 'owner') return { route: 'auto', note: '店主提的，不用审批', overReason: (o.overReason ?? '').slice(0, 200) };
  // 商城、表格这些没有单独一栏的，备注里写了也算
  const reason = (o.overReason || o.note || '').trim().slice(0, 200);
  if (reason.length < 2) {
    throw unprocessable(
      'OVER_LIMIT_REASON',
      `${items
        .filter((i) => i.over)
        .map(overText)
        .join('；')}。请写明为什么要这么多（没有单独一栏的写在备注里），提交后由总经办批`,
      {
        items: items.filter((i) => i.over),
      },
    );
  }
  return { ...r, overReason: reason };
}

async function gmoPlan(db: Db, requesterId: number): Promise<{ plan: ApprovalPlan; staffIds: number[] }> {
  const rows = await db<{ id: number }[]>`SELECT id FROM staff WHERE active AND NOT system AND position = 'gmo' AND id <> ${requesterId} ORDER BY id`;
  const staffIds = await usableApprovers(
    db,
    rows.map((r) => Number(r.id)),
  );
  // 总经办没有能批的人：退回店主
  return { staffIds, plan: { ruleId: null, ruleVersion: null, allowSelf: false, steps: [staffIds.length ? { staffIds, mode: 'any' } : { group: 'owner', mode: 'any' }] } };
}

/** 单子和明细写好以后：先按提交先后留货，再照定好的路往下走（调用方锁着或刚建好这张需求单） */
export async function applyRoute(tx: Tx, timezone: string, requestId: number, actor: Actor, d: RouteDecision): Promise<void> {
  await tx`UPDATE purchase_requests SET review_route = ${d.route}, route_note = ${d.note}, over_reason = ${d.overReason} WHERE id = ${requestId}`;
  await holdRequestLines(tx, requestId, actor.id);
  if (d.route === 'standard') {
    await enterStockCheck(tx, requestId);
    return;
  }
  if (d.route === 'auto') {
    const system = await systemAutoStaffId(tx);
    await tx`
      UPDATE purchase_requests SET status = 'approved', stock_check = 'skipped', stock_check_since = NULL, reviewed_by = ${system}, reviewed_at = now(), reason = NULL, updated_at = now()
      WHERE id = ${requestId}`;
    await logApproval(tx, 'purchase_request', requestId, 'approve', system, d.note.slice(0, 200));
    return;
  }
  await tx`UPDATE purchase_requests SET stock_check = 'skipped', stock_check_since = NULL WHERE id = ${requestId}`;
  const { plan, staffIds } = await gmoPlan(tx, actor.id);
  await submitForApproval(tx, 'purchase_request', requestId, { actor, timeZone: timezone }, { fallback: true, defaultPlan: plan, forbidSelf: true });
  const [r] = await tx<{ docNo: string; departmentName: string }[]>`
    SELECT r.doc_no, d.name AS department_name FROM purchase_requests r JOIN departments d ON d.id = r.department_id WHERE r.id = ${requestId}`;
  await notify(tx, staffIds, {
    kind: 'system',
    title: `${r!.departmentName}申购超量，请审批`,
    body: `${r!.docNo}：${d.note}。原因：${d.overReason}`,
    link: '/approvals',
  });
}

/** 审批中心里同意、退回超量的申购（与别的单据同一套：先锁单据，再锁审批单） */
export async function actOnOverLimit(deps: Deps, requestId: number, action: 'approve' | 'return', raw: Record<string, unknown>, actor: Actor) {
  const o: ActOptions = {
    requestId: raw.requestId as number | undefined,
    level: raw.level as number | undefined,
    comment: (raw.comment as string | undefined) ?? '',
    batch: raw.batch === true,
  };
  const ctx = { actor, timeZone: deps.config.timezone };
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [r] = await tx<{ status: string; reviewRoute: string; docNo: string; requesterId: number }[]>`
      SELECT status, review_route, doc_no, requester_id FROM purchase_requests WHERE id = ${requestId} FOR UPDATE`;
    if (!r || r.reviewRoute !== 'gmo') throw forbidden('这张申购不走总经办审批');
    if (r.status !== 'submitted') {
      if (action === 'approve' && r.status === 'approved') return;
      throw conflict('INVALID_STATE', '这张申购已经处理过或撤回了，请刷新');
    }
    if (action === 'approve') {
      if ((await approveCurrent(tx, 'purchase_request', requestId, ctx, o)) !== 'final') return;
      await tx`UPDATE purchase_requests SET status = 'approved', reviewed_by = ${actor.id}, reviewed_at = now(), reason = NULL, updated_at = now() WHERE id = ${requestId}`;
      await logApproval(tx, 'purchase_request', requestId, 'approve', actor.id, `超量申购，同意${o.comment ? `：${o.comment}` : ''}`.slice(0, 200));
    } else {
      const reason = String(raw.reason ?? '').trim();
      await returnCurrent(tx, 'purchase_request', requestId, ctx, { ...o, reason });
      await tx`UPDATE purchase_requests SET status = 'returned', reason = ${reason}, updated_at = now() WHERE id = ${requestId}`;
      await logApproval(tx, 'purchase_request', requestId, 'return', actor.id, reason);
      await settleRequestHolds(tx, requestId, { cause: 'free', actorId: actor.id });
    }
    await notify(tx, [Number(r.requesterId)], {
      kind: 'system',
      title: action === 'approve' ? `申购 ${r.docNo} 总经办批了` : `申购 ${r.docNo} 被退回`,
      body: action === 'approve' ? '有货的等库管发，没货的转采购。' : `原因：${String(raw.reason ?? '')}。改好数量再提交，或者撤回。`,
      link: `/erp/requests?request=${requestId}`,
    });
  });
}
