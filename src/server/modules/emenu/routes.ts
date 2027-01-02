// 点餐系统 · 平板电子菜单的接口（8.0.10，docs/EMENU.md 第 7 节）。
//   · 平板（要登录、要「打开平板点餐」）：菜单、按手牌找客人、核对桌号、下单、结果待确认的查回与作废、图片；
//   · 后台（「维护电子菜单」）：设置、分类、各页、菜品图文、图片上传、从价目表生成初稿；
//   · 点单密码：店主给人生成、收回（「管理员工账号」）；本人自己重新生成（要「餐饮点单」）。

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { can } from '@shared/permissions';
import { MAX_TABLE_NAME } from '@shared/dining';
import { EMENU_IMAGE_BODY_LIMIT } from '@shared/emenu';
import { guard, guardAny } from '../../auth/guard';
import { readSnapshot } from '../../db';
import { ctxOf, type Deps } from '../../lib/context';
import { conflict, notFound } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { idParam, parse } from '../../lib/validate';
import { replyCreated } from '../../lib/replies';
import {
  createEmenuCategory,
  createEmenuDish,
  createEmenuDishFromItem,
  deleteEmenuDish,
  diningTabletAdmin,
  emenuAdmin,
  generateEmenuDraft,
  saveEmenuPages,
  saveEmenuRules,
  updateEmenuCategory,
  updateEmenuDish,
} from './admin';
import { abandonEmenuOrder, checkEmenuTable, emenuGuest, emenuImage, emenuMenu, emenuOpLookup, placeEmenuOrder, saveEmenuImage } from './core';
import { clearOrderPin, orderPinStatus, resolveWaiter, setOrderPin } from './pins';
import { copyMenu, createMenu, fillMenu, importMenu, menuWork, menuZones, swapMenuDish, updateMenu } from './menus';
import { loadMenus, tabletMenuId } from './tablet-menu';
import { tabletMenuById, tabletMenus, tabletTables, tabletZones } from './tablet-tables';
import { tabletOrdered, tabletResume, verifySeat } from './tablet-seat';
import { tabletClearTable, tabletEditTable, tabletOpenTable } from './tablet-open';
import { brandFontStatus, readBrandFont } from './fonts';
import type { BrandFontStatus } from '@shared/emenu-brand-font';
import { slotVersion } from '../design';

const OrderOriginQuery = z.object({
  pendingStoreId: z.coerce.number().int().positive().optional(),
  pendingStaffId: z.coerce.number().int().positive().optional(),
});

function assertOrderOrigin(req: FastifyRequest) {
  const { pendingStoreId, pendingStaffId } = parse(OrderOriginQuery, req.query ?? {});
  if (pendingStoreId === undefined && pendingStaffId === undefined) return;
  if (pendingStoreId !== currentStoreId() || pendingStaffId !== req.actor.id) {
    throw conflict('EMENU_PENDING_CONTEXT_CHANGED', '待确认单的门店或账号已切换，请回到原门店和账号处理');
  }
}

export function registerEmenuRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const tablet = guard('emenu.view');
  const manage = guard('emenu.manage');

  // ── 平板 ──
  // 维护电子菜单的人预览时也读这一份
  // 设计师在工作台点「预览 → 在这台电脑上打开」也读这一份（8.1.1，只读；按手牌找客人、下单照旧只给平板）
  // 8.1.17（BW3）：打开平板点餐的账号按自己的出品口下单权限标「请找服务员点」（后台预览、工作台不限）
  // menu（第 E3 批，MU10）：服务员这一餐选的那一份（本店的，不是的当不存在）；不给照以前自动挑的那份
  app.get('/api/emenu/menu', { preHandler: guardAny('emenu.view', 'emenu.manage', 'studio.edit') }, async (req) => {
    // table（电子菜单第 E4 批，MU30）：服务员在选桌页选好的桌，只显示这张桌的出餐位置卖的菜
    const { menu, table } = parse(z.object({ menu: z.coerce.number().int().positive().optional(), table: z.string().trim().min(1).max(MAX_TABLE_NAME).optional() }), req.query ?? {});
    return readSnapshot(sql, async (tx) => {
      if (menu !== undefined) await tabletMenuById(tx, menu);
      return emenuMenu(tx, deps, req.actor, { ...(menu === undefined ? {} : { menuId: menu }), ...(table ? { table } : {}) });
    });
  });
  // 平板免密选区点单（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 4.4 节）：选区域、选桌、填手牌都不用密码、都只读；
  // 手牌只露末两位，不带谁点了什么。下单那一步才要点单密码
  app.get('/api/emenu/zones', { preHandler: tablet }, async () => readSnapshot(sql, (tx) => tabletZones(tx, deps)));
  // ?menu= 与 /menus 留给升级时还开着的旧页面
  app.get('/api/emenu/menus', { preHandler: tablet }, async () => readSnapshot(sql, (tx) => tabletMenus(tx, deps)));
  app.get('/api/emenu/tables', { preHandler: tablet }, async (req) => {
    const q = parse(
      z
        .object({ zone: z.coerce.number('请先选区域').int().positive('请先选区域').optional(), menu: z.coerce.number('请先选菜单').int().positive('请先选菜单').optional() })
        .refine((v) => v.zone !== undefined || v.menu !== undefined, '请先选区域'),
      req.query ?? {},
    );
    return readSnapshot(sql, (tx) => tabletTables(tx, q.zone !== undefined ? { zoneId: q.zone } : { menuId: q.menu! }));
  });
  app.get('/api/emenu/guest/verify', { preHandler: tablet }, async (req) => readSnapshot(sql, (tx) => verifySeat(tx, req.query ?? {})));
  // 看已下单：总是要服务员的点单密码（MX5），不看「点单密码」开关
  app.post('/api/emenu/ordered', { preHandler: tablet }, async (req) => {
    const { pin } = parse(z.object({ pin: z.string('请输入点单密码').optional() }).passthrough(), req.body ?? {});
    await resolveWaiter(deps, pin, req.actor, req.ip);
    return readSnapshot(sql, (tx) => tabletOrdered(tx, req.body));
  });
  // 平板手牌开台（第 E3 批第三步，MU18）：2027-01-02 起新页面在下单那一刻才开台（core.ts），这条留给升级时还开着的旧页面
  app.post('/api/emenu/tables/:id/open', { preHandler: tablet }, async (req) => tabletOpenTable(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  // 选桌页清台（MU21）：服务员的点单密码，撤掉这张桌的手牌开台
  app.post('/api/emenu/tables/:id/clear', { preHandler: tablet }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { pin } = parse(z.object({ pin: z.string('请输入点单密码').optional() }).passthrough(), req.body ?? {});
    return tabletClearTable(deps, id, req.body, ctxOf(req), () => resolveWaiter(deps, pin, req.actor, req.ip));
  });
  // 选桌页改人数（自助桌也能改）、换手牌（MU20，只在下第一单之前）：服务员的点单密码
  app.post('/api/emenu/tables/:id/edit', { preHandler: tablet }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { pin } = parse(z.object({ pin: z.string('请输入点单密码').optional() }).passthrough(), req.body ?? {});
    return tabletEditTable(deps, id, req.body, ctxOf(req), () => resolveWaiter(deps, pin, req.actor, req.ip));
  });
  // 用餐中的桌接着点：服务员的点单密码换这张桌的手牌（#615 安全审查 P1）
  app.post('/api/emenu/tables/:id/resume', { preHandler: tablet }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { pin } = parse(z.object({ pin: z.string('请输入点单密码').optional() }), req.body ?? {});
    await resolveWaiter(deps, pin, req.actor, req.ip);
    return readSnapshot(sql, (tx) => tabletResume(tx, id));
  });
  app.get('/api/emenu/guest', { preHandler: tablet }, async (req) => emenuGuest(sql, req.query ?? {}));
  app.get('/api/emenu/table', { preHandler: tablet }, async (req) => checkEmenuTable(sql, req.query ?? {}));
  app.post('/api/emenu/orders', { preHandler: tablet }, async (req) => {
    assertOrderOrigin(req);
    return placeEmenuOrder(deps, req.body, ctxOf(req));
  });
  // 离开电子菜单前核对一位点单的同事（8.1.15，TC5；店主 2027-01-02 MX5 起不看开关，总是要）：平板上的「返回工作台」「退出登录」先过这一步。
  // 与下单同一套密码、同一份限次（错多了锁，按这台平板登录的账号记）；只核对、不写业务数据
  app.post('/api/emenu/staff-check', { preHandler: tablet }, async (req) => {
    const waiter = await resolveWaiter(deps, (req.body as { pin?: unknown } | null)?.pin, req.actor, req.ip);
    return { ok: true, displayName: waiter.displayName };
  });
  app.get('/api/emenu/orders/by-key/:key', { preHandler: tablet }, async (req) => {
    assertOrderOrigin(req);
    return emenuOpLookup(sql, req.params);
  });
  app.post('/api/emenu/orders/by-key/:key/abandon', { preHandler: tablet }, async (req) => {
    assertOrderOrigin(req);
    return abandonEmenuOrder(deps, req.params, req.body, req.actor, req.ip);
  });
  // 图片的内容不会变（按内容去重、只追加）：浏览器长期缓存
  // 设计师在工作台里画菜单页也要看菜品图（8.1.1）
  app.get('/api/emenu/images/:id', { preHandler: guardAny('emenu.view', 'emenu.manage', 'studio.edit') }, async (req, reply) => {
    const img = await emenuImage(sql, deps.config, parse(idParam, req.params).id, req.actor.id);
    reply.header('content-type', img.mime).header('cache-control', 'private, max-age=31536000, immutable');
    return reply.send(img.data);
  });
  // 授权的品牌英文字体（8.1.5，PP4）：门店服务器的 brand-fonts 目录，只发给能打开菜单的账号；没放（或放的不能用）404，页面照旧用顶替的字体。
  // 2026-11-22（PD6）起 en.woff2、en.woff、en.otf、en.ttf 都认，地址改成不带格式的 /api/emenu/fonts/brand-en；旧地址 en.woff2 留着（还开着的旧页面照常取）。
  // 字体文件可能被换成新的：按文件名、修改时间与大小给 ETag，浏览器每次问一下、没变就 304
  // 店主 2026-11-24（docs/BOARDS.md 第 4 节）：Design 素材库的用途「平板菜单 · 英文品牌字体」设了就用它，没设照旧读 brand-fonts 目录
  // 素材库的字体（Codex 安全审查）：这里只按版本号给 ETag、没变 304，变了转到 /api/design/files/:id 取——
  // 那里有下载占位（全店、每人同时几个）与 1MB 一段的分段读，这个地址不把整份字体读进内存
  const brandFont = async (req: FastifyRequest, reply: FastifyReply) => {
    const slot = await slotVersion(deps.sql, 'emenu.font.en');
    if (slot) {
      const etag = `"design-${slot.versionId}"`;
      reply.header('cache-control', 'private, no-cache').header('etag', etag);
      if (req.headers['if-none-match'] === etag) return reply.code(304).send();
      return reply.redirect(`/api/design/files/${slot.versionId}`, 302);
    }
    const font = await readBrandFont(deps.config.brandFontPath);
    if (!font) throw notFound('门店服务器上还没有放能用的授权英文字体（brand-fonts/en.woff2 或 en.ttf 等），页面用顶替的字体');
    reply.header('cache-control', 'private, no-cache').header('etag', font.etag);
    if (req.headers['if-none-match'] === font.etag) return reply.code(304).send();
    return reply.header('content-type', font.mime).send(font.data);
  };
  const fontGuard = guardAny('emenu.view', 'emenu.manage', 'studio.edit');
  app.get('/api/emenu/fonts/brand-en', { preHandler: fontGuard }, brandFont);
  app.get('/api/emenu/fonts/en.woff2', { preHandler: fontGuard }, brandFont);
  // 后台：品牌字体生效了没有（店主 2026-11-22：放没放对一眼看得到）
  app.get('/api/admin/emenu/brand-font', { preHandler: guardAny('emenu.manage', 'studio.edit') }, async (): Promise<BrandFontStatus> => {
    const [slot] = await deps.sql<{ name: string; versionNo: number }[]>`
      SELECT a.name, v.version_no FROM (SELECT version_id FROM design_slot_assignments WHERE store_id = ${currentStoreId()} AND slot = 'emenu.font.en' ORDER BY id DESC LIMIT 1) x
      JOIN design_asset_versions v ON v.id = x.version_id JOIN design_assets a ON a.id = v.asset_id`;
    if (slot) return { state: 'active', file: null, source: 'library', libraryName: `${slot.name}（第 ${slot.versionNo} 版）`, files: [] };
    return brandFontStatus(deps.config.brandFontPath);
  });

  // ── 后台「电子菜单」 ──
  app.get('/api/admin/emenu', { preHandler: manage }, async () => readSnapshot(sql, emenuAdmin));
  // 菜单配置第 1 批（MC23、MC24）：平板点餐的经营项归「餐饮设置」；只有「电子菜单」权限的改到它们拒绝
  app.put('/api/admin/emenu/rules', { preHandler: manage }, async (req) => {
    await saveEmenuRules(deps, req.body, ctxOf(req), can(req.actor, 'dining.settings') ? 'all' : 'design');
    return emenuAdmin(sql);
  });
  // 后台「餐饮 → 餐饮设置 → 平板点餐」：平板点餐开关、点单密码、自助餐区、忌口与起菜方式（和电子菜单的设置同一份、同一个版本）
  app.get('/api/admin/dining/tablet', { preHandler: guard('dining.settings') }, async () => diningTabletAdmin(sql));
  app.put('/api/admin/dining/tablet', { preHandler: guard('dining.settings') }, async (req) => {
    await saveEmenuRules(deps, req.body, ctxOf(req), 'ops');
    return diningTabletAdmin(sql);
  });
  app.post('/api/admin/emenu/categories', { preHandler: manage }, async (req) => createEmenuCategory(deps, req.body, ctxOf(req)));
  app.put('/api/admin/emenu/categories/:id', { preHandler: manage }, async (req) => updateEmenuCategory(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.put('/api/admin/emenu/categories/:id/pages', { preHandler: manage }, async (req) => saveEmenuPages(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/admin/emenu/dishes', { preHandler: manage }, async (req) => createEmenuDish(deps, req.body, ctxOf(req)));
  // 版面里选了菜品管理上架、还没配图文的菜（店主 2026-12-13《品牌部菜单需求》）：照菜品管理建一道图文；同一个项目再来返回同一道（admin.ts）
  app.post('/api/admin/emenu/dishes/from-item', { preHandler: manage }, async (req) => createEmenuDishFromItem(deps, req.body, ctxOf(req)));
  app.put('/api/admin/emenu/dishes/:id', { preHandler: manage }, async (req) => updateEmenuDish(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  // 删菜（店主 2026-12-11）：只打删除标记、停用，从各页撤下；带菜的版本号（admin.ts deleteEmenuDish）
  app.post('/api/admin/emenu/dishes/:id/delete', { preHandler: manage }, async (req) => deleteEmenuDish(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  // 图片：原图 Base64 直传，单张最大 10 MB
  app.post('/api/admin/emenu/images', { preHandler: manage, bodyLimit: EMENU_IMAGE_BODY_LIMIT }, async (req, reply) =>
    replyCreated(reply, await saveEmenuImage(sql, deps.config, req.body, req.actor)),
  );
  app.post('/api/admin/emenu/draft', { preHandler: manage }, async (req) => generateEmenuDraft(deps, ctxOf(req)));
  // 电子菜单第 E2 批「菜单」（docs/EMENU_MENUS.md 第 6 节）：菜单的列表与能勾的位置、这份菜单要做的事、新建 / 修改 / 复制、一键导入、待上平板补进、换到图文页
  app.get('/api/admin/emenu/menus', { preHandler: manage }, async () =>
    readSnapshot(sql, async (tx) => ({ menus: await loadMenus(tx), zones: await menuZones(tx), tabletMenuId: await tabletMenuId(tx, deps) })),
  );
  app.get('/api/admin/emenu/menus/:id/work', { preHandler: manage }, async (req) => readSnapshot(sql, (tx) => menuWork(tx, parse(idParam, req.params).id)));
  app.post('/api/admin/emenu/menus', { preHandler: manage }, async (req, reply) => replyCreated(reply, await createMenu(deps, req.body, ctxOf(req))));
  app.put('/api/admin/emenu/menus/:id', { preHandler: manage }, async (req) => {
    await updateMenu(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return { ok: true };
  });
  app.post('/api/admin/emenu/menus/:id/copy', { preHandler: manage }, async (req) => copyMenu(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/admin/emenu/menus/:id/import', { preHandler: manage }, async (req) => importMenu(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/admin/emenu/menus/:id/fill', { preHandler: manage }, async (req) => fillMenu(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/admin/emenu/menus/:id/swap', { preHandler: manage }, async (req) => swapMenuDish(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  // 「按价目表覆盖」2026-12-13 取消（菜品理顺第 2 批，LS11）：菜名、英文、图片跟着菜品走、价目表切换生效时就照表改了；排版用「待上平板 → 按分类排进去」
  // 英文对照表（8.0.13）的导出、导入 2026-12-13 取消（菜品理顺第 2 批，docs/DISH_UNIFY.md 第 4 节）：英文跟着菜品，在菜品管理里改

  // ── 点单密码 ──
  // 店主给一位员工生成 / 重置（当场显示一次）、收回
  app.post('/api/staff/:id/order-pin', { preHandler: guard('staff.manage') }, async (req) => setOrderPin(deps, parse(idParam, req.params).id, ctxOf(req)));
  app.post('/api/staff/:id/order-pin/clear', { preHandler: guard('staff.manage') }, async (req) => {
    await clearOrderPin(deps, parse(idParam, req.params).id, ctxOf(req));
    return { ok: true };
  });
  // 本人：看有没有、自己重新生成（能点单的人才用得上）
  app.get('/api/auth/order-pin', { preHandler: guard('dining.order') }, async (req) => orderPinStatus(sql, req.actor.id));
  app.post('/api/auth/order-pin', { preHandler: guard('dining.order') }, async (req) => setOrderPin(deps, req.actor.id, ctxOf(req)));
}
