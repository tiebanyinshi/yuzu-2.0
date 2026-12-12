// 团队接待（8.3.38）新建预订、批量导入、负责人签字、结束接待与取消（1206-02，Codex #274）的「结果待确认」（Codex 审查 c9f0843，AGENTS.md 开发约定）：
// 记录与重提的做法在 lib/localOps.ts（员工培训、汤崎学堂共用）：发以前把原编号与原请求存进本机并读回核对，存不了就不发；
// 没收到结果的在发卡台「团队」页签与「团队预订」页上方列出来，只能原样重提——几处都带操作编号，
// 服务端按原请求的摘要核对，原样重提返回第一次的结果，内容不同的拒绝。
// 前台电脑多人轮流用：记录带经办人，只列、只重提本人的（服务端也只认原经办人重提）。
// 本机存储谁都能改（Codex 安全审查 a03730e）：只认下面几种请求的封闭格式（地址、方法、字段都对得上，操作编号就是记录的编号），
// 别的记录不列、不发；列表上显示的说明按请求内容重新生成，不用存着的 summary。

import { useCallback, useMemo } from 'react';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGN_URL = /^\/api\/group-bookings\/([1-9]\d{0,17})\/signatures$/;
const CLOSE_URL = /^\/api\/group-bookings\/([1-9]\d{0,17})\/close$/;
// 每人成交价、保底人数、附加优惠（店主 2026-12-11，TD2 / TD3 / TD6 / TD11）
const CREATE_FIELDS = new Set([
  'clientKey',
  'source',
  'businessDate',
  'teamName',
  'leaderName',
  'leaderPhone',
  'expectedCount',
  'packageId',
  'payMode',
  'specialRequirements',
  'dealPriceCents',
  'minCount',
  'extras',
]);
const IMPORT_ROW_FIELDS = new Set(['businessDate', 'teamName', 'leaderName', 'leaderPhone', 'expectedCount', 'packageCode', 'specialRequirements', 'dealPriceCents', 'minCount']);
const SIGN_FIELDS = new Set(['clientKey', 'signerName', 'path', 'width', 'height']);
const CLOSE_FIELDS = new Set(['clientKey', 'action', 'reason']);

type Body = Record<string, unknown>;
const isBody = (x: unknown): x is Body => typeof x === 'object' && x !== null && !Array.isArray(x);
const only = (b: Body, fields: Set<string>) => Object.keys(b).every((k) => fields.has(k));
const text = (x: unknown, max: number) => typeof x === 'string' && x.length <= max;
const count = (x: unknown) => Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 10_000;

/** 认得的团队接待请求，返回列表上显示的说明（按内容生成）；认不得的返回 null */
export function groupOpLabel(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): string | null {
  const b = op.body;
  if (op.method !== 'POST' || !UUID.test(op.key) || !isBody(b) || b.clientKey !== op.key) return null;
  if (op.url === '/api/group-bookings') {
    if (!only(b, CREATE_FIELDS) || (b.source !== 'walkin' && b.source !== 'butler')) return null;
    if (!text(b.teamName, 32) || !text(b.businessDate, 10) || !count(b.expectedCount)) return null;
    return `${b.source === 'walkin' ? '现场新建团队' : '新建团队预订'}「${b.teamName}」（${b.businessDate}，${b.expectedCount} 人）`;
  }
  if (op.url === '/api/group-bookings/import') {
    if (!only(b, new Set(['clientKey', 'rows'])) || !Array.isArray(b.rows) || b.rows.length < 1 || b.rows.length > 200) return null;
    if (!b.rows.every((r) => isBody(r) && only(r, IMPORT_ROW_FIELDS))) return null;
    const names = [...new Set((b.rows as Body[]).map((r) => (typeof r.teamName === 'string' ? r.teamName : '')))].filter(Boolean);
    return `导入 ${b.rows.length} 张团队预订（${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}）`;
  }
  const sign = SIGN_URL.exec(op.url);
  if (sign) {
    if (!only(b, SIGN_FIELDS) || !text(b.signerName, 16) || typeof b.path !== 'string') return null;
    return `负责人「${b.signerName}」签字（团队预订 #${sign[1]}）`;
  }
  // 结束接待 / 取消预订（1206-02）：结束不带原因；取消要带原因（至少 2 个字，服务端同样核对）
  const close = CLOSE_URL.exec(op.url);
  if (close) {
    if (!only(b, CLOSE_FIELDS)) return null;
    if (b.action === 'complete' && b.reason === undefined) return `结束团队接待（团队预订 #${close[1]}）`;
    if (b.action === 'cancel' && text(b.reason, 100) && (b.reason as string).trim().length >= 2) return `取消团队预订 #${close[1]}（${b.reason as string}）`;
    return null;
  }
  return null;
}

/** 结束接待 / 取消预订的一笔（1206-02）：每点一次一个新编号——都是终态，重复办按办好了算，上一次没收到结果的那条在页面上方原样重提核对 */
export function closeOp(bookingId: number, teamName: string, action: 'complete' | 'cancel', reason?: string): Omit<LocalOp, 'createdAt' | 'staffId'> {
  const key = uuid();
  return {
    key,
    method: 'POST',
    url: `/api/group-bookings/${bookingId}/close`,
    body: action === 'cancel' ? { clientKey: key, action, reason: (reason ?? '').trim() } : { clientKey: key, action },
    summary: `${action === 'cancel' ? '取消团队预订' : '结束团队接待'}「${teamName}」`,
  };
}

// 重提时服务端说「正在保存」（第一次的还没提交完）：不能断定结果，记录留着，过一会儿再原样重提就返回原来那一笔
const ops = createLocalOps('yuzu.groupOps.v1', { stillRunning: ['IN_PROGRESS'], accept: (op) => groupOpLabel(op) !== null });
type GroupOpInput = Omit<LocalOp, 'createdAt' | 'staffId'>;

/** 本人没确认的团队接待操作（认不得的记录不列） */
export function useGroupOps(): LocalOp[] {
  const me = useSession().staff.id;
  const all = ops.useOps();
  return useMemo(() => all.filter((op) => op.staffId === me), [all, me]);
}

/** 发一次团队接待的写操作（新的或原样重提），记录带上现在登录的人；认不得的请求不发 */
export function useGroupOp() {
  const me = useSession().staff.id;
  return useCallback(<T = unknown>(op: GroupOpInput) => ops.send<T>({ ...op, staffId: me }), [me]);
}
