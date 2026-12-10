// 回测整改 P04（docs/YUZU_REQ_V820.md 第 5 节）：岗位职权数据重建——部门 → 岗位 → 建议权限三张表。
//   · 初始数据与最新的岗位职权表（代码里的 positionDefaults）逐项一致；
//   · 算权限按库里的建议权限：库里改了，员工下一次请求就按新的（不再写死在代码里）；同一个岗位名在不同部门各自一份；
//   · 老账号还在用旧岗位的要先选岗位，专用账号照旧；配置日志只追加。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe('岗位职权数据（P04）', () => {
  it('初始数据：部门、岗位、每个岗位的建议权限与 8.1.18 的岗位职权表逐项一致；总裁固定全部权限', async () => {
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
    // 280（8.1.37 餐饮台账）给总经办与前厅、餐饮、康美负责人各记一条
    const ledger = rows.filter((r) => r.permission === 'dining.ledger').map((r) => r.positionKey);
    expect([...ledger].sort()).toEqual(['dining.lead', 'front.lead', 'gmo', 'kangmei.lead']);
    // 340（8.1.42 备用金合并）给原来有零采备用金两项的岗位各记一条（换成「备用金申用」）
    const pettyUse = rows.filter((r) => r.permission === 'petty.use').map((r) => r.positionKey);
    expect([...pettyUse].sort()).toEqual(['gmo', 'outreach.lead', 'outreach.staff']);
    expect(rows.some((r) => r.permission.startsWith('pool.'))).toBe(false);
    // 540（8.2.2）给前厅、娱乐、康养负责人与总经办加「超时退技师」，财务部负责人加「看技师业绩」
    const voidLate = rows.filter((r) => r.permission === 'technician.voidLate').map((r) => r.positionKey);
    expect([...voidLate].sort()).toEqual(['ent.lead', 'front.lead', 'gmo', 'wellness.lead']);
    const phone = rows.filter((r) => r.permission === 'technician.phone').map((r) => r.positionKey);
    expect([...phone].sort()).toEqual(['ent.lead', 'front.lead', 'gmo', 'wellness.lead']);
    // 820（8.3.38 团队接待）：「团队预订」给前厅负责人与总经办
    const groupManage = rows.filter((r) => r.permission === 'group.manage').map((r) => r.positionKey);
    expect([...groupManage].sort()).toEqual(['front.lead', 'gmo']);
    // 560（8.2.4 餐饮）：包房返台、公司承担授权，给餐饮部负责人、前厅负责人与总经办各记一条
    // 550（8.2.3 前台）：技师预约单独一项（前厅部员工没有）、补单、客诉台账，给总经办与前厅负责人各记一条
    const v8223 = rows.filter((r) => r.permission === 'booking.technician').map((r) => r.positionKey);
    expect([...v8223].sort()).toEqual(['front.lead', 'gmo']);
    expect(rows.some((r) => r.positionKey === 'front.staff' && r.permission === 'booking.technician')).toBe(false);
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
        ...[...announce].sort(),
        ...[...ledger].sort(),
        ...[...pettyUse].sort(),
        ...[...voidLate].sort(),
        'finance.lead',
        ...[...v8223].sort(),
        'dining.lead',
        'front.lead',
        'gmo',
        'kitchen.lead',
        'kitchen.staff',
        'hr.lead',
        'hr.staff',
        'gmo',
        // 781 第二段：人力行政部负责人加「管理员工账号」「岗位权限」
        'hr.lead',
        // 793（技师 12.02）：「看技师电话」给前厅、娱乐、康养负责人与总经办
        ...[...phone].sort(),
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
      ].map((k) => ['suggestions', k]),
    );
    await expect(ctx.sql`DELETE FROM position_config_log`).rejects.toThrow();
  });

  it('算权限按库里的建议权限：前厅部员工的建议里去掉一项、加一项，下一次请求就生效；别的部门的员工不受影响', async () => {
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

describe('分部门岗位职权配置（P05）', () => {
  type View = {
    departments: { key: string; name: string; positions: { key: string; title: string; suggested: string[]; version: string; staff: number; adjusted: boolean }[] }[];
    log: { action: string; positionKey: string | null; added: string[]; removed: string[]; staffName: string | null }[];
    legacy: { waiting: number; special: number };
  };
  const view = async (cookie = ctx.owner) => (await api(ctx.app, cookie, 'GET', '/api/admin/position-catalog')).body as View;
  const pos = (v: View, key: string) => v.departments.flatMap((d) => d.positions).find((p) => p.key === key)!;

  it('按部门列出岗位（不含总裁）：岗位名、建议权限项数、在职人数；同一个岗位名在不同部门是两行', async () => {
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

  it('改一个岗位的建议权限：整批换、记日志与审计；版本对不上拒绝；总裁专属的不能建议；只有总裁能改', async () => {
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

  it('导出 Excel：职权表（权限 × 岗位打 ✔）、岗位汇总、变更记录', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/position-catalog/export', headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    expect(decodeURIComponent(res.headers['content-disposition'] as string)).toContain('分部门岗位职权配置-');
    const book = readXlsx(res.rawPayload);
    expect(book.sheets.map((s) => s.name)).toEqual(['职权表', '岗位汇总', '变更记录']);
    const m = book.sheets[0]!;
    const line = (r: number) => [...(m.rows.get(r)?.values() ?? [])].map((c) => c.value ?? '');
    expect(line(1).slice(0, 3)).toEqual(['分组', '权限', '权限编号']);
    const recharge = [...m.rows.keys()].map(line).find((l) => l[2] === 'recharge.create')!;
    const col = line(2).findIndex((v, i) => i > 2 && line(1)[i] === '前厅部' && v === '员工');
    expect(col).toBeGreaterThan(2);
    expect(recharge[col]).toBe('✔');
  });
});
