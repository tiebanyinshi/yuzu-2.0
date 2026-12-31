// 房态集成用例共用的几步：导房间、看房态、在房间上操作、开房登记、退房清台。都走接口，用例里只写自己关心的那一步。

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { api, type TestContext } from './helpers';

/** 导入空间台账（先区域、再空间，没给的不导）；返回「编码 → 编号」 */
export async function importSpaces(ctx: TestContext, files: { zones?: string; spaces?: string }) {
  for (const kind of ['zones', 'spaces'] as const) {
    if (files[kind] === undefined) continue;
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv: files[kind], encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  const ledger = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger;
  return Object.fromEntries(ledger.spaces.map((s) => [s.code, s.id])) as Record<string, number>;
}

/**
 * MC4 显式矩阵测试辅助：为无关房态用例（只测开房、换房、计费、预约等，不测矩阵拦截的）把当前所有在用可排房房型与全部房厅项目分类显式勾成「能做」，
 * 避免未配矩阵默认「不能做」挡住无关测试的正常开房步骤。
 */
export async function allowAllRoomMatrix(ctx: TestContext) {
  const admin = (
    await api<{
      categories: { id: number; active: boolean; source: string; groupDispatch?: boolean }[];
      itemRoomGroups: { id: number; venueScope: string }[];
    }>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')
  ).body;
  const groupIds = admin.itemRoomGroups.filter((g) => g.venueScope === 'room').map((g) => g.id);
  const types = admin.categories
    .filter((c) => c.active && (c.source === 'service' || c.source === 'hall' || c.source === 'party' || c.groupDispatch))
    .map((c) => ({ categoryId: c.id, categoryIds: groupIds, preferredIds: [] as number[] }));
  if (groupIds.length > 0 && types.length > 0) {
    const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', { types });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
}

/** 编辑空间的请求体：读到的字段与版本号，再改 patch 里的 */
export const spaceFields = (s: SpaceLedger['spaces'][number], patch: Record<string, unknown> = {}) => ({
  floorId: s.floorId,
  zoneId: s.zoneId,
  businessType: s.businessType,
  capacity: s.capacity,
  areaCentiM2: s.areaCentiM2,
  displayName: s.displayName,
  nameEn: s.nameEn,
  sellable: s.sellable,
  sourceLabel: s.sourceLabel,
  note: s.note,
  active: s.active,
  version: s.version,
  ...patch,
});

/** 一个用例文件用的一套：ctx 在 beforeAll 里才建好，所以给取它的函数；spaceId 由用例导完房间填上，按房号操作时用 */
export function roomKit(ctx: () => TestContext) {
  const spaceId: Record<string, number> = {};
  const board = async (cookie = ctx().clerk) => (await api(ctx().app, cookie, 'GET', '/api/room-center')).body as RoomCenterBoard;
  /** 这间房（或这个台位）此刻的样子 */
  const room = async (code: string, cookie = ctx().clerk) => {
    const b = await board(cookie);
    return (b.rooms.find((r) => r.code === code) ?? b.tables.find((r) => r.code === code))!;
  };
  const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
  /** 在房间上做一步，带着此刻的版本号；成没成由用例自己核对 */
  const act = async (code: string, action: string, body: Record<string, unknown> = {}, cookie = ctx().clerk, clientKey: string = randomUUID()) =>
    api(ctx().app, cookie, 'POST', on(code, action), { clientKey, expectedVersion: (await room(code)).version, ...body });
  /** 开房登记：点钟、马上开始，做一份标准的；body 里带项目、价钱、手牌、技师 */
  const registerRoom = (code: string, body: Record<string, unknown>, cookie = ctx().clerk) =>
    api(ctx().app, cookie, 'POST', on(code, 'register'), { clientKey: randomUUID(), tier: 'standard', quantity: 1, callType: 'designated', sellerNo: 'clerk', note: '', start: 'now', ...body });
  /** 改几项房态规则（别的照旧） */
  const roomRules = async (patch: Partial<RoomCenterRules> | Record<string, unknown>) => {
    const cur = (await api(ctx().app, ctx().owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    const r = await api(ctx().app, ctx().owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as RoomCenterRules;
  };
  const preview = async (code: string) => (await api(ctx().app, ctx().clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
  /** 房里正在做的钟都下钟 */
  const finishAll = async (code: string) => {
    for (const g of (await room(code)).guests)
      for (const s of g.sessions) if (s.status === 'serving') expect((await api(ctx().app, ctx().clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
  };
  /** 照退房预览退房，返回预览 */
  const checkout = async (code: string) => {
    const p = await preview(code);
    const r = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: p.roomFee ? p.roomFee.amount : null });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return p;
  };
  /** 待清的房清好 */
  const clean = async (code: string) => {
    if ((await room(code)).status === 'dirty') expect((await act(code, 'cleaned')).status).toBe(200);
  };
  /** 这次来访账单上挂的房费明细 */
  const feeLines = async (visitId: number) =>
    ctx().sql<{ id: number; status: string; amount: number; roomCategoryId: number | null; roomDepartment: string | null; name: string }[]>`
      SELECT l.id, l.status, l.amount, l.room_category_id, l.room_department, l.name FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
      WHERE v.id = ${visitId} AND l.source = 'room' ORDER BY l.id`;
  /** 把这间房开着的登记往前挪几分钟（合成库里直接改时刻） */
  const ageRegistration = (code: string, minutes: number) =>
    ctx().sql.begin(async (tx) => {
      await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
      await tx`UPDATE room_registrations SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE space_id = ${spaceId[code]!} AND status = 'open'`;
      await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
    });
  return { spaceId, board, room, on, act, registerRoom, roomRules, preview, finishAll, checkout, clean, feeLines, ageRegistration };
}
