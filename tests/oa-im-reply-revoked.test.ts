// 引用回复的撤回（CH5，docs/OA.md 第 17.1 节）：聊天页已经显示的回复，被引用的那条撤回以后摘要换成「原消息已撤回」，不再露出原文。
// 拦的缺陷：撤回只改了原消息本身，引用里的摘要照旧显示原文，直到重新进页面（Codex 审查 5a07917，PR #261）。纯函数，不连库。
import { describe, expect, it } from 'vitest';
import { IM_REPLY_REVOKED, withRevoked, type ImReplyRef } from '../src/shared/oa-im';

const msg = (id: number, reply: ImReplyRef | null) => ({ id, reply });

describe('withRevoked', () => {
  it('引用了撤回那条的换成「原消息已撤回」，别的不动（同一个对象）', () => {
    const a = msg(2, { id: 1, senderName: '甲', preview: '原文' });
    const b = msg(3, { id: 9, senderName: '乙', preview: '别的' });
    const c = msg(4, null);
    const out = withRevoked([a, b, c], [1]);
    expect(out[0]!.reply).toEqual({ id: 1, senderName: '甲', preview: IM_REPLY_REVOKED });
    expect(out[1]).toBe(b);
    expect(out[2]).toBe(c);
    expect(a.reply!.preview).toBe('原文');
  });

  it('没有撤回的原样返回；已经换过的不再换', () => {
    const xs = [msg(2, { id: 1, senderName: '甲', preview: IM_REPLY_REVOKED })];
    expect(withRevoked(xs, [])).toBe(xs);
    expect(withRevoked(xs, [1])[0]).toBe(xs[0]);
  });
});
