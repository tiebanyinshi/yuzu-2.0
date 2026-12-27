// 外出记录（外出改版 AW11，店主 2026-12-13，待确认的默认做法）：按营业日查锁牌外出——锁、解锁的时刻、时长、经办人、预付、
// 怎么结束的（回来 / 结账），能导出。只读现成的锁牌记录（visit_tag_locks），不加表、不加锁。
// 一个营业日按锁牌的时刻算：门店时区当天「营业日开始」点到第二天同一时刻（与房态记录、日结同一口径）。
// 查别的营业日照日结的规矩：要「查看历史营业日」（ledger.readHistory），没有的只能查本营业日。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AWAY_HISTORY_END_LABELS, awayDepositMethodsText, awayLengthMinutes, awayLengthText, type AwayHistory, type AwayHistoryEnd, type AwayLockReleaseKind } from '@shared/away-lock';
import { businessDayStart, ISO_DATE, zonedText } from '@shared/business-date';
import { ZONE_LABELS, type TagZone } from '@shared/frontdesk';
import { formatAmount } from '@shared/money';
import { TAG_DEPOSIT_METHOD_LABELS, type TagDepositMethod } from '@shared/tag-deposit';
import { guard } from '../../auth/guard';
import { readSnapshot, type Db } from '../../db';
import type { Deps } from '../../lib/context';
import { csvReply, toCsv } from '../../lib/csv';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { resolveReadableDate } from '../ledger';
import { loadSettings } from '../settings';
import { lockDepositOf, lockPrepaysOf } from './away-lock';

const HistoryQuery = z.object({ date: z.string().regex(ISO_DATE, '营业日写成 2026-12-13 这样').optional() });

/** 一个营业日最多列多少把锁（够一家店一天用；多了的照锁牌先后截断） */
export const AWAY_HISTORY_MAX = 2000;

/** 这个营业日锁的外出（按锁牌时刻，先锁的在前） */
export async function listAwayHistory(db: Db, date: string, timezone: string): Promise<AwayHistory> {
  const settings = await loadSettings(db);
  const start = businessDayStart(date, timezone, settings.businessDayStartHour);
  const end = new Date(start.getTime() + 86_400_000);
  const rows = await db<
    {
      lockId: number;
      visitId: number;
      tagCode: string;
      memberName: string | null;
      guestLabel: string;
      zone: TagZone;
      visitStatus: string;
      lockedAt: Date;
      lockUntil: Date | null;
      keepAt: string;
      lockedByName: string;
      releasedAt: Date | null;
      releasedByName: string | null;
      releaseKind: AwayLockReleaseKind | null;
      depositId: number | null;
      depositNo: string | null;
      method: TagDepositMethod | null;
      amount: number | null;
      methods: TagDepositMethod[] | null;
    }[]
  >`
    SELECT l.id AS lock_id, l.visit_id, t.code AS tag_code, m.name AS member_name, v.guest_label, v.zone, v.status AS visit_status,
           l.locked_at, l.lock_until, l.keep_at, s.display_name AS locked_by_name, l.released_at, rs.display_name AS released_by_name, l.release_kind,
           d.id AS deposit_id, d.deposit_no, d.method, coalesce(pp.amount, d.amount) AS amount, pp.methods
    FROM visit_tag_locks l
    JOIN visits v ON v.id = l.visit_id JOIN hand_tags t ON t.id = l.tag_id JOIN staff s ON s.id = l.locked_by
    LEFT JOIN staff rs ON rs.id = l.released_by LEFT JOIN members m ON m.id = v.member_id
    LEFT JOIN tag_deposits d ON d.id = l.tag_deposit_id LEFT JOIN LATERAL (${lockPrepaysOf(db)}) pp ON true
    WHERE l.store_id = ${currentStoreId()} AND l.locked_at >= ${start} AND l.locked_at < ${end}
    ORDER BY l.locked_at, l.id LIMIT ${AWAY_HISTORY_MAX}`;
  const [now] = await db<{ now: Date }[]>`SELECT now() AS now`;
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  return {
    date,
    items: rows.map((r) => {
      const how: AwayHistoryEnd = r.releaseKind ?? (r.visitStatus === 'open' ? 'open' : 'closed');
      return {
        lockId: Number(r.lockId),
        visitId: Number(r.visitId),
        tagCode: r.tagCode,
        guest: r.memberName ? `会员 ${r.memberName}` : r.guestLabel || ZONE_LABELS[r.zone].title,
        lockedAt: iso(r.lockedAt)!,
        lockUntil: iso(r.lockUntil),
        keepAt: r.keepAt,
        lockedByName: r.lockedByName,
        releasedAt: iso(r.releasedAt),
        releasedByName: r.releasedByName,
        end: how,
        deposit: lockDepositOf(r),
      };
    }),
    serverTime: new Date(now!.now).toISOString(),
  };
}

/** 导出：一把锁一行，金额写元（两位小数），时长写分钟数，还锁着的算到导出那一刻 */
export function awayHistoryCsv(h: AwayHistory, timezone: string): string {
  const at = (iso: string | null) => (iso ? zonedText(iso, timezone, 'YYYY/M/D HH:mm:ss') : '');
  const now = Date.parse(h.serverTime);
  return toCsv([
    ['营业日', '牌号', '客人', '锁牌时刻', '限时', '解锁时刻', '外出多久', '外出分钟数', '锁牌经办人', '解锁经办人', '预付（元）', '预付方式', '怎么结束的', '手牌放在'],
    ...h.items.map((r) => {
      const minutes = awayLengthMinutes(r.lockedAt, r.releasedAt, now);
      return [
        h.date,
        r.tagCode,
        r.guest,
        at(r.lockedAt),
        r.lockUntil ? `锁到 ${at(r.lockUntil)}` : '不限时',
        at(r.releasedAt),
        awayLengthText(minutes),
        minutes,
        r.lockedByName,
        r.releasedByName ?? '',
        r.deposit ? formatAmount(r.deposit.amount) : '0.00',
        r.deposit ? awayDepositMethodsText(r.deposit, TAG_DEPOSIT_METHOD_LABELS) : '没收',
        AWAY_HISTORY_END_LABELS[r.end],
        r.keepAt,
      ];
    }),
  ]);
}

async function readHistory(deps: Deps, req: FastifyRequest): Promise<AwayHistory> {
  const q = parse(HistoryQuery, req.query);
  const date = await resolveReadableDate(deps, req, q.date);
  return readSnapshot(deps.sql, (tx) => listAwayHistory(tx, date, deps.config.timezone));
}

export function registerAwayHistoryRoutes(app: FastifyInstance, deps: Deps) {
  // 外出记录（AW11）：收银台左栏「外出」里的「外出记录」在中栏打开；能看在店手牌的都能看，别的营业日照日结要「查看历史营业日」
  app.get('/api/frontdesk/away-locks/history', { preHandler: guard('frontdesk.read') }, async (req) => readHistory(deps, req));
  app.get('/api/frontdesk/away-locks/history.csv', { preHandler: guard('frontdesk.read') }, async (req, reply) => {
    const h = await readHistory(deps, req);
    return csvReply(reply, `外出记录_${h.date}.csv`, awayHistoryCsv(h, deps.config.timezone));
  });
}
