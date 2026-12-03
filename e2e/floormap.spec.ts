// v0.7.16 房态图浏览器验收（飞书需求 RQ-004 第三段，docs/ROOMMAP.md）：各尺寸（只读，接口用合成数据代替）：
//   单层 300 个空间 2 秒内画完；滚轮、按钮缩放，拖动平移；双指捏合缩放；点房间出侧栏；不出现横向滚动。
// 8.3.23 起旧版房态、客房页删了（店主 2026-12-03 QM9、QM10）：平面图在新版房态（原地址 /crm/room-center，pm 或「平面图」切过去，
//   验收单 R-17）里看。在旧版客房页上开房、查房、退房、打扫、钟房换房间、派对房开单那一条随之删掉——
//   新版房态平面图上的动作在 frontline-rooms.spec.ts（第三批），服务端规则见 tests/floormap.test.ts、tests/rooms.test.ts、tests/usages.test.ts。
//   新版房态的客房状态取房态中心的看板（不取 /api/rooms），合成数据只代替平面图的接口：客房着色、在住客房的侧栏这里不再核对。
// 账号：前台 xiaozhou，密码 yuzu2026。全部是合成数据。
import { expect, test, type Page, type Route } from '@playwright/test';
import type { ActiveFloorplan } from '../src/shared/floorplans';
import type { FloorMapData, FloorMapSpace } from '../src/shared/floormap';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

const space = (page: Page, code: string) => page.getByTestId(`map-space-${code}`);

/** 新版房态（原地址）切到平面图 */
async function openMap(page: Page) {
  await page.goto('/crm/room-center');
  await expect(page.getByTestId('room-view-map')).toBeVisible();
  await page.getByTestId('room-view-map').click();
}

// ───────────────────────── 各尺寸：合成的 300 个空间（接口用合成数据代替，只读） ─────────────────────────

const COLS = 20;
const ROWS = 15;
const CELL = { w: 600, h: 400, gap: 60 };
const W = COLS * (CELL.w + CELL.gap) + CELL.gap;
const H = ROWS * (CELL.h + CELL.gap) + CELL.gap;
const codeOf = (i: number) => `Z3${String(i + 1).padStart(3, '0')}`;
const TYPES = ['客房', 'SPA', '足浴', '按摩', '派对房'] as const;

function synthetic() {
  const now = new Date().toISOString();
  const spaces: FloorMapSpace[] = [];
  const planRooms: ActiveFloorplan['rooms'] = [];
  const sessions: FloorMapData['sessions'] = [];
  for (let i = 0; i < COLS * ROWS; i += 1) {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    const x = CELL.gap + col * (CELL.w + CELL.gap);
    const y = CELL.gap + row * (CELL.h + CELL.gap);
    const code = codeOf(i);
    const businessType = TYPES[i % TYPES.length]!;
    spaces.push({
      id: i + 1,
      code,
      floorCode: 'L3',
      floorName: '三层',
      zoneId: null,
      zoneName: null,
      businessType,
      capacity: businessType === '足浴' ? 4 : 1,
      areaCentiM2: 2400,
      displayName: `合成${businessType}${i + 1}`,
      sellable: true,
      active: i % 37 !== 0,
      aliases: [],
      roomId: businessType === '客房' ? 1000 + i : null,
    });
    planRooms.push({
      floorCode: 'L3',
      code,
      label: `合成 ${code}`,
      status: 'ok',
      mergedWith: [],
      closeMm: 600,
      polygon: [
        [x, y],
        [x + CELL.w, y],
        [x + CELL.w, y + CELL.h],
        [x, y + CELL.h],
      ],
      labelAt: [x + CELL.w / 2, y + CELL.h / 2],
      areaM2: 24,
      spaceId: i + 1,
      displayName: `合成${businessType}${i + 1}`,
    });
    if ((businessType === 'SPA' || businessType === '足浴') && i % 3 === 0) {
      sessions.push({
        id: i + 1,
        sessionNo: `ZD${i}`,
        spaceId: i + 1,
        techNo: String(i),
        techName: `合成技师${i}`,
        tagCode: `A${i}`,
        itemName: '合成项目',
        clocks: 1,
        minutes: 60,
        status: i % 2 ? 'serving' : 'waiting',
        createdAt: now,
        startedAt: i % 2 ? now : null,
        plannedEnd: null,
      });
    }
  }
  const lines: string[] = [];
  for (let c = 0; c <= COLS; c += 1) lines.push(`<path d="M${c * (CELL.w + CELL.gap) + CELL.gap / 2} 0V${H}"/>`);
  for (let r = 0; r <= ROWS; r += 1) lines.push(`<path d="M0 ${r * (CELL.h + CELL.gap) + CELL.gap / 2}H${W}"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><g fill="none" stroke="#333" stroke-width="12">${lines.join('')}</g></svg>`;
  const plan: ActiveFloorplan = {
    batchId: 900001,
    activatedAt: now,
    outlineRev: 0,
    floors: [{ code: 'L3', title: '三层', width: W, height: H, svgBytes: svg.length, pathCount: lines.length, svgUrl: '/api/floorplans/900001/floors/L3/svg' }],
    rooms: planRooms,
  };
  const fm: FloorMapData = { serverTime: now, floorplanBatchId: 900001, floorplanRev: 0, spaces, sessions, usageTypes: [], usages: [] };
  return { plan, fm, svg };
}

async function mockMap(page: Page) {
  const data = synthetic();
  const json = (body: unknown) => (route: Route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  // 会话：只把「客房功能开启」改成开着，其余照服务端
  await page.route('**/api/auth/me', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), rooms: true } });
  });
  await page.route('**/api/floormap', json(data.fm));
  await page.route('**/api/floorplans/active', json(data.plan));
  await page.route('**/api/floorplans/900001/floors/L3/svg', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: data.svg }));
  return data;
}

test.describe('v0.7.16 房态图 · 各尺寸', () => {
  test('双指捏合缩放（触屏平板；测试报告建议补的浏览器用例）：两指分开放大、并拢缩小', async ({ page }) => {
    await login(page, 'xiaozhou');
    await mockMap(page);
    await openMap(page);
    await expect(page.locator('[data-testid^="map-space-"]')).toHaveCount(COLS * ROWS);
    const zoom = page.getByTestId('floormap-zoom');
    await expect(zoom).toHaveAttribute('data-zoom', '1.00');
    // 两个触点：按下 → 分开（或并拢）→ 抬起；地图按两指间距的变化缩放
    const pinch = (from: number, to: number) =>
      page.evaluate(
        async ({ from, to }) => {
          const box = document.querySelector('[data-testid="floormap-canvas"]')!;
          const r = box.getBoundingClientRect();
          const cx = r.x + r.width / 2;
          const cy = r.y + r.height / 2;
          const fire = (type: string, id: number, x: number) =>
            (type === 'pointerdown' ? box : window).dispatchEvent(
              new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: x, clientY: cy, bubbles: true, cancelable: true }),
            );
          fire('pointerdown', 1, cx - from);
          fire('pointerdown', 2, cx + from);
          const frame = () => new Promise((done) => requestAnimationFrame(done));
          for (let i = 1; i <= 8; i += 1) {
            const half = from + ((to - from) * i) / 8;
            fire('pointermove', 1, cx - half);
            fire('pointermove', 2, cx + half);
            await frame();
          }
          fire('pointerup', 1, cx - to);
          fire('pointerup', 2, cx + to);
        },
        { from, to },
      );
    await pinch(40, 120);
    await expect.poll(async () => Number(await zoom.getAttribute('data-zoom'))).toBeGreaterThan(1.5);
    const zoomed = Number(await zoom.getAttribute('data-zoom'));
    await pinch(120, 60);
    await expect.poll(async () => Number(await zoom.getAttribute('data-zoom'))).toBeLessThan(zoomed);
    // 捏合不算点击：没有打开房间侧栏
    await expect(page.getByTestId('floormap-panel')).toHaveCount(0);
  });

  test('单层 300 个空间 2 秒内画完；缩放平移；点房间出侧栏；不横向滚动', async ({ page }) => {
    await login(page, 'xiaozhou');
    await mockMap(page);
    await page.goto('/crm/room-center');
    await expect(page.getByTestId('room-view-map')).toBeVisible();
    const t0 = Date.now();
    await page.getByTestId('room-view-map').click();
    await expect(page.locator('[data-testid^="map-space-"]')).toHaveCount(COLS * ROWS);
    await expect(page.getByTestId('floormap-legend')).toBeVisible();
    const elapsed = Date.now() - t0;
    test.info().annotations.push({ type: '300 个空间首屏', description: `${elapsed} ms` });
    expect(elapsed).toBeLessThan(2000);
    // 着色：技师房按钟单（服务中优先）、停用灰色、其他业态
    await expect(space(page, codeOf(21))).toHaveAttribute('data-state', 'serving');
    await expect(space(page, codeOf(6))).toHaveAttribute('data-state', 'waiting');
    await expect(space(page, codeOf(1))).toHaveAttribute('data-state', 'vacant');
    await expect(space(page, codeOf(37))).toHaveAttribute('data-state', 'off');
    await expect(space(page, codeOf(4))).toHaveAttribute('data-state', 'other');

    // 页面不横向滚动
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    // 缩放：按钮、滚轮（以鼠标为中心）
    const zoom = page.getByTestId('floormap-zoom');
    await page.getByTestId('floormap-zoom-in').click();
    await expect(zoom).toHaveAttribute('data-zoom', '1.50');
    await page.getByTestId('floormap-fit').click();
    await expect(zoom).toHaveAttribute('data-zoom', '1.00');
    const box = (await page.getByTestId('floormap-canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 3; i += 1) await page.mouse.wheel(0, -120);
    await expect.poll(async () => Number(await zoom.getAttribute('data-zoom'))).toBeGreaterThan(1.2);
    await page.getByTestId('floormap-fit').click();
    // 流畅：在页面里连续 30 帧，每帧一次滚轮缩放，平均每帧不超过 50 毫秒（300 个空间都在图上）
    const perFrame = await page.evaluate(async () => {
      const svg = document.querySelector('[data-testid="floormap-canvas"]')!;
      const r = svg.getBoundingClientRect();
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      await frame();
      const t = performance.now();
      for (let i = 0; i < 30; i += 1) {
        svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true, cancelable: true }));
        await frame();
      }
      return (performance.now() - t) / 30;
    });
    test.info().annotations.push({ type: '滚轮缩放每帧', description: `${perFrame.toFixed(1)} ms` });
    expect(perFrame).toBeLessThan(50);
    await expect.poll(async () => Number(await zoom.getAttribute('data-zoom'))).toBeGreaterThan(3);
    // 拖动平移：底图跟着移动，松开后不算点击
    const before = await page.getByTestId('floormap-view').getAttribute('data-view');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 60, { steps: 6 });
    await page.mouse.up();
    expect(await page.getByTestId('floormap-view').getAttribute('data-view')).not.toBe(before);
    await expect(page.getByTestId('floormap-panel')).toHaveCount(0);
    await page.getByTestId('floormap-fit').click();

    // 点房间出侧栏（窄屏在图下面）：技师房写在钟上的技师
    await space(page, codeOf(21)).click();
    const panel = page.getByTestId('floormap-panel');
    await expect(panel).toHaveAttribute('data-code', codeOf(21));
    await expect(panel).toContainText('服务中');
    await panel.scrollIntoViewIfNeeded();
    await expect(panel).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
});
