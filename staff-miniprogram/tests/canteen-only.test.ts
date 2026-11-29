// 过渡期用柚子饭堂账号登录（src/utils/canteen-only.ts，docs/ACCOUNT_UNIFY.md 第 4 节）：饭堂身份的提示、登录以后的说明。

import { describe, expect, it } from 'vitest';
import type { StaffMpLoginReply, StaffMpMe } from '../../src/shared/staffmp';
import { canteenOnlyNote, isCanteenOnly, loginNotice } from '../src/utils/canteen-only';

const me = (over: Partial<StaffMpMe> = {}): StaffMpMe => ({
  staff: { id: 7, username: 'axin', displayName: '阿新', positionTitle: null, department: null, empNo: null },
  store: { id: 1, name: '汤崎' },
  mustChangePassword: false,
  needsPosition: false,
  wechatBound: false,
  entries: ['punch', 'canteen'],
  today: '2026-11-29',
  build: { version: '8.2.30', commit: '', instance: 'demo' },
  ...over,
});
const reply = (m: StaffMpMe, viaCanteen?: StaffMpLoginReply['viaCanteen']): StaffMpLoginReply => ({ token: 't', me: m, bound: false, bindError: null, ...(viaCanteen ? { viaCanteen } : {}) });

describe('饭堂身份', () => {
  it('WCP 账号登录的不是饭堂身份，没有提示', () => {
    expect(isCanteenOnly(me())).toBe(false);
    expect(isCanteenOnly(null)).toBe(false);
    expect(canteenOnlyNote(me())).toBe('');
  });

  it('没对上的：等人事开 WCP 账号；对上了的：用 WCP 账号登录或者把饭堂密码改够', () => {
    const a = me({ staff: { ...me().staff, id: -3 }, entries: ['canteen'], canteenOnly: { linked: false } });
    expect(isCanteenOnly(a)).toBe(true);
    expect(canteenOnlyNote(a)).toContain('人事给你开好 WCP 账号');
    expect(canteenOnlyNote(me({ canteenOnly: { linked: true } }))).toContain('至少 8 位');
  });
});

describe('登录以后的说明', () => {
  it('平常用 WCP 账号登录：不弹', () => {
    expect(loginNotice(reply(me()))).toBeNull();
  });

  it('饭堂密码变成了 WCP 密码：告诉他 WCP 账号是哪个、密码就是这个', () => {
    expect(loginNotice(reply(me(), { username: 'axin', adopted: true }))).toEqual({ title: '以后用 WCP 账号登录', content: expect.stringContaining('「axin」，密码就是刚才输的这个') });
  });

  it('饭堂密码不够、要先改密码：说「现在的密码」填饭堂密码', () => {
    const n = loginNotice(reply(me({ mustChangePassword: true }), { username: 'agai', adopted: false }));
    expect(n?.title).toBe('先设一个新密码');
    expect(n?.content).toContain('「现在的密码」填刚才的饭堂密码');
  });

  it('已经有 WCP 密码：以后用 WCP 账号和它的密码', () => {
    expect(loginNotice(reply(me(), { username: 'aqiang', adopted: false }))?.content).toContain('「aqiang」。以后请用它和 WCP 的密码登录');
  });

  it('只给了饭堂身份：说只能用吃饭和巡场', () => {
    const n = loginNotice(reply(me({ canteenOnly: { linked: false } })));
    expect(n?.title).toBe('只能用吃饭和巡场');
  });
});
