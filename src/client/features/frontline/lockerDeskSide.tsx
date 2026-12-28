/**
 * 前端线第三波：柜况新版的柜子卡片与右栏几块（只管显示；动作都在 LockerDeskPage 里，按钮等于按对应的键）。
 * 右栏常驻：「刚刚」、选中这个柜（手机柜页签是选中这个手机柜）、发卡器、打扫、这一页的规矩（照 demo，不弹窗）。
 */
import type { ReactNode } from 'react';
import { awayUntilText } from '@shared/away-lock';
import { CABINET_TIER_LABELS, cabinetTierOf, idleMinutesOf, TAG_EXCEPTION_LABELS, type BoardTag, type CabinetParity, type TagException } from '@shared/frontdesk';
import {
  LOCKER_CLOTHES_MODE_LABELS,
  LOCKER_LOCK_KIND_LABELS,
  LOCKER_REMOTE_MODE_LABELS,
  LOCKER_REMOTE_RUN_LABELS,
  LOCKER_STATE_LABELS,
  LOCKER_SYNC_ISSUE_LABELS,
  LOCKER_SYNC_SOURCE_LABELS,
  LOCKER_SYNC_STATUS_LABELS,
  LOCKER_UID_UNREADABLE,
  lockerState,
  type LockerCardPending,
  type LockerCardReadView,
  type LockerClothesMode,
  type LockerSelectView,
  type LockerState,
  type LockerSyncItemView,
  type LockerSyncOverview,
} from '@shared/lockers';
import { masterTagLabel } from '@shared/master-tags';
import { cn, formatDateTime, formatTime } from '../../lib/utils';
import { Kbd } from '../../components/ui';
import { RecentEmpty, RecentText, recentTone, SIDE_BOX } from './deskSideParts';
import { idleText, phoneStateText, stayText, TAG_OP_LABELS, zoneTitle, zoneKeyOf } from './lockerDeskModel';
import type { LockerCleanPending } from './lockerCleanPending';
import type { LockerDeskPending } from './lockerDeskPending';

/** 各状态的颜色（柚子的主题色；room-* 四色只给房态用，tests/room-colors.test.ts） */
export const STATE_STYLE: Record<LockerState, string> = {
  free: 'border-dashed border-line-strong bg-paper/60 text-ink-2',
  in_use: 'border-pine/40 bg-pine-soft text-pine',
  cleaning: 'border-lake/50 bg-lake-soft text-lake',
  locked: 'border-clay/40 bg-clay-soft text-clay',
  repair: 'border-ink-2 bg-ink-2 text-paper',
  paused: 'border-yuzu-deep/50 bg-yuzu-soft text-yuzu-deep',
  inactive: 'border-line bg-paper-2 text-ink-3',
};
const PHONE_STYLE = (s: LockerSelectView) => (!s.uid ? STATE_STYLE.free : s.issue ? 'border-clay/40 bg-clay-soft text-clay' : STATE_STYLE.in_use);

/**
 * 一个柜子的卡片：柜号、状态；在用的写在场多久或外出，锁定写原因，维修、暂停写说明，空闲的写空了多久（8.3.36 I10）；
 * VIP 柜标等级，柜子类型标上柜 / 下柜 / 通柜（后台设的，没设的按规则提示：VIP 柜为通柜，普通柜按单双号）
 */
export function LockerCard({
  tag: t,
  now,
  parity,
  sync,
  selected,
  just,
  onPick,
}: {
  tag: BoardTag;
  now: number;
  parity: CabinetParity;
  sync?: LockerSyncItemView;
  selected: boolean;
  just: boolean;
  onPick: () => void;
}) {
  const s = lockerState(t);
  const v = t.visit;
  const tier = cabinetTierOf(t, parity);
  const idle = s === 'free' ? idleMinutesOf(t, now) : null;
  const syncIssue = sync?.issues[0] ?? null;
  const isAlarm = sync?.remoteRunStatus === 'lock_fault' || sync?.remoteRunStatus === 'comm_fault';
  const line = v
    ? v.awaySince
      ? `外出 ${formatTime(v.awaySince)} 出去`
      : stayText(v.checkedInAt, now)
    : s === 'cleaning'
      ? (t.serviceNote ?? '蓝光待清扫')
      : s === 'locked'
        ? (t.lockReason ?? '')
        : s === 'repair' || s === 'paused'
          ? (t.serviceNote ?? '')
          : idle !== null
            ? idleText(idle)
            : s === 'free'
              ? '还没发过'
              : '';
  return (
    <button
      type="button"
      onClick={onPick}
      data-testid={`locker-card-${t.code}`}
      data-state={s}
      data-selected={selected ? 'true' : undefined}
      aria-label={`柜 ${t.code}，${LOCKER_STATE_LABELS[s]}`}
      className={cn('tap relative flex min-h-[76px] w-full flex-col rounded-xl border px-2.5 py-2 text-left', STATE_STYLE[s], selected && 'ring-2 ring-yuzu ring-offset-1')}
    >
      <span className="flex w-full min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <b className={cn('num text-[17px] leading-tight', s === 'inactive' && 'line-through')}>{t.code}</b>
        {t.kind === 'vip' && <span className="shrink-0 rounded-full border whitespace-nowrap border-current px-1.5 text-[12px] leading-[18px] font-semibold">VIP {t.vipLevel}</span>}
        {tier && (
          <span
            className={cn('shrink-0 rounded-full whitespace-nowrap px-1.5 text-[12px] leading-[18px] font-semibold', tier === 'full' ? 'bg-yuzu-soft text-yuzu-deep' : 'bg-paper-3 text-ink-2')}
            data-testid={`locker-tier-${t.code}`}
          >
            {CABINET_TIER_LABELS[tier]}
          </span>
        )}
        {syncIssue && (
          <span
            className={cn('shrink-0 rounded-full bg-clay px-1.5 text-[12px] leading-[18px] font-bold whitespace-nowrap text-paper', isAlarm && 'animate-pulse')}
            data-testid={`locker-sync-issue-${t.code}`}
          >
            {isAlarm ? '报警' : LOCKER_SYNC_ISSUE_LABELS[syncIssue]}
          </span>
        )}
        {just && <span className="ml-auto shrink-0 rounded-full whitespace-nowrap bg-yuzu px-1.5 text-[12px] leading-[18px] font-bold text-on-bright">刚刚</span>}
      </span>
      <span className="text-[12.5px] font-semibold">{LOCKER_STATE_LABELS[s]}</span>
      {line && (
        <span className={cn('truncate text-[12px]', v?.awaySince ? 'font-semibold text-yuzu-deep' : 'opacity-80')} data-testid={s === 'free' ? `locker-idle-${t.code}` : undefined}>
          {line}
        </span>
      )}
    </button>
  );
}

export function PhoneCard({ slot: s, selected, onPick }: { slot: LockerSelectView; selected: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      data-testid={`locker-phone-${s.no}`}
      data-state={!s.uid ? 'free' : (s.issue ?? 'in_use')}
      data-selected={selected ? 'true' : undefined}
      aria-label={`手机柜 ${s.no}，${phoneStateText(s)}`}
      className={cn('tap relative flex min-h-[64px] w-full flex-col rounded-xl border px-2.5 py-2 text-left', PHONE_STYLE(s), selected && 'ring-2 ring-yuzu ring-offset-1')}
    >
      <b className="num text-[17px] leading-tight">{s.no}</b>
      <span className="text-[12.5px] font-semibold">{phoneStateText(s)}</span>
      {s.uid && <span className="truncate text-[12px] opacity-80">{s.holder ? `手牌 ${s.holder.code}` : s.uid === LOCKER_UID_UNREADABLE ? '芯片号认不出' : '没绑本店手牌'}</span>}
    </button>
  );
}

export type Recent = { title: string; body?: string; code: string | null; tone: 'ok' | 'warn' | 'error'; at: number };

/** 「刚刚」：一直留着，写最近一次操作的结果（再往前几条列在下面）；点它选中刚动过的那个柜 */
export function RecentBox({ list, onGo }: { list: Recent[]; onGo: () => void }) {
  const r = list[0];
  if (!r) return <RecentEmpty testId="locker-recent">还没有锁柜、报修、开柜以后，这里写清做了什么。</RecentEmpty>;
  return (
    <div className={cn('rounded-[14px] border px-4 py-2.5', recentTone(r.tone))} data-testid="locker-recent">
      <button type="button" onClick={onGo} className="tap relative block w-full text-left">
        <RecentText tone={r.tone} at={r.at} title={r.title} body={r.body} pick={r.code} />
      </button>
      {list.length > 1 && (
        <ul className="mt-1.5 space-y-0.5 border-t border-line pt-1.5 text-[12px] text-ink-2">
          {list.slice(1, 5).map((x) => (
            <li key={x.at + x.title} className="truncate">
              <span className="num text-ink-3">{formatTime(new Date(x.at).toISOString())}</span> {x.title}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 text-[13px]">
      <dt className="w-[64px] shrink-0 text-ink-3">{k}</dt>
      <dd className="min-w-0 flex-1 text-ink">{children}</dd>
    </div>
  );
}

/** 右栏一行键：按钮等于按那个键；做不了的写为什么（灰掉，按了照样提示原因） */
export type Act = { key: string; name: string; why: string };
function Acts({ acts, onAct }: { acts: Act[]; onAct: (key: string) => void }) {
  return (
    <div className="mt-2 grid gap-1">
      {acts.map((a) => (
        <button
          key={a.key + a.name}
          type="button"
          onClick={() => onAct(a.key)}
          aria-disabled={a.why ? 'true' : undefined}
          className={cn(
            'tap relative flex min-h-9 items-center gap-2 rounded-[10px] border px-2.5 py-1 text-left text-[13px]',
            a.why ? 'border-line bg-paper-2 text-ink-3' : 'border-line-strong bg-card font-semibold',
          )}
          data-testid={`locker-act-${a.key}`}
        >
          <Kbd>{a.key === 'Enter' ? 'Enter' : a.key}</Kbd>
          <span className="min-w-0 flex-1">{a.name}</span>
          {a.why && <span className="text-right text-[12px]">{a.why}</span>}
        </button>
      ))}
    </div>
  );
}

/** 选中这个柜：在用的写来访单、客人、入场、同行、外出；锁定写原因、谁锁的；维修、暂停写说明、谁标的；下面一排能按的键 */
export function LockerDetail({
  tag: t,
  ex,
  phone,
  parity,
  now,
  sync,
  canSync,
  canLockers,
  onSyncClothes,
  onCleanOne,
  acts,
  onAct,
}: {
  tag: BoardTag;
  ex: TagException | undefined;
  phone: string | null | undefined;
  parity: CabinetParity;
  now: number;
  sync?: LockerSyncItemView;
  canSync?: boolean;
  canLockers?: boolean;
  onSyncClothes?: (mode: LockerClothesMode) => void;
  onCleanOne?: () => void;
  acts: Act[];
  onAct: (key: string) => void;
}) {
  const s = lockerState(t);
  const v = t.visit;
  const tier = cabinetTierOf(t, parity);
  return (
    <section className={SIDE_BOX} data-testid="locker-detail">
      <h2 className="text-[13px] font-bold text-ink-3">选中这个柜</h2>
      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <b className="num text-[20px]">{t.code}</b>
        <span className="text-[12.5px] text-ink-2">
          {zoneTitle(zoneKeyOf(t))}
          {t.kind === 'vip' ? ` · VIP ${t.vipLevel} 级（会员等级够才能发）` : ''} · 柜号就是手牌号
        </span>
      </div>
      <span className={cn('mt-1.5 inline-block rounded-full border px-2 py-0.5 text-[12.5px] font-semibold', STATE_STYLE[s])} data-testid="locker-detail-state">
        {LOCKER_STATE_LABELS[s]}
      </span>
      <dl className="mt-2 space-y-1">
        {tier && (
          <Row k="柜子类型">
            <span data-testid="locker-detail-tier">
              {CABINET_TIER_LABELS[tier]}
              <span className="ml-1 text-[12px] text-ink-3">{t.cabinetTier ? '（单张指定）' : t.kind === 'vip' ? '（VIP 默认）' : '（按单双号）'}</span>
            </span>
          </Row>
        )}
        {v ? (
          <>
            <Row k="来访单">
              <span className="num">{v.visitNo}</span>
            </Row>
            <Row k="客人">
              {v.memberName ?? v.guestLabel}
              {v.memberGradeLabel ? ` · ${v.memberGradeLabel}` : ''}
            </Row>
            <Row k="入场">
              {formatTime(v.checkedInAt)} · {stayText(v.checkedInAt, now)}
            </Row>
            <Row k="同行">{v.groupNo ? `同行组 ${v.groupNo}（在店 ${v.groupOpenCount} 位）` : '单独一位'}</Row>
            <Row k="位置">
              <span className="text-ink-3">暂未开放</span>
            </Row>
            {v.awaySince && (
              <Row k="外出">
                <span className="font-semibold text-yuzu-deep">{formatTime(v.awaySince)} 出去，还没回来（牌照旧占着）</span>
              </Row>
            )}
            {(v.awayLocked || v.awayLockUntil) && <Row k="锁牌外出">{awayUntilText(v.awayLockUntil, formatTime)}</Row>}
            {phone !== undefined && <Row k="手机柜">{phone ?? '没占'}</Row>}
          </>
        ) : s === 'cleaning' ? (
          <>
            <Row k="说明">
              <span className="font-semibold text-lake">{t.serviceNote || '离场待清洁（蓝光脏柜）'}</span>
            </Row>
            <Row k="联动">发卡台已自动拦截不可发；服务员刷泰格清扫卡或点下方「清洁完成」后灭灯锁柜并恢复空闲</Row>
          </>
        ) : s === 'locked' ? (
          <>
            <Row k="原因">{t.lockReason || '没写原因'}</Row>
            {ex && ex.kind !== 'locked' && <Row k="类别">{TAG_EXCEPTION_LABELS[ex.kind]}</Row>}
            <Row k="谁锁的">{ex?.byName ? `${ex.byName}${ex.at ? ` · ${formatDateTime(ex.at)}` : ''}` : '—'}</Row>
          </>
        ) : s === 'repair' || s === 'paused' ? (
          <>
            <Row k="说明">{t.serviceNote || '没写说明'}</Row>
            <Row k="谁标的">{ex?.byName ? `${ex.byName}${ex.at ? ` · ${formatDateTime(ex.at)}` : ''}` : '—'}</Row>
            {s === 'repair' && (
              <Row k="通知">
                推给工程部 <span className="text-ink-3">暂未开放</span>
              </Row>
            )}
          </>
        ) : s === 'inactive' ? (
          <Row k="说明">停用了：停用的柜在后台「手牌」启用</Row>
        ) : (
          <Row k="说明">空着，发卡台可以发</Row>
        )}
        {!v && t.locked && s !== 'locked' && <Row k="锁定">{t.lockReason || '没写原因'}</Row>}
      </dl>
      <Acts acts={acts} onAct={onAct} />
      {s === 'cleaning' && canLockers && onCleanOne && (
        <div className="mt-2.5">
          <button type="button" onClick={onCleanOne} className="tap relative h-9 w-full rounded-full border border-lake bg-lake px-3 text-[13px] font-bold text-paper" data-testid="locker-clean-one">
            清洁完成（灭灯锁柜并恢复空闲）
          </button>
        </div>
      )}
      {canSync && (
        <div className="mt-3 border-t border-line pt-2.5" data-testid="locker-detail-sync">
          <h3 className="text-[12.5px] font-bold text-ink-3">泰格衣柜锁同步</h3>
          <dl className="mt-1.5 space-y-1">
            <Row k="同步状态">
              <span className={cn('font-semibold', sync?.issues.length ? 'text-clay' : 'text-pine')}>{sync ? LOCKER_SYNC_STATUS_LABELS[sync.syncStatus] : '未同步'}</span>
              {sync?.desiredMode ? `（目标：${LOCKER_CLOTHES_MODE_LABELS[sync.desiredMode]}）` : ''}
              {sync?.desiredSource ? ` · ${LOCKER_SYNC_SOURCE_LABELS[sync.desiredSource]}` : ''}
            </Row>
            <Row k="泰格锁态">
              {sync?.remoteMode ? LOCKER_REMOTE_MODE_LABELS[sync.remoteMode] : '尚未回报'}
              {sync?.remoteRunStatus ? <span className={cn('ml-1', sync.remoteRunStatus !== 'ok' && 'font-bold text-clay')}>· {LOCKER_REMOTE_RUN_LABELS[sync.remoteRunStatus]}</span> : null}
            </Row>
            {sync?.remoteCardUid && (
              <Row k="泰格芯片">
                <span className="num">{sync.remoteCardUid}</span>
                {sync.localCardUid && sync.localCardUid !== sync.remoteCardUid ? <span className="ml-1 font-semibold text-clay">（与系统绑定不一致）</span> : ''}
              </Row>
            )}
            {sync?.syncedAt && <Row k="同步时刻">{formatDateTime(sync.syncedAt)}</Row>}
            {sync?.lastError && (
              <Row k="失败原因">
                <span className="text-clay">{sync.lastError}</span>
              </Row>
            )}
          </dl>
          {canLockers && onSyncClothes && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => onSyncClothes('in')}
                className="tap relative h-8 rounded-full border border-pine/50 bg-pine-soft px-3 text-[12px] font-semibold text-pine"
                data-testid="locker-sync-in"
              >
                同步进场（暖光）
              </button>
              <button
                type="button"
                onClick={() => onSyncClothes('out')}
                className="tap relative h-8 rounded-full border border-lake/50 bg-lake-soft px-3 text-[12px] font-semibold text-lake"
                data-testid="locker-sync-out"
              >
                同步待清（蓝光）
              </button>
              <button
                type="button"
                onClick={() => onSyncClothes('free')}
                className="tap relative h-8 rounded-full border border-line-strong bg-card px-3 text-[12px] font-semibold text-ink"
                data-testid="locker-sync-free"
              >
                同步空闲（灭灯）
              </button>
            </div>
          )}
        </div>
      )}
      <h3 className="mt-3 text-[12.5px] font-bold text-ink-3">操作记录</h3>
      <p className="text-[12.5px] text-ink-3">这个柜以前的操作记录：暂未开放。这一页刚做的写在「刚刚」。</p>
    </section>
  );
}

/** 选中这个手机柜：占着的手牌、芯片号、来访单、占用起、柜门；要处理的写怎么办 */
export function PhoneDetail({ slot: s, acts, onAct }: { slot: LockerSelectView; acts: Act[]; onAct: (key: string) => void }) {
  return (
    <section className={SIDE_BOX} data-testid="locker-phone-detail">
      <h2 className="text-[13px] font-bold text-ink-3">选中这个手机柜</h2>
      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <b className="num text-[20px]">{s.no}</b>
        <span className="text-[12.5px] text-ink-2">自选柜：客人自己挑空柜，一张手牌只能占一个</span>
      </div>
      <span className={cn('mt-1.5 inline-block rounded-full border px-2 py-0.5 text-[12.5px] font-semibold', PHONE_STYLE(s))}>{phoneStateText(s)}</span>
      <dl className="mt-2 space-y-1">
        {s.uid ? (
          <>
            <Row k="芯片号">
              <span className="num">{s.uid}</span>
            </Row>
            <Row k="手牌">{s.holder ? `${s.holder.code}（衣物柜同号）${s.holder.visitNo ? `· 来访单 ${s.holder.visitNo}` : '· 已退牌'}` : '不认得：没绑本店手牌'}</Row>
            <Row k="占用起">{s.since ? formatDateTime(s.since) : '—'}</Row>
            <Row k="柜门">{s.doorOpen === null ? '不知道' : s.doorOpen ? '开着' : '关着'}</Row>
          </>
        ) : (
          <Row k="说明">空着，客人可以挑</Row>
        )}
        {s.issue && (
          <Row k="怎么办">
            {s.issue === 'multi'
              ? '问清客人用的是哪个，其余的释放；找厂家看「一卡一柜」的设置'
              : s.issue === 'returned'
                ? '确认柜里没东西后释放：不然下一位拿到这张牌的客人能开'
                : '到后台「手牌」绑芯片号，或者到柜前看是谁的'}
          </Row>
        )}
        {s.uid === LOCKER_UID_UNREADABLE && <Row k="注意">锁报的芯片号认不出，这里不能远程释放：请到柜前用管理卡处理</Row>}
      </dl>
      <Acts acts={acts} onAct={onAct} />
    </section>
  );
}

/** 发卡器（F9 读卡、F10 写卡、清卡；需求方第 7 条 A 保留）：读到的卡、写卡清卡没核对的几笔 */
export function EncoderBox({
  canCard,
  card,
  canClear,
  pending,
  onClear,
  onDismiss,
}: {
  canCard: boolean;
  card: LockerCardReadView | null;
  canClear: boolean;
  pending: LockerCardPending[];
  onClear: () => void;
  onDismiss: (id: string) => void;
}) {
  return (
    <section className={SIDE_BOX} data-testid="locker-encoder">
      <h2 className="text-[13px] font-bold">发卡器</h2>
      {!canCard ? (
        <p className="mt-0.5 text-[12.5px] text-ink-3">这家店还没有接发卡器：F9 读卡、F10 写卡、清卡用不了。</p>
      ) : !card ? (
        <p className="mt-0.5 text-[12.5px] text-ink-3">把手牌放在发卡器上按 F9 读卡；读到以后能清卡（输「清卡」回车）。写卡选中柜子按 F10。</p>
      ) : card.ok ? (
        <dl className="mt-1 space-y-1" data-testid="locker-card-result">
          <Row k="芯片号">
            <span className="num">{card.uid ?? '—'}</span>
          </Row>
          <Row k="卡里的柜">{card.code ?? '空白卡'}</Row>
          <Row k="能开">{card.locks.length ? card.locks.map((l) => `${LOCKER_LOCK_KIND_LABELS[l.kind]} ${l.no}`).join('、') : '—'}</Row>
          <Row k="绑的手牌">{card.tag?.code ?? (card.masterTag ? `万能卡 ${masterTagLabel(card.masterTag)}${card.masterTag.active ? '' : '（已停用）'}` : '没绑')}</Row>
          {card.mismatch && (
            <p className="text-[12.5px] font-semibold text-clay">
              卡里写的是柜 {card.code}，芯片号绑的却是 {card.tag?.code}：重写这张卡或到后台「手牌」改绑。
            </p>
          )}
          {card.uid && (
            <button
              type="button"
              onClick={onClear}
              aria-disabled={canClear ? undefined : 'true'}
              className={cn('tap relative mt-1 h-9 rounded-full border px-3 text-[13px] font-semibold', canClear ? 'border-line-strong bg-card' : 'border-line bg-paper-2 text-ink-3')}
              data-testid="locker-card-clear"
            >
              清卡（写原因）{canClear ? '' : ' · 要「维护手牌池」权限'}
            </button>
          )}
        </dl>
      ) : (
        <p className="mt-0.5 text-[12.5px] text-clay">{card.message}</p>
      )}
      {pending.length > 0 && (
        <div className="mt-2 rounded-[10px] border border-yuzu bg-yuzu-soft/40 px-3 py-2" data-testid="locker-card-pending">
          <p className="text-[12.5px] font-bold">结果待确认：把那张卡放在发卡器上按 F9 核对</p>
          <ul className="mt-1 space-y-1 text-[12.5px]">
            {pending.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-2">
                <span className="min-w-0 flex-1">
                  {p.op === 'write' ? `写卡 · 柜 ${p.code} · 芯片号 ${p.uid}` : `清卡 · 芯片号 ${p.uid}`} · {formatTime(p.at)}
                </span>
                <button type="button" onClick={() => onDismiss(p.id)} className="tap relative text-[12.5px] font-semibold text-pine underline-offset-2 hover:underline">
                  已核对
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** 泰格 V4.0 衣柜锁同步汇总与对账控制（接了 sync 能力才显示） */
export function TaigeSyncBox({
  overview,
  failedText,
  busy,
  onReconcile,
  onPullCards,
  onRetry,
}: {
  overview: LockerSyncOverview | null;
  failedText: string | null;
  busy: boolean;
  onReconcile: () => void;
  onPullCards: () => void;
  onRetry: () => void;
}) {
  const s = overview?.summary;
  const warn = s ? s.failed + s.pending + s.fault + s.modeMismatch + s.cardMismatch : 0;
  return (
    <section className={SIDE_BOX} data-testid="locker-taige-sync">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-bold">泰格衣柜锁同步</h2>
        {s && (
          <span className={cn('rounded-full px-2 py-0.5 text-[12px] font-semibold', warn > 0 ? 'bg-clay-soft text-clay' : 'bg-pine-soft text-pine')}>{warn > 0 ? `需核对 ${warn}` : '全部正常'}</span>
        )}
      </div>
      {failedText ? (
        <p className="mt-1 text-[12.5px] text-clay">取同步状态失败：{failedText}</p>
      ) : s ? (
        <p className="mt-1 text-[12.5px] text-ink-2">
          已同步 <b className="num text-ink">{s.synced}</b> / {s.total} · 待重试 <b className="num text-ink">{s.pending + s.failed}</b> · 锁故障 <b className="num text-ink">{s.fault}</b> · 锁态不一致{' '}
          <b className="num text-ink">{s.modeMismatch}</b>
          {s.cardMismatch > 0 ? (
            <>
              {' '}
              · 芯片号不符 <b className="num text-clay">{s.cardMismatch}</b>
            </>
          ) : null}
        </p>
      ) : (
        <p className="mt-1 text-[12.5px] text-ink-3">正在读取泰格衣柜同步状态……</p>
      )}
      <p className="mt-1 text-[12px] text-ink-3">未用灭灯、开牌暖光可开、结账蓝光待清洁、清扫灭灯锁柜、报警蓝白灯闪烁同步发卡台；锁牌外出不转消费模式，反结账需手动恢复解锁。</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={onReconcile}
          className="tap relative h-8 rounded-full border border-line-strong bg-card px-2.5 text-[12px] font-semibold disabled:opacity-60"
          data-testid="locker-sync-reconcile"
        >
          立即对账状态
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onPullCards}
          className="tap relative h-8 rounded-full border border-line-strong bg-card px-2.5 text-[12px] font-semibold disabled:opacity-60"
          data-testid="locker-sync-cards"
        >
          核对泰格芯片号
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onRetry}
          className="tap relative h-8 rounded-full border border-line-strong bg-card px-2.5 text-[12px] font-semibold disabled:opacity-60"
          data-testid="locker-sync-retry"
        >
          一键重试失败
        </button>
      </div>
    </section>
  );
}

/** 打扫：本区待清洁计数与 F7 一键清扫完灭灯锁柜；F6 一键开空柜暂未开放 */
export function CleanBox({ zoneName, cleaningCount, canClean, busy, onCleanZone }: { zoneName?: string; cleaningCount?: number; canClean?: boolean; busy?: boolean; onCleanZone?: () => void }) {
  const n = cleaningCount ?? 0;
  return (
    <section className={SIDE_BOX} data-testid="locker-clean">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-bold">清扫与脏柜</h2>
        {n > 0 && <span className="rounded-full bg-lake-soft px-2 py-0.5 text-[12px] font-semibold text-lake">待清洁 {n}</span>}
      </div>
      <p className="mt-0.5 text-[12.5px] text-ink-3">
        结账离场自动标待清洁（蓝光脏柜，发卡台不发）；刷泰格清扫卡或按 <Kbd>F7</Kbd> 确认清扫完即灭灯锁柜并恢复空闲。
        <Kbd>F6</Kbd> 本区一键开空柜打扫：暂未开放。
      </p>
      {canClean && onCleanZone && (
        <button
          type="button"
          disabled={busy || n === 0}
          onClick={onCleanZone}
          className="tap relative mt-2 h-8 rounded-full border border-lake/50 bg-lake-soft px-3 text-[12px] font-semibold text-lake disabled:opacity-50"
          data-testid="locker-clean-zone"
        >
          {zoneName ? `${zoneName} 清扫完（${n}）` : `本区清扫完（${n}）`}
        </button>
      )}
    </section>
  );
}

/** 清洁完成（单柜 / 本区批量）带操作编号的「结果待确认」恢复面板：查回结果、原样重提、服务端确认作废 */
export function CleanPendingPanel({
  list,
  busy,
  onLookup,
  onResend,
  canResend,
  onAbandon,
}: {
  list: LockerCleanPending[];
  busy: boolean;
  onLookup: (p: LockerCleanPending) => void;
  onResend: (p: LockerCleanPending) => void;
  canResend: (p: LockerCleanPending) => boolean;
  onAbandon: (p: LockerCleanPending) => void;
}) {
  const btn = 'tap relative h-8 rounded-full border border-line-strong bg-card px-3 text-[12.5px] font-semibold disabled:opacity-60';
  return (
    <div className="max-h-[45vh] overflow-y-auto rounded-[14px] border border-yuzu bg-card px-3.5 py-3 shadow-lift" data-testid="locker-clean-pending">
      <p className="text-[14px] font-bold">清洁完成 · 结果待确认</p>
      <p className="mb-2 text-[12.5px] text-ink-2">没收到门店系统的回答，这一笔可能已经生效。原操作编号已保留：可先查回结果、原样重提（不会波及后续新脏柜），或登记确认作废后再重填。</p>
      <ul className="space-y-2">
        {list.map((p) => (
          <li key={p.clientKey} className="rounded-[10px] border border-line bg-paper-2 px-3 py-2">
            <p className="text-[13px] font-semibold">
              {p.opKind === 'single' ? `清洁完成 ${p.code}` : `${p.zoneName} 清扫完`}（{p.reason}）· {formatTime(p.at)} · {p.staffName || '同事'}记的
            </p>
            {!canResend(p) && <p className="text-[12px] text-ink-3">非本次页面会话由你发起的记录：请点「查回结果」或「确认作废」</p>}
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button type="button" className={btn} disabled={busy} onClick={() => onLookup(p)} data-testid="locker-clean-pending-lookup">
                查回结果
              </button>
              <button type="button" className={btn} disabled={busy || !canResend(p)} onClick={() => onResend(p)} data-testid="locker-clean-pending-resend">
                原样重提
              </button>
              <button type="button" className={btn} disabled={busy} onClick={() => onAbandon(p)} data-testid="locker-clean-pending-abandon">
                确认作废
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 锁定、报修、暂停这几笔没收到结果：手牌板刷新核对；查回、按原内容重提、确认作废、已核对 */
export function TagPendingPanel({
  list,
  busy,
  onCheck,
  onResend,
  canResend,
  onVoid,
  onDismiss,
}: {
  list: LockerDeskPending[];
  busy: boolean;
  onCheck: () => void;
  onResend: (p: LockerDeskPending) => void;
  /** 能不能按原内容重提：只有这个页面这次打开以后、现在登录的人自己记的 */
  canResend: (p: LockerDeskPending) => boolean;
  onVoid: () => void;
  onDismiss: (p: LockerDeskPending) => void;
}) {
  const btn = 'tap relative h-8 rounded-full border border-line-strong bg-card px-3 text-[12.5px] font-semibold disabled:opacity-60';
  return (
    <div className="max-h-[45vh] overflow-y-auto rounded-[14px] border border-yuzu bg-card px-3.5 py-3 shadow-lift" data-testid="locker-pending">
      <p className="text-[14px] font-bold">结果待确认</p>
      <p className="mb-2 text-[12.5px] text-ink-2">网络断了，没收到结果；柜子上的这一笔可能已经改上了。手牌板刷新后自动核对；处理完之前柜子上不能做别的写操作。按 Esc 先收起。</p>
      <ul className="space-y-2">
        {list.map((p) => (
          <li key={p.id} className="rounded-[10px] border border-line bg-paper-2 px-3 py-2">
            <p className="text-[13px] font-semibold">
              {TAG_OP_LABELS[p.op]} {p.code}（{p.reason}）· {formatTime(p.at)} · {p.staffName || '同事'}记的
            </p>
            {!canResend(p) && (
              <p className="text-[12px] text-ink-3">不能按原内容重提（不是这个页面这次打开以后你记的，或本机记录被改过、和原件对不上）：只能查回或核对过点「已核对」；要改柜子，核对后重新做一遍</p>
            )}
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button type="button" className={btn} disabled={busy} onClick={onCheck} data-testid="locker-pending-check">
                查回
              </button>
              <button type="button" className={btn} disabled={busy || !canResend(p)} onClick={() => onResend(p)} data-testid="locker-pending-resend">
                按原内容重提
              </button>
              <button type="button" className={btn} onClick={onVoid}>
                确认作废
              </button>
              <button type="button" className={btn} onClick={() => onDismiss(p)} data-testid="locker-pending-dismiss">
                已核对
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 这一页的规矩（收起，点开看） */
export function RulesBox() {
  return (
    <details className={SIDE_BOX} data-testid="locker-rules">
      <summary className="cursor-pointer text-[13px] font-bold">这一页的规矩</summary>
      <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[12.5px] text-ink-2">
        <li>柜号就是手牌号；滴手牌（读卡器）= 找到这张牌的柜。发卡器读卡（F9）是写卡清卡用的，不是找柜。</li>
        <li>在用的柜不能锁、不能报修、不能暂停：先在发卡台给客人换牌并勾「锁定原手牌」。</li>
        <li>锁定、解锁、报修、修好了、暂停、恢复都写原因；锁定前台能做，别的要值班经理及以上（「维护手牌池」）。</li>
        <li>柜况页与衣柜远程开柜 / 泰格同步权限面向前厅部（含普通员工）、总经办、技术支持部与总裁；在用的柜开之前再确认一次客人在场。</li>
        <li>写卡、清卡、释放手机柜仍需值班经理及以上（「维护手牌池」）；锁牌外出不锁衣柜，反结账恢复在店默认不自动解锁。</li>
        <li>开柜、写卡、清卡没收到回话的不说没成：开柜到柜前看，写卡清卡放卡读一次核对。</li>
        <li>选中任意衣物柜、VIP 柜或手机柜后刷万能卡，可应急开柜并实时记入「万能卡」独立操作日志。</li>
      </ul>
    </details>
  );
}
