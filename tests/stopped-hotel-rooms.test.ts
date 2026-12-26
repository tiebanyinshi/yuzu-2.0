// 「房间 → 客房」页最底下「停用着、还挂着空间的 N 间」（JG63）：只数停用着又还挂着空间的；没有就整块不出现；
// 默认收着、写几间；逐间「取消挂接」，没有「维护价目」权限的只看得到、点不了；不给「启用」（店主 2026-12-19：停用的房间不再显示，需要时新建）。
// 页面部件直接渲染成 HTML 看，不开浏览器、不要数据库。点开、取消那一段在 e2e/spaces.spec.ts。
import { createElement as h } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/client/components/Toast';
import { StoppedHotelRooms, unlinkBody } from '../src/client/features/admin/StoppedHotelRooms';
import type { Room } from '../src/shared/rooms';

const room = (roomNo: string, p: Partial<Room> = {}): Room => ({
  id: Number(roomNo.slice(1)),
  roomNo,
  floor: '8',
  roomTypeId: 3,
  housekeeping: 'clean',
  maintenanceNote: '',
  sortOrder: 20,
  active: false,
  occupied: false,
  spaceId: 100 + Number(roomNo.slice(1)),
  spaceCode: roomNo,
  spaceName: '',
  ...p,
});
const html = (rooms: Room[], editable = true) => renderToStaticMarkup(h(QueryClientProvider, { client: new QueryClient() }, h(ToastProvider, null, h(StoppedHotelRooms, { rooms, editable }))));

describe('停用着、还挂着空间的客房房间', () => {
  it('在用的、停用了也没挂空间的都不算；一间都没有就整块不出现', () => {
    expect(html([room('K801', { active: true }), room('K802', { spaceId: null, spaceCode: null })])).not.toContain('rooms-stopped-linked');
  });

  it('默认收着，写几间；每间写房号与空间，只给「取消挂接」，不给「启用」', () => {
    const page = html([room('K801', { active: true }), room('K803'), room('K805')]);
    expect(page).toContain('停用着、还挂着空间的 2 间');
    expect(page).toMatch(/<details(?![^>]* open)[^>]*data-testid="rooms-stopped-linked"/);
    for (const no of ['K803', 'K805']) expect(page).toContain(`data-testid="rooms-stopped-unlink-${no}"`);
    expect(page).not.toContain('K801');
    expect(page).not.toContain('启用');
  });

  it('没有「维护价目」权限的看得到是哪几间，没有按钮', () => {
    const page = html([room('K803')], false);
    expect(page).toContain('K803');
    expect(page).not.toContain('rooms-stopped-unlink-');
  });

  it('取消挂接交的内容：房号、楼层、房型、排序原样带回，照旧停用，标明是对停用着的那间做', () => {
    expect(unlinkBody(room('K803'), '客房房间已停用')).toEqual({
      stopped: true,
      roomNo: 'K803',
      floor: '8',
      roomTypeId: 3,
      sortOrder: 20,
      active: false,
      spaceId: null,
      linkReason: '客房房间已停用',
    });
  });
});
