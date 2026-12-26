// 对客按摩电视的配对（店主 2026-12-23，docs/ROOM_TERMINAL.md 第 11 节）：电视领号 → 后台输入终端号选位置绑定。用例共用。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import type { GuestMassageMode } from '../src/shared/guest-massage';
import type { GuestMassageDeviceState } from '../src/shared/guest-massage-device';

export const GM_DEVICE_COOKIE = 'yuzu_gm_device';
export const GM_DEVICE_URL = '/api/room-terminal/guest-massage/device';

/** 电视领号：返回这只 APK 的 Cookie（只有设备钥匙）与电视上显示的终端号 */
export async function enrollTv(app: FastifyInstance, mode: GuestMassageMode, cookie?: string, ip = '172.10.0.6') {
  const res = await app.inject({ method: 'POST', url: `${GM_DEVICE_URL}/enroll`, headers: cookie ? { cookie } : {}, payload: { mode }, remoteAddress: ip });
  expect(res.statusCode, res.body).toBe(200);
  const c = res.cookies.find((x) => x.name === GM_DEVICE_COOKIE);
  const state = res.json() as GuestMassageDeviceState;
  return { cookie: c ? `${GM_DEVICE_COOKIE}=${c.value}` : (cookie ?? ''), state, setCookie: c };
}

/** 领号并由后台（admin 这个登录）绑到 spaceId：返回这只 APK 以后请求用的 Cookie */
export async function pairTv(app: FastifyInstance, admin: string, mode: GuestMassageMode, spaceId: number) {
  const tv = await enrollTv(app, mode);
  expect(tv.state.state).toBe('pending');
  const code = tv.state.state === 'pending' ? tv.state.code : '';
  const res = await app.inject({ method: 'POST', url: '/api/guest-massage/devices/bind', headers: { cookie: admin }, payload: { clientKey: randomUUID(), code, spaceId } });
  expect(res.statusCode, res.body).toBe(200);
  return tv.cookie;
}
