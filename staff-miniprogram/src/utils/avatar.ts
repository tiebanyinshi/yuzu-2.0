// 头像（员工小程序 1.17.0，店主 2026-12-06 CH1，主线 #261）：门店系统给的 avatarUrl 是附件地址（/api/oa/attachments/:id/thumb，
// 经员工小程序端口可能已改写成 /api/staffmp/oa/…），<image> 带不了令牌，要先换成短时地址（POST /media，和聊天里的图片一样）。
// 同一个头像只换一次，快过期了再换；换不到的页面照旧画名字第一个字。

import type { StaffMpMediaLink } from '../../../src/shared/staffmp';
import { absoluteUrl, call } from './api';

/** avatarUrl → 要换哪个附件（不是附件地址的为 null） */
export function avatarRef(url: string | null | undefined): { kind: 'thumb' | 'attachment'; id: number } | null {
  if (!url) return null;
  const m = /\/oa\/attachments\/(\d+)(\/thumb)?(?:\?.*)?$/.exec(url);
  if (!m) return null;
  return { kind: m[2] ? 'thumb' : 'attachment', id: Number(m[1]) };
}

const links: Record<string, { url: string; expiresAt: number }> = {};
const waiting: Record<string, Promise<string>> = {};

/** 已经换好、还没过期的短时地址（没有的为空） */
export function avatarNow(url: string | null | undefined, now: number = Date.now()): string {
  const hit = url ? links[url] : undefined;
  return hit && hit.expiresAt > now + 30000 ? hit.url : '';
}

/** 换一个头像的短时地址（同时只发一个；换不到的为空） */
export async function avatarLink(url: string | null | undefined): Promise<string> {
  const ready = avatarNow(url);
  if (ready || !url) return ready;
  const ref = avatarRef(url);
  if (!ref) return '';
  if (!waiting[url]) {
    waiting[url] = call<StaffMpMediaLink>('POST', '/media', ref)
      .then((link) => {
        const out = absoluteUrl(link.url);
        links[url] = { url: out, expiresAt: Date.parse(link.expiresAt) || Date.now() + 5 * 60000 };
        return out;
      })
      .catch(() => '')
      .finally(() => {
        delete waiting[url];
      });
  }
  return waiting[url]!;
}

/** 一批头像一起换（按出现顺序，最多 limit 个）；换好一个回调一次 */
export async function loadAvatars(urls: readonly (string | null | undefined)[], onReady: (url: string, link: string) => void, limit = 40): Promise<void> {
  const todo = urls.filter((u, i): u is string => !!u && urls.indexOf(u) === i && !avatarNow(u)).slice(0, limit);
  for (const u of todo) {
    const link = await avatarLink(u);
    if (link) onReady(u, link);
  }
}

/** 换了自己的头像以后：旧的不再用 */
export function forgetAvatar(url: string | null | undefined): void {
  if (url) delete links[url];
}
