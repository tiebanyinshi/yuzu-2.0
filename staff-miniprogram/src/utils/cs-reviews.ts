// 差评公示（员工小程序，docs/CS_REVIEWS.md）：
//   · 走员工小程序端口白名单直通 /api/staffmp/cs-reviews/*；
//   · 部门负责人整改回复走「结果待确认」（pending.ts 的 cs_review_reply），带 UUID 幂等操作编号；
//   · 附件短时展示地址在客户端缓存 7 分钟（服务端有效期 10 分钟），避免 20 秒轮询反复重签引起图片闪烁或限流。

import type {
  CsActivity,
  CsDepartment,
  CsDeptTrack,
  CsImage,
  CsMe,
  CsRankRange,
  CsRanking,
  CsReviewDetail,
  CsReviewPage,
  CsReviewRow,
  CsSeenAction,
  CsStats,
  CsStatus,
} from '../../../src/shared/cs-reviews';
import type { StaffMpMediaLink } from '../../../src/shared/staffmp';
import { absoluteUrl, call, isApiError } from './api';
import type { PendingOp } from './pending';
import { uuid } from './uuid';

export const CS_STATUS_TEXT: Record<CsStatus, string> = {
  pending: '待部门回复',
  checking: '已核实',
  rectifying: '整改中',
  closed: '已闭环',
};

export const CS_EVENT_TEXT: Record<string, string> = {
  submit: '登记差评',
  review: '对客回复',
  forward: '转发抄送',
  reply: '部门回复',
  edit: '修改差评',
};

export const CS_RANK_LABELS: Record<CsRankRange, string> = {
  week: '近 7 天',
  month: '近一个月',
  all: '全部',
};

export const CS_CLOSED_MESSAGE = '差评公示应用当前已关闭，如需使用请联系管理员在 WCP 应用工作台重新开启。';

export type CsMsgTone = 'danger' | 'warn' | 'info' | 'success' | 'neutral';

export interface CsMessageStatus {
  label: string;
  tone: CsMsgTone;
}

/** 是否因为应用总开关关闭而被拒绝 */
export function isCsClosedError(err: unknown): boolean {
  return isApiError(err) && err.code === 'CS_REVIEWS_CLOSED';
}

/** 差评涉及部门的展示名（多部门按顿号拼接） */
export function csDeptNames(row: Pick<CsReviewRow, 'deptName' | 'departments'>): string {
  if (row.departments && row.departments.length) return row.departments.map((d) => d.name).join('、');
  return row.deptName;
}

/** 一条差评的消息与部门回复状态徽章（多部门下准确区分「待你部门回复」「部分已回复」「待大客户审核」） */
export function csMessageStatus(
  row: Pick<CsReviewRow, 'status' | 'needsReply' | 'replyOverdue' | 'replyToCheck' | 'overdue'> & { myNeedsReply?: boolean },
): CsMessageStatus {
  if (row.status === 'closed') return { label: '已闭环', tone: 'success' };
  if (row.replyOverdue) return { label: '超时未回复', tone: 'danger' };
  if (row.myNeedsReply) return { label: '待你部门回复', tone: 'warn' };
  if (!row.needsReply && row.replyToCheck) return { label: '已回复 · 待大客户审核', tone: 'info' };
  if (row.needsReply && row.replyToCheck) return { label: '部分已回复 · 待部门回复', tone: 'warn' };
  if (row.needsReply) return { label: '待部门回复', tone: 'warn' };
  if (row.overdue) return { label: '超 48 小时未闭环', tone: 'danger' };
  return { label: CS_STATUS_TEXT[row.status] || row.status, tone: 'neutral' };
}

/** 多部门独立查看与部门回复留痕摘要（用于公示列表卡片） */
export function csDeptTrackSummary(row: Pick<CsReviewRow, 'deptTracks' | 'headCcs' | 'headCc'>): string {
  const tracks: readonly CsDeptTrack[] = row.deptTracks && row.deptTracks.length ? row.deptTracks : [];
  if (tracks.length > 1) {
    const responders = tracks.filter((t) => t.hasResponder ?? t.hasHead);
    if (!responders.length) return '涉及部门均暂无回复人';
    const readN = responders.filter((t) => !!t.readAt).length;
    const replyN = responders.filter((t) => !!t.repliedAt).length;
    return `多部门留痕 · 查看 ${readN}/${responders.length} · 回复 ${replyN}/${responders.length}`;
  }
  if (tracks.length === 1) {
    const t = tracks[0]!;
    if (!(t.hasResponder ?? t.hasHead)) return '部门暂无负责人';
    const who = t.hasHead ? `负责人 ${t.headName}` : `抄送 ${t.ccStaffCount || 0} 位员工`;
    return `${who} · ${t.readAt ? '已查看' : '未查看'} · ${t.repliedAt ? '已回复' : '待回复'}`;
  }
  const ccs = row.headCcs && row.headCcs.length ? row.headCcs : [];
  if (ccs.length) {
    const readN = ccs.filter((c) => !!c.readAt).length;
    return `负责人抄送 ${readN}/${ccs.length} 已读`;
  }
  if (row.headCc) {
    return row.headCc.hasHead ? `抄送 ${row.headCc.name} · ${row.headCc.readAt ? '已读' : '未读'}` : '部门暂无负责人';
  }
  return '';
}

/** 构造部门回复的幂等写操作（走 pending.ts 结果待确认；支持勾选涉及部门员工抄送回大客户部） */
export function buildCsReplyOp(
  staffId: number,
  reviewId: number,
  note: string,
  planDate: string | null,
  imageIds: number[],
  mentionStaffIds: number[] = [],
): PendingOp {
  const cleanNote = note.trim();
  const clientKey = uuid();
  return {
    staffId,
    kind: 'cs_review_reply',
    ref: reviewId,
    key: clientKey,
    path: `/cs-reviews/${reviewId}/reply`,
    body: {
      clientKey,
      note: cleanNote,
      planDate: planDate || null,
      imageIds,
      mentionStaffIds,
    },
    at: Date.now(),
    label: `部门回复「${cleanNote.slice(0, 12)}${cleanNote.length > 12 ? '…' : ''}」`,
  };
}

/** 查询当前员工在差评公示的身份、待回复数、未读通知数、未确认强制提醒与开关状态 */
export function loadCsMe(): Promise<CsMe> {
  return call<CsMe>('GET', '/cs-reviews/me');
}

export function loadCsDepartments(): Promise<CsDepartment[]> {
  return call<CsDepartment[]>('GET', '/cs-reviews/departments');
}

export function loadCsStats(): Promise<CsStats> {
  return call<CsStats>('GET', '/cs-reviews/stats');
}

export function loadCsRanking(range: CsRankRange): Promise<CsRanking> {
  return call<CsRanking>('GET', `/cs-reviews/ranking?range=${range}`);
}

export function loadCsActivity(limit = 30): Promise<CsActivity[]> {
  return call<CsActivity[]>('GET', `/cs-reviews/activity?limit=${limit}`);
}

export interface CsListQuery {
  dept?: string;
  depts?: readonly string[];
  mine?: boolean;
  onlyPendingReply?: boolean;
  status?: string;
  q?: string;
  before?: string;
  limit?: number;
}

export function loadCsList(query: CsListQuery = {}): Promise<CsReviewPage> {
  const pairs: string[] = [`limit=${query.limit || 50}`];
  if (query.dept) pairs.push(`dept=${encodeURIComponent(query.dept)}`);
  else if (query.depts && query.depts.length) pairs.push(`depts=${encodeURIComponent(query.depts.join(','))}`);
  if (query.mine) pairs.push('mine=1');
  if (query.onlyPendingReply) pairs.push('onlyPendingReply=1');
  if (query.status) pairs.push(`status=${encodeURIComponent(query.status)}`);
  if (query.q && query.q.trim()) pairs.push(`q=${encodeURIComponent(query.q.trim())}`);
  if (query.before) pairs.push(`before=${encodeURIComponent(query.before)}`);
  return call<CsReviewPage>('GET', `/cs-reviews?${pairs.join('&')}`);
}

/** 按「我的部门 / 全店」与「仅看待整改回复」本地辅助筛选（服务端已支持 mine/depts/onlyPendingReply，此函数供兼容与单测） */
export function filterCsRows(
  rows: readonly CsReviewRow[],
  opts: { mineDepts?: readonly string[]; onlyMine?: boolean; onlyPendingReply?: boolean },
): CsReviewRow[] {
  let out = rows.slice();
  if (opts.onlyMine && opts.mineDepts && opts.mineDepts.length) {
    const mine = new Set(opts.mineDepts);
    out = out.filter((r) => {
      const keys = r.departments && r.departments.length ? r.departments.map((d) => d.key) : [r.deptKey];
      return keys.some((k) => mine.has(k));
    });
  }
  if (opts.onlyPendingReply) {
    out = out.filter((r) => r.status !== 'closed' && (typeof r.myNeedsReply === 'boolean' ? r.myNeedsReply : r.needsReply));
  }
  return out;
}

export function loadCsDetail(id: number): Promise<CsReviewDetail> {
  return call<CsReviewDetail>('GET', `/cs-reviews/${id}`);
}

export function markCsSeen(id: number, opts: { sendId?: number; action?: CsSeenAction } = {}): Promise<{ marked: number }> {
  const body: { sendId?: number; action?: CsSeenAction } = {};
  if (opts.sendId) body.sendId = opts.sendId;
  if (opts.action) body.action = opts.action;
  return call<{ marked: number }>('POST', `/cs-reviews/${id}/seen`, body);
}

export interface CsSignedImage {
  id: number;
  thumb: string;
  full: string;
}

/** 签名展示地址本地内存缓存（7 分钟，短于服务端 10 分钟票据 TTL，账号切换或退出时自动清空） */
const MEDIA_CACHE_TTL_MS = 7 * 60 * 1000;
const mediaCache = new Map<string, { value: CsSignedImage; expiresAt: number }>();

export function clearCsMediaCache(): void {
  mediaCache.clear();
}

/** 把差评/评查/整改附件换成本次会话的短时展示地址（<image> 不能带 Authorization 头） */
export async function signCsImages(list: readonly CsImage[]): Promise<CsSignedImage[]> {
  const out: CsSignedImage[] = [];
  const now = Date.now();
  for (const img of list) {
    const cacheKey = `${img.id}:${img.thumbUrl ? '1' : '0'}`;
    const hit = mediaCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      out.push(hit.value);
      continue;
    }
    try {
      const thumbLink = await call<StaffMpMediaLink>('POST', '/media', { kind: img.thumbUrl ? 'thumb' : 'attachment', id: img.id });
      const fullLink = img.thumbUrl ? await call<StaffMpMediaLink>('POST', '/media', { kind: 'attachment', id: img.id }) : thumbLink;
      const signed: CsSignedImage = { id: img.id, thumb: absoluteUrl(thumbLink.url), full: absoluteUrl(fullLink.url) };
      mediaCache.set(cacheKey, { value: signed, expiresAt: Date.now() + MEDIA_CACHE_TTL_MS });
      out.push(signed);
    } catch {
      // 单张图片签地址失败不挡整页显示
    }
  }
  return out;
}
