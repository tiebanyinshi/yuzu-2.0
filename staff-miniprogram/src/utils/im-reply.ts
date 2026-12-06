// 引用回复（员工小程序 1.17.0，店主 2026-12-06 CH5，主线 #261）。纯函数、不碰 wx：根目录 tests/staffmp-im-copies.test.ts 直接引它，
// 核对照抄的几样与 src/shared/oa-im.ts 一模一样（小程序只能 import type 主线 src/shared）。

import type { ImMessage } from '../../../src/shared/oa-im';

/** 照抄 src/shared/oa-im.ts 的 IM_REPLY_REVOKED、IM_REPLY_PREVIEW_MAX（小程序只能 import type 主线 src/shared），根目录 tests/staffmp-im-copies.test.ts 核对 */
export const IM_REPLY_REVOKED = '原消息已撤回';
export const IM_REPLY_PREVIEW_MAX = 60;

/** 照抄 src/shared/oa-im.ts 的 withRevoked：撤回以后，引用了这几条的回复把摘要换成「原消息已撤回」；没变的原样返回同一个对象 */
export function withRevoked<T extends Pick<ImMessage, 'reply'>>(messages: T[], revokedIds: readonly number[]): T[] {
  if (!revokedIds.length) return messages;
  return messages.map((x) => (x.reply && revokedIds.includes(x.reply.id) && x.reply.preview !== IM_REPLY_REVOKED ? { ...x, reply: { ...x.reply, preview: IM_REPLY_REVOKED } } : x));
}

/** 输入框上面「引用：某某：……」那一条的摘要（图片、文件写 [图片] / [文件] 文件名） */
export function replyDraftOf(m: Pick<ImMessage, 'id' | 'senderName' | 'kind' | 'body' | 'attachment'>): { id: number; senderName: string; preview: string } {
  const raw = m.kind === 'image' ? '[图片]' : m.kind === 'file' ? `[文件] ${m.attachment ? m.attachment.fileName : ''}` : m.body.replace(/\s+/g, ' ').trim();
  const chars = [...raw];
  return { id: m.id, senderName: m.senderName, preview: chars.length > IM_REPLY_PREVIEW_MAX ? `${chars.slice(0, IM_REPLY_PREVIEW_MAX).join('')}…` : raw };
}
