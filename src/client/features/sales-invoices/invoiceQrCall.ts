// 结账单开票码扫码页（8.3.35 I20）的请求：不用登录，不走 lib/api 的登录态与自动重发。
// 没收到结果（断网、服务器出错、回了状态但内容没收全）的写请求抛 Uncertain，页面留着原请求、只能原样重提（Codex #170）。

import { ApiError, isRejected } from '../../lib/api';

/** 没收到结果：断网、服务器出错（这一次可能已经生效） */
export class Uncertain extends Error {}

interface ErrorBody {
  error?: { code?: string; message?: string };
}

export async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } });
  } catch {
    if (init?.method === 'POST') throw new Uncertain('网络断了，没收到结果');
    throw new Error('网络不通，请稍后再试');
  }
  let body: ErrorBody | null = null;
  try {
    body = (await res.json()) as ErrorBody | null;
  } catch {
    // 回了 2xx、内容没收全（手机网络在这时断了）：写请求已经生效，按没收到结果处理、留着原请求；读请求报网络不通，不当成没有数据。
    // 不是 2xx 的照下面按状态分：写请求服务器出错的也是没收到结果
    if (res.ok) {
      if (init?.method === 'POST') throw new Uncertain('网络断了，没收到完整的结果');
      throw new Error('网络不通，请稍后再试');
    }
  }
  if (res.ok) return body as T;
  const error = new ApiError(res.status, body?.error?.code ?? 'HTTP_ERROR', body?.error?.message ?? `出错了（${res.status}），请稍后再试`);
  // 写请求服务器出错（不是明确拒绝的）：这一次可能已经生效
  if (init?.method === 'POST' && !isRejected(error)) throw new Uncertain('服务器出错，没收到结果');
  throw error;
}
