// 浏览器使用合成外壳与管理接口。机位权限、真实开台与挂账另见 tests/netcafe-api.test.ts。
import { expect, test } from '@playwright/test';
import type { GuestScreen, NetcafeView } from '../src/shared/netcafe-games';
import { expectFits } from './fits';

declare global {
  interface Window {
    fakeStation: { current: GuestScreen; started: number; ended: number };
  }
}
// 电脑使用 UTC，锁屏的零点和菜单的加钟时间均按门店时区显示。
test.use({ timezoneId: 'UTC' });
const serverTime = '2026-12-27T12:00:00.000Z';
const game = { id: 1, name: '山海漫游', launches: 2, cover: '', category: '单机', recommended: true };
const screen: GuestScreen = {
  label: 'NB07 · 0007',
  seat: { status: 'locked', spaceCode: 'NB07', serverTime: '2026-12-26T16:00:00.000Z' },
  timezone: 'Asia/Shanghai',
  tariff: '2 小时 39 元，之后每 60 分钟加 19.9 元',
  endEnabled: true,
  simulation: true,
  pending: false,
  note: '',
  games: [game, { ...game, id: 2, category: '对战', name: '竞速时刻', recommended: false, launches: 8 }],
};

test('没有外壳凭据时，普通网页无法解锁', async ({ page }) => {
  await page.goto('/netcafe/seat');
  await expect(page.getByText('请从汤崎机位打开')).toBeVisible();
  await expect(page.getByRole('button', { name: '下机' })).toHaveCount(0);
});

test('锁屏、计时、选游戏、断网恢复与二次确认下机', async ({ page }, info) => {
  await page.addInitScript((initial) => {
    const fake = { current: { ...initial, services: true }, started: 0, ended: 0 };
    Object.assign(window, {
      fakeStation: fake,
      netcafe: {
        screen: async (knownMenu?: number) => {
          const next = structuredClone(fake.current);
          if (next.seat.status !== 'active') return { ...next, games: [] };
          return { ...next, menuVersion: 1, games: knownMenu === 1 ? null : next.games };
        },
        options: async () => ({ features: ['service', 'transfer'], targets: [{ id: 1, code: 'NB02', version: 1 }], recent: [], offer: { clientKey: 'lab' } }),
        request: async (input: { body: { kind: string } }) => '已传送 ' + input.body.kind,
        launch: async (id: number) => {
          fake.started = id;
        },
        end: async () => {
          fake.ended++;
          fake.current.seat = { status: 'ended', remaining: 30 };
          fake.current.tariff = null;
        },
      },
    });
  }, screen);
  const setSeat = async (seat: GuestScreen['seat']) =>
    page.evaluate((s) => {
      window.fakeStation.current.seat = s;
    }, seat);
  await page.goto('/netcafe/seat');
  await expect(page.getByText('请到前台刷手牌开台')).toBeVisible();
  await expect(page.getByText(/开台后自动进入 Windows 桌面/)).toBeVisible();
  await expect(page.locator('time')).toHaveText('00:00');
  await expect(page.getByText(screen.tariff!)).toBeVisible();
  await expect(page.locator('footer')).toHaveText(screen.tariff!);
  await expect(page.getByText('山海漫游')).toHaveCount(0);
  await expectFits(page);
  const active = {
    status: 'active' as const,
    spaceCode: 'NB07',
    serverTime,
    tagCode: 'N003',
    openedAt: '2026-12-27T10:00:00.000Z',
    minutes: 120,
    estimate: 3900,
    nextExtraAt: '2026-12-27T12:01:00.000Z',
  };
  await setSeat(active);
  await expect(page.getByRole('heading', { name: '汤崎游戏库' })).toBeVisible();
  await expect(page.getByText('N003', { exact: true })).toBeVisible();
  await expect(page.getByText('02:00:00')).toBeVisible();
  await expect(page.getByText('20:01')).toBeVisible();
  await expect(page.getByText(/39/)).toBeVisible();
  await page.getByRole('button', { name: '机位服务', exact: true }).click();
  const service = page.getByRole('dialog', { name: '机位服务' });
  await service.getByRole('button', { name: '设备故障' }).click();
  await expect(service.getByText('已传送 service')).toBeVisible();
  await expect(service.getByText(/点餐|餐品/)).toHaveCount(0);
  await service.getByRole('button', { name: '换机' }).click();
  await service.getByRole('button', { name: 'NB02' }).click();
  await service.getByRole('button', { name: '申请换到 NB02' }).click();
  await expect(service.getByText('已传送 transfer')).toBeVisible();
  await service.getByRole('button', { name: '关闭机位服务' }).click();
  await page.getByRole('button', { name: '今日热门' }).click();
  const firstGame = page.getByRole('button', { name: /启动/ }).first();
  await expect(firstGame).toHaveText(/竞速时刻/);
  await expect(firstGame).not.toContainText(/对战|今日|次/);
  await page.getByRole('searchbox').fill('山');
  await expect(page.getByRole('button', { name: /启动/ })).toHaveCount(1);
  await page.getByRole('button', { name: '启动 山海漫游' }).click();
  expect(await page.evaluate(() => window.fakeStation.started)).toBe(1);
  await page.getByRole('button', { name: '下机', exact: true }).click();
  await page.getByRole('button', { name: '继续使用' }).click();
  expect(await page.evaluate(() => window.fakeStation.ended)).toBe(0);
  await setSeat({ status: 'offline', inUse: true });
  await expect(page.getByText('网络异常，计时照常')).toBeVisible();
  await expect(page.getByText('N003')).toHaveCount(0);
  await setSeat(active);
  await expect(page.getByRole('button', { name: '启动 竞速时刻' })).toBeVisible();
  if (info.project.name === '门店电脑') {
    for (const [width, height] of [
      [1920, 1080],
      [2560, 1440],
      [1280, 720],
      [360, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expectFits(page);
    }
  }
  await page.getByRole('button', { name: '下机', exact: true }).click();
  await page.getByRole('button', { name: '确认下机', exact: true }).click();
  await expect(page.getByText('已下机，正在返回汤崎锁屏')).toBeVisible();
  await expect(page.getByText('N003')).toHaveCount(0);
  expect(await page.evaluate(() => window.fakeStation.ended)).toBe(1);
  await setSeat(screen.seat);
  await expect(page.getByText('请到前台刷手牌开台')).toBeVisible();
  await expect(page.getByRole('button', { name: '下机', exact: true })).toHaveCount(0);
  await setSeat({ ...active, tagCode: 'N004' });
  await expect(page.getByText('N004', { exact: true })).toBeVisible();
  await expect(page.getByText('N003')).toHaveCount(0);
});

test('管理员核对台位，保存游戏丢回复后恢复原请求', async ({ page }) => {
  const login = await page.request.post('/api/auth/login', { data: { username: 'linlan', password: 'yuzu2026' } });
  expect(login.ok()).toBeTruthy();
  const view: NetcafeView = {
    features: ['service', 'transfer', 'power'],
    pairing: 'ready',
    serverTime,
    endEnabled: true,
    spaces: [{ id: 7, businessType: '网吧', code: 'NB07', occupied: false }],
    games: [],
    machines: [
      {
        id: 4,
        hostname: 'NB07',
        mac: '020000000007',
        shellVersion: '0.1.0',
        lastIp: '127.0.0.1',
        lastSeenAt: serverTime,
        lastState: 'locked',
        conflictAt: null,
        spaceId: null,
        bindingVersion: 1,
        installedGames: [],
      },
    ],
  };
  const requests: object[] = [];
  await page.route('**/api/auth/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), netcafeEnabled: true } });
  });
  await page.route('**/api/admin/netcafe', async (route) => route.fulfill({ json: view }));
  await page.route('**/api/admin/netcafe/bind', async (route) => {
    const data = route.request().postDataJSON();
    expect(data).toMatchObject({ id: 4, bindingVersion: 1, spaceId: 7 });
    view.machines[0]!.spaceId = 7;
    view.machines[0]!.bindingVersion++;
    await route.fulfill({ json: { id: 4 } });
  });
  await page.route('**/api/admin/netcafe/games', async (route) => {
    const data = route.request().postDataJSON();
    requests.push(data);
    if (requests.length === 1 || requests.length === 3) return route.abort('failed');
    const { clientKey, ...fields } = data;
    expect(clientKey).toBeTruthy();
    view.games = [{ ...fields, id: 1, version: 1, launches: 0 }];
    await route.fulfill({ json: { id: 1 } });
  });
  await page.goto('/netcafe/manage');
  await expect(page.getByText('网吧联测已开启 · 场地已配对')).toBeVisible();
  await expect(page.getByText(/呼叫服务、换机、开关机演练/)).toBeVisible();
  await page.getByRole('button', { name: '绑定', exact: true }).click();
  await page.getByRole('button', { name: '确认绑定 NB07' }).click();
  await expect(page.getByRole('button', { name: '解绑' })).toBeVisible();
  await page.getByRole('button', { name: '游戏库', exact: true }).click();
  await page.getByRole('button', { name: '新增游戏' }).click();
  await page.getByLabel('游戏名称').fill('山海漫游');
  await page.getByLabel('启动程序').fill('Play/Game.exe');
  await page.getByLabel('上架').check();
  await page.getByLabel('推荐', { exact: true }).check();
  await page.getByRole('button', { name: '保存游戏' }).click();
  await expect(page.getByText('按原请求重试')).toBeVisible();
  await page.reload();
  await page.getByText('按原请求重试').click();
  await expect(page.getByText('已保存')).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0]).toMatchObject({ active: true, recommended: true });
  await page.getByRole('button', { name: '游戏库', exact: true }).click();
  await expect(page.getByText(/山海漫游 · 已上架/)).toBeVisible();
  await expect(page.getByText(/最近核对未安装 NB07/)).toBeVisible();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByText('已保存')).toHaveCount(0);
  await page.getByLabel('上架').uncheck();
  await page.getByLabel('推荐', { exact: true }).uncheck();
  await page.getByRole('button', { name: '保存游戏' }).click();
  await page.getByText('按原请求重试').click();
  await expect(page.getByText(/山海漫游 · 已停用/)).toBeVisible();
  await expect(page.getByRole('button', { name: '保存游戏' })).toHaveCount(0);
  expect(requests).toHaveLength(4);
  expect(requests[2]).toEqual(requests[3]);
  expect(requests[2]).toMatchObject({ active: false, recommended: false });
  await expectFits(page);
});

test('演示店主从台位进入管理，只登记场地摘要并回读配对状态', async ({ page }) => {
  const login = await page.request.post('/api/auth/login', { data: { username: 'linlan', password: 'yuzu2026' } });
  expect(login.ok()).toBeTruthy();
  const view: NetcafeView = { serverTime, features: ['service', 'transfer', 'power'], pairing: 'waiting', endEnabled: true, machines: [], spaces: [], games: [] };
  await page.route('**/api/auth/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), instance: 'demo', netcafeEnabled: true, netcafeDesk: true } });
  });
  await page.route('**/api/admin/netcafe', (route) => route.fulfill({ json: view }));
  const digest = '7'.repeat(64);
  const sent: unknown[] = [];
  await page.route('**/api/admin/netcafe/demo-pair', async (route) => {
    sent.push(route.request().postDataJSON());
    view.pairing = 'ready';
    await route.fulfill({ json: { paired: true } });
  });
  await page.goto('/crm/leisure');
  await expect(page.getByRole('link', { name: '网吧值班看板' })).toBeVisible();
  await page.getByRole('link', { name: '机位电脑与游戏库' }).click();
  await expect(page.getByText('网吧联测已开启 · 等待场地配对')).toBeVisible();
  const select = page.getByLabel('场地摘要文件');
  const button = page.getByRole('button', { name: '确认配对' });
  await select.setInputFiles({ name: 'TangqiLab.private.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await button.click();
  await expect(page.getByText(/请选择装机工具生成的/)).toBeVisible();
  expect(sent).toHaveLength(0);
  await select.setInputFiles({ name: 'netcafe.env', mimeType: 'text/plain', buffer: Buffer.from('NETCAFE_SITE_SHA256=' + digest + '\r\nNETCAFE_STORE_ID=1\r\nNETCAFE_OPERATOR_ID=888\r\n') });
  await button.click();
  await expect(page.getByText('网吧联测已开启 · 场地已配对')).toBeVisible();
  expect(sent).toEqual([{ siteHash: digest, storeId: 1 }]);
  await expect(button).toHaveCount(0);
});
