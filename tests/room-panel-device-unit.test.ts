// 包房钟控免登 6 位设备码与后台按位置搜索纯单元测试（不依赖数据库）：
//   1) matchesDeviceLocation：位置大小写、去空格模糊、多关键词组合（位置 + APK 类型 / IP）；
//   2) 路径隔离：isRoomPanelDevicePath 与 isGuestMassageDevicePath 严格互斥，绝不放行后台管理或其他接口；
//   3) 模式标签与独立 Cookie 名称完整性校验。

import { describe, expect, it } from 'vitest';
import {
  formatPairCode,
  GM_DEVICE_COOKIE,
  GM_DEVICE_MODE_LABELS,
  GM_PAIR_CODE_PATTERN,
  matchesDeviceLocation,
  normalizePairCode,
  PAIRED_DEVICE_MODES,
  PANEL_DEVICE_COOKIE,
  type GuestMassageDeviceRow,
} from '../src/shared/guest-massage-device';
import { isGuestMassageDevicePath, isRoomPanelDevicePath } from '../src/server/modules/guest-massage-device';

describe('包房钟控 6 位设备码与按位置搜索', () => {
  const sampleDevices: Pick<GuestMassageDeviceRow, 'spaceLabel' | 'mode' | 'lastIp'>[] = [
    { spaceLabel: 'L101', mode: 'lounge', lastIp: '172.19.0.5' },
    { spaceLabel: 'L101', mode: 'room', lastIp: '172.19.0.5' },
    { spaceLabel: 'S301 · 荷风 SPA 房', mode: 'panel', lastIp: '172.19.0.21' },
    { spaceLabel: '208 · 尊享包房', mode: 'panel', lastIp: '172.19.0.38' },
  ];

  it('按位置搜索支持空串、大小写忽略、去中间空格、房名模糊与多关键词组合', () => {
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, ''))).toHaveLength(4);
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, '   '))).toHaveLength(4);
    // 房号大小写与去空格
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, 'l101'))).toHaveLength(2);
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, 'L 101'))).toHaveLength(2);
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, 's301'))).toEqual([sampleDevices[2]]);
    // 位置名称模糊
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, '尊享'))).toEqual([sampleDevices[3]]);
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, '荷风'))).toEqual([sampleDevices[2]]);
    // 位置 + APK 类型组合
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, 'L101 休息按摩'))).toEqual([sampleDevices[0]]);
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, '301 包房钟控'))).toEqual([sampleDevices[2]]);
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, '包房钟控'))).toHaveLength(2);
    // IP 核对搜索
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, '172.19.0.38'))).toEqual([sampleDevices[3]]);
    // 不存在的位置
    expect(sampleDevices.filter((d) => matchesDeviceLocation(d, 'VIP999'))).toHaveLength(0);
  });

  it('包房钟控与对客按摩认证路径严格互斥，且不覆盖后台管理和其他接口', () => {
    const panelPaths = [
      '/api/room-terminal',
      '/api/room-terminal/panel-device',
      '/api/room-terminal/panel-device/enroll',
      '/api/room-terminal/panel-device/adopt',
      '/api/room-terminal/sessions/42/start',
      '/api/room-terminal/sessions/42/extend',
      '/api/room-terminal/sessions/42/finish',
      '/api/room-terminal/calls',
      '/api/room-terminal/technician',
      '/api/room-terminal/bill',
    ];
    for (const p of panelPaths) {
      expect(isRoomPanelDevicePath(p), p).toBe(true);
      expect(isGuestMassageDevicePath(p), p).toBe(false);
    }

    const gmPaths = [
      '/api/room-terminal/guest-massage',
      '/api/room-terminal/guest-massage/device',
      '/api/room-terminal/guest-massage/device/enroll',
      '/api/room-terminal/guest-massage/live',
      '/api/room-terminal/guest-massage/order',
    ];
    for (const p of gmPaths) {
      expect(isGuestMassageDevicePath(p), p).toBe(true);
      expect(isRoomPanelDevicePath(p), p).toBe(false);
    }

    const adminAndOtherPaths = ['/api/room-terminals', '/api/room-terminals/1/unbind', '/api/guest-massage/devices', '/api/guest-massage/devices/bind', '/api/auth/login', '/api/frontdesk/visits'];
    for (const p of adminAndOtherPaths) {
      expect(isRoomPanelDevicePath(p), p).toBe(false);
      expect(isGuestMassageDevicePath(p), p).toBe(false);
    }
  });

  it('模式列表、标签、Cookie 隔离名称与 6 位码规范化一致', () => {
    expect(PAIRED_DEVICE_MODES).toEqual(['room', 'lounge', 'panel']);
    expect(GM_DEVICE_MODE_LABELS).toEqual({ room: '包房按摩', lounge: '休息按摩', panel: '包房钟控' });
    expect(GM_DEVICE_COOKIE).not.toBe(PANEL_DEVICE_COOKIE);
    expect(PANEL_DEVICE_COOKIE).toBe('yuzu_panel_device');
    expect(normalizePairCode(' k7q - 3mf ')).toBe('K7Q3MF');
    expect(formatPairCode('K7Q3MF')).toBe('K7Q 3MF');
    expect(GM_PAIR_CODE_PATTERN.test('K7Q3MF')).toBe(true);
    expect(GM_PAIR_CODE_PATTERN.test('K7Q0MF')).toBe(false);
  });
});
