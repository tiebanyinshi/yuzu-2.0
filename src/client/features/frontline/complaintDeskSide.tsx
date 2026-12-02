/**
 * 客诉台账新版（ComplaintDeskPage）右栏的几块：「刚刚」、选中这一条、别的地方也能记。
 */
import { NavLink } from 'react-router';
import type { ComplaintRow } from '@shared/frontdesk-v8223';
import { cn, formatDateTime, formatTime } from '../../lib/utils';
import { Badge, Kbd } from '../../components/ui';
import { useVisit } from '../frontdesk/queries';
import { isComplaintTag, isOpen, LATE_MINUTES, lateBy, lateText, statusOf } from './complaintDeskModel';
import { FRONTLINE_PATHS } from './frontlinePaths';

export type Recent = { id: number; at: number; tone: 'ok' | 'warn' | 'error'; title: string; sub?: string; remarkId: number | null };

const toneText = { ok: 'text-ink', warn: 'text-yuzu-deep', error: 'text-clay' } as const;

/** 「刚刚」：登记、处理以后写清做了什么；最新的一条大字，下面几条小字。有一笔待确认时顶上一行点了打开处理 */
export function RecentBox({ list, pending, onPick, onPending }: { list: Recent[]; pending: string | null; onPick: (r: Recent) => void; onPending: () => void }) {
  const [top, ...rest] = list;
  return (
    <section className="min-w-0 rounded-[14px] border border-line bg-card px-4 py-3" data-testid="complaints-recent">
      <h2 className="mb-1 text-[13px] font-bold">刚刚</h2>
      {pending && (
        <button
          type="button"
          onClick={onPending}
          className="mb-2 w-full rounded-[10px] border border-yuzu bg-yuzu-soft/40 px-3 py-1.5 text-left text-[13px] font-semibold"
          data-testid="complaints-pending-line"
        >
          结果待确认：{pending}（点这里处理）
        </button>
      )}
      {top ? (
        <>
          <button type="button" onClick={() => onPick(top)} className="block w-full min-w-0 text-left" data-testid="complaints-recent-top">
            <span className="num block text-[12px] text-ink-3">{formatTime(new Date(top.at).toISOString())}</span>
            <span className={cn('block text-[15px] font-bold break-words', toneText[top.tone])}>{top.title}</span>
            {top.sub && <span className="mt-0.5 block text-[12.5px] break-words text-ink-2">{top.sub}</span>}
          </button>
          {rest.length > 0 && (
            <ul className="mt-2 min-w-0 space-y-1 border-t border-dashed border-line pt-2">
              {rest.map((r) => (
                <li key={r.id} className="min-w-0">
                  <button type="button" onClick={() => onPick(r)} className="flex w-full min-w-0 gap-1.5 text-left text-[12.5px]">
                    <span className="num shrink-0 text-ink-3">{formatTime(new Date(r.at).toISOString())}</span>
                    <span className={cn('min-w-0 truncate', toneText[r.tone])}>{r.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="text-[12.5px] text-ink-3">还没有登记、处理；做了以后这里写清做了什么。</p>
      )}
    </section>
  );
}

/** 选中这一条：客人、营业日、内容、登记、跟进或处理结果；撤下的另读来访详情显示撤下原因、谁撤的 */
export function DetailBox({ row, nowMs, canHandle, merged, compact }: { row: ComplaintRow; nowMs: number; canHandle: boolean; merged: boolean; compact: boolean }) {
  const st = statusOf(row, nowMs);
  const complaint = isComplaintTag(row.tag);
  const over = lateBy(row, nowMs);
  // 台账接口只说撤没撤下，原因和谁撤的在来访详情的备注里（选中撤下的那条才读）
  const visit = useVisit(row.removed ? row.visitId : null);
  const removed = visit.data?.remarks.find((x) => x.id === row.remarkId)?.removed ?? null;
  return (
    <section className="rounded-[14px] border border-line bg-card px-4 py-3" data-testid="complaints-detail">
      <h2 className="text-[13px] font-bold text-ink-3">选中这一条</h2>
      <p className="mt-0.5 text-[17px] font-bold" data-testid="complaints-detail-name">
        {row.tag} · 手牌 {row.tagCode}
      </p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {st.late ? (
          <span className="inline-flex h-[22px] items-center rounded-full bg-clay px-2 text-[12px] font-semibold text-paper" data-testid="complaints-detail-status">
            {st.text}
          </span>
        ) : (
          <Badge tone={st.tone}>
            <span data-testid="complaints-detail-status">{st.text}</span>
          </Badge>
        )}
        {isOpen(row) && (
          <span className="text-[12.5px] text-ink-3">
            <Kbd>Enter</Kbd> {complaint ? '处理' : '标已处理'}
            {!canHandle && '（要值班经理及以上）'}
          </span>
        )}
      </div>
      <dl className="mt-2 grid grid-cols-[4.5em_1fr] gap-x-2 gap-y-1 text-[13px]">
        <dt className="text-ink-3">客人</dt>
        <dd>
          {row.guest}
          {row.scope === 'group' && <span className="text-ink-3">（同组备注）</span>}
        </dd>
        <dt className="text-ink-3">营业日</dt>
        <dd className="num">
          {row.businessDate}
          {merged && ` · ${row.storeName}`}
          {!compact && <span className="text-ink-3"> · 来访 {row.visitNo}</span>}
        </dd>
        <dt className="text-ink-3">内容</dt>
        <dd className={cn('break-words', row.removed && 'text-ink-3 line-through')}>{row.note}</dd>
        <dt className="text-ink-3">登记</dt>
        <dd>
          {row.createdByName} · <span className="num">{formatDateTime(row.createdAt)}</span>
          {!compact && <span className="block text-[12px] text-ink-4">从哪一页记的（收银台快记、发卡台快记、台账页）暂未开放</span>}
        </dd>
        {complaint && isOpen(row) && (
          <>
            <dt className="text-ink-3">跟进</dt>
            <dd data-testid="complaints-detail-follow">
              {LATE_MINUTES} 分钟没处理标红
              {over !== null && <b className="block text-clay">{lateText(over)}</b>}
              <span className="block text-[12px] text-ink-4">派给值班经理（铃铛待办）暂未开放：先当面或电话告诉值班经理</span>
            </dd>
          </>
        )}
        {!complaint && isOpen(row) && (
          <>
            <dt className="text-ink-3">说明</dt>
            <dd>全店刷手牌能看到（点单、派钟、房态、发卡台、收银台），只管这一次；办完按 Enter 标已处理，不计时</dd>
          </>
        )}
        {row.resolved && (
          <>
            <dt className="text-ink-3">处理</dt>
            <dd data-testid="complaints-detail-resolved">
              <span className="break-words">{row.resolved.note}</span>
              <span className="block text-[12px] text-ink-3">
                {row.resolved.byName} · <span className="num">{formatDateTime(row.resolved.at)}</span>
              </span>
            </dd>
            <dt className="text-ink-3">回执</dt>
            <dd className="text-[12.5px] text-ink-4">处理结果通知登记的人暂未开放</dd>
          </>
        )}
        {row.removed && (
          <>
            <dt className="text-ink-3">撤下</dt>
            <dd data-testid="complaints-detail-removed">
              {removed ? (
                <>
                  <span className="break-words">{removed.reason}</span>
                  <span className="block text-[12px] text-ink-3">
                    {removed.byName} · <span className="num">{formatDateTime(removed.at)}</span>
                  </span>
                </>
              ) : visit.isError ? (
                <span className="text-ink-3">原因没取到（要「查看在店手牌与手牌账单」权限）</span>
              ) : (
                <span className="text-ink-3">正在读撤下原因…</span>
              )}
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

/** 别的地方也能记：收银台 /客诉 /关照、发卡台 F3 快记，都写进这一本台账 */
export function ElsewhereBox() {
  return (
    <section className="rounded-[14px] border border-line bg-card px-4 py-3 text-[12.5px] text-ink-2" data-testid="complaints-elsewhere">
      <h2 className="mb-1 text-[13px] font-bold text-ink">别的地方也能记 · 同一本台账</h2>
      <ul className="grid gap-1">
        <li>
          <NavLink to={FRONTLINE_PATHS.cashier} className="font-semibold text-ink underline-offset-2 hover:underline">
            收银台
          </NavLink>
          ：选中手牌敲 <Kbd>/客诉</Kbd> 或 <Kbd>/关照</Kbd>，写一句回车
        </li>
        <li>
          <NavLink to={FRONTLINE_PATHS.frontdesk} className="font-semibold text-ink underline-offset-2 hover:underline">
            发卡台
          </NavLink>
          ：<Kbd>F3</Kbd> 快记 → 牌号 → 哪一种 → 内容
        </li>
        <li>
          这一页 <Kbd>F2</Kbd>：在店的客人直接记；客人走了的，列这张牌今天结过账的几次来访，选一次补记
        </li>
        <li>客诉 {LATE_MINUTES} 分钟没处理标红；特殊关照不计时，全店刷手牌看得到</li>
      </ul>
    </section>
  );
}
