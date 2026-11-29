// 打卡围栏（src/utils/fence.ts，WCP RD-05）：与网页打卡页同一套入口状态；距离与门店系统的算法逐字一样。

import { describe, expect, it } from 'vitest';
import type { PunchGroupInfo } from '../../src/shared/oa';
import { distanceMeters as serverDistance } from '../../src/shared/oa';
import { distanceMeters, fenceView, fixFailure } from '../src/utils/fence';

const shop = { id: 1, name: '前门', lat: 22.5543, lng: 113.8836, radiusM: 200 };
const back = { id: 2, name: '后门', lat: 22.556, lng: 113.8836, radiusM: 100 };
const group = (over: Partial<PunchGroupInfo> = {}): PunchGroupInfo => ({ id: 9, name: '前厅', gpsRequired: true, faceRequired: false, locations: [shop, back], ...over });
const ok = (lat: number, lng: number) => ({ state: 'ok' as const, lat, lng });

describe('距离', () => {
  it('与门店系统的 distanceMeters 一样（各种距离、正负经纬度）', () => {
    const pts: [number, number][] = [
      [22.5543, 113.8836],
      [22.555, 113.884],
      [22.6, 113.9],
      [39.9, 116.4],
      [-33.86, 151.2],
      [0, 0],
    ];
    for (const a of pts) for (const b of pts) expect(distanceMeters({ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] })).toBe(serverDistance({ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] }));
  });
});

describe('打卡入口的状态', () => {
  it('不要定位的考勤组、没进考勤组：照常能打', () => {
    expect(fenceView(group({ gpsRequired: false }), { state: 'idle' })).toMatchObject({ gate: 'free', canPunch: true });
    expect(fenceView(null, { state: 'idle' })).toMatchObject({ gate: 'free', canPunch: true });
  });

  it('正在取位置：不能点，写「正在获取定位…」', () => {
    expect(fenceView(group(), { state: 'locating' })).toMatchObject({ gate: 'locating', canPunch: false, title: '正在获取定位…' });
    expect(fenceView(group(), { state: 'idle' }).canPunch).toBe(false);
  });

  it('取不到：置灰写原因；拒绝授权的给「去打开定位」', () => {
    expect(fenceView(group(), { state: 'failed', why: 'denied' })).toMatchObject({ gate: 'failed', canPunch: false, title: '获取定位失败，请检查手机定位权限', needSetting: true, tone: 'error' });
    expect(fenceView(group(), { state: 'failed', why: 'system' }).detail).toContain('设置 → 微信 → 位置');
    expect(fenceView(group(), { state: 'failed', why: 'other' }).needSetting).toBe(false);
  });

  it('范围内：可点，写覆盖到的那个打卡点和距离', () => {
    const v = fenceView(group(), ok(22.5544, 113.8836));
    expect(v).toMatchObject({ gate: 'in', canPunch: true, tone: 'ok' });
    expect(v.title).toMatch(/^在打卡点「前门」范围内 · 约 \d+ 米$/);
  });

  it('几个打卡点：在任何一个的范围里就算范围内（离前门更近但在后门的范围里也行，写覆盖到的那个）', () => {
    // 离后门约 0 米（后门范围 100 米）
    expect(fenceView(group(), ok(22.556, 113.8836)).title).toContain('「后门」');
  });

  it('范围外：置灰，写最近的打卡点、距离和范围', () => {
    const v = fenceView(group(), ok(22.5643, 113.8836));
    expect(v).toMatchObject({ gate: 'out', canPunch: false, tone: 'warn', title: '不在打卡范围内，请到达打卡点后再打卡' });
    expect(v.detail).toMatch(/^距最近的打卡点「后门」约 \d+ 米（范围 100 米）$/);
  });

  it('考勤组要定位却没设打卡点：不能打，请找人事', () => {
    expect(fenceView(group({ locations: [] }), ok(22.5543, 113.8836))).toMatchObject({ gate: 'out', canPunch: false, detail: '考勤组还没设打卡点，请找人事设打卡点' });
  });

  it('getLocation 失败的原因', () => {
    expect(fixFailure('getLocation:fail system permission denied')).toBe('system');
    expect(fixFailure('getLocation:fail privacy permission is not authorized')).toBe('system');
    expect(fixFailure('getLocation:fail auth deny')).toBe('denied');
    expect(fixFailure('getLocation:fail timeout')).toBe('other');
  });
});

describe('打卡页的「改成外勤打卡」入口', () => {
  it('小程序里打不了卡的（要刷脸、没进考勤组）不给这个入口（Codex 审查 858cb20）', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const dir = fileURLToPath(new URL('../src/pages/punch/', import.meta.url));
    const wxml = readFileSync(dir + 'index.wxml', 'utf8');
    const ts = readFileSync(dir + 'index.ts', 'utf8');
    const link = wxml.split('\n').find((l) => l.includes('bindtap="onToOutwork"'))!;
    expect(link).toContain('!view.blocked');
    expect(ts).toContain('if (!v || v.blocked) return;');
  });
});
