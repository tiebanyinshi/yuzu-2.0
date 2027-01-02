// 水吧饮品弹窗浏览器验收（店主 2026-12-15，docs/WATER_DRINKS.md）：
//   菜品管理「新增水吧饮品」→ 弹窗里没有加料、套餐，固定温度、糖度两栏 → 点常用的、手写带加价的、写错了离开这一栏才报
//   → 存成两组必选的做法（第一个默认）、单位默认「杯」→ 编辑原来带规格、加料的饮品：规格留着、加料点「去掉」、糖度「不设」
//   → 菜品表的行里不列做法、加料（在编辑里看）。
//   上传菜品表（SM43）：自己的表编码空着 → 按菜名对上现有的饮品、不报重名 → 售价写错的就在弹窗里改、不要的行拿掉 → 重新核对就能生效；
//   表里没有的点「留着在售」、点「还是停售」改回来（只看预览，不生效：演示库别的用例同时在用水吧的菜）。
// 依赖演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。每次用不同的后缀建菜，结束时都删除；专用档口留着下次沿用。可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { getJson } from './api';
import type { DiningAdmin } from '../src/shared/dining';
import type { DishRow, DishSaveResult, DishesBoard } from '../src/shared/dishes';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { expectFits } from './fits';
import { loginToMainOrErp as login } from './portal';

const BAR = 'E2E 菜品 水吧';
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const NEW_DRINK = `杨枝甘露 ${RUN}`;
const OLD_DRINK = `柠檬茶 ${RUN}`;
const PEARL = `加珍珠 ${RUN}`;
const COCO = `椰子水 ${RUN}`;
const OOLONG = `桂花乌龙 ${RUN}`;
const TARO = `芋圆奶茶 ${RUN}`;

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const dishes = async (page: Page) => (await getJson<DishesBoard>(page, '/api/dining/dishes')).dishes;
const dishOf = async (page: Page, name: string) => (await dishes(page)).find((d) => d.name === name)!;

test.describe('水吧饮品弹窗（店主 2026-12-15）', () => {
  test('新增一杯：温度、糖度两栏 → 两组必选、第一个默认 → 编辑旧的：规格留着、加料去掉、糖度不设', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会写数据的流程只在门店电脑这一组执行一次');
    test.setTimeout(180_000);
    await login(page, 'linlan');
    const before = (await getJson<DiningAdmin>(page, '/api/admin/dining')).rules;
    try {
      // ① 准备：开着餐饮；专用的水吧档口；一杯带「规格」和加料的旧饮品用接口建
      await send(page, 'put', '/api/admin/dining/rules', { enabled: true });
      let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
      const old = admin.stations.find((s) => s.name === BAR);
      if (!old) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name: BAR });
      else if (!old.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${old.id}`, { name: BAR, sortOrder: old.sortOrder, active: true });
      const bar = admin.stations.find((s) => s.name === BAR)!;
      expect(bar.outlet).toBe('water');
      const group = admin.rules.outletGroups.water[0]!;
      const make = async (body: Record<string, unknown>) =>
        (await send<DishSaveResult>(page, 'post', '/api/dining/dishes', { clientKey: randomUUID(), category: '', slot: `water:${group}`, stationId: bar.id, ...body })).dish;
      const pearl = await make({ name: PEARL, prices: { standard: 200 } });
      await make({
        name: OLD_DRINK,
        prices: { standard: 1600 },
        methods: [
          { name: '大杯', group: '规格', price: 300 },
          { name: '中杯', group: '规格', price: 0 },
        ],
        methodGroups: [{ name: '规格', required: true }],
        addons: [pearl.id],
      });

      await page.goto('/admin/dining/dishes');
      await expect(page.getByTestId('dishes')).toBeVisible();
      await page.getByTestId('dishes-search').fill(RUN);

      // ② 新增水吧饮品：没有加料、套餐；基础容量 550ml、温度手写（带加价）、糖度点常用、补充自定义规格组与制作标签
      await page.getByTestId('dishes-new-water').click();
      const editor = page.getByTestId('water-drink-editor');
      await expect(editor).toBeVisible();
      await expect(page.getByTestId('dish-addon-search')).toHaveCount(0);
      await expect(page.getByTestId('dish-combo-search')).toHaveCount(0);
      await expect(page.getByTestId('dish-unit')).toHaveValue('杯');
      await page.getByTestId('dish-name').fill(NEW_DRINK);
      await page.getByTestId('dish-station').selectOption({ label: BAR });
      await page.getByTestId('dish-group').fill(group);
      await page.getByTestId('dish-price-input').fill('22');
      await page.getByTestId('water-spec-preset-550ml').click();
      await expect(page.getByTestId('dish-spec')).toHaveValue('550ml');
      // 写错了：离开这一栏才报，改对了马上撤掉
      await page.getByTestId('water-temp-input').fill('冷/冷');
      await expect(page.getByText('温度里「冷」写了两次')).toHaveCount(0);
      await page.getByTestId('water-temp-input').blur();
      await expect(page.getByText('温度里「冷」写了两次')).toBeVisible();
      await page.getByTestId('water-temp-input').fill('冷 / 热+2');
      await expect(page.getByText('温度里「冷」写了两次')).toHaveCount(0);
      await expect(page.getByTestId('water-temp-preview')).toContainText('冷默认');
      await expect(page.getByTestId('water-temp-preview')).toContainText('热+¥2');
      await page.getByTestId('water-sugar-preset-正常糖/少糖/少少糖/无糖（不推荐）').click();
      await expect(page.getByTestId('water-sugar-preview')).toContainText('无糖（不推荐）');
      await page.getByTestId('water-group-tpl-奶底').click();
      await page.getByTestId('water-custom-group-input-奶底').fill('鲜奶/燕麦奶+3');
      await page.getByTestId('water-tag-chip-去奶盖').click();
      await expect(page.getByTestId('water-custom-tags-input')).toHaveValue('去奶盖');
      await expectFits(page);
      await page.getByTestId('dish-save').click();
      await expect(page.getByText(`已新增「${NEW_DRINK}」`)).toBeVisible();
      const created = await dishOf(page, NEW_DRINK);
      expect(created).toMatchObject({ outlet: 'water', group, unit: '杯', spec: '550ml', active: true, addons: [], combo: [] });
      expect(created.methodGroups).toEqual([
        { name: '温度', required: true },
        { name: '糖度', required: true },
        { name: '奶底', required: true },
      ]);
      expect(created.methodOptions).toEqual([
        { name: '冷', group: '温度', price: 0 },
        { name: '热', group: '温度', price: 200 },
        { name: '正常糖', group: '糖度', price: 0 },
        { name: '少糖', group: '糖度', price: 0 },
        { name: '少少糖', group: '糖度', price: 0 },
        { name: '无糖（不推荐）', group: '糖度', price: 0 },
        { name: '鲜奶', group: '奶底', price: 0 },
        { name: '燕麦奶', group: '奶底', price: 300 },
        { name: '去奶盖', group: '', price: 0 },
      ]);
      // 菜品表的行里展示基础容量，不列多选做法（在编辑里看）
      await expect(page.getByTestId(`dish-row-${NEW_DRINK}`)).toContainText('550ml');
      await expect(page.getByTestId(`dish-row-${NEW_DRINK}`)).not.toContainText('正常糖');

      // ③ 编辑旧饮品：原来的规格直接载入「自定义规格」可编辑，加料列在「原来设的加料」；加料去掉，温度点选「热」（仅热），糖度不设
      await page.getByTestId(`dish-edit-${OLD_DRINK}`).click();
      await expect(editor).toBeVisible();
      await expect(page.getByTestId('water-custom-group-规格')).toBeVisible();
      await expect(page.getByTestId('water-custom-group-input-规格')).toHaveValue('大杯+3/中杯');
      await expect(page.getByTestId('water-legacy-addons')).toContainText(PEARL);
      await expect(page.getByTestId('water-temp-input')).toHaveValue('');
      // 店里别的饮品用过的写法排在常用的前面
      await expect(page.getByTestId('water-temp-preset-冷/热+2')).toBeVisible();
      await page.getByTestId('water-legacy-addons-toggle').click();
      await expect(page.getByTestId('water-legacy-addons-toggle')).toHaveText('留着');
      await page.getByTestId('water-temp-chip-热').click();
      await expect(page.getByTestId('water-temp-preview')).toContainText('固定自带');
      await page.getByTestId('water-sugar-none').click();
      await expect(page.getByTestId('water-sugar-preview')).toContainText('不选糖度');
      await expectFits(page);
      await page.getByTestId('dish-save').click();
      await expect(page.getByText(`「${OLD_DRINK}」已保存`)).toBeVisible();
      const edited = await dishOf(page, OLD_DRINK);
      expect(edited.addons).toEqual([]);
      expect(edited.methodGroups).toEqual([
        { name: '温度', required: true },
        { name: '规格', required: true },
      ]);
      expect(edited.methodOptions).toEqual([
        { name: '热', group: '温度', price: 0 },
        { name: '大杯', group: '规格', price: 300 },
        { name: '中杯', group: '规格', price: 0 },
      ]);
      await expect(page.getByTestId(`dish-row-${OLD_DRINK}`)).toContainText('仅热');
    } finally {
      // 收尾：这一次建的菜都删除；餐饮功能恢复成开始时的样子
      for (const d of (await dishes(page)).filter((x: DishRow) => x.name.endsWith(RUN) && !x.deleted)) {
        await page.request.post(`/api/dining/dishes/${d.id}/delete`, { data: { clientKey: randomUUID(), rev: d.rev } });
      }
      const res = await page.request.put('/api/admin/dining/rules', { data: { enabled: before.enabled } });
      expect(res.ok(), await res.text()).toBe(true);
    }
  });

  test('上传自己的表：编码空着按菜名对上；售价写错就地改、不要的行拿掉、表里没有的留着在售', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建菜的流程只在门店电脑这一组执行一次');
    test.setTimeout(180_000);
    await login(page, 'linlan');
    const before = (await getJson<DiningAdmin>(page, '/api/admin/dining')).rules;
    try {
      await send(page, 'put', '/api/admin/dining/rules', { enabled: true });
      let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
      const old = admin.stations.find((s) => s.name === BAR);
      if (!old) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name: BAR });
      else if (!old.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${old.id}`, { name: BAR, sortOrder: old.sortOrder, active: true });
      const bar = admin.stations.find((s) => s.name === BAR)!;
      const group = admin.rules.outletGroups.water[0]!;
      const make = async (name: string) =>
        (await send<DishSaveResult>(page, 'post', '/api/dining/dishes', { clientKey: randomUUID(), category: '', slot: `water:${group}`, stationId: bar.id, name, prices: { standard: 1500 } })).dish;
      await make(COCO);
      const oolong = await make(OOLONG);

      // ① 导出水吧饮品表，照「自己的表」改：椰子水编码空着；桂花乌龙不在表里；加一杯售价写错的新饮品、一行没写菜名的
      const res = await page.request.get('/api/dining/dishes/sheet.xlsx?outlet=water');
      expect(res.ok()).toBe(true);
      const ws = readXlsx(await res.body()).sheets.find((x) => x.name === 'SKU餐段矩阵')!;
      const line = (n: number) => {
        const row = ws.rows.get(n);
        return row ? Array.from({ length: Math.max(...row.keys()) + 1 }, (_, c) => (row.get(c)?.value ?? '').trim()) : [];
      };
      const header = line(2);
      const col = (h: string) => header.indexOf(h);
      const lines = [...ws.rows.keys()].filter((n) => n > 2).map(line);
      const coco = lines.find((l) => l[col('菜品名称')] === COCO)!;
      expect(coco[col('SKU编码')]).not.toBe('');
      coco[col('SKU编码')] = '';
      const rows = lines.filter((l) => l[col('菜品名称')] !== OOLONG);
      const taro = coco.map((v, i) => (i === col('菜品名称') ? TARO : i === col('售价(元)') ? 'abc' : v));
      const junk = header.map((h) => (h === '分类' ? group : ''));
      rows.push(taro, junk);
      const taroRow = rows.length + 1;
      const junkRow = rows.length + 2;
      const buffer = buildWorkbook([{ name: 'SKU餐段矩阵', widths: header.map(() => 10), rows: [{ cells: header.map(() => null) }, { cells: header }, ...rows.map((cells) => ({ cells }))] }]);

      // ② 上传：椰子水不报重名；芋圆奶茶的售价、没写菜名的那一行在弹窗里给输入框
      await page.goto('/admin/dining/dishes');
      await expect(page.getByTestId('dishes')).toBeVisible();
      await page.getByTestId('dishes-sheet').click();
      await expect(page.getByTestId('dish-sheet')).toBeVisible();
      await page.getByTestId('dish-sheet-file').setInputFiles({ name: '水吧饮品表-模版.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
      await expect(page.getByTestId('dish-sheet-state')).toBeVisible();
      await expect(page.getByTestId('dish-sheet-issues')).not.toContainText(COCO);
      await expect(page.getByTestId('dish-sheet-notes')).toContainText('按菜名对上了现有的菜');
      await expect(page.getByTestId(`dish-sheet-fix-${taroRow}`)).toContainText('售价「abc」看不懂');
      await expect(page.getByTestId(`dish-sheet-fix-${junkRow}-name`)).toBeVisible();
      await expect(page.getByTestId('dish-sheet-apply')).toBeDisabled();
      await expectFits(page);

      // ③ 没写菜名的那一行不要了；芋圆奶茶的售价改成 19，重新核对
      await page.getByTestId(`dish-sheet-skip-${junkRow}`).click();
      await expect(page.getByTestId(`dish-sheet-skipped-${junkRow}`)).toBeVisible();
      await expect(page.getByTestId(`dish-sheet-fix-${junkRow}`)).toHaveCount(0);
      await page.getByTestId(`dish-sheet-fix-${taroRow}-price`).fill('19');
      await expect(page.getByTestId('dish-sheet-pending')).toContainText('改了 1 行');
      await page.getByTestId('dish-sheet-recheck').click();
      await expect(page.getByTestId(`dish-sheet-fix-${taroRow}`)).toHaveCount(0);
      await expect(page.getByTestId('dish-sheet-changes')).toContainText(TARO);
      await expect(page.getByTestId('dish-sheet-changes')).toContainText('售价 19');
      await expect(page.getByTestId('dish-sheet-local')).toContainText('改了 1 行、拿掉 1 行');

      // ④ 桂花乌龙表里没有：点「留着在售」不停售，「还是停售」改回来
      await page.getByTestId(`dish-sheet-keep-${oolong.id}`).click();
      await expect(page.getByTestId(`dish-sheet-kept-${oolong.id}`)).toContainText(OOLONG);
      await expect(page.getByTestId(`dish-sheet-keep-${oolong.id}`)).toHaveCount(0);
      await page.getByTestId(`dish-sheet-unkeep-${oolong.id}`).click();
      await expect(page.getByTestId(`dish-sheet-keep-${oolong.id}`)).toBeVisible();
      await expectFits(page);
      // 「全部撤销」回到表里原来的样子：芋圆奶茶的售价又要改
      await page.getByTestId('dish-sheet-local-reset').click();
      await expect(page.getByTestId(`dish-sheet-fix-${taroRow}`)).toBeVisible();
      await page.keyboard.press('Escape');
      expect((await dishOf(page, OOLONG)).active).toBe(true);
      expect(await dishOf(page, TARO)).toBeUndefined();
    } finally {
      for (const d of (await dishes(page)).filter((x: DishRow) => x.name.endsWith(RUN) && !x.deleted)) {
        await page.request.post(`/api/dining/dishes/${d.id}/delete`, { data: { clientKey: randomUUID(), rev: d.rev } });
      }
      const res = await page.request.put('/api/admin/dining/rules', { data: { enabled: before.enabled } });
      expect(res.ok(), await res.text()).toBe(true);
    }
  });
});
