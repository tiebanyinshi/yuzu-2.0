// 敏感操作日报的站内通知（店主 2026-12-04 CQ8「只给总经办及以上的人发送提醒，在 WCP 里专门的通知，同时小程序的提醒要能看到」；
// docs/CASHIER_V8326.md 第 35 节，迁移 824 / 825）。
//   · 营业日切换 30 分钟以后（与 8.3.33 推群同一个时刻），把上一个营业日的敏感操作汇总（与日结「敏感操作汇总」同一份）发给在职的
//     总裁、总经办成员与店主账号，每人一条站内通知，种类是专门的「敏感操作日报」（daily_sensitive），点开去那一天的日结。
//     员工小程序（汤崎 WCP）的通知读同一个接口，照样看得到、算进铃铛的未读数。
//   · 只给现在还是总裁、总经办、店主的人看：换了岗位、停用以后，以前收到的日报在通知列表与未读数里都不再出现（通知里有金额）。
//   · 同一个营业日只发一次：通知挂在 ref（business_day，营业日写成 20261203 这样的数），发过（读没读都算）就不再发。
//     先在事务外看一眼有没有发过、算好汇总，再在一个短事务里拿这一天的咨询锁、再看一次、写通知（几个进程同时跑也只发一份）。
//   · 8.3.53（店主 2026-12-04「目前只有总经办及以上还有技术支持部能看」）：收的人、看的人加上技术支持部（tech.lead / tech.staff），
//     口径在 @shared/daily-sensitive 的 canSeeDailySensitive；另给员工小程序两个只读接口（GET /api/oa/daily-sensitive、/days），守卫同一口径。
//   · 开关在「可调的数值」（dailySensitiveNotice，默认开）；推企业微信群（8.3.33）改成默认关（群里有总经办以下的人）。
//   · 没有收的人时什么都不发，下一分钟再看；应用停了一整天没发的不补。只读业务数据，不锁业务行。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDateOf } from '@shared/business-date';
import {
  canSeeDailySensitive,
  DAILY_SENSITIVE_DAYS_LIMIT,
  DAILY_SENSITIVE_FORBIDDEN,
  DAILY_SENSITIVE_MAX_DAYS,
  DAILY_SENSITIVE_POSITIONS,
  maskPhonesInText,
  type DailySensitiveDay,
} from '@shared/daily-sensitive';
import { shiftDate } from '@shared/labels';
import { sensitiveGroupText, sensitiveOpsOf, type SensitiveOpsReport } from '@shared/sensitive-ops';
import { WECOM_DAILY_SENSITIVE_DELAY_MINUTES } from '@shared/wecom';
import { guard } from '../auth/guard';
import type { AppConfig } from '../config';
import { readSnapshot, type Db, type Sql } from '../db';
import type { Deps } from '../lib/context';
import { badRequest, forbidden } from '../lib/errors';
import { dateSchema, parse } from '../lib/validate';
import { notify, registerNotificationVisibility } from './oa';
import { loadSettings } from './settings';
import { computeSettlement } from './settlement';

/** 通知挂的关联：营业日（ref_id 是 20261203 这样的数） */
const REF_TYPE = 'business_day';
const refIdOf = (day: string) => Number(day.replaceAll('-', ''));

const POSITIONS = [...DAILY_SENSITIVE_POSITIONS];
/** 能收、能看日报的人：在职、不是系统账号，岗位是总裁、总经办、技术支持部，或者是店主账号（与 canSeeDailySensitive 同一口径） */
const qualifies = (db: Db, staffId: number) =>
  db`EXISTS (SELECT 1 FROM staff q WHERE q.id = ${staffId} AND q.active AND NOT q.system AND (q.position = ANY(${POSITIONS}::text[]) OR q.role = 'owner'))`;

registerNotificationVisibility('daily_sensitive', (db, staffId) => qualifies(db, staffId));

/** 收日报的人（按编号） */
export async function dailySensitiveRecipients(db: Db): Promise<number[]> {
  const rows = await db<{ id: number }[]>`
    SELECT id FROM staff WHERE active AND NOT system AND (position = ANY(${POSITIONS}::text[]) OR role = 'owner') ORDER BY id`;
  return rows.map((r) => Number(r.id));
}

/** 通知的标题与正文（站内通知标题最多 100 字、正文最多 500 字，多的由 notify 截掉） */
export function dailySensitiveNotice(r: SensitiveOpsReport): { title: string; body: string } {
  const [, month, day] = r.date.split('-').map(Number);
  const title = `敏感操作日报 · ${month}月${day}日 · 共 ${r.count} 笔`;
  const body = r.groups.length ? `${r.groups.map((g) => sensitiveGroupText(g)).join('；')}。每一笔在日结「异常与提醒」里看。` : '这一天没有门票降档、打折、优惠 / 免单、反结账、退项这类操作。';
  return { title, body };
}

/**
 * 现在该不该发上一个营业日的敏感操作汇总（站内通知与企业微信同一个时刻）：切换以后先等半小时（交班、补录这一阵过去），
 * 半小时前的那一刻还在上一个营业日的不发、返回 null
 */
export function sensitiveDayDue(config: Pick<AppConfig, 'timezone'>, startHour: number, now: Date): { today: string; day: string } | null {
  const today = businessDateOf(now, config.timezone, startHour);
  if (businessDateOf(new Date(now.getTime() - WECOM_DAILY_SENSITIVE_DELAY_MINUTES * 60_000), config.timezone, startHour) !== today) return null;
  return { today, day: shiftDate(today, -1) };
}

/**
 * 每分钟的自动任务调用：营业日切换 30 分钟以后，给能收的人发上一个营业日的敏感操作日报（已经发过、开关关着、没有收的人什么都不做）。
 * 发了返回营业日与人数，没发返回 null
 */
export async function runDailySensitiveNotice(deps: { sql: Sql; config: AppConfig }, now: Date = new Date()): Promise<{ date: string; recipients: number } | null> {
  const { sql, config } = deps;
  const s = await loadSettings(sql);
  if (!s.dailySensitiveNotice) return null;
  const due = sensitiveDayDue(config, s.businessDayStartHour, now);
  if (!due) return null;
  const { today, day } = due;
  const refId = refIdOf(day);
  const sent = async (db: Db) => (await db`SELECT 1 FROM oa_notifications WHERE kind = 'daily_sensitive' AND ref_type = ${REF_TYPE} AND ref_id = ${refId} LIMIT 1`).length > 0;
  if (await sent(sql)) return null;
  const staffIds = await dailySensitiveRecipients(sql);
  if (!staffIds.length) return null;
  // 汇总在事务外算（同一个快照里读）；写通知的事务只拿这一天的咨询锁、再看一次
  const report = await readSnapshot(sql, async (tx) => sensitiveOpsOf(day, (await computeSettlement(tx, day, today)).anomalies));
  const { title, body } = dailySensitiveNotice(report);
  const done = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`yuzu.daily_sensitive_notice:${day}`}, 0))`;
    if (await sent(tx)) return false;
    await notify(tx, staffIds, { kind: 'daily_sensitive', title, body, link: `/settlement/${day}`, ref: { type: REF_TYPE, id: refId } });
    return true;
  });
  return done ? { date: day, recipients: staffIds.length } : null;
}

/** 小程序在手机上看：说明里手写的原因可能带手机号，打码 */
/** 员工小程序这一页的返回照旧是 date、groups、count 三项（CX71 按经办人分的 byStaff 只给日结页，员工小程序线要用再加） */
type OaSensitiveReport = Omit<SensitiveOpsReport, 'byStaff'>;
const masked = ({ byStaff: _byStaff, ...r }: SensitiveOpsReport): OaSensitiveReport => ({
  ...r,
  groups: r.groups.map((g) => ({ ...g, items: g.items.map(({ memberId: _memberId, ...i }) => ({ ...i, description: maskPhonesInText(i.description) })) })),
});

const DayQuery = z.object({ date: dateSchema().optional() });
const DaysQuery = z.object({ before: dateSchema().optional(), limit: z.coerce.number().int().min(1).max(DAILY_SENSITIVE_DAYS_LIMIT).default(7) });

/**
 * 员工小程序的「敏感操作日报」页（8.3.53）：只读，与日结「敏感操作汇总」、日报通知同一份。
 *   GET /api/oa/daily-sensitive?date=YYYY-MM-DD   那一个营业日的汇总（不带 date 是上一个营业日）
 *   GET /api/oa/daily-sensitive/days?before=&limit=  before 之前（不含）最近几天每天的笔数与净额（不带 before 是今天）
 * 只许今天以前、往前不超过 92 天；只有总裁、总经办、技术支持部与店主账号（在职、非系统账号）能查，其他人 403。
 */
export function registerDailySensitiveRoutes(app: FastifyInstance, deps: Pick<Deps, 'sql' | 'config'>) {
  const { sql, config } = deps;
  const today = async () => businessDateOf(new Date(), config.timezone, (await loadSettings(sql)).businessDayStartHour);
  const check = async (actor: { id: number; role: string; position?: string | null }) => {
    if (!canSeeDailySensitive(actor.role, actor.position)) throw forbidden(DAILY_SENSITIVE_FORBIDDEN);
    const [row] = await sql<{ ok: boolean }[]>`SELECT ${qualifies(sql, actor.id)} AS ok`;
    if (!row?.ok) throw forbidden(DAILY_SENSITIVE_FORBIDDEN);
  };
  const inRange = (day: string, now: string) => {
    if (day >= now) throw badRequest('只能查今天以前的营业日');
    if (day < shiftDate(now, -DAILY_SENSITIVE_MAX_DAYS)) throw badRequest(`只能查最近 ${DAILY_SENSITIVE_MAX_DAYS} 天`);
  };
  const reportOf = (day: string, now: string) => readSnapshot(sql, async (tx) => sensitiveOpsOf(day, (await computeSettlement(tx, day, now)).anomalies));

  app.get('/api/oa/daily-sensitive', { preHandler: guard() }, async (req): Promise<OaSensitiveReport> => {
    await check(req.actor);
    const { date } = parse(DayQuery, req.query);
    const now = await today();
    const day = date ?? shiftDate(now, -1);
    inRange(day, now);
    return masked(await reportOf(day, now));
  });

  app.get('/api/oa/daily-sensitive/days', { preHandler: guard() }, async (req): Promise<{ days: DailySensitiveDay[] }> => {
    await check(req.actor);
    const { before, limit } = parse(DaysQuery, req.query);
    const now = await today();
    const end = before && before < now ? before : now;
    const oldest = shiftDate(now, -DAILY_SENSITIVE_MAX_DAYS);
    const days: DailySensitiveDay[] = [];
    for (let i = 1; i <= limit; i++) {
      const day = shiftDate(end, -i);
      if (day < oldest) break;
      const r = await reportOf(day, now);
      days.push({ date: day, count: r.count, amount: r.groups.reduce((n, g) => n + g.amount, 0) });
    }
    return { days };
  });
}
