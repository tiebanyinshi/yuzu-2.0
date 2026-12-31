// 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 63 节，RF121）：「如果这位手牌客人在做了项目时填写了备注信息，重新安排项目时需要有记录可以看到，
// 只要客人没离场，这个手牌的项目备注信息到另外房间二次安排项目也需要可以看到这个上次的备注信息」——
//   店主（接口）在专用技师房 Q395 给一位客人登记项目、写备注，做完退房（客人带手牌在店）；
//   ① 康美养生敲这张手牌：「这一单」客人信息里「上次备注」写着那条备注、房间与项目；F7 问备注时也写着上次那一条；
//   ② 项目安排第 1 位敲这张手牌：手牌下面「上次备注」写着那条备注。
// 依赖演示数据（店主 linlan，密码 yuzu2026；仅独立演示库）。会写数据，只在门店电脑跑一次；走完收掉钟、撤销来访，房间收拾成空闲。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { getJson } from './api';
import type { BoardTag } from '../src/shared/frontdesk';
import type { RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { loginThroughPortal as login } from './portal';
import { allowCategoryInRoomMatrix } from './room-matrix-helper';

const ROOM = 'Q395';
const ITEM = { name: 'E2E上次备注足疗', category: 'E2E 上次备注', price: 8800, durationMinutes: 60, technicianRequired: true };
const TECH = { techNo: 'R95', name: 'E2E 上次备注技师' };
const NOTE = 'E2E 力度轻，肩颈怕痒';

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const cardOf = async (page: Page, spaceId: number) => (await getJson<RoomCenterBoard>(page, '/api/room-center')).rooms.find((r) => r.spaceId === spaceId && r.kind !== 'hotel')!;

/** 专用技师房、项目、技师（上牌）；上次中断留下的收拾掉 */
async function prepare(owner: Page) {
  let ledger = await getJson<SpaceLedger>(owner, '/api/admin/spaces');
  if (!ledger.spaces.some((s) => s.code === ROOM)) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${ROOM},SPA,1,E2E 上次备注,,E2E 上次备注,E2E`].join('\r\n');
    await send(owner, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-room-guest-notes.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    ledger = await getJson<SpaceLedger>(owner, '/api/admin/spaces');
  }
  const spaceId = ledger.spaces.find((s) => s.code === ROOM)!.id;
  const items = async () => (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(owner, '/api/catalog?all=1')).items;
  const oldItem = (await items()).find((i) => i.name === ITEM.name);
  if (!oldItem) await send(owner, 'post', '/api/items', ITEM);
  else if (!oldItem.active) await send(owner, 'put', `/api/items/${oldItem.id}`, { ...ITEM, active: true });
  const itemId = (await items()).find((i) => i.name === ITEM.name)!.id;
  await allowCategoryInRoomMatrix(owner.request, ITEM.category, ['SPA']);
  type AdminTech = { id: number; techNo: string; name: string; gender: string; grade: string; kind: string; allItems?: boolean; active: boolean };
  const admin = await getJson<{ rules: { enabled: boolean }; technicians: AdminTech[] }>(owner, '/api/admin/technicians');
  if (!admin.rules.enabled) await send(owner, 'put', '/api/admin/technicians/rules', { enabled: true });
  const old = admin.technicians.find((x) => x.techNo === TECH.techNo);
  if (!old) await send(owner, 'post', '/api/admin/technicians', { ...TECH, gender: 'female', grade: 'professional', allItems: true });
  else if (!old.active || !old.allItems)
    await send(owner, 'put', `/api/admin/technicians/${old.id}`, { name: old.name, gender: old.gender, grade: old.grade, kind: old.kind, allItems: true, active: true });
  const clock = await getJson<{ technicians: { id: number; techNo: string; state: string }[] }>(owner, '/api/clockroom');
  const tech = clock.technicians.find((c) => c.techNo === TECH.techNo)!;
  if (tech.state !== 'on') await send(owner, 'post', `/api/clockroom/technicians/${tech.id}/state`, { action: 'sign_in' });
  await clearRoom(owner, spaceId);
  return { spaceId, itemId, techId: tech.id };
}

/** 收掉这间房里的钟（还没上的作废、上了的下钟），有客人的退房，待清的清洁完成、待查的查房完成 */
async function clearRoom(owner: Page, spaceId: number) {
  let r = await cardOf(owner, spaceId);
  for (const s of r.guests.flatMap((g) => g.sessions)) {
    if (s.status === 'serving') await send(owner, 'post', `/api/clockroom/sessions/${s.id}/finish`);
    if (s.status === 'waiting') await send(owner, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E：收掉' });
  }
  r = await cardOf(owner, spaceId);
  if (r.guests.length) {
    const p = await getJson<RoomCheckoutPreview>(owner, `/api/room-center/rooms/${spaceId}/checkout-preview`);
    await send(owner, 'post', `/api/room-center/rooms/${spaceId}/checkout`, {
      clientKey: randomUUID(),
      expectedVersion: r.version,
      seenUnpaid: p.unpaidTotal,
      inHouse: true,
      seenRoomFee: p.roomFee ? p.roomFee.amount : null,
    });
  }
  r = await cardOf(owner, spaceId);
  if (r.status === 'dirty') await send(owner, 'post', `/api/room-center/rooms/${spaceId}/cleaned`, { clientKey: randomUUID(), expectedVersion: r.version });
  r = await cardOf(owner, spaceId);
  if (r.status === 'inspect') await send(owner, 'post', `/api/room-center/rooms/${spaceId}/inspected`, { clientKey: randomUUID(), expectedVersion: r.version });
}

/** 发一张男宾牌（不结账） */
async function checkin(owner: Page) {
  const board = await getJson<{ tags: BoardTag[] }>(owner, '/api/frontdesk/board');
  const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
  await send(owner, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: 'E2E 上次备注' }] });
  return tag.code;
}

/** 退掉挂的、撤销这次来访 */
async function releaseGuest(owner: Page, tag: string) {
  const visit = (await getJson<{ tags: BoardTag[] }>(owner, '/api/frontdesk/board')).tags.find((t) => t.code === tag)?.visit?.id;
  if (!visit) return;
  const v = await getJson<{ status: string; lines: { id: number; status: string }[] }>(owner, `/api/frontdesk/visits/${visit}`);
  if (v.status !== 'open') return;
  for (const l of v.lines.filter((x) => x.status === 'active')) await send(owner, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收尾' });
  await send(owner, 'post', `/api/frontdesk/visits/${visit}/cancel`, { reason: 'E2E 收尾' });
}

test.describe('手牌上次安排项目写的备注（店主 2026-12-16）', () => {
  test.setTimeout(120_000);

  test('写了备注做完退房，再敲这张手牌：康美养生「这一单」、项目安排第 1 位都看得到上次备注', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会派钟、退房，只在门店电脑跑一次');
    await login(page, 'linlan');
    const { spaceId, itemId, techId } = await prepare(page);
    const tag = await checkin(page);
    try {
      // 稍后上钟（演示库开着技师到房核对也能登记）；收拾时还没上的钟作废、退房
      await send(page, 'post', `/api/room-center/rooms/${spaceId}/register`, {
        clientKey: randomUUID(),
        tagCode: tag,
        itemId,
        tier: 'standard',
        quantity: 1,
        technicianId: techId,
        callType: 'designated',
        sellerNo: '',
        note: NOTE,
        start: 'later',
        expectedTotal: ITEM.price,
      });
      // 退房：客人带着手牌接着在店
      await clearRoom(page, spaceId);

      // ① 康美养生敲手牌：这一单的客人信息里写着上次备注（房间、项目）；F7 问备注时也写着
      await page.goto('/crm/room-center');
      await page.getByTestId('room-input').focus();
      await page.keyboard.type(tag, { delay: 60 });
      await page.keyboard.press('Enter');
      const notes = page.getByTestId('room-guest-item-notes');
      await expect(notes).toContainText(NOTE, { timeout: 30_000 });
      await expect(notes).toContainText(ROOM);
      await expect(notes).toContainText(ITEM.name);
      await page.keyboard.press('F7');
      await expect(page.getByTestId('room-ask')).toContainText(`上次备注：${NOTE}`);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('room-order')).toHaveCount(0);

      // ② 项目安排第 1 位敲手牌：手牌下面写着上次备注
      await page.goto('/crm/room-arrange');
      await page.getByTestId('arrange-tag-1').fill(tag);
      await page.getByTestId('arrange-tag-1').press('Enter');
      await expect(page.getByTestId('arrange-notes-1')).toContainText(NOTE, { timeout: 30_000 });
    } finally {
      await clearRoom(page, spaceId);
      await releaseGuest(page, tag);
    }
  });
});
