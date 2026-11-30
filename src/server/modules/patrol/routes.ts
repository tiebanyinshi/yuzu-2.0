// 8.0.9 安保巡场的接口（docs/PATROL_V809.md）：
//   · 后台 /api/erp/patrol/*（主端口，ERP 注册表按模块开关拦截）：今天、巡场记录与导出、作废、场所与二维码、设置；
//   · 员工端在员工小程序端口上（staffmp/canteen.ts 照调 core 的 patrolDayPortal、recordPatrolCheckin）；
//     原来柚子饭堂网页的 /api/canteen/patrol/* 随网页在 8.2.47 停用。

import type { FastifyInstance } from 'fastify';
import { guard, guardAny } from '../../auth/guard';
import { ctxOf, type Deps } from '../../lib/context';
import { csvReply } from '../../lib/csv';
import { idParam, parse } from '../../lib/validate';
import {
  createPatrolPoint,
  patrolDayAdmin,
  patrolPointOptions,
  patrolPointsAdmin,
  patrolRecords,
  patrolRecordsCsv,
  patrolSettingsAdmin,
  RecordsQuery,
  rotatePatrolToken,
  savePatrolSettings,
  updatePatrolPoint,
  voidPatrolCheckin,
} from './core';

export function registerPatrolAdminRoutes(app: FastifyInstance, deps: Deps) {
  const { sql, config } = deps;
  const read = guardAny('patrol.read', 'patrol.manage');
  const manage = guard('patrol.manage');

  // 今天（某一天）：每个场所谁几点巡过、还没人巡的
  app.get('/api/erp/patrol/day', { preHandler: read }, async (req) => patrolDayAdmin(sql, config, req.query ?? {}));

  // 巡场记录：按营业日起止、场所、人筛选；导出与页面同一个查询
  app.get('/api/erp/patrol/records', { preHandler: read }, async (req) => patrolRecords(sql, config, req.query ?? {}));
  app.get('/api/erp/patrol/records/export', { preHandler: read }, async (req, reply) => {
    const q = parse(RecordsQuery, req.query ?? {});
    return csvReply(reply, `巡场记录-${q.from}至${q.to}.csv`, patrolRecordsCsv(await patrolRecords(sql, config, q), config.timezone));
  });
  // 记录筛选用的场所：含停用的、不含场所码，看记录的权限就能取
  app.get('/api/erp/patrol/point-options', { preHandler: read }, async () => ({ points: await patrolPointOptions(sql) }));
  app.post('/api/erp/patrol/checkins/:id/void', { preHandler: manage }, async (req) => voidPatrolCheckin(sql, parse(idParam, req.params).id, req.body, ctxOf(req)));

  // 场所与二维码：场所码只有「场所与设置」权限看得到（打印、换码）
  app.get('/api/erp/patrol/points', { preHandler: manage }, async () => patrolPointsAdmin(sql, config));
  app.post('/api/erp/patrol/points', { preHandler: manage }, async (req) => createPatrolPoint(sql, req.body, ctxOf(req)));
  app.put('/api/erp/patrol/points/:id', { preHandler: manage }, async (req) => ({ point: await updatePatrolPoint(sql, parse(idParam, req.params).id, req.body, ctxOf(req)) }));
  app.post('/api/erp/patrol/points/:id/token', { preHandler: manage }, async (req) => ({ point: await rotatePatrolToken(sql, parse(idParam, req.params).id, req.body, ctxOf(req)) }));

  // 设置：巡场间隔、巡查起始时间（谁能巡场只看 WCP 保安部的岗位）
  app.get('/api/erp/patrol/settings', { preHandler: manage }, async () => patrolSettingsAdmin(sql));
  app.put('/api/erp/patrol/settings', { preHandler: manage }, async (req) => {
    await savePatrolSettings(sql, config, req.body, ctxOf(req));
    return patrolSettingsAdmin(sql);
  });
}
