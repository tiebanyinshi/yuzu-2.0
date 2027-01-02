// 技师提成绩效（店主 2026-12-13 第一份技师需求第 3 条，docs/TECH_1213.md 第 4 节；店主 2026-12-16 确认方案 A 双口径）：技师管理「提成绩效」页签的数据与导出。
// 权限「技师提成绩效」（technician.performance，TO5：默认店主、店总，岗位保健部负责人〔高级管理员〕与总经办）。
// 双口径并存（TO6）：
//   · 已结账（正式发薪与对账口径）：与「技师业绩」「提成明细」完全一致（settledTechnicianLines + withCommission，结账时刻版本，反结账冲回）；
//   · 已下钟待结账（预计口径，unsettled）：客人仍在店未结账（visits.status = 'open'）、钟单已下钟（technician_sessions.status = 'done'）的有效明细，
//     按下钟时刻所在门店营业日落入查询区间，按当前生效提成规则与实际分钟分摊实时估算，结账后自动转入已结账，跨日反结账按同明细净结账次数防重。
// 只读：一次快照里读完；导出记审计。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { DEFAULT_STORE_TIMEZONE } from '@shared/business-date';
import type { PriceTier } from '@shared/catalog';
import { isHalfClock, isV3Commission, lineCommission } from '@shared/clockroom';
import { formatAmount } from '@shared/money';
import { distributeUnsettledMinutes } from '@shared/tech-mobile';
import {
  emptyUnsettled,
  groupByKind,
  includeUnsettledLine,
  PERFORMANCE_NO_KIND,
  PERFORMANCE_OTHER_BOARD,
  sumPerformance,
  type PerformanceTotals,
  type TechPerformance,
  type TechPerformanceRow,
} from '@shared/technician-performance';
import type { CallType } from '@shared/technicians';
import { readSnapshot, type Db } from '../db';
import { guard } from '../auth/guard';
import type { Deps } from '../lib/context';
import { csvReply, toCsv } from '../lib/csv';
import { badRequest } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { writeWorkbook } from '../spreadsheets/run';
import type { WbSheet } from '../lib/xlsx';
import { xlsxReply } from '../lib/xlsx-reply';
import { commissionSettings, itemSpecColumns, itemSpecJoin, settledTechnicianLines, withCommission } from './commission';
import { loadSettings } from './settings';
import { reportClock, reportPeriod } from './reports';
import { loadTechnicianKinds, loadTechnicians } from './technicians';

interface UnsettledFinishedLine {
  lineId: number;
  sessionId: number;
  technicianId: number;
  itemId: number | null;
  tier: PriceTier | null;
  quantity: number;
  amount: number;
  callType: CallType;
  extension: boolean;
  star: number | null;
  category: string | null;
  roomGroupId?: number | null;
  duration: number | null;
  plannedMinutes: number | null;
  clockExtendMode: string | null;
  startedAt: Date | string | null;
  endedAt: Date | string;
  pausedSeconds: number | null;
  sessionPlanned: number | null;
  adjustedMinutes: number | null;
}

/** 查本店在店未结账、钟单已下钟的有效技师明细（不碰已关联未作废结账单的明细，保证与已结账互斥） */
async function loadUnsettledFinishedLines(db: Db): Promise<UnsettledFinishedLine[]> {
  return db<UnsettledFinishedLine[]>`
    SELECT l.id AS line_id, l.session_id, l.technician_id, l.item_id, l.tier, l.quantity, l.amount,
           l.call_type, l.clock_extension AS extension, l.tech_star AS star,
           ${itemSpecColumns(db)}, l.planned_minutes, l.clock_extend_mode,
           s.started_at, s.ended_at, s.paused_seconds, s.minutes AS session_planned, da.adjusted_minutes
    FROM bill_lines l
    JOIN technician_sessions s ON s.id = l.session_id
    JOIN visits v ON v.bill_id = l.bill_id
    LEFT JOIN service_items i ON i.id = l.item_id
    ${itemSpecJoin(db)}
    LEFT JOIN LATERAL (
      SELECT a.adjusted_minutes FROM technician_session_duration_adjustments a
      WHERE a.session_id = l.session_id ORDER BY a.id DESC LIMIT 1
    ) da ON true
    WHERE l.technician_id IS NOT NULL
      AND l.status = 'active'
      AND s.status = 'done'
      AND s.ended_at IS NOT NULL
      AND v.status = 'open'
      AND v.store_id = ${currentStoreId()}
      AND NOT EXISTS (
        SELECT 1 FROM checkout_bills cb JOIN checkouts k ON k.id = cb.checkout_id
        WHERE cb.bill_id = l.bill_id AND k.voided_at IS NULL AND l.posted_at <= k.created_at
      )
    ORDER BY s.ended_at, l.id`;
}

export async function technicianPerformance(db: Db, from: string, to: string, clock?: { tz: string; startHour: number }): Promise<TechPerformance> {
  const settledLines = await withCommission(db, await settledTechnicianLines(db, from, to));
  const techs = await loadTechnicians(db);
  const store = currentStoreId();
  const [groupRows, staffLinks] = await Promise.all([
    db<{ id: number; name: string }[]>`SELECT id, name FROM technician_groups WHERE store_id = ${store}`,
    db<{ id: number; staffId: number | null; empNo: string | null }[]>`
      SELECT t.id::int AS id, t.staff_id::int AS staff_id, p.emp_no
      FROM technicians t LEFT JOIN staff_profiles p ON p.staff_id = t.staff_id
      WHERE t.store_id = ${store}`,
  ]);
  const staffLinkByTech = new Map(staffLinks.map((x) => [x.id, { staffId: x.staffId, empNo: x.empNo }]));
  const commSettings = await commissionSettings(db);
  const unsettledRaw = await loadUnsettledFinishedLines(db);
  const storeClock = clock ?? { tz: DEFAULT_STORE_TIMEZONE, startHour: (await loadSettings(db)).businessDayStartHour };
  const groups = new Map(groupRows.map((g) => [Number(g.id), g.name]));
  const currentRules = commSettings.current.rules;
  const current = currentRules.perMinute?.boards.map((b) => b.name) ?? [];
  const rows = new Map<number, TechPerformanceRow>();
  const rowOf = (id: number): TechPerformanceRow => {
    const had = rows.get(id);
    if (had) return had;
    const t = techs.get(id)!;
    const link = staffLinkByTech.get(t.id);
    const row: TechPerformanceRow = {
      technicianId: t.id,
      techNo: t.techNo,
      staffId: link?.staffId ?? null,
      empNo: link?.empNo ?? null,
      name: t.name,
      nickname: t.nickname,
      kind: t.kind,
      grade: t.grade,
      groupName: t.groupId === null ? null : (groups.get(Number(t.groupId)) ?? null),
      active: t.active,
      clocks: 0,
      designated: 0,
      rotation: 0,
      call: 0,
      extension: 0,
      amount: 0,
      commission: 0,
      pending: 0,
      byBoard: {},
      unsettled: emptyUnsettled(),
    };
    rows.set(id, row);
    return row;
  };
  // 在职的都列（没钟的也列，人数、类型与名册一致）；离职的有业绩（已结账或已下钟待结账）才列
  for (const t of techs.values()) if (t.active) rowOf(t.id);
  const seen = new Set<string>();
  const settledNet = new Map<number, number>();
  for (const l of settledLines) {
    const lineId = Number(l.lineId);
    settledNet.set(lineId, (settledNet.get(lineId) ?? 0) + l.sign);
    const r = rowOf(Number(l.technicianId));
    const q = l.sign * l.quantity;
    r.clocks += q;
    r.amount += l.sign * l.amount;
    if (l.extension) r.extension += q;
    else if (l.callType === 'designated') r.designated += q;
    else if (l.callType === 'call') r.call += q;
    else r.rotation += q;
    const money = l.base + l.bonus;
    const board = l.board ?? PERFORMANCE_OTHER_BOARD;
    seen.add(board);
    r.byBoard[board] = (r.byBoard[board] ?? 0) + money;
    r.commission += money;
    if (l.call?.status === 'pending') r.pending += l.base + l.bonus;
  }

  // 已下钟待结账（方案 A）：按下钟时刻所在门店营业日落入 [from, to]；若跨日反结账且该明细在本区间已作为已结账计入（净值 > 0），跳过防双计
  const unsettledInRange = unsettledRaw.filter((u) => includeUnsettledLine(u.endedAt, settledNet.get(Number(u.lineId)) ?? 0, { from, to }, storeClock));
  if (unsettledInRange.length > 0) {
    const minutes = distributeUnsettledMinutes(
      unsettledInRange.map((u) => ({
        sessionId: Number(u.sessionId),
        quantity: u.quantity,
        duration: u.duration,
        plannedMinutes: u.plannedMinutes,
        startedAt: u.startedAt ? new Date(u.startedAt).toISOString() : null,
        endedAt: new Date(u.endedAt).toISOString(),
        pausedSeconds: u.pausedSeconds,
        sessionPlanned: u.sessionPlanned,
        adjustedMinutes: u.adjustedMinutes,
      })),
      new Date().toISOString(),
      isV3Commission(currentRules),
    );
    unsettledInRange.forEach((u, idx) => {
      const r = rowOf(Number(u.technicianId));
      const c = lineCommission(currentRules, {
        itemId: u.itemId === null ? null : Number(u.itemId),
        roomGroupId: u.roomGroupId ?? null,
        tier: u.tier,
        quantity: u.quantity,
        amount: u.amount,
        callType: u.callType,
        star: u.star,
        category: u.category,
        minutes: minutes[idx] ?? null,
        halfClock: isHalfClock(u),
      });
      r.unsettled.clocks += u.quantity;
      r.unsettled.amount += u.amount;
      if (u.extension) r.unsettled.extension += u.quantity;
      else if (u.callType === 'designated') r.unsettled.designated += u.quantity;
      else if (u.callType === 'call') r.unsettled.call += u.quantity;
      else r.unsettled.rotation += u.quantity;
      const money = c.base + c.bonus;
      const board = c.board ?? PERFORMANCE_OTHER_BOARD;
      seen.add(board);
      r.unsettled.byBoard[board] = (r.unsettled.byBoard[board] ?? 0) + money;
      r.unsettled.commission += money;
    });
  }

  const older = [...seen].filter((b) => b !== PERFORMANCE_OTHER_BOARD && !current.includes(b));
  const boards = [...current, ...older, ...(seen.has(PERFORMANCE_OTHER_BOARD) ? [PERFORMANCE_OTHER_BOARD] : [])];
  const order = [...techs.keys()];
  return {
    from,
    to,
    boards,
    kinds: await loadTechnicianKinds(db),
    rows: [...rows.values()].sort((a, b) => order.indexOf(a.technicianId) - order.indexOf(b.technicianId)),
  };
}

const yuan = (c: number) => `${c < 0 ? '-' : ''}${formatAmount(c).replaceAll(',', '')}`;
const kindOf = (r: TechPerformanceRow) => r.kind || PERFORMANCE_NO_KIND;

/** 导出的业绩各列（两种文件、明细与合计同一套）：表头与一行的数；commission 是「提成合计」那一列的叫法 */
const metricHeaders = (boards: readonly string[], commission: string) => [
  '上钟数',
  '点钟',
  '轮钟',
  '扩钟',
  '加钟',
  '营业额（元）',
  commission,
  '其中扩钟待确认（元）',
  ...boards.map((b) => `${b}提成（元）`),
  '已下钟待结账钟数',
  '已下钟待结账预计提成（元）',
];
const metricCells = <T>(boards: readonly string[], t: PerformanceTotals, money: (cents: number) => T): (number | T)[] => [
  t.clocks,
  t.designated,
  t.rotation,
  t.call,
  t.extension,
  money(t.amount),
  money(t.commission),
  money(t.pending),
  ...boards.map((b) => money(t.byBoard[b] ?? 0)),
  t.unsettled.clocks,
  money(t.unsettled.commission),
];

/** 导出：按岗位分段、每段小计、最后合计；已结账列保持正式对账口径，末尾附已下钟待结账预计列；ids 给了只导出勾上的那几位 */
export function performanceCsv(p: TechPerformance, ids: readonly number[] | null): { csv: string; count: number } {
  const picked = ids ? p.rows.filter((r) => ids.includes(r.technicianId)) : p.rows;
  const total = (label: string, t: PerformanceTotals) => [label, '', '', '', '', '', ...metricCells(p.boards, t, yuan)];
  const out: (string | number)[][] = [['岗位', '工号', '名字', '花名', '组别', '状态', ...metricHeaders(p.boards, '提成合计（元）')]];
  for (const g of groupByKind(picked, p.kinds)) {
    for (const r of g.rows) {
      out.push([kindOf(r), r.techNo, r.name, r.nickname, r.groupName ?? '', r.active ? '在职' : '离职', ...metricCells(p.boards, r, yuan)]);
    }
    out.push(total(`${g.kind}小计`, sumPerformance(g.rows)));
  }
  out.push(total(`合计（${p.from} 至 ${p.to}）`, sumPerformance(picked)));
  return { csv: toCsv(out), count: picked.length };
}

const yuanNum = (c: number) => Number((c / 100).toFixed(2));

/**
 * 标准 Excel 导出（店主 2026-12-22 技师 0→1 断点 4）：
 *   · 工作表 1「提成绩效明细」为纯明细行（首两列即 OA工号 / 员工编号，不混杂小计行），可直接供 HR 工资表 VLOOKUP/导入对接；
 *   · 工作表 2「汇总」按岗位列小计与全表合计。
 */
async function performanceXlsx(p: TechPerformance, ids: readonly number[] | null): Promise<{ buffer: Buffer; count: number }> {
  const picked = ids ? p.rows.filter((r) => ids.includes(r.technicianId)) : p.rows;
  const detailHeaders = ['OA工号', '员工编号', '技师工号', '姓名', '花名', '岗位', '组别', '状态', ...metricHeaders(p.boards, '已结账提成合计（元）')];
  const detailSheet: WbSheet = {
    name: '提成绩效明细',
    active: true,
    freezeRows: 1,
    widths: detailHeaders.map((h) => Math.max(11, h.length * 2 + 2)),
    rows: [
      { height: 24, cells: detailHeaders.map((h, i) => ({ v: h, style: i < 4 ? ('required' as const) : ('optional' as const) })) },
      ...picked.map((r) => ({
        cells: [r.empNo ?? '', r.staffId ?? '', r.techNo, r.name, r.nickname, kindOf(r), r.groupName ?? '', r.active ? '在职' : '离职', ...metricCells(p.boards, r, yuanNum)],
      })),
    ],
  };

  const sumHeaders = ['分类', '人数', ...metricHeaders(p.boards, '已结账提成合计（元）')];
  const sumRow = (label: string, cnt: number, t: PerformanceTotals) => ({
    cells: [label, cnt, ...metricCells(p.boards, t, yuanNum)],
  });
  const summarySheet: WbSheet = {
    name: '汇总',
    freezeRows: 1,
    widths: sumHeaders.map((h) => Math.max(12, h.length * 2 + 2)),
    rows: [
      { height: 24, cells: sumHeaders.map((h) => ({ v: h, style: 'optional' as const })) },
      ...groupByKind(picked, p.kinds).map((g) => sumRow(`${g.kind}小计`, g.rows.length, sumPerformance(g.rows))),
      sumRow(`合计（${p.from} 至 ${p.to}）`, picked.length, sumPerformance(picked)),
    ],
  };

  return { buffer: await writeWorkbook([detailSheet, summarySheet]), count: picked.length };
}

const IdsQuery = z.object({
  ids: z
    .string()
    .regex(/^\d{1,12}(,\d{1,12}){0,499}$/, '勾选的技师不正确')
    .optional(),
});

export function registerTechnicianPerformanceRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const perf = guard('technician.performance');
  const load = async (q: unknown) => {
    const { c, today } = await reportClock(deps);
    const { from, to } = reportPeriod(q, today);
    return readSnapshot(sql, (tx) => technicianPerformance(tx, from, to, c));
  };
  app.get('/api/technician-admin/performance', { preHandler: perf }, async (req) => load(req.query));
  /** 导出勾选的几位（不带 ids 是全部）：核对都在这一段时间的名单里，记审计 */
  const exportPicked = async <T extends { count: number }>(
    req: FastifyRequest,
    targetType: string,
    build: (p: TechPerformance, ids: number[] | null) => T | Promise<T>,
    extra: Record<string, unknown> = {},
  ) => {
    const { ids } = parse(IdsQuery, req.query ?? {});
    const p = await load(req.query);
    const list = ids ? [...new Set(ids.split(',').map(Number))] : null;
    if (list && !list.every((id) => p.rows.some((r) => r.technicianId === id))) throw badRequest('勾选的技师有的不在这一段时间的名单里，请刷新后再导出');
    const file = await build(p, list);
    await auditOp(sql, req, {
      action: 'export',
      targetType,
      targetId: `${p.from}~${p.to}`,
      detail: { from: p.from, to: p.to, technicians: file.count, picked: !!list, ...extra },
    });
    return { ...file, name: `技师提成绩效_${p.from}_${p.to}` };
  };
  app.get('/api/technician-admin/performance.csv', { preHandler: perf }, async (req, reply) => {
    const file = await exportPicked(req, 'technician_performance', performanceCsv);
    return csvReply(reply, `${file.name}.csv`, file.csv);
  });
  app.get('/api/technician-admin/performance.xlsx', { preHandler: perf }, async (req, reply) => {
    const file = await exportPicked(req, 'technician_performance_xlsx', performanceXlsx, { format: 'xlsx' });
    return xlsxReply(reply, `${file.name}.xlsx`, file.buffer);
  });
}
