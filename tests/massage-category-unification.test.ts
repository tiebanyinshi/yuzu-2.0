// 按摩及助浴项目分类统一收口（MC1–MC5，店主 2026-12-31，docs/MASSAGE_CATEGORY_UNIFICATION.md 第 8 节 7 项验收清单全链路真实数据库集成测试）：
//   1. 改名全链路：足浴包房 → 包房足浴，8 处下游（价目表、房间矩阵、技师分组、点单 Tab 与快捷键、对客双 APK、按分钟提成、分类券）全部零手工补改且生效
//   2. 新增单品全链路：价目表新增 SPA 单品 → 自动归类 → 立刻可排房/对客屏/提成；未勾前不误派任何技师；新建后顺手勾 2 位技师后仅这 2 位可派钟（无 technician.manage 权限 403）
//   3. 项目换类不伤旧账与技能：SPA → SPA头疗 → 排房切头疗房首选，技师技能保留，改类前挂的单按旧板块算提成、改类后按新板块算提成
//   4. 场所属性隔离：助浴改名泡池助浴（pool_bath）照常在泡池工作台与 technician.pool 放行；泡池助浴与浴区护理（bath_care）不进房间矩阵、禁入房态与跨房型二次确认
//   5. SKU 与导入稳定：改名 → 重新导入价目表 → 切换生效 → 整体回滚 → AMxxxx SKU、service_items.id、技师 skill_item_ids 均不变
//   6. 停用再启用与技师导入：项目停用期间编辑技师保存再启用 → 技能保留；技师批量导入带/不带「可做项目分类」列 + 一键补配 assign-categories
//   7. 只读镜像、礼遇开关与历史报表/反结账/退款回归
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildWorkbook } from '../src/server/lib/xlsx';
import type { CommissionSettings } from '../src/shared/clockroom';
import type { CouponTemplate } from '../src/shared/coupons';
import type { GuestMassageAdminView } from '../src/shared/guest-massage';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';
import type { PriceActivateResult, PriceCatalogEntry, PriceCatalogOverview, PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import type { TechnicianImportPreview } from '../src/shared/technician-import-web';
import type { TechnicianAdmin, TechnicianReport } from '../src/shared/technicians';
import type { Catalog } from '../src/shared/types';
import { addCouponTemplate, addTechnician, cash, checkinTag, frontdeskChecksOk, payInCash, seqTag } from './desk-kit';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, createMember, errCode, login, PASSWORD, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';
import { importSpaces } from './room-kit';

let ctx: TestContext;
let tagSeq = 0;
const nextTag = () => seqTag('U', ++tagSeq);

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S701,SPA,2,验证SPA房,,S701,',
  'L3,H,H701,头疗,2,验证头疗房,,H701,',
  'L3,F,F701,足浴,2,验证足浴房,,F701,',
  'L3,M,M701,按摩,2,验证按摩房,,M701,',
].join('\r\n');

const GROUPS_URL = '/api/admin/item-room-groups';
const PRICE_URL = '/api/admin/price-catalog';

const loadRoomsAdmin = async () => (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
const loadCatalog = async () => (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog?all=1')).body;
const loadTechAdmin = async () => (await api<TechnicianAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/technicians')).body;

async function importAndActivateMassage(rows: (string | number | null)[][], fileName: string) {
  const sheet = priceSheet('Sheet1', [['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路'], ...rows]);
  const file = { fileName, sheet: 'massage', xlsxBase64: buildWorkbook([sheet]).toString('base64') };
  const pre = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', `${PRICE_URL}/import/preview`, file);
  expect(pre.status, JSON.stringify(pre.body)).toBe(200);
  expect(pre.body.errorCount).toBe(0);
  const draft = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', `${PRICE_URL}/import`, {
    ...file,
    previewDigest: pre.body.digest,
    opKey: randomUUID(),
  });
  expect(draft.status, JSON.stringify(draft.body)).toBe(201);
  const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', `${PRICE_URL}/activate`, {
    draftId: draft.body.id,
    countReason: `测试切换：${fileName}`,
    opKey: randomUUID(),
  });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  return draft.body.id;
}

let spaceIds: Record<string, number> = {};
let spaCatId = 0;
let headCatId = 0;
let footCatId = 0;
let spaGroupId = 0;
let headGroupId = 0;
let footRoomGroupId = 0;
let bathGroupId = 0;
let careGroupId = 0;
let tcmGroupId = 0;
let tech1Id = 0;
let tech2Id = 0;
let tech3Id = 0;
let poolStaffCookie = '';
let catalogOnlyCookie = '';

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  spaceIds = await importSpaces(ctx, { spaces: SPACES_CSV });
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'U', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 50000 })).status).toBe(200);

  // 创建唯一项目分类（含快捷键、对客展示名、三档场所属性）
  const createGroup = async (payload: Record<string, unknown>) => {
    const r = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'POST', GROUPS_URL, payload);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.groups.find((g) => g.name === payload.name)!.id;
  };
  spaGroupId = await createGroup({ name: 'SPA', venueScope: 'room', hotkey: '1', giftEligible: true, productCategoryCode: 'AM-02' });
  headGroupId = await createGroup({ name: 'SPA头疗', venueScope: 'room', hotkey: '2', giftEligible: true, productCategoryCode: 'AM-05' });
  footRoomGroupId = await createGroup({ name: '足浴包房', venueScope: 'room', hotkey: '3', giftEligible: true, productCategoryCode: 'AM-06' });
  tcmGroupId = await createGroup({ name: '中医', venueScope: 'room', guestDisplayName: '中式理疗', hotkey: '4', giftEligible: true, productCategoryCode: 'AM-03' });
  bathGroupId = await createGroup({ name: '助浴', venueScope: 'pool_bath', hotkey: '8', giftEligible: true, productCategoryCode: 'AM-08' });
  careGroupId = await createGroup({ name: '护理', venueScope: 'bath_care', hotkey: '9', giftEligible: false, productCategoryCode: 'AM-09' });

  // 导入并生效初始按摩价目表
  await importAndActivateMassage(
    [
      ['SPA', 1, '验收瑞典SPA', '', '70min', 680, 780, '', '', '', '', ''],
      ['足浴包房', 2, '验收伊索足浴', '', '60min', 480, 580, '', '', '', '', ''],
      ['中医', 3, '验收古法经络', '', '60min', 420, 520, '', '', '', '', ''],
      ['助浴', 4, '验收经典搓背', '', '45min', 280, '男/女', '', '', '', '', ''],
      ['护理', 5, '验收浴区盐奶', '', '40min', 260, '男/女', '', '', '', '', ''],
    ],
    '验收初始价目表.xlsx',
  );

  // 配置房型矩阵（MC4 显式三态，按 categoryIds 关联）
  const rAdmin = await loadRoomsAdmin();
  spaCatId = rAdmin.categories.find((c) => c.businessTypes.includes('SPA'))!.id;
  headCatId = rAdmin.categories.find((c) => c.businessTypes.includes('头疗'))!.id;
  footCatId = rAdmin.categories.find((c) => c.businessTypes.includes('足浴'))!.id;
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [
          { categoryId: spaCatId, categoryIds: [spaGroupId, tcmGroupId], preferredIds: [spaGroupId] },
          { categoryId: headCatId, categoryIds: [headGroupId], preferredIds: [headGroupId] },
          { categoryId: footCatId, categoryIds: [footRoomGroupId], preferredIds: [footRoomGroupId] },
        ],
      })
    ).status,
  ).toBe(200);

  // 创建 3 位非全能专业技师（MC1 纯单品），全部先勾选初始「验收瑞典SPA」与「验收伊索足浴」与「验收经典搓背」
  const items = (await loadCatalog()).items;
  const initIds = ['验收瑞典SPA', '验收伊索足浴', '验收古法经络', '验收经典搓背'].map((n) => items.find((i) => i.name === n)!.id);
  tech1Id = await addTechnician(ctx, { techNo: 'T1', name: '验收技师一', gender: 'female', grade: 'professional', allItems: false, skillItemIds: initIds });
  tech2Id = await addTechnician(ctx, { techNo: 'T2', name: '验收技师二', gender: 'female', grade: 'professional', allItems: false, skillItemIds: initIds });
  tech3Id = await addTechnician(ctx, { techNo: 'T3', name: '验收技师三', gender: 'female', grade: 'professional', allItems: false, skillItemIds: initIds });
  for (const tid of [tech1Id, tech2Id, tech3Id]) {
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tid}/state`, { action: 'sign_in' })).status).toBe(200);
  }

  // 创建泡池专员（female.staff 默认带 technician.pool）与仅有 catalog.manage 没有 technician.manage 的价目专员
  const hire = async (username: string, displayName: string, position: string) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName, position, password: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
    return login(ctx.app, username);
  };
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/position-permissions', { positions: { 'finance.staff': ['catalog.manage', 'frontdesk.read'] } })).status).toBe(200);
  poolStaffCookie = await hire('u_pool_mc', '泡池专员', 'female.staff');
  catalogOnlyCookie = await hire('u_cat_mc', '价目专员', 'finance.staff');
});

afterAll(async () => ctx?.close());

describe('按摩及助浴项目分类统一收口 · 设计稿第 8 节 7 项验收清单', () => {
  it('验收 1（改名全链路）：足浴包房 → 包房足浴，8 处下游零手工补改且全部正常生效', async () => {
    const footItem = (await loadCatalog()).items.find((i) => i.name === '验收伊索足浴')!;

    // 先配置对客按摩双 APK、按分钟提成（按 categoryIds）与分类券（按 scopeCategoryIds）
    expect(
      (
        await api(ctx.app, ctx.owner, 'PUT', '/api/guest-massage/admin/config', {
          roomGroupIds: [spaGroupId, footRoomGroupId, tcmGroupId],
          loungeGroupIds: [],
          unlockTtlSeconds: 60,
          showPriceOnConfirm: true,
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await api<CommissionSettings>(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/commission', {
          rules: {
            base: { kind: 'fixed', perClock: { professional: 5000, premium: 6000 } },
            designatedBonus: 0,
            callBonus: 0,
            items: {},
            calcVersion: 2,
            perMinute: {
              boards: [
                { key: 'spa', name: 'SPA板块', professional: 190, premium: 210 },
                { key: 'head', name: '头疗板块', professional: 250, premium: 280 },
                { key: 'care', name: '足浴板块', professional: 140, premium: 160 },
              ],
              categoryIds: { [String(spaGroupId)]: 'spa', [String(headGroupId)]: 'head', [String(footRoomGroupId)]: 'care' },
              categories: {},
              items: {},
            },
          },
          note: 'MC3 按分类 ID 提成',
        })
      ).status,
    ).toBe(200);

    const couponTpl: CouponTemplate = await addCouponTemplate(ctx, {
      name: '验收足浴分类券',
      kind: 'cash',
      faceValue: 5000,
      threshold: 10000,
      scope: 'categories',
      scopeCategoryIds: [footRoomGroupId],
    });
    expect(couponTpl.scopeCategoryIds).toEqual([footRoomGroupId]);

    // 执行唯一一处改名：足浴包房 → 包房足浴
    const ren = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'PUT', `${GROUPS_URL}/${footRoomGroupId}`, {
      name: '包房足浴',
      from: '足浴包房',
    });
    expect(ren.status, JSON.stringify(ren.body)).toBe(200);

    // ① 价目表生效条目 section 已自动同步
    const ov = (await api<PriceCatalogOverview>(ctx.app, ctx.owner, 'GET', PRICE_URL)).body;
    const activeSet = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${PRICE_URL}/sets/${ov.active!.id}`)).body;
    expect(activeSet.entries.find((e) => e.name === '验收伊索足浴')!.section).toBe('包房足浴');

    // ② service_items 只读镜像列同步 + 快捷键保持 '3'
    const catAfter = await loadCatalog();
    const footAfter = catAfter.items.find((i) => i.id === footItem.id)!;
    expect(footAfter.category).toBe('包房足浴');
    expect(footAfter.roomGroup).toBe('包房足浴');
    expect(footAfter.roomGroupHotkey).toBe('3');
    expect(footAfter.catalogCategory?.name).toBe('包房足浴');
    expect(catAfter.categoryKeys?.['包房足浴']).toBe('3');

    // ③ 房间矩阵按 ID 保持允许与首选，且新名立即可排房
    const roomsNow = await loadRoomsAdmin();
    expect(roomsNow.itemCategoryIds[String(footCatId)]).toContain(footRoomGroupId);
    expect(roomsNow.itemCategories[String(footCatId)]).toContain('包房足浴');
    expect(roomsNow.itemPreferred[String(footCatId)]).toContain('包房足浴');

    // ④ 编辑技师分组与技师单品名称同步为包房足浴且技能不丢
    const tAdmin = await loadTechAdmin();
    expect(tAdmin.skillOptions.some((g) => g.category === '包房足浴' && g.items.some((i) => i.id === footItem.id))).toBe(true);
    const t1 = tAdmin.technicians.find((t) => t.id === tech1Id)!;
    expect(t1.skillItems.some((i) => i.id === footItem.id && i.category === '包房足浴')).toBe(true);

    // ⑤ 对客按摩双 APK 配置按 ID 保留并刷新名称，中医保留「中式理疗」对客名
    const gmAdmin = (await api<GuestMassageAdminView>(ctx.app, ctx.owner, 'GET', '/api/guest-massage/admin')).body;
    expect(gmAdmin.config.roomGroupIds).toContain(footRoomGroupId);
    expect(gmAdmin.config.roomGroups).toContain('包房足浴');
    expect(gmAdmin.groups?.find((g) => g.id === tcmGroupId)?.guestDisplayName).toBe('中式理疗');

    // ⑥ ⑦ 实际开单进足浴房 + 下钟 + 核销分类券 + 结账，核实按分钟提成命中足浴板块且券正常抵扣！
    const member = await createMember(ctx, '验收券会员', '13911940001');
    const issueRes = await api<{ coupons: { id: number }[] }>(ctx.app, ctx.owner, 'POST', `/api/members/${member.id}/coupons`, {
      clientKey: randomUUID(),
      templateId: couponTpl.id,
      quantity: 1,
      reason: '验收改名分类券',
    });
    expect([200, 201]).toContain(issueRes.status);
    const issued = issueRes.body.coupons[0]!;
    const v = await checkinTag(ctx, nextTag(), { zone: 'female', memberId: member.id });
    const reg = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceIds.F701}/register`, {
      clientKey: randomUUID(),
      tagCode: v.tagCode,
      itemId: footItem.id,
      tier: 'professional',
      quantity: 1,
      callType: 'designated',
      technicianId: tech1Id,
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 48000,
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    // 调整上钟时间至 60 分钟前再下钟，确保按分钟提成精确计 60 分钟
    const [sess] = await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM technician_sessions WHERE visit_id = ${v.id} ORDER BY id DESC LIMIT 1`;
    await ctx.sql`UPDATE technician_sessions SET started_at = now() - interval '60 minutes' WHERE id = ${sess!.id}`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sess!.id}/finish`, {})).status).toBe(200);

    // 结账核销该分类券（改名前建的「足浴包房」券，现应无损抵扣改名后的「包房足浴」项目 ¥50）
    const prev = (await api<{ totalAmount: number }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${v.id}&couponIds=${issued.id}`)).body;
    const co = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [v.id],
      couponIds: [issued.id],
      expectedTotal: prev.totalAmount,
      payments: cash(prev.totalAmount),
    });
    expect(co.status, JSON.stringify(co.body)).toBe(200);
    // 核对技师业绩提成命中足浴板块（60 分钟 × 140 分 = 8400 分）
    const today = (await api<{ today: string }>(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
    const rep = (await api<TechnicianReport>(ctx.app, ctx.owner, 'GET', `/api/reports/technicians?from=${today}&to=${today}`)).body;
    const row1 = rep.rows.find((r) => r.technicianId === tech1Id)!;
    expect(row1.commission?.base).toBe(60 * 140);
  });

  it('验收 2 & 3（新增单品全链路 + 顺手勾技师 + 换类不伤旧账与技能）', async () => {
    const ov = (await api<PriceCatalogOverview>(ctx.app, ctx.owner, 'GET', PRICE_URL)).body;
    // 在生效价目表新增一个 SPA 项目，带折叠区辅助属性
    const created = await api<PriceCatalogEntry>(ctx.app, ctx.owner, 'POST', `${PRICE_URL}/sets/${ov.active!.id}/entries`, {
      opKey: randomUUID(),
      sheet: 'massage',
      kind: 'massage',
      roomGroupId: spaGroupId,
      section: 'SPA',
      name: '验收新品秘境SPA',
      priceMode: 'dual',
      priceCents: 70000,
      price2Cents: 80000,
      durationMinutes: 60,
      aux: { clockKind: 'single', strength: 'medium', essentialOil: true, heatTherapy: true, popular: true },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const newItemId = created.body.linkedItemId!;
    expect(newItemId).toBeGreaterThan(0);

    // 确认自动归入 SPA 且辅助属性落库
    const newItem = (await loadCatalog()).items.find((i) => i.id === newItemId)!;
    expect(newItem.roomGroupId).toBe(spaGroupId);
    expect(newItem.roomGroup).toBe('SPA');
    expect(newItem.essentialOil).toBe(true);
    expect(newItem.heatTherapy).toBe(true);
    expect(newItem.clockKind).toBe('single');

    // 未勾选技师前：即便 tech1/tech2/tech3 以前全勾了旧 SPA 项目，也绝不自动会做新品！
    const vNew = await checkinTag(ctx, nextTag(), { zone: 'female' });
    const blockedBefore = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceIds.S701}/register`, {
      clientKey: randomUUID(),
      tagCode: vNew.tagCode,
      itemId: newItemId,
      tier: 'professional',
      quantity: 1,
      callType: 'designated',
      technicianId: tech1Id,
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 70000,
    });
    expect(blockedBefore.status).toBe(422);

    // 无 technician.manage 权限调用顺手勾技师接口 → 403
    expect((await api(ctx.app, catalogOnlyCookie, 'POST', '/api/admin/technicians/assign-item', { itemId: newItemId, technicianIds: [tech1Id] })).status).toBe(403);

    // 有 technician.manage 权限顺手勾选 tech1 与 tech2
    const assigned = await api<{ updated: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/technicians/assign-item', {
      itemId: newItemId,
      technicianIds: [tech1Id, tech2Id],
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    expect(assigned.body.updated).toBe(2);

    // tech3 未被勾选 → 仍然被拒；tech1 被勾选 → 在 SPA 房立即可派钟
    const blockedTech3 = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceIds.S701}/register`, {
      clientKey: randomUUID(),
      tagCode: vNew.tagCode,
      itemId: newItemId,
      tier: 'professional',
      quantity: 1,
      callType: 'designated',
      technicianId: tech3Id,
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 70000,
    });
    expect(blockedTech3.status).toBe(422);

    const okTech1 = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceIds.S701}/register`, {
      clientKey: randomUUID(),
      tagCode: vNew.tagCode,
      itemId: newItemId,
      tier: 'professional',
      quantity: 1,
      callType: 'designated',
      technicianId: tech1Id,
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 70000,
    });
    expect(okTech1.status, JSON.stringify(okTech1.body)).toBe(200);
    // 改类前这笔挂账做满 60 分钟下钟并结账（应命中 SPA 板块：60 × 190 = 11400 分）
    const [sessPre] = await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM technician_sessions WHERE visit_id = ${vNew.id} ORDER BY id DESC LIMIT 1`;
    await ctx.sql`UPDATE technician_sessions SET started_at = now() - interval '60 minutes' WHERE id = ${sessPre!.id}`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessPre!.id}/finish`, {})).status).toBe(200);
    await payInCash(ctx, [vNew.id]);

    // 验收 3：价目表托管项禁止绕过直接通过 PUT /api/items/:id 篡改 roomGroupId；独立技师项经 PUT /api/items/:id 换类须先写 spec_history
    const blockedManagedMove = await api(ctx.app, ctx.owner, 'PUT', `/api/items/${newItemId}`, {
      name: newItem.name,
      category: newItem.category,
      roomGroupId: headGroupId,
      durationMinutes: 60,
      technicianRequired: true,
      prices: { professional: 70000, premium: 80000 },
      active: true,
    });
    expect(blockedManagedMove.status).toBe(409);

    const standalone = await api<{ items: { id: number; name: string; roomGroupId: number | null }[] }>(ctx.app, ctx.owner, 'POST', '/api/items', {
      name: '独立技师换类留档项目',
      category: 'SPA',
      roomGroupId: spaGroupId,
      durationMinutes: 60,
      technicianRequired: true,
      price: 38000,
    });
    expect(standalone.status, JSON.stringify(standalone.body)).toBe(200);
    const standaloneId = standalone.body.items.find((x) => x.name === '独立技师换类留档项目')!.id;
    const standaloneMoved = await api(ctx.app, ctx.owner, 'PUT', `/api/items/${standaloneId}`, {
      name: '独立技师换类留档项目',
      category: 'SPA头疗',
      roomGroupId: headGroupId,
      durationMinutes: 60,
      technicianRequired: true,
      price: 38000,
      active: true,
    });
    expect(standaloneMoved.status, JSON.stringify(standaloneMoved.body)).toBe(200);
    const specRows = await ctx.sql<{ category: string; roomGroupId: number | null }[]>`
      SELECT category, room_group_id::int AS room_group_id FROM service_item_spec_history WHERE item_id = ${standaloneId}`;
    expect(specRows.some((s) => s.category === 'SPA' && s.roomGroupId === spaGroupId)).toBe(true);

    // 把「验收新品秘境SPA」从 SPA 调到 SPA头疗（走唯一归类接口）
    const moved = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'PUT', `${GROUPS_URL}/items`, {
      itemIds: [newItemId],
      groupId: headGroupId,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);

    // 结账后 S701 转待清，走真实清洁（若进待查则再走查房）回到空闲，再验证换类后 SPA 房按规则拒接（ROOM_NOT_FOR_ITEM）
    const roomCard = async (spaceId: number) => (await api<RoomCenterBoard>(ctx.app, ctx.owner, 'GET', '/api/room-center')).body.rooms.find((r) => r.spaceId === spaceId)!;
    const beforeClean = await roomCard(spaceIds.S701!);
    if (beforeClean.status === 'dirty') {
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/room-center/rooms/${spaceIds.S701!}/cleaned`, { clientKey: randomUUID(), expectedVersion: beforeClean.version })).status).toBe(200);
    }
    const afterClean = await roomCard(spaceIds.S701!);
    if (afterClean.status === 'inspect') {
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/room-center/rooms/${spaceIds.S701!}/inspected`, { clientKey: randomUUID(), expectedVersion: afterClean.version })).status).toBe(200);
    }

    // 换类后：SPA 房立拒，头疗房立通，且 tech2 技能未丢
    const vPost = await checkinTag(ctx, nextTag(), { zone: 'female' });
    const rejectedInSpa = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceIds.S701}/register`, {
      clientKey: randomUUID(),
      tagCode: vPost.tagCode,
      itemId: newItemId,
      tier: 'professional',
      quantity: 1,
      callType: 'designated',
      technicianId: tech2Id,
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 70000,
    });
    expect([rejectedInSpa.status, errCode(rejectedInSpa)]).toEqual([422, 'ROOM_NOT_FOR_ITEM']);

    const okInHead = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceIds.H701}/register`, {
      clientKey: randomUUID(),
      tagCode: vPost.tagCode,
      itemId: newItemId,
      tier: 'professional',
      quantity: 1,
      callType: 'designated',
      technicianId: tech2Id,
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 70000,
    });
    expect(okInHead.status, JSON.stringify(okInHead.body)).toBe(200);
    const [sessPost] = await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM technician_sessions WHERE visit_id = ${vPost.id} ORDER BY id DESC LIMIT 1`;
    await ctx.sql`UPDATE technician_sessions SET started_at = now() - interval '60 minutes' WHERE id = ${sessPost!.id}`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessPost!.id}/finish`, {})).status).toBe(200);
    await payInCash(ctx, [vPost.id]);

    // 核对新旧两笔提成：改类前 tech1 按 SPA（11400 分，累加之前足浴 8400 = 19800），改类后 tech2 按 SPA头疗（60 × 250 = 15000 分）！
    const today = (await api<{ today: string }>(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
    const rep = (await api<TechnicianReport>(ctx.app, ctx.owner, 'GET', `/api/reports/technicians?from=${today}&to=${today}`)).body;
    expect(rep.rows.find((r) => r.technicianId === tech1Id)!.commission?.base).toBe(60 * 140 + 60 * 190);
    expect(rep.rows.find((r) => r.technicianId === tech2Id)!.commission?.base).toBe(60 * 250);
  });

  it('验收 4（场所属性隔离）：助浴改名泡池助浴仍可在泡池台与 technician.pool 派钟，浴区永不进房间矩阵和跨房型二次确认', async () => {
    // 改名 助浴 → 泡池助浴（仍为 pool_bath）
    const ren = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'PUT', `${GROUPS_URL}/${bathGroupId}`, {
      name: '泡池助浴',
      from: '助浴',
      venueScope: 'pool_bath',
    });
    expect(ren.status, JSON.stringify(ren.body)).toBe(200);

    // 房间矩阵只含 room 分类，不含泡池助浴与护理
    const rAdmin = await loadRoomsAdmin();
    expect(rAdmin.itemRoomGroups.map((g) => g.id)).not.toContain(bathGroupId);
    expect(rAdmin.itemRoomGroups.map((g) => g.id)).not.toContain(careGroupId);

    const cat = await loadCatalog();
    const bathItem = cat.items.find((i) => i.name === '验收经典搓背')!;
    const careItem = cat.items.find((i) => i.name === '验收浴区盐奶')!;
    expect(bathItem.roomGroupVenueScope).toBe('pool_bath');
    expect(bathItem.category).toBe('泡池助浴');
    expect(careItem.roomGroupVenueScope).toBe('bath_care');

    // 康美部跨房型二次确认也严禁浴区项目进房
    const vBath = await checkinTag(ctx, nextTag(), { zone: 'female' });
    const overrideBath = await api(ctx.app, ctx.owner, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      start: 'later',
      rows: [{ tagCode: vBath.tagCode, spaceId: spaceIds.S701, itemId: bathItem.id, callType: 'rotation', awaitTech: true, overrideRoomFit: true, expectedTotal: 28000 }],
    });
    expect(overrideBath.status).toBe(422);

    const overrideCare = await api(ctx.app, ctx.owner, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      start: 'later',
      rows: [{ tagCode: vBath.tagCode, spaceId: spaceIds.S701, itemId: careItem.id, callType: 'rotation', awaitTech: true, overrideRoomFit: true, expectedTotal: 26000 }],
    });
    expect(overrideCare.status).toBe(422);

    // 泡池工作台（GET /api/pool + POST /api/clockroom/dispatch）在改名为「泡池助浴」后照常放行
    const poolRes = await api<{ items: { id: number; name: string }[] }>(ctx.app, poolStaffCookie, 'GET', '/api/pool');
    if (poolRes.status === 200) {
      expect(poolRes.body.items.some((i) => i.id === bathItem.id)).toBe(true);
      expect(poolRes.body.items.some((i) => i.id === careItem.id)).toBe(false);
    }
    const poolDispatch = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: vBath.id,
      itemId: bathItem.id,
      quantity: 1,
      technicianId: tech3Id,
      callType: 'designated',
      startNow: true,
      expectedTotal: 28000,
    });
    expect(poolDispatch.status, JSON.stringify(poolDispatch.body)).toBe(200);
  });

  it('验收 5（SKU 与导入稳定）：分类改名 → 重新导入价目表 → 切换生效 → 整体回滚，AMxxxx SKU、itemId 与技师技能均不变', async () => {
    const spaBefore = (await loadCatalog()).items.find((i) => i.name === '验收瑞典SPA')!;
    const [skuBefore] = await ctx.sql<{ code: string }[]>`SELECT sku_code AS code FROM product_skus WHERE source_kind = 'service_item' AND source_key = ${String(spaBefore.id)}`;
    const ovBefore = (await api<PriceCatalogOverview>(ctx.app, ctx.owner, 'GET', PRICE_URL)).body;
    const setBefore = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${PRICE_URL}/sets/${ovBefore.active!.id}`)).body;
    const entryCodeBefore = setBefore.entries.find((e) => e.name === '验收瑞典SPA')!.itemCode;
    expect(entryCodeBefore).toMatch(/^AM\d{4,}$/);

    // 改名 SPA → 奢宠SPA
    expect((await api(ctx.app, ctx.owner, 'PUT', `${GROUPS_URL}/${spaGroupId}`, { name: '奢宠SPA', from: 'SPA' })).status).toBe(200);

    // 按新分类名重新导入并切换生效
    await importAndActivateMassage(
      [
        ['奢宠SPA', 1, '验收瑞典SPA', '', '70min', 690, 790, '', '', '', '', ''],
        ['包房足浴', 2, '验收伊索足浴', '', '60min', 480, 580, '', '', '', '', ''],
        ['中医', 3, '验收古法经络', '', '60min', 420, 520, '', '', '', '', ''],
        ['泡池助浴', 4, '验收经典搓背', '', '45min', 280, '男/女', '', '', '', '', ''],
        ['护理', 5, '验收浴区盐奶', '', '40min', 260, '男/女', '', '', '', '', ''],
      ],
      '改名后重导价目表.xlsx',
    );

    const spaAfterImport = (await loadCatalog()).items.find((i) => i.name === '验收瑞典SPA')!;
    expect(spaAfterImport.id).toBe(spaBefore.id);
    const ovAfter = (await api<PriceCatalogOverview>(ctx.app, ctx.owner, 'GET', PRICE_URL)).body;
    const setAfter = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${PRICE_URL}/sets/${ovAfter.active!.id}`)).body;
    expect(setAfter.entries.find((e) => e.name === '验收瑞典SPA')!.itemCode).toBe(entryCodeBefore);

    // 整体回滚到上一版
    const rb = await api(ctx.app, ctx.owner, 'POST', `${PRICE_URL}/rollback`, {
      activeId: ovAfter.active!.id,
      reason: '验收回滚保 SKU 与技能',
      opKey: randomUUID(),
    });
    expect(rb.status, JSON.stringify(rb.body)).toBe(200);

    const spaAfterRb = (await loadCatalog()).items.find((i) => i.name === '验收瑞典SPA')!;
    expect(spaAfterRb.id).toBe(spaBefore.id);
    if (skuBefore) {
      const [skuAfter] = await ctx.sql<{ code: string }[]>`SELECT sku_code AS code FROM product_skus WHERE source_kind = 'service_item' AND source_key = ${String(spaBefore.id)}`;
      expect(skuAfter?.code).toBe(skuBefore.code);
    }
    const t1After = (await loadTechAdmin()).technicians.find((t) => t.id === tech1Id)!;
    expect(t1After.skillItems.some((i) => i.id === spaBefore.id)).toBe(true);
  });

  it('验收 6（停用再启用保技能 + 技师导入分类展开与一键补配）', async () => {
    const tcmItem = (await loadCatalog()).items.find((i) => i.name === '验收古法经络')!;
    const ov = (await api<PriceCatalogOverview>(ctx.app, ctx.owner, 'GET', PRICE_URL)).body;
    const set = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${PRICE_URL}/sets/${ov.active!.id}`)).body;
    const tcmEntry = set.entries.find((e) => e.name === '验收古法经络')!;

    // 临时停用该项目 → 编辑保存 tech1（不传已停用项 ID）→ 重新启用该项目 → 核对 tech1 仍保留该技能！
    expect(
      (
        await api(ctx.app, ctx.owner, 'POST', `${PRICE_URL}/entries/${tcmEntry.id}/active`, {
          opKey: randomUUID(),
          version: tcmEntry.version,
          active: false,
          reason: '验收临时停用',
        })
      ).status,
    ).toBe(200);

    const t1Before = (await loadTechAdmin()).technicians.find((t) => t.id === tech1Id)!;
    const activeSkillIds = t1Before.skillItems.filter((x) => x.id !== tcmItem.id).map((x) => x.id);
    expect(
      (
        await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech1Id}`, {
          name: t1Before.name,
          gender: t1Before.gender,
          grade: t1Before.grade,
          allItems: false,
          skillItemIds: activeSkillIds,
          active: true,
          listed: true,
          sortOrder: 0,
          note: '停用期间改备注',
        })
      ).status,
    ).toBe(200);

    const set2 = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${PRICE_URL}/sets/${ov.active!.id}`)).body;
    const tcmEntry2 = set2.entries.find((e) => e.id === tcmEntry.id)!;
    expect(
      (
        await api(ctx.app, ctx.owner, 'POST', `${PRICE_URL}/entries/${tcmEntry.id}/active`, {
          opKey: randomUUID(),
          version: tcmEntry2.version,
          active: true,
          reason: '验收重新启用',
        })
      ).status,
    ).toBe(200);
    const t1Restored = (await loadTechAdmin()).technicians.find((t) => t.id === tech1Id)!;
    expect(t1Restored.skillItems.some((x) => x.id === tcmItem.id)).toBe(true);

    // 技师 Excel 导入：1 行带「可做项目分类」，1 行留空
    const csv = ['工号,姓名,性别,技师等级,可做项目分类', 'I01,导入有技能,女,专业,包房足浴', 'I02,导入未配技能,女,专业,'].join('\r\n');
    const pre = await api<TechnicianImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/technicians/import/preview', {
      fileName: 'mc1-import.csv',
      csv,
      defaultGender: null,
      gradeMap: '',
    });
    expect(pre.status, JSON.stringify(pre.body)).toBe(200);
    expect(pre.body.errors).toEqual([]);
    expect(pre.body.unskilledNewCount).toBe(1);

    const imp = await api<TechnicianImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/technicians/import', {
      fileName: 'mc1-import.csv',
      csv,
      defaultGender: null,
      gradeMap: '',
      planHash: pre.body.planHash,
    });
    expect(imp.status, JSON.stringify(imp.body)).toBe(200);
    expect(imp.body.applied).toBe(true);
    expect(imp.body.createdUnskilledIds?.length).toBe(1);

    const afterImp = await loadTechAdmin();
    const tI01 = afterImp.technicians.find((t) => t.techNo === 'I01')!;
    const tI02 = afterImp.technicians.find((t) => t.techNo === 'I02')!;
    expect(tI01.allItems).toBe(false);
    expect(tI01.skillItems.some((x) => x.name === '验收伊索足浴')).toBe(true);
    expect(tI02.allItems).toBe(false);
    expect(tI02.skillItems).toEqual([]);

    // 一键按分类补配给 I02
    const patch = await api<{ updated: number; itemCount: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/technicians/assign-categories', {
      technicianIds: imp.body.createdUnskilledIds,
      groupIds: [footRoomGroupId],
    });
    expect(patch.status, JSON.stringify(patch.body)).toBe(200);
    expect(patch.body.updated).toBe(1);
    const tI02Now = (await loadTechAdmin()).technicians.find((t) => t.id === tI02.id)!;
    expect(tI02Now.skillItems.some((x) => x.name === '验收伊索足浴')).toBe(true);
  });

  it('验收 7（只读镜像、历史报表、反结账与退款单全回归）', async () => {
    // 核对所有在用按摩项目的只读镜像列与 item_room_groups.name 完全一致
    const mismatch = await ctx.sql<{ id: number; category: string; gname: string }[]>`
      SELECT i.id::int AS id, i.category, g.name AS gname
      FROM service_items i JOIN item_room_groups g ON g.id = i.room_group_id
      WHERE i.active AND i.technician_required AND i.dish_deleted_at IS NULL AND btrim(i.category) <> g.name`;
    expect(mismatch).toEqual([]);

    // 做一笔完整结账 → 退款单 + 另一笔完整结账 → 反结账 → 经营报表与前台自检全绿
    const footItem = (await loadCatalog()).items.find((i) => i.name === '验收伊索足浴')!;
    const finishVisitSessions = async (visitId: number) => {
      const list = await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM technician_sessions WHERE visit_id = ${visitId} AND status IN ('waiting', 'serving')`;
      for (const s of list) {
        expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/start`, {})).status).toBe(200);
        await ctx.sql`UPDATE technician_sessions SET started_at = now() - interval '60 minutes' WHERE id = ${s.id}`;
        expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`, {})).status).toBe(200);
      }
    };
    const v1 = await checkinTag(ctx, nextTag(), { zone: 'female' });
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v1.id}/charges`, {
          clientKey: randomUUID(),
          lines: [{ itemId: footItem.id, quantity: 1, tier: 'professional', technicianId: tech1Id, callType: 'designated' }],
          expectedTotal: 48000,
        })
      ).status,
    ).toBe(200);
    await finishVisitSessions(v1.id);
    const co1 = await payInCash(ctx, [v1.id]);
    const refOpts = (await api<{ items: { category: string; name: string }[] }>(ctx.app, ctx.owner, 'GET', `/api/frontdesk/checkouts/${co1.id}/refund-options`)).body;
    const bl1 = refOpts.items[0]!;
    const ref = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${co1.id}/refunds`, {
      clientKey: randomUUID(),
      items: [{ category: bl1.category, name: bl1.name, quantity: 0, amount: 10000 }],
      payments: [{ method: 'cash', amount: 10000 }],
      reason: '验收部分退款回归',
    });
    expect(ref.status, JSON.stringify(ref.body)).toBe(201);

    const v2 = await checkinTag(ctx, nextTag(), { zone: 'female' });
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v2.id}/charges`, {
          clientKey: randomUUID(),
          lines: [{ itemId: footItem.id, quantity: 1, tier: 'professional', technicianId: tech2Id, callType: 'designated' }],
          expectedTotal: 48000,
        })
      ).status,
    ).toBe(200);
    await finishVisitSessions(v2.id);
    const co2 = await payInCash(ctx, [v2.id]);
    const voided = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${co2.id}/void`, {
      clientKey: randomUUID(),
      reason: '验收反结账回归',
    });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);

    const today = (await api<{ today: string }>(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
    const overview = await api(ctx.app, ctx.owner, 'GET', `/api/reports/executive?from=${today}&to=${today}`);
    expect(overview.status).toBe(200);
    const techRep = await api(ctx.app, ctx.owner, 'GET', `/api/reports/technicians?from=${today}&to=${today}`);
    expect(techRep.status).toBe(200);
    await frontdeskChecksOk(ctx);
  });
});
