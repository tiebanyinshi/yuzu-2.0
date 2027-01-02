/**
 * 前端线第三波：休闲娱乐新版的台位卡片与右栏几块（只管显示；动作都在 LeisureDeskPage 里，按钮等于按对应的键）。
 * 右栏常驻：「刚刚」、选中的这一台、今天结束的、这一页的规矩（照 demo，不弹窗）。
 */
import type { ReactNode } from 'react';
import { NETCAFE_INDICATORS } from '@shared/netcafe-monitor';
import type { RoomCard } from '@shared/room-center';
import { formatYuan } from '@shared/money';
import { PLAY_PASS_RULE_TEXTS } from '@shared/play-pass';
import { durationText, pricingText, usageEstimate, usageMinutes, type UsageDetail } from '@shared/usages';
import { keyed } from '../../lib/keysMode';
import { cn, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { HeldMark } from '../../components/RecordHold';
import { recentTone, RecentEmpty, RecentText, RulesBox, SIDE_BOX, SideActs, SideRow } from './deskSideParts';
import { STATUS_META, StatusChip } from './roomStatus';
import { bookedSoon, closedFormula, closeKindText, extraSteps, formulaAt, noFeeText, playedText, pricePlanSay, stationTypeText, type DeskStatus, type Space } from './leisureDeskModel';

/** 矮屏（1280×720 这种）把「选中的这一台」收紧：使用单号、算式、长句藏起来，给「今天结束的」留地方（照 demo） */
const TALL_ONLY = '[@media(max-height:820px)]:hidden';
const SHORT_ONLY = 'hidden [@media(max-height:820px)]:inline';

/** 维修：灰色斜纹底（底色照房态的维修色；room-* 四色只给房态的几个文件用，tests/room-colors.test.ts） */
const STRIPES = 'bg-[repeating-linear-gradient(135deg,transparent_0_10px,color-mix(in_srgb,var(--color-ink-4)_14%,transparent)_10px_20px)]';

export function statusOf(s: Space, room: RoomCard | undefined): DeskStatus {
  if (s.usage || s.transfer) return 'in_use';
  if (room?.maintenance || room?.status === 'maintenance') return 'maintenance';
  if (room?.status === 'dirty') return 'dirty';
  if (room?.status === 'inspect') return 'inspect';
  return 'free';
}

/**
 * 一台的卡片：台号、在用的手牌、已用多久、加钟几次、现在结多少；空闲的写「可开台」，待清的写「可开台 · 还没收拾」，维修的写原因。
 * 店主 2026-12-10：照房态卡片的排法（RoomCard）——第一行台号（加粗、大一点）+ 几位 / 几人，第二行只写台的类型（店主 2026-12-12，stationTypeText），状态在右下角
 */
export function SpaceCard({
  space: s,
  room,
  busy,
  now,
  selected,
  just,
  onPick,
}: {
  space: Space;
  room: RoomCard | undefined;
  busy?: string;
  now: number;
  selected: boolean;
  just: boolean;
  onPick: () => void;
}) {
  const st = statusOf(s, room);
  const machine = s.machine && NETCAFE_INDICATORS[s.machine];
  const u = s.usage;
  const minutes = u ? usageMinutes(u, now) : 0;
  // JG59：照价格表开的台照快照（服务端算好的应收），不看规则页的计费
  const p = u?.price ? null : (u?.pricing ?? s.pricing);
  const soon = !u && bookedSoon(room, now);
  const people = u ? (u.guests > 0 ? `${u.guests} 位` : null) : s.capacity && s.capacity > 0 ? `${s.capacity} 人` : null;
  return (
    <button
      type="button"
      onClick={onPick}
      data-testid={`leisure-space-${s.code}`}
      data-status={st}
      data-selected={selected ? 'true' : undefined}
      className={cn(
        'tap relative flex min-h-[118px] w-full flex-col rounded-xl border border-l-[6px] px-3 py-2.5 text-left transition-colors',
        STATUS_META[st].card,
        STATUS_META[st].bar,
        st === 'maintenance' && STRIPES,
        selected && 'ring-2 ring-yuzu ring-offset-1',
      )}
    >
      <span className={cn('flex min-w-0 flex-wrap items-baseline gap-x-2', just && 'pr-12')}>
        <b className="num shrink-0 text-[16px] leading-6 text-ink" data-testid="leisure-code">
          {s.code}
        </b>
        {people && <span className="num shrink-0 text-[13px] text-ink-2">{people}</span>}
      </span>
      {just && <span className="absolute top-2.5 right-3 rounded-full bg-yuzu px-2 py-0.5 text-[12px] font-bold text-on-bright">刚刚</span>}
      <span className="min-w-0 truncate text-[12px] text-ink-3" data-testid="leisure-area">
        {stationTypeText(s)}
      </span>
      {s.transfer && (
        <b className="text-sm text-pine">
          {s.transfer.done ? '已换机' : '交接中'} · {s.transfer.source} → {s.transfer.destination} · 按 {s.transfer.source} 结算
        </b>
      )}
      {machine && (
        <span className={cn('text-sm', machine.warning ? 'font-semibold text-ember-deep' : 'text-ink-2')} data-testid={`leisure-computer-${s.code}`}>
          {machine.text}
        </span>
      )}
      <HeldMark text={busy} testId={`leisure-held-${s.code}`} />
      {u ? (
        <>
          <span className="mt-1 text-[14px] font-bold">手牌 {u.tagCode}</span>
          <span className="text-[12.5px] text-ink-2">
            已用 {durationText(minutes)}
            {p && extraSteps(minutes, p) > 0 ? ` · 加钟 ${extraSteps(minutes, p)}` : ''}
          </span>
        </>
      ) : (
        <>
          {st === 'maintenance' && room?.maintenance && (
            <span className="mt-1 text-[12.5px] text-ink-2">
              {room.maintenance.reason}，预计 {formatTime(room.maintenance.expectedAt)} 修好
            </span>
          )}
          {room?.booking && (
            <span className={cn('mt-1 text-[12.5px] font-semibold', soon ? 'text-ember-deep' : 'text-ink-3')} data-testid={`leisure-booked-${s.code}`}>
              {formatTime(room.booking.startsAt)} 有预约
            </span>
          )}
        </>
      )}
      {/* 底行：左边现在结多少 / 可开台，右下角是状态（放不下时状态换到下一行，照样靠右） */}
      <span className="mt-auto flex flex-wrap items-end gap-x-2 gap-y-1 pt-1">
        {u?.price && u.price.amount !== null && u.price.mode !== 'free' ? (
          <span className="text-[12.5px] whitespace-nowrap text-ink-2" data-testid="leisure-card-price">
            现在结 <Money cents={u.price.amount} className="text-[18px] font-bold text-ink" />
          </span>
        ) : u && p ? (
          <span className="text-[12.5px] whitespace-nowrap text-ink-2">
            现在结 <Money cents={usageEstimate(minutes, p)} className="text-[18px] font-bold text-ink" />
          </span>
        ) : st === 'free' ? (
          <span className={cn('text-[13px] font-bold whitespace-nowrap', STATUS_META.free.text)}>可开台</span>
        ) : st === 'dirty' ? (
          <span className={cn('text-[13px] font-bold whitespace-nowrap', STATUS_META.dirty.text)}>可开台 · 还没收拾</span>
        ) : st === 'inspect' ? (
          <span className={cn('text-[13px] font-bold whitespace-nowrap', STATUS_META.inspect.text)}>可开台 · 还没查房</span>
        ) : null}
        <StatusChip status={st} compact className="ml-auto" />
      </span>
    </button>
  );
}

/** 「刚刚」：一直留着，写上一次操作的结果；点它选中刚动过的那一台 */
export function RecentBox({ recent, onGo }: { recent: { title: string; body?: string; code: string | null; tone: 'ok' | 'warn' | 'error' } | null; onGo: () => void }) {
  if (!recent) return <RecentEmpty testId="leisure-recent">还没有操作。刷手牌开台、再刷一次结束；结果写在这里。</RecentEmpty>;
  return (
    <button type="button" onClick={onGo} className={cn('tap relative rounded-[14px] border px-4 py-2.5 text-left', recentTone(recent.tone))} data-testid="leisure-recent">
      <RecentText tone={recent.tone} title={recent.title} body={recent.body} pick={recent.code} />
    </button>
  );
}

/** 选中的这一台：在用的写开始、几个人、备注、已用、现在结（含加钟几次）和收费项目、算式；空闲的写价钱（没设计费的写去哪设）、预订；维修的写原因 */
export function DetailBox({
  space: s,
  room,
  now,
  acts,
  canSetup = false,
  onRecords,
  children,
}: {
  space: Space;
  room: RoomCard | undefined;
  now: number;
  acts: { key: string; name: string; on: boolean; why: string }[];
  /** 店主：没设计费的另写「按价目表一键建」 */
  canSetup?: boolean;
  /** 打开这一台的「房态记录」分段弹窗 */
  onRecords?: () => void;
  children?: ReactNode;
}) {
  const st = statusOf(s, room);
  const u = s.usage;
  const p = u?.price ? null : (u?.pricing ?? s.pricing);
  const minutes = u ? usageMinutes(u, now) : 0;
  return (
    <div className={SIDE_BOX} data-testid="leisure-detail">
      <h2 className="text-[13px] font-bold">选中的这一台</h2>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <b className="num text-[17px]">{s.code}</b>
        <StatusChip status={st} compact />
        {u && <span className="text-[14px] font-bold">手牌 {u.tagCode}</span>}
        {onRecords && (
          <button
            type="button"
            onClick={onRecords}
            className="tap relative ml-auto flex h-7 items-center rounded-full border border-pine/40 bg-pine-tint px-2.5 text-[12px] font-semibold text-pine hover:border-pine"
            data-testid="leisure-room-records"
          >
            房态记录
          </button>
        )}
      </div>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-[12.5px]">
        {/* 在用的台在矮屏上不写名称（卡片上有），给「今天结束的」留地方 */}
        <dt className={cn('text-ink-3', u && TALL_ONLY)}>名称</dt>
        <dd className={cn('min-w-0 text-ink', u && TALL_ONLY)}>{stationTypeText(s) || s.code}</dd>
        {u ? (
          <>
            <SideRow k="开始">
              {formatTime(u.openedAt)} · 已用 {minutes} 分钟 · {u.guests} 人 · {u.openedByName}开的
            </SideRow>
            {u.note && <SideRow k="备注">{u.note}</SideRow>}
            {u.price ? (
              <SideRow k={u.price.mode === 'free' ? '收费' : '现在结'}>
                {u.price.mode === 'free' ? (
                  '价格表写的是不收，结束不挂房费'
                ) : (
                  <>
                    {u.price.amount === null ? '—' : <Money cents={u.price.amount} size="key" />}
                    <span className={cn('block text-ink-3', TALL_ONLY)} data-testid="leisure-detail-formula">
                      照价格表：{u.price.text ?? '算不了，请值班经理核对价格表'}
                    </span>
                  </>
                )}
              </SideRow>
            ) : p ? (
              <SideRow k="现在结">
                <Money cents={usageEstimate(minutes, p)} size="key" />
                {p.extraPrice != null && !p.packages?.length && (extraSteps(minutes, p) > 0 ? `（含加钟 ${extraSteps(minutes, p)} 次）` : '（基础）')}
                <span className={cn('block text-ink-3', TALL_ONLY)} data-testid="leisure-detail-formula">
                  {p.itemName}：{formulaAt(minutes, p)}
                </span>
              </SideRow>
            ) : (
              <SideRow k="收费">{noFeeText({ businessType: s.businessType, priced: u.priced }, canSetup)}</SideRow>
            )}
            <dt className={cn('text-ink-3', TALL_ONLY)}>使用单</dt>
            <dd className={cn('min-w-0 text-ink', TALL_ONLY)}>{u.usageNo}</dd>
            <SideRow k="没结束去结账">
              <span className={TALL_ONLY}>收银台拦下，先结束再结账（结账框里能就地点「结束使用并挂房费」）</span>
              <span className={SHORT_ONLY}>收银台会拦下，{keyed('先按 F6 结束', '先点「结束计时」')}</span>
            </SideRow>
          </>
        ) : (
          <>
            <SideRow k="价格">{s.pricePlan ? pricePlanSay(s.pricePlan) : p ? pricingText(p, formatYuan) : noFeeText(s, canSetup)}</SideRow>
            {/* 店主 2026-12-15：台位不在房态页上，收拾、报修就在这一页按键 */}
            {st === 'dirty' && <SideRow k="房态">待清：上一位用完还没收拾（能开台；收拾完{keyed('按 F9', '点')}「清洁完成」）</SideRow>}
            {st === 'inspect' && <SideRow k="房态">待查：收拾好了，查房员还没看（能开台；看过{keyed('按 F9', '点')}「查房完成」）</SideRow>}
            {st === 'maintenance' && room?.maintenance && (
              <SideRow k="维修">
                {room.maintenance.reason}，预计 {formatTime(room.maintenance.expectedAt)} 修好（{keyed('修好按 F9 恢复使用，F11 改维修信息', '修好点「恢复使用」，要改点「改维修信息」')}）
              </SideRow>
            )}
            {room?.booking && (
              <SideRow k="预约">
                <span className={cn(bookedSoon(room, now) && 'font-semibold text-ember-deep')}>
                  {room.booking.guest || '客人'} {room.booking.guests} 位 · {formatTime(room.booking.startsAt)} 到 {formatTime(room.booking.endsAt)}
                  {bookedSoon(room, now) ? '（一小时内，开台要确认占用）' : ''}
                </span>
              </SideRow>
            )}
          </>
        )}
      </dl>
      <SideActs acts={acts} testId="leisure-acts" />
      {children}
    </div>
  );
}

/** 今天结束的：台位、手牌、金额（撤单的写不收费）、分钟数和算式，新的在上 */
export function TodayBox({ list }: { list: UsageDetail[] }) {
  return (
    <div className={SIDE_BOX} data-testid="leisure-today">
      <h2 className="text-[13px] font-bold">
        今天结束的 <span className="num font-normal text-ink-3">{list.length} 条</span>
      </h2>
      <ul className="mt-1 grid gap-1.5 text-[12.5px] [@media(max-height:820px)]:gap-1">
        {list.slice(0, 30).map((u) => {
          const cancelled = u.status === 'cancelled';
          const f = closedFormula(u);
          return (
            <li key={u.id} className="border-b border-dashed border-line pb-1.5 last:border-0 last:pb-0 [@media(max-height:820px)]:pb-1" data-testid={`leisure-today-${u.usageNo}`}>
              <span className="num font-bold">{u.spaceCode}</span> · 手牌 <span className="num">{u.tagCode}</span> ·{' '}
              {cancelled || !u.fee ? <span className="text-ink-2">{closeKindText(u)}</span> : <Money cents={u.fee.amount + u.fee.openFee} className="font-bold" />}
              <span className="block text-ink-3">
                {cancelled
                  ? `${u.closedAt ? formatTime(u.closedAt) : ''} · ${u.closeReason ?? '没写原因'}`
                  : [u.closedAt ? playedText(u, 0) : '', f, u.closedAt ? formatTime(u.closedAt) : '', u.fee ? closeKindText(u) : ''].filter(Boolean).join(' · ')}
              </span>
            </li>
          );
        })}
        {!list.length && <li className="text-ink-3">还没有</li>}
      </ul>
    </div>
  );
}

const RULES = [
  '刷手牌：没在用的手牌右下问开哪一台，回车开最近的空台，再问一句备注（选填，直接回车不写；人数记 1 位）；在用的手牌直接问结束计时。也可以先选台、回车，再刷手牌。',
  '读卡器刷卡等于敲了这个牌号，光标在不在输入框里都认；同一次操作（开台、结束、撤单）里再刷这一张只提示「本次已刷」；卡没绑手牌的到后台「手牌与前台 → 手牌池」绑定，这一次先手输牌号。',
  '同一张手牌同时只能一个项目：已经在用一台的，先结束那一台；也不能录新生乐园门票（F7）。',
  '锁牌外出的手牌、没有在店客人的手牌不能开台；维修中的台不能开。',
  '一小时内有预约的台：问开哪一台时排在后面、写几点有预约，开台前再问一句「确认占用」，确认的记进操作日志；是预约的客人到了，请从「预约」点到店开单。',
  '结束时按时长算钱，挂到手牌（有加钟价的分基础一行、加钟一行，按单位计费的一行），最后在收银台一起结。没结束就去结账，收银台会拦下：结账框里点「结束使用并挂房费」就能接着结，或者先在这一页按 F6 结束。',
  '没设计费的一类结束不收费，场次费等请到收银台挂到手牌；要按时长收，请店主在后台「房间 → 规则 → 派对房等」设计费项目。',
  '开错了按 F8 撤单：写原因（至少 2 个字），不收费，台位空出来。',
  '结束计时以后台位转待清（照样能开台）：收拾完选中它按 F9 清洁完成，直接空闲（台位不走待查）；坏了按 F11 设维修（写原因、选预计多久修好，维修期间不能开台），修好按 F9 恢复使用；F10 标待清。要「客房打扫、维修」权限。',
];

/** 这一页的规矩：收起来，点开看 */
export function LeisureRulesBox() {
  return (
    <RulesBox testId="leisure-rules" rules={RULES} count={RULES.length + PLAY_PASS_RULE_TEXTS.length - 1}>
      {/* 畅玩券（2026-12-10，docs/PLAY_PASS.md）：规则在后台「价目与套餐 → 畅玩券」；第一条（一张手牌一个项目）上面已经写了 */}
      <p className="mt-2 text-[12.5px] font-bold text-ink-2">畅玩券（后台「价目与套餐 → 畅玩券」）</p>
      <ol className="mt-1 grid list-decimal gap-1 pl-5 text-[12.5px] text-ink-2" data-testid="leisure-pass-rules">
        {PLAY_PASS_RULE_TEXTS.slice(1).map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ol>
    </RulesBox>
  );
}
