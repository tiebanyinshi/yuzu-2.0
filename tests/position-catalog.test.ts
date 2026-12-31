// 回测整改 P04（docs/YUZU_REQ_V820.md 第 5 节）：岗位职权数据重建——部门 → 岗位 → 建议权限三张表。
//   · 初始数据与最新的岗位职权表（代码里的 positionDefaults）逐项一致；
//   · 算权限按库里的建议权限：库里改了，员工下一次请求就按新的（不再写死在代码里）；同一个岗位名在不同部门各自一份；
//   · 老账号还在用旧岗位的要先选岗位，专用账号照旧；配置日志只追加。
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { ALL_PERMISSIONS } from '../src/shared/permissions';
import { hasAllPermissions, ORG_DEPARTMENTS, POSITIONS, positionDefaults } from '../src/shared/positions';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

const me = async (cookie: string) => (await api(ctx.app, cookie, 'GET', '/api/auth/me')).body as { permissions: string[] };

test('岗位职权数据（P04）', async ({ step }) => {
  await step('初始数据：部门、岗位、每个岗位的建议权限与 8.1.18 的岗位职权表逐项一致；总裁固定全部权限', async () => {
    const depts = await ctx.sql<{ key: string; name: string }[]>`SELECT key, name FROM org_departments ORDER BY sort`;
    expect(depts).toEqual(ORG_DEPARTMENTS.map((d) => ({ key: d.key, name: d.name })));
    const cat = await ctx.sql<{ key: string; department: string; title: string; level: string; allPermissions: boolean }[]>`
      SELECT key, department, title, level, all_permissions FROM position_catalog ORDER BY sort`;
    expect(cat.map((c) => c.key)).toEqual(POSITIONS.map((p) => p.key));
    // 总裁与技术支持部（8.2.41）固定全部权限
    for (const p of POSITIONS) expect(cat.find((c) => c.key === p.key)).toMatchObject({ department: p.department, title: p.title, level: p.level, allPermissions: hasAllPermissions(p.key) });
    const rows = await ctx.sql<{ positionKey: string; permission: string }[]>`SELECT position_key, permission FROM position_suggestions`;
    for (const p of POSITIONS) {
      if (hasAllPermissions(p.key)) continue;
      const mine = rows
        .filter((r) => r.positionKey === p.key)
        .map((r) => r.permission)
        .sort();
      expect(mine, p.key).toEqual([...positionDefaults(p.key, ALL_PERMISSIONS)].sort());
    }
    expect(rows.some((r) => r.positionKey === 'president')).toBe(false);
    // 201 记初始化与旧岗位两条；203（技师上钟轮播）给有「上钟播报」的岗位各记一条
    const log = await ctx.sql<{ action: string; positionKey: string | null }[]>`SELECT action, position_key FROM position_config_log ORDER BY id`;
    expect(log.slice(0, 2).map((l) => l.action)).toEqual(['init', 'legacy_migrate']);
    const announce = rows.filter((r) => r.permission === 'technician.announce').map((r) => r.positionKey);
    expect([...announce].sort()).toEqual(['ent.lead', 'ent.staff', 'gmo', 'wellness.lead', 'wellness.staff']);
    // 203 迁移执行当时，前厅部两个岗位尚在其中（1188 起收回）
    const announce203 = ['ent.lead', 'ent.staff', 'front.lead', 'front.staff', 'gmo', 'wellness.lead', 'wellness.staff'];
    // 280（8.1.37 餐饮台账）给总经办与前厅、餐饮、康美负责人各记一条
    const ledger = rows.filter((r) => r.permission === 'dining.ledger').map((r) => r.positionKey);
    expect([...ledger].sort()).toEqual(['dining.lead', 'front.lead', 'gmo', 'kangmei.lead']);
    // 340（8.1.42 备用金合并）给原来有零采备用金两项的岗位各记一条（换成「备用金申用」）
    const pettyUse = rows.filter((r) => r.permission === 'petty.use').map((r) => r.positionKey);
    expect([...pettyUse].sort()).toEqual(['gmo', 'outreach.lead', 'outreach.staff']);
    expect(rows.some((r) => r.permission.startsWith('pool.'))).toBe(false);
    // 540（8.2.2）给前厅、娱乐、康养负责人与总经办加「超时退技师」，财务部负责人加「看技师业绩」；1188 起前厅部负责人收回
    const voidLate540 = ['ent.lead', 'front.lead', 'gmo', 'wellness.lead'];
    const voidLate = rows.filter((r) => r.permission === 'technician.voidLate').map((r) => r.positionKey);
    expect([...voidLate].sort()).toEqual(['ent.lead', 'gmo', 'wellness.lead']);
    // 793（技师 12.02）：1188 起前厅部负责人收回「看技师电话」
    const phone793 = ['ent.lead', 'front.lead', 'gmo', 'wellness.lead'];
    const phone = rows.filter((r) => r.permission === 'technician.phone').map((r) => r.positionKey);
    expect([...phone].sort()).toEqual(['ent.lead', 'gmo', 'wellness.lead']);
    // 820（8.3.38 团队接待）：「团队预订」给前厅负责人与总经办
    const groupManage = rows.filter((r) => r.permission === 'group.manage').map((r) => r.positionKey);
    expect([...groupManage].sort()).toEqual(['front.lead', 'gmo']);
    // 560（8.2.4 餐饮）：包房返台、公司承担授权，给餐饮部负责人、前厅负责人与总经办各记一条
    // 550（8.2.3 前台）：技师预约单独一项（当时前厅部员工没有）、补单、客诉台账，给总经办与前厅负责人各记一条；
    // 976（店主 2026-12-14 技师预约挪到钟房，TB2）：「技师预约」再给保健部负责人，保健部员工没有；
    // 1188（店主 2026-12-30）：前厅部技师板块仅保留并向员工开放「技师预约」
    const v8223 = ['front.lead', 'gmo'];
    const techBooking = rows.filter((r) => r.permission === 'booking.technician').map((r) => r.positionKey);
    expect([...techBooking].sort()).toEqual(['front.lead', 'front.staff', 'gmo', 'wellness.lead']);
    expect(rows.some((r) => r.positionKey === 'wellness.staff' && r.permission === 'booking.technician')).toBe(false);
    expect(rows.some((r) => r.positionKey === 'front.staff' && r.permission === 'booking.technician')).toBe(true);
    // 883（成本卡按店主样稿重做）：「成本卡：全部」只留总经办
    const costAll = rows.filter((r) => r.permission === 'costcard.all').map((r) => r.positionKey);
    expect([...costAll].sort()).toEqual(['gmo']);
    // 885（店主 2026-12-10 CC17）：「成本卡：每日用品」给除外联部以外 12 个部门的负责人与员工（总经办 883 已有）
    const daily = rows.filter((r) => r.permission === 'costcard.daily' && r.positionKey !== 'gmo').map((r) => r.positionKey);
    expect(daily).toHaveLength(24);
    expect(daily.some((k) => k.startsWith('outreach.') || k.startsWith('security.'))).toBe(false);
    // 781（8.2.44 柚子饭堂职责）：改菜单、核餐给出品部两个岗位，柚子信箱给人力行政部两个岗位，总经办三项各记一条
    expect(log.slice(2).map((l) => [l.action, l.positionKey])).toEqual(
      [
        ...[...announce203].sort(),
        ...[...ledger].sort(),
        ...[...pettyUse].sort(),
        ...[...voidLate540].sort(),
        'finance.lead',
        ...[...v8223].sort(),
        'dining.lead',
        'front.lead',
        'gmo',
        // 699（店主 2026-12-16）：本部门小仓、泡池、库管归财务部、外联部只做采购——新库里排在 560 之后、781 之前，一个岗位一条
        // （出品部、工程部员工原来就有本部门小仓，没有变动不记；新岗位库管的初始建议权限照 777、912 不记）
        'dining.lead',
        'dining.staff',
        'eng.lead',
        'ent.lead',
        'ent.staff',
        'female.lead',
        'female.staff',
        'finance.lead',
        'finance.staff',
        'front.lead',
        'front.staff',
        'gmo',
        'hr.lead',
        'hr.staff',
        'kangmei.lead',
        'kangmei.staff',
        'kitchen.lead',
        'male.lead',
        'male.staff',
        'outreach.lead',
        'outreach.staff',
        'vip.lead',
        'vip.staff',
        'wellness.lead',
        'wellness.staff',
        // 762（店主 2026-12-16 康美部在康美养生退房、换房）：「房间调度」给总经办、康美部负责人与员工，各记一条（新库里排在 699 之后、781 之前）
        'gmo',
        'kangmei.lead',
        'kangmei.staff',
        'kitchen.lead',
        'kitchen.staff',
        'hr.lead',
        'hr.staff',
        'gmo',
        // 781 第二段：人力行政部负责人加「管理员工账号」「岗位权限」
        'hr.lead',
        // 793（技师 12.02）：「看技师电话」给前厅、娱乐、康养负责人与总经办（1188 起前厅部负责人收回）
        ...[...phone793].sort(),
        // 820（8.3.38）：「团队预订」给前厅负责人与总经办
        ...[...groupManage].sort(),
        // 836（8.3.64）：「新建审批模板」给总经办、人力行政部负责人与员工
        'gmo',
        'hr.lead',
        'hr.staff',
        // 880（成本卡系统第一批）：「成本卡：建卡」给餐饮、出品、娱乐、康美的负责人与员工；「成本卡：全部」给总经办与餐饮、出品负责人
        'dining.lead',
        'dining.staff',
        'ent.lead',
        'ent.staff',
        'kangmei.lead',
        'kangmei.staff',
        'kitchen.lead',
        'kitchen.staff',
        'dining.lead',
        'gmo',
        'kitchen.lead',
        // 883（成本卡按店主样稿重做）：「建卡」换成板块的 9 个岗位，加「填单换价」的 3 个岗位
        'dining.lead',
        'dining.staff',
        'ent.lead',
        'ent.staff',
        'gmo',
        'kangmei.lead',
        'kangmei.staff',
        'kitchen.lead',
        'kitchen.staff',
        'gmo',
        'outreach.lead',
        'outreach.staff',
        // 885（每日用品给各个部门）：12 个部门的负责人与员工各一条
        ...[...daily].sort(),
        // 948（菜品理顺 LS2）：「导入菜品表」给总经办与出品部负责人
        'gmo',
        'kitchen.lead',
        // 968（差评公示迁至 WCP 应用工作台，KF22）：csReview.manage 从客服部移除（汇总记一条 null，免挡 912 回滚），默认授权大客户部负责人与员工
        null,
        'vip.lead',
        'vip.staff',
        // 974（12.13 技师需求第 3 条）：「技师提成绩效」给总经办与保健部负责人（高级管理员）
        'gmo',
        'wellness.lead',
        // 976（12.14 技师预约挪到钟房，TB2）：「技师预约」给保健部负责人
        'wellness.lead',
        // 977（技师手机端）：四项权限按部门岗位写入总经办、人力行政部负责人、保健部负责人与保健部员工
        'gmo',
        'hr.lead',
        'wellness.lead',
        'wellness.staff',
        // 979（店主 2026-12-15 康美部用项目安排与平面图）：两项一起给总经办、康美部负责人与员工，各记一条
        'gmo',
        'kangmei.lead',
        'kangmei.staff',
        // 1019：康美部在房内查看明细和操作钟单
        'gmo',
        'kangmei.lead',
        'kangmei.staff',
        // 1024（店主 2026-12-18 RF135）：娱乐部开开单即占用的房，「客房入住、退房」给娱乐部负责人与员工
        'ent.lead',
        'ent.staff',
        // 1026（店主 2026-12-19）：康美部员工出单统计与导出（kangmeiSales.read），只给总经办与康美部负责人，绝不给普通员工
        'gmo',
        'kangmei.lead',
        // 1033（店主 2026-12-19）：康美部去除前台与挂账权限、放开餐厅点单/退菜（负责人同步去掉前台更正）
        'kangmei.lead',
        'kangmei.staff',
        'kitchen.staff',
        // 1072（店主 2026-12-22 断点 1 方案 A）：维护技师名册与排班休假审批（technician.manage）纳入总经办与保健部负责人
        'gmo',
        'wellness.lead',
        // 1099（店主 2026-12-25 DA3）：财务部负责人管物品分类，外联部负责人与员工建 SKU 与供应商
        'finance.lead',
        'outreach.lead',
        'outreach.staff',
        // 1101（店主 2026-12-25 DA9、DA24）：总经办、财务部负责人看全部部门的使用成本，外联部负责人去掉「看成本」
        'finance.lead',
        'gmo',
        'outreach.lead',
        // 1112（店主 2026-12-25「库管要管入库价格呀」）：「看、核对入库价格」给库管与总经办；库管岗位照旧不记日志（699 回滚要删它）
        'gmo',
        // 1119（店主 2026-12-25 DA18）：「提部门采购需求单」给有小仓的部门负责人与员工，原来就有的（人力行政部、餐饮、出品、工程负责人）不记
        'dining.staff',
        'eng.staff',
        'ent.lead',
        'ent.staff',
        'female.lead',
        'female.staff',
        'finance.lead',
        'finance.staff',
        'front.lead',
        'front.staff',
        'kangmei.lead',
        'kangmei.staff',
        'kitchen.staff',
        'male.lead',
        'male.staff',
        'outreach.lead',
        'outreach.staff',
        'vip.lead',
        'vip.staff',
        'wellness.lead',
        'wellness.staff',
        // 1131（店主 2026-12-25 退储值审批，CZT7）：「核对退储值」给财务部负责人与员工；「批准退储值申请」只有店主，不记
        'finance.lead',
        'finance.staff',
        // 1166（店主 2026-12-25）：「跨部门批量开通员工账号」默认只给人力行政部负责人
        'hr.lead',
        // 1167（店主 2026-12-27 泰格锁具同步与柜况权限收敛）：frontdesk.lockers 仅默认授前厅部负责人与员工、总经办（总裁与技术支持部固定全权限不列）
        'front.lead',
        'front.staff',
        'gmo',
        // 1187（店主 2026-12-30 娱乐部开放水吧、果吧出品沽清与商品管理权限）：dining.kitchen、dish.water、dish.fruit、dish.price 给娱乐部负责人与员工
        'ent.lead',
        'ent.staff',
        // 1188（店主 2026-12-30 前厅部技师权限收紧）：仅保留并向员工开放「技师预约」，移除钟房/播报/大屏及超时退技师与看电话
        'front.lead',
        'front.staff',
        // 1198（店主 2026-12-31 娱乐部在餐厅只点、只退酒水）：加「仅酒水」的下单与退菜，去掉整个餐厅的
        'ent.lead',
        'ent.staff',
      ].map((k) => ['suggestions', k]),
    );
    // 1188：前厅部两个岗位仅保留/开放 booking.technician，不含其他技师权限
    for (const key of ['front.lead', 'front.staff']) {
      const perms = rows.filter((r) => r.positionKey === key).map((r) => r.permission);
      expect(perms, key).toContain('booking.technician');
      for (const removed of ['technician.dispatch', 'technician.announce', 'technician.board', 'technician.voidLate', 'technician.phone']) {
        expect(perms, `${key} ${removed}`).not.toContain(removed);
      }
    }
    expect(
      rows
        .filter((r) => r.permission === 'hr.importCrossDept')
        .map((r) => r.positionKey)
        .sort(),
    ).toEqual(['hr.lead']);
    expect(
      rows
        .filter((r) => r.permission.startsWith('memberRefund.'))
        .map((r) => [r.positionKey, r.permission])
        .sort(),
    ).toEqual([
      ['finance.lead', 'memberRefund.review'],
      ['finance.staff', 'memberRefund.review'],
    ]);
    // 1167：柜况管理与衣柜远程开柜权限默认仅给前厅部负责人与员工、总经办（总裁与技术支持部全权不列在 position_suggestions）
    expect(
      rows
        .filter((r) => r.permission === 'frontdesk.lockers')
        .map((r) => r.positionKey)
        .sort(),
    ).toEqual(['front.lead', 'front.staff', 'gmo']);
    // 1072：technician.manage 默认给总经办与保健部负责人，保健部员工没有
    expect(
      rows
        .filter((r) => r.permission === 'technician.manage')
        .map((r) => r.positionKey)
        .sort(),
    ).toEqual(['gmo', 'wellness.lead']);
    // 1038：柚子饭堂改菜单、导入一周菜单与开饭时间仅保留给出品部负责人，从普通出品部员工收回
    expect(
      rows
        .filter((r) => r.permission === 'canteen.menu')
        .map((r) => r.positionKey)
        .sort(),
    ).toEqual(['gmo', 'kitchen.lead']);
    // 1033：康美部两个岗位默认去掉前台权限、加上餐厅点单/退菜
    for (const key of ['kangmei.lead', 'kangmei.staff']) {
      const perms = rows.filter((r) => r.positionKey === key).map((r) => r.permission);
      expect(perms, key).toEqual(expect.arrayContaining(['dining.orderRestaurant', 'dining.voidRestaurant']));
      expect(perms, key).not.toContain('frontdesk.read');
      expect(perms, key).not.toContain('frontdesk.operate');
      expect(perms, key).not.toContain('frontdesk.correct');
    }
    // 1026：康美部员工出单统计与导出仅给总经办与康美部负责人，绝不给普通员工
    expect(
      rows
        .filter((r) => r.permission === 'kangmeiSales.read')
        .map((r) => r.positionKey)
        .sort(),
    ).toEqual(['gmo', 'kangmei.lead']);
    // 968：差评公示管理默认收敛为总经办、大客户部负责人与员工（店主/超级管理员全权不列在 position_suggestions）
    expect(
      rows
        .filter((r) => r.permission === 'csReview.manage')
        .map((r) => r.positionKey)
        .sort(),
    ).toEqual(['gmo', 'vip.lead', 'vip.staff']);
    // 979：「项目安排」「看平面图」只给这三个岗位（别的部门有钟房派钟 + 前台操作的本来就能用项目安排，不靠它）
    // 762：「房间调度：退房、换房」也只给这三个岗位（有钟房派钟的岗位本来就能退房、换房）
    for (const perm of ['room.arrange', 'room.map', 'room.dispatch', 'room.session']) {
      expect(
        rows
          .filter((r) => r.permission === perm)
          .map((r) => r.positionKey)
          .sort(),
        perm,
      ).toEqual(['gmo', 'kangmei.lead', 'kangmei.staff']);
    }
    // 699：库管是财务部另设的岗位；外联部只做采购；男宾、女宾有泡池、没有房态
    expect(cat.find((c) => c.key === 'finance.keeper')).toMatchObject({ department: 'finance', title: '库管', level: 'admin' });
    expect(log.some((l) => l.positionKey === 'finance.keeper')).toBe(false);
    for (const perm of ['inventory.operate', 'supplierReturn.create', 'linen.manage', 'asset.manage'])
      expect(
        rows.filter((r) => r.permission === perm && r.positionKey.startsWith('outreach.')),
        perm,
      ).toEqual([]);
    expect(
      rows
        .filter((r) => r.permission === 'technician.pool')
        .map((r) => r.positionKey)
        .sort(),
    ).toEqual(['female.lead', 'female.staff', 'gmo', 'male.lead', 'male.staff']);
    expect(rows.filter((r) => r.permission === 'room.housekeep' && /^(male|female)\./.test(r.positionKey))).toEqual([]);
    await expect(ctx.sql`DELETE FROM position_config_log`).rejects.toThrow();
  });
  await step('算权限按库里的建议权限：前厅部员工的建议里去掉一项、加一项，下一次请求就生效；别的部门的员工不受影响', async () => {
    const hire = async (username: string, position: string) => {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
      return login(ctx.app, username);
    };
    const front = await hire('cat_front', 'front.staff');
    const male = await hire('cat_male', 'male.staff');
    expect((await me(front)).permissions).toContain('recharge.create');
    const maleBefore = (await me(male)).permissions.sort();
    await ctx.sql`DELETE FROM position_suggestions WHERE position_key = 'front.staff' AND permission = 'recharge.create'`;
    await ctx.sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('front.staff', 'ledger.readHistory')`;
    const after = (await me(front)).permissions;
    expect(after).not.toContain('recharge.create');
    expect(after).toContain('ledger.readHistory');
    expect((await me(male)).permissions.sort()).toEqual(maleBefore);
    // 后台的权限矩阵：建议权限（defaults）就是库里的
    const matrix = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/permissions')).body as { positions: { defaults: Record<string, string[]> } };
    expect(matrix.positions.defaults['front.staff']).toContain('ledger.readHistory');
    expect(matrix.positions.defaults['front.staff']).not.toContain('recharge.create');
    // 一项都没有：就是没有（不回落到代码里的模板）
    await ctx.sql`DELETE FROM position_suggestions WHERE position_key = 'front.staff'`;
    expect((await me(front)).permissions).toEqual([]);
    // 恢复
    await ctx.sql`INSERT INTO position_suggestions (position_key, permission) SELECT 'front.staff', unnest(${positionDefaults('front.staff', ALL_PERMISSIONS)}::text[])`;
    expect((await me(front)).permissions).toContain('recharge.create');
  });
});

test('分部门岗位职权配置（P05）', async ({ step }) => {
  type View = {
    departments: { key: string; name: string; positions: { key: string; title: string; suggested: string[]; version: string; staff: number; adjusted: boolean }[] }[];
    log: { action: string; positionKey: string | null; added: string[]; removed: string[]; staffName: string | null }[];
    legacy: { waiting: number; special: number };
  };
  const view = async (cookie = ctx.owner) => (await api(ctx.app, cookie, 'GET', '/api/admin/position-catalog')).body as View;
  const pos = (v: View, key: string) => v.departments.flatMap((d) => d.positions).find((p) => p.key === key)!;

  await step('按部门列出岗位（不含总裁）：岗位名、建议权限项数、在职人数；同一个岗位名在不同部门是两行', async () => {
    const v = await view();
    // 总裁、技术支持部固定全部权限，不列（8.2.41）
    expect(v.departments.map((d) => d.key)).toEqual(ORG_DEPARTMENTS.map((d) => d.key).filter((k) => k !== 'company' && k !== 'tech'));
    const all = v.departments.flatMap((d) => d.positions);
    expect(all).toHaveLength(POSITIONS.length - 3);
    expect(pos(v, 'male.staff').title).toBe('男宾部员工');
    expect(pos(v, 'female.staff').title).toBe('女宾部员工');
    expect(pos(v, 'front.staff').suggested.sort()).toEqual([...positionDefaults('front.staff', ALL_PERMISSIONS)].sort());
    expect(v.log.map((l) => l.action).slice(-2)).toEqual(['legacy_migrate', 'init']);
  });
  await step('改一个岗位的建议权限：整批换、记日志与审计；版本对不上拒绝；总裁专属的不能建议；只有总裁能改', async () => {
    const before = pos(await view(), 'kangmei.staff');
    const want = [...before.suggested.filter((p) => p !== 'dining.orderFruit'), 'ledger.readHistory'];
    const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/position-catalog/kangmei.staff', { permissions: want, version: before.version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = pos(r.body as View, 'kangmei.staff');
    expect(after.suggested).toContain('ledger.readHistory');
    expect(after.suggested).not.toContain('dining.orderFruit');
    expect(after.version).not.toBe(before.version);
    expect((r.body as View).log[0]).toMatchObject({ action: 'suggestions', positionKey: 'kangmei.staff', added: ['ledger.readHistory'], removed: ['dining.orderFruit'] });
    // 康美部员工以外的岗位不受影响
    expect(pos(r.body as View, 'kangmei.lead').suggested).toEqual(pos(await view(), 'kangmei.lead').suggested);
    // 旧版本再提交：拒绝
    const stale = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/position-catalog/kangmei.staff', { permissions: before.suggested, version: before.version });
    expect(stale.body.error.code).toBe('POSITION_STALE');
    // 总裁专属
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/position-catalog/kangmei.staff', { permissions: ['settings.manage'], version: after.version })).status).toBe(400);
    // 没有「修改经营规则」的改不了
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/position-catalog/kangmei.staff', { permissions: [], version: after.version })).status).toBe(403);
    // 总裁没有这一行
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/position-catalog/president', { permissions: [], version: 'x' })).status).toBe(404);
    const audit = await ctx.sql<{ detail: { position: string } }[]>`SELECT detail FROM audit_logs WHERE target_type = 'position_suggestions' ORDER BY id DESC LIMIT 1`;
    expect(audit[0]!.detail.position).toBe('kangmei.staff');
    // 改回去
    const back = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/position-catalog/kangmei.staff', { permissions: before.suggested, version: after.version });
    expect(pos(back.body as View, 'kangmei.staff').suggested.sort()).toEqual([...before.suggested].sort());
  });
  await step('导出 Excel：职权表（权限 × 岗位打 ✔）、岗位汇总、变更记录', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/position-catalog/export', headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    expect(decodeURIComponent(res.headers['content-disposition'] as string)).toContain('分部门岗位职权配置-');
    const book = readXlsx(res.rawPayload);
    expect(book.sheets.map((s) => s.name)).toEqual(['职权表', '岗位汇总', '变更记录']);
    const m = book.sheets[0]!;
    const line = (r: number) => [...(m.rows.get(r)?.values() ?? [])].map((c) => c.value ?? '');
    expect(line(1).slice(0, 3)).toEqual(['分组', '权限', '权限编号']);
    // Excel 会跳过空白格，表头、岗位和勾选项按同一列号核对。
    const flag = (permission: string, dept: string, role: string) => {
      const cell = [...m.rows.values()].find((row) => row.get(2)?.value === permission)!;
      const column = [...m.rows.get(1)!].find(([n, c]) => c.value === dept && m.rows.get(2)!.get(n)?.value === role);
      expect(column).toBeDefined();
      return cell.get(column![0])?.value;
    };
    expect(flag('recharge.create', '前厅部', '员工')).toBe('✔');
    expect(flag('room.session', '康美部', '员工')).toBe('✔');
    expect(flag('room.session', '康美部', '负责人')).toBe('✔');
    expect(flag('room.session', '前厅部', '员工')).not.toBe('✔');
  });
});
