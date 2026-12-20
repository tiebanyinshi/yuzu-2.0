// 房态图（飞书需求 RQ-004 第三段，v0.7.16，见 docs/ROOMMAP.md）：只读接口。
//   · 楼层与房间轮廓：在用的底图（floorplans.ts 的 GET /api/floorplans/active，页面只取一次，换了一批再取）；
//   · 客房的房态：「客房」房态看板（rooms.ts 的 GET /api/rooms），与看板同一个口径；
//   · 这里给空间台账里的空间（着色、点开看信息）、记了房间且还没结束的钟单（技师房的空闲、服务中）、
//     派对房等开着的使用单（v0.7.19，开单即占用），页面每 5 秒取一次。
// 谁能看：看得到「客房」的岗位（客房入住、客房打扫、收银）；只显示手牌号与技师，不显示会员姓名、手机号。
// 店主 2026-12-15「康美部需要有访问平面图的权限」：另有「看平面图」（room.map）的也能看；康美部的账户照 FT-13 只给房态与手牌号（statusOnlyFloorMap）。

import type { FastifyInstance } from 'fastify';
import type { FloorMapData, FloorMapSession, FloorMapSpace, FloorMapUsage } from '@shared/floormap';
import { isRoomStatusOnly } from '@shared/room-center';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import type { Deps } from '../lib/context';
import { loadUsageRules, partyRoomViews, usagePricingViews } from './usages';
import { outlineRev } from './floorplans';
import { groupDispatchSql } from './room-dispatch';
import { currentStoreId } from '../lib/store-context';
import { plannedEndIso } from '@shared/clockroom';

export async function floorMapData(db: Db): Promise<FloorMapData> {
  const [now] = await db<{ now: string }[]>`SELECT now() AS now`;
  const [batch] = await db<{ id: number }[]>`SELECT id FROM floorplan_batches WHERE status = 'active' AND store_id = ${currentStoreId()}`;
  const spaces = await db<FloorMapSpace[]>`
    SELECT sp.id, sp.code, f.code AS floor_code, f.name AS floor_name, sp.zone_id, z.name AS zone_name, sp.business_type, sp.capacity, sp.area_centi_m2,
           sp.display_name, sp.sellable, sp.active,
           coalesce((SELECT array_agg(a.alias ORDER BY a.id) FROM space_aliases a WHERE a.space_id = sp.id AND a.active), '{}') AS aliases,
           (SELECT r.id FROM rooms r WHERE r.space_id = sp.id) AS room_id,
           ${groupDispatchSql(db)} AS group_dispatch
    FROM spaces sp JOIN floors f ON f.id = sp.floor_id LEFT JOIN zones z ON z.id = sp.zone_id
    WHERE sp.store_id = ${currentStoreId()}
    ORDER BY f.sort_order, f.code, sp.code`;
  const sessions = await db<(Omit<FloorMapSession, 'plannedEnd'> & { startedAt: string | null; createdAt: string; pausedAt: string | null; pausedSeconds: number })[]>`
    SELECT s.id, s.session_no, s.space_id, t.tech_no, t.name AS tech_name, h.code AS tag_code, i.name AS item_name, s.clocks, s.minutes, s.status,
           s.created_at, s.started_at, s.paused_at, s.paused_seconds
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id JOIN technicians t ON t.id = s.technician_id
    JOIN hand_tags h ON h.id = v.tag_id JOIN service_items i ON i.id = s.item_id
    WHERE s.space_id IS NOT NULL AND s.status IN ('waiting', 'serving') AND v.status = 'open' AND v.store_id = ${currentStoreId()}
    ORDER BY s.space_id, (s.status = 'serving') DESC, coalesce(s.started_at, s.created_at), s.id`;
  const usages = await db<(Omit<FloorMapUsage, 'openedAt' | 'pricing' | 'catalog'> & { openedAt: string; businessType: string; priceTable: boolean })[]>`
    SELECT u.id, u.usage_no, u.space_id, u.visit_id, h.code AS tag_code, u.guests, u.note, u.opened_at, st.display_name AS opened_by_name,
           sp.business_type, u.price IS NOT NULL AS price_table
    FROM space_usages u JOIN visits v ON v.id = u.visit_id JOIN hand_tags h ON h.id = v.tag_id JOIN staff st ON st.id = u.opened_by
    JOIN spaces sp ON sp.id = u.space_id
    WHERE u.status = 'open' AND u.store_id = ${currentStoreId()}
    ORDER BY u.space_id`;
  const usageRules = await loadUsageRules(db);
  const pricingViews = await usagePricingViews(db, usageRules);
  const catalogViews = await partyRoomViews(
    db,
    usages.map((u) => Number(u.spaceId)),
  );
  return {
    serverTime: new Date(now!.now).toISOString(),
    floorplanBatchId: batch?.id ?? null,
    floorplanRev: await outlineRev(db, batch ? Number(batch.id) : null),
    usageTypes: usageRules.businessTypes,
    usages: usages.map(({ businessType, priceTable, ...u }) => ({
      ...u,
      openedAt: new Date(u.openedAt).toISOString(),
      // 5e-3a：按价格表开的轰趴房不按价目表、业态计费估（平面图上不写估价，房态与结账预览照快照算）
      pricing: priceTable ? null : (pricingViews.get(businessType) ?? null),
      // 价目表「轰趴房」写了这间房号的才带（2026-12-11）；只有价，没有客人的资料
      ...(!priceTable && catalogViews.has(Number(u.spaceId)) ? { catalog: catalogViews.get(Number(u.spaceId))! } : {}),
    })),
    spaces,
    sessions: sessions.map(({ pausedAt, pausedSeconds, ...s }) => ({
      ...s,
      createdAt: new Date(s.createdAt).toISOString(),
      startedAt: s.startedAt ? new Date(s.startedAt).toISOString() : null,
      // 包房终端暂停计时（迁移 990）：计划下钟顺延暂停的时长
      plannedEnd: plannedEndIso({ startedAt: s.startedAt, minutes: s.minutes, pausedAt, pausedSeconds }, new Date(now!.now).getTime()),
    })),
  };
}

/**
 * 康美部的账户（福田店 FT-13，店主 2026-12-15 看平面图也照这一条）：图上只给房态与客人的手牌号——
 * 钟单的技师、项目、钟数与上钟 / 下钟时刻，使用单的开单人、备注、开单时刻、计费都不给；页面按 statusOnly 只写「手牌 X · 服务中」
 */
export function statusOnlyFloorMap(d: FloorMapData): FloorMapData {
  return {
    ...d,
    statusOnly: true,
    sessions: d.sessions.map((s) => ({ ...s, sessionNo: '', techNo: '', techName: '', itemName: '', clocks: 0, minutes: 0, createdAt: d.serverTime, startedAt: null, plannedEnd: null })),
    usages: d.usages.map((u) => ({ ...u, usageNo: '', note: '', openedAt: d.serverTime, openedByName: '', pricing: null, catalog: null })),
  };
}

export function registerFloorMapRoutes(app: FastifyInstance, deps: Deps) {
  // 与「客房」页（房态看板）同一组岗位；另有「看平面图」的（康美部，店主 2026-12-15）
  const read = guardAny('room.operate', 'room.housekeep', 'frontdesk.checkout', 'room.map');
  app.get('/api/floormap', { preHandler: read }, async (req) => {
    const d = await floorMapData(deps.sql);
    return isRoomStatusOnly(req.actor) ? statusOnlyFloorMap(d) : d;
  });
}
