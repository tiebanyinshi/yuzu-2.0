// 员工食堂 · 管理后台接口（ERP「员工食堂」，docs/CANTEEN.md 第 1 节）：只在员工后台的主端口上，前缀 /api/erp/canteen，
// 模块关着时按 ERP 注册表统一拦截（ERP_MODULE_DISABLED）；要有「管理员工食堂」权限（canteen.manage，K1）。

import type { FastifyInstance } from 'fastify';
import type { CanteenCheckinList, CanteenFeedbackList, CanteenOverview } from '@shared/canteen';
import { businessDateOf } from '@shared/business-date';
import { guard, guardAny } from '../../auth/guard';
import { readSnapshot } from '../../db';
import type { Deps } from '../../lib/context';
import { ctxOf } from '../../lib/context';
import { csvReply, toCsv } from '../../lib/csv';
import { idParam, parse } from '../../lib/validate';
import { enabledErpModules } from '../erp';
import { canteenToday, checkinCsvRows, countCheckins, dailyCounts, listCheckins, voidCheckin } from './checkins';
import { batchEmployees, createEmployee, listEmployees, updateEmployee } from './employees';
import { feedbackCsvRows, listFeedback, markFeedbackRead, replyFeedback, unreadFeedbackCount } from './feedback';
import { applyMenuImport, previewMenuImport } from './menu-import';
import { listMenus, topDishes } from './menus';
import { canteenDepartmentName, createCanteenDepartment, loadCanteenSettings, saveCanteenMeals, saveCanteenSettings } from './settings';

const daysAgo = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

export function registerCanteenAdminRoutes(app: FastifyInstance, deps: Deps) {
  const { sql, config } = deps;
  const manage = { preHandler: guard('canteen.manage') };
  // 出品部负责人（canteen.menu）可查看/导入一周菜单、调整开饭时间；不涉及名单、记录、终端、信箱或入口地址
  const menuManage = { preHandler: guardAny('canteen.manage', 'canteen.menu') };
  // 柚子信箱（8.2.44）：人事（canteen.mailbox）没有饭堂的管理权限也能看、回
  const mailbox = { preHandler: guardAny('canteen.manage', 'canteen.mailbox') };

  app.get(
    '/api/erp/canteen/overview',
    manage,
    async (): Promise<CanteenOverview> =>
      readSnapshot(sql, async (tx) => {
        const settings = await loadCanteenSettings(tx);
        const today = await canteenToday(tx, config);
        const [people] = await tx<CanteenOverview['people'][]>`
        SELECT count(*)::int AS total, count(*) FILTER (WHERE e.active)::int AS active,
               count(*) FILTER (WHERE e.active AND EXISTS (SELECT 1 FROM staffmp_canteen_links l WHERE l.employee_id = e.id))::int AS linked
        FROM canteen_employees e`;
        const date = businessDateOf(new Date(), config.timezone, 0);
        return {
          enabled: (await enabledErpModules(tx)).has('canteen'),
          settings,
          departmentName: await canteenDepartmentName(tx, settings),
          today,
          people: people!,
          days: await dailyCounts(tx, daysAgo(date, 13), date),
          topDishes: await topDishes(tx, daysAgo(date, 6), date),
          codeReady: !!config.canteen.codeSecret,
          feedbackUnread: await unreadFeedbackCount(tx),
        };
      }),
  );

  // ── 设置 ──
  app.get('/api/erp/canteen/meals', menuManage, async () => (await loadCanteenSettings(sql)).meals);
  app.put('/api/erp/canteen/meals', menuManage, async (req) => saveCanteenMeals(sql, req.body, ctxOf(req)));
  app.get('/api/erp/canteen/settings', manage, async () => loadCanteenSettings(sql));
  app.put('/api/erp/canteen/settings', manage, async (req) => saveCanteenSettings(sql, req.body, ctxOf(req)));
  /** 一键新建食堂部门（已有同名的就用那个） */
  app.post('/api/erp/canteen/department', manage, async (req) => createCanteenDepartment(sql, (req.body as { name?: unknown } | null)?.name, ctxOf(req)));
  /** 选部门用：在用的部门 */
  app.get('/api/erp/canteen/departments', manage, async () => sql<{ id: number; name: string }[]>`SELECT id, name FROM departments WHERE active ORDER BY sort_order, id`);

  // ── 饭卡名单（8.2.47 起不发开通码、不安排厨师与负责人） ──
  app.get('/api/erp/canteen/employees', manage, async () => listEmployees(sql));
  app.post('/api/erp/canteen/employees', manage, async (req) => createEmployee(sql, req.body, ctxOf(req)));
  app.post('/api/erp/canteen/employees/batch', manage, async (req) => batchEmployees(sql, req.body, ctxOf(req)));
  app.put('/api/erp/canteen/employees/:id', manage, async (req) => {
    const { id } = parse(idParam, req.params);
    return updateEmployee(sql, id, req.body, ctxOf(req));
  });

  // ── 菜单：看一周；导入厨房发的一周菜单表（店主 2026-12-12，先预览再导入，docs/CANTEEN.md 第 7.1 节） ──
  app.get('/api/erp/canteen/menus', menuManage, async (req) => {
    const q = req.query as { from?: string; to?: string };
    return listMenus(sql, q.from, q.to, { drafts: true });
  });
  // 文件转成 base64 放在请求里（一周的菜单表几十 KB；上限 4 MB，与别的导入一样）
  const importBody = { ...menuManage, bodyLimit: 4 * 1024 * 1024 };
  app.post('/api/erp/canteen/menus/import/preview', importBody, async (req) => previewMenuImport(sql, req.body, config.timezone));
  app.post('/api/erp/canteen/menus/import', importBody, async (req) => applyMenuImport(sql, req.body, ctxOf(req), config.timezone));

  // ── 用餐记录 ──
  // 页面一次最多列 2,000 条，合计照实给；列不下时页面提示导出表格（导出不截断）
  app.get(
    '/api/erp/canteen/checkins',
    manage,
    async (req): Promise<CanteenCheckinList> =>
      readSnapshot(sql, async (tx) => {
        const rows = await listCheckins(tx, req.query);
        const { total, valid } = await countCheckins(tx, req.query);
        return { rows, total, valid, truncated: total > rows.length };
      }),
  );
  app.get('/api/erp/canteen/checkins.csv', manage, async (req, reply) => {
    const q = req.query as { from?: string; to?: string };
    const rows = await listCheckins(sql, req.query, null);
    return csvReply(reply, `饭堂用餐记录-${q.from}-${q.to}.csv`, toCsv(checkinCsvRows(rows, config.timezone)));
  });
  app.post('/api/erp/canteen/checkins/:id/void', manage, async (req) => {
    const { id } = parse(idParam, req.params);
    return voidCheckin(sql, id, req.body, { staffId: req.actor.id }, config.timezone);
  });

  // ── 跟柚子说：柚子信箱（第二期，K16） ──
  app.get('/api/erp/canteen/feedback', mailbox, async (req): Promise<CanteenFeedbackList> => readSnapshot(sql, (tx) => listFeedback(tx, req.query)));
  app.get('/api/erp/canteen/feedback.csv', mailbox, async (req, reply) => {
    const list = await listFeedback(sql, req.query, null);
    return csvReply(reply, '跟柚子说.csv', toCsv(feedbackCsvRows(list.rows, config.timezone)));
  });
  app.post('/api/erp/canteen/feedback/:id/read', mailbox, async (req) => {
    const { id } = parse(idParam, req.params);
    return markFeedbackRead(sql, id, ctxOf(req));
  });
  // 回信带操作编号、走 ERP 的「结果待确认」（页面用 sendErpOp 发 POST；查回、作废走 /api/erp/ops）
  app.post('/api/erp/canteen/feedback/:id/reply', mailbox, async (req) => {
    const { id } = parse(idParam, req.params);
    return replyFeedback(sql, id, req.body, ctxOf(req));
  });
}
