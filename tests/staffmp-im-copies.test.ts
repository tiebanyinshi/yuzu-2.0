// 员工小程序 1.17.0：引用回复照抄的几样（小程序只能 import type 主线 src/shared）与 src/shared/oa-im.ts 一模一样。
// 拦的缺陷：主线以后改了「原消息已撤回」的字样、摘要长度或撤回后换摘要的规则而小程序没跟，两边显示的不一样。纯计算，不引 helpers。

import { describe, expect, it } from 'vitest';
import { IM_REPLY_PREVIEW_MAX, IM_REPLY_REVOKED, withRevoked, type ImMessage } from '../src/shared/oa-im';
import * as mp from '../staff-miniprogram/src/utils/im-reply';

describe('员工小程序：引用回复照抄的与主线一样', () => {
  it('常量一样', () => {
    expect(mp.IM_REPLY_REVOKED).toBe(IM_REPLY_REVOKED);
    expect(mp.IM_REPLY_PREVIEW_MAX).toBe(IM_REPLY_PREVIEW_MAX);
  });
  it('撤回以后换摘要：结果一样', () => {
    const list = [
      { reply: { id: 3, senderName: '大卫', preview: '今晚谁值班' } },
      { reply: { id: 4, senderName: '阿丽', preview: '好' } },
      { reply: null },
      { reply: { id: 3, senderName: '大卫', preview: IM_REPLY_REVOKED } },
    ] as Pick<ImMessage, 'reply'>[];
    for (const ids of [[], [3], [3, 4], [9]]) expect(mp.withRevoked(list, ids)).toEqual(withRevoked(list, ids));
  });
});
