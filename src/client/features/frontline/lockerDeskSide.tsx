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
  lockerHealth,
  summarizeLockerSync,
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
import type { LockerDeskPending } from './lockerDeskPending';
import { NEED_TAGS } from './tagPoolAccess';

/** 各状态的颜色（柚子的主题色；room-* 四色只给房态用，tests/room-colors.test.ts） */
export const STATE_STYLE: Record<LockerState, string> = {
  free: 'border-dashed border-line-strong bg-paper/60 text-ink-2',
  in_use: 'border-pine/40 bg-pine-soft text-pine',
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
  const dirty = s === 'free' && Boolean(sync?.needsCleaning);
  const consumptionLocked = Boolean(v && (sync?.desiredMode === 'consumption' || sync?.remoteMode === 'consumption'));
  const badge: { label: string; cls: string; testId?: string } | null =
    v && sync?.manualEntryVisitId === v.id && !consumptionLocked
      ? { label: '核对解锁', cls: 'bg-yuzu-soft text-yuzu-deep font-bold', testId: `locker-manual-entry-${t.code}` }
      : sync?.issues.includes('sync_error')
        ? { label: LOCKER_SYNC_ISSUE_LABELS.sync_error, cls: 'bg-clay text-paper font-bold', testId: `locker-sync-issue-${t.code}` }
        : sync?.issues.includes('mode_mismatch')
          ? { label: LOCKER_SYNC_ISSUE_LABELS.mode_mismatch, cls: 'bg-clay text-paper font-bold', testId: `locker-sync-issue-${t.code}` }
          : consumptionLocked
            ? { label: '消费禁开', cls: 'bg-clay text-paper font-bold', testId: `locker-consumption-${t.code}` }
            : dirty
              ? { label: '待打扫', cls: 'border border-yuzu/60 bg-yuzu-soft text-yuzu-deep font-bold', testId: `locker-cleaning-${t.code}` }
              : sync?.remoteRunStatus === 'lock_fault'
                ? { label: '锁异常', cls: 'bg-clay-soft text-clay font-semibold', testId: `locker-sync-issue-${t.code}` }
                : sync?.remoteRunStatus === 'comm_fault'
                  ? { label: '锁离线', cls: 'bg-paper-3 text-ink-3 font-medium', testId: `locker-sync-issue-${t.code}` }
                  : null;
  const line = v
    ? v.awaySince
      ? `外出 ${formatTime(v.awaySince)} 出去`
      : stayText(v.checkedInAt, now)
    : s === 'locked'
      ? (t.lockReason ?? '')
      : s === 'repair' || s === 'paused'
        ? (t.serviceNote ?? '')
        : dirty
          ? `刚退牌${idle !== null ? ` · ${idleText(idle)}` : ''}`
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
      aria-label={`柜 ${t.code}，${LOCKER_STATE_LABELS[s]}${dirty ? '，待打扫' : ''}`}
      className={cn(
        'tap relative flex min-h-[76px] w-full flex-col rounded-xl border px-2.5 py-2 text-left',
        dirty ? 'border-yuzu/60 bg-yuzu-soft/30 text-ink' : STATE_STYLE[s],
        selected && 'ring-2 ring-yuzu ring-offset-1',
      )}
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
        {badge && (
          <span className={cn('shrink-0 rounded-full px-1.5 text-[12px] leading-[18px] whitespace-nowrap', badge.cls)} data-testid={badge.testId}>
            {badge.label}
          </span>
        )}
        {just && <span className="ml-auto shrink-0 rounded-full whitespace-nowrap bg-yuzu px-1.5 text-[12px] leading-[18px] font-bold text-on-bright">刚刚</span>}
      </span>
      <span className="text-[12.5px] font-semibold">{dirty ? '空闲 · 待打扫' : LOCKER_STATE_LABELS[s]}</span>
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
  busy,
  onSyncClothes,
  onToggleClean,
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
  busy?: boolean;
  onSyncClothes?: (mode: LockerClothesMode) => void;
  onToggleClean?: (dirty: boolean) => void;
  acts: Act[];
  onAct: (key: string) => void;
}) {
  const s = lockerState(t);
  const v = t.visit;
  const tier = cabinetTierOf(t, parity);
  const dirty = !v && Boolean(sync?.needsCleaning);
  const consumptionLocked = Boolean(v && (sync?.desiredMode === 'consumption' || sync?.remoteMode === 'consumption'));
  const health = lockerHealth(!!canSync, sync, now);
  const hasSyncError = Boolean(sync?.issues.includes('sync_error') || sync?.issues.includes('mode_mismatch'));
  return (
    <section className={SIDE_BOX} data-testid="locker-detail">
      <h2 className="text-[13px] font-bold text-ink-3">选中这个柜</h2>
      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <b className="num text-[20px]">{t.code}</b>
        <span className="text-[12.5px] text-ink-2">
          {zoneTitle(zoneKeyOf(t))}
          {t.kind === 'vip' ? ` · VIP ${t.vipLevel} 级` : ''}
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <span className={cn('inline-block rounded-full border px-2 py-0.5 text-[12.5px] font-semibold', STATE_STYLE[s])} data-testid="locker-detail-state">
          {LOCKER_STATE_LABELS[s]}
        </span>
        {dirty && <span className="inline-block rounded-full border border-yuzu/60 bg-yuzu-soft px-2 py-0.5 text-[12px] font-bold text-yuzu-deep">待打扫</span>}
        {consumptionLocked && (
          <span className="inline-block rounded-full bg-clay px-2 py-0.5 text-[12px] font-bold text-paper" data-testid="locker-detail-consumption">
            消费禁开中
          </span>
        )}
      </div>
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
            {v.awaySince && (
              <Row k="外出">
                <span className="font-semibold text-yuzu-deep">{formatTime(v.awaySince)} 出去，还没回来（牌照旧占着）</span>
              </Row>
            )}
            {(v.awayLocked || v.awayLockUntil) && <Row k="锁牌外出">{awayUntilText(v.awayLockUntil, formatTime)}</Row>}
            {phone !== undefined && <Row k="手机柜">{phone ?? '没占'}</Row>}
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
          </>
        ) : s === 'inactive' ? (
          <Row k="说明">停用了：停用的柜在后台「手牌」启用</Row>
        ) : (
          <Row k="说明">{dirty ? '客人已离场待打扫；打扫完点下方「标为已打扫」' : '空着，发卡台可以发'}</Row>
        )}
        {!v && t.locked && s !== 'locked' && <Row k="锁定">{t.lockReason || '没写原因'}</Row>}
      </dl>
      {!v && s !== 'inactive' && canLockers && onToggleClean && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {dirty ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => onToggleClean(false)}
              className="tap relative h-8 rounded-full border border-pine/50 bg-pine text-paper px-3 text-[12.5px] font-semibold disabled:opacity-60"
              data-testid="locker-mark-clean"
            >
              标为已打扫
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => onToggleClean(true)}
              className="tap relative h-8 rounded-full border border-line-strong bg-paper-2 px-3 text-[12px] font-semibold text-ink-2 disabled:opacity-60"
              data-testid="locker-mark-dirty"
            >
              标为待打扫
            </button>
          )}
        </div>
      )}
      <Acts acts={acts} onAct={onAct} />
      {canSync && (
        <div className="mt-3 border-t border-line pt-2.5" data-testid="locker-detail-sync">
          <h3 className="text-[12.5px] font-bold text-ink-3">泰格衣柜锁同步</h3>
          <dl className="mt-1.5 space-y-1">
            <Row k="同步状态">
              <span className={cn('font-semibold', hasSyncError ? 'text-clay' : 'text-ink')}>{sync ? LOCKER_SYNC_STATUS_LABELS[sync.syncStatus] : '未同步'}</span>
              {sync?.desiredMode ? ` · ${LOCKER_CLOTHES_MODE_LABELS[sync.desiredMode]}` : ''}
              {sync?.desiredSource ? `（${LOCKER_SYNC_SOURCE_LABELS[sync.desiredSource]}）` : ''}
            </Row>
            <Row k="硬件状态">
              <span className={cn(health === 'ok' ? 'text-pine' : health === 'lock_fault' ? 'font-semibold text-clay' : 'text-ink-2')}>
                {health === 'stale' ? '已过期，请试锁' : health === 'missing' ? '未回报，请试锁' : health === 'disabled' ? '未接桥' : LOCKER_REMOTE_RUN_LABELS[health]}
              </span>
              {sync?.remoteMode ? ` · ${LOCKER_REMOTE_MODE_LABELS[sync.remoteMode]}` : ''}
            </Row>
            {sync?.syncedAt && <Row k="同步时刻">{formatDateTime(sync.syncedAt)}</Row>}
            {sync?.lastError && (
              <Row k="失败原因">
                <span className="text-clay">{sync.lastError}</span>
              </Row>
            )}
          </dl>
          {v && sync?.manualEntryVisitId === v.id && !consumptionLocked && (
            <p className="mt-2 text-[13px] font-semibold text-yuzu-deep" data-testid="locker-manual-entry">
              补录进场早于上次离场，未自动解锁。核对客人和柜号后，点「同步解锁（进场）」让手牌可用。「开柜」只开这一次。
            </p>
          )}
          {canLockers && onSyncClothes && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {v && consumptionLocked ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSyncClothes('in')}
                  className="tap relative h-8 rounded-full border border-pine bg-pine px-3 text-[12px] font-semibold text-paper disabled:opacity-60"
                  data-testid="locker-sync-in"
                >
                  解除禁开（恢复解锁）
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSyncClothes('in')}
                  className="tap relative h-8 rounded-full border border-pine/50 bg-pine-soft px-3 text-[12px] font-semibold text-pine disabled:opacity-60"
                  data-testid="locker-sync-in"
                >
                  同步解锁（进场）
                </button>
              )}
              {v && !consumptionLocked && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSyncClothes('consumption')}
                  className="tap relative h-8 rounded-full border border-clay/50 bg-clay-soft px-3 text-[12px] font-semibold text-clay disabled:opacity-60"
                  data-testid="locker-sync-consumption"
                >
                  消费禁开（暂锁）
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => onSyncClothes('free')}
                className="tap relative h-8 rounded-full border border-line-strong bg-card px-3 text-[12px] font-semibold text-ink disabled:opacity-60"
                data-testid="locker-sync-free"
              >
                同步关锁（空闲）
              </button>
            </div>
          )}
        </div>
      )}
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
              清卡（写原因）{canClear ? '' : ` · ${NEED_TAGS}`}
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

/** 泰格 V4.0 衣柜锁同步汇总与对账控制（接了 sync 能力才显示；去除芯片号字节序误报，分层展示在线/离线/异常） */
export function TaigeSyncBox({
  overview,
  now,
  failedText,
  busy,
  onReconcile,
  onRetry,
}: {
  overview: LockerSyncOverview | null;
  now: number;
  failedText: string | null;
  busy: boolean;
  onReconcile: () => void;
  onRetry: () => void;
}) {
  const s = overview?.enabled ? summarizeLockerSync(overview.items, true, now) : null;
  const actionable = s ? s.failed + s.pending + s.modeMismatch : 0;
  const unknown = s ? s.missing + s.stale : 0;
  return (
    <section className={SIDE_BOX} data-testid="locker-taige-sync">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-bold">泰格衣柜锁状态</h2>
        {s && !failedText && (
          <span className={cn('text-[12.5px] font-semibold', s.fault || actionable ? 'text-clay' : 'text-ink-2')}>
            {s.fault || actionable ? '请核对异常' : unknown ? '锁况不全' : `共 ${s.total} 个`}
          </span>
        )}
      </div>
      {failedText ? (
        <p className="mt-1 text-[12.5px] text-clay">取同步状态失败：{failedText}</p>
      ) : s ? (
        <div className="mt-2 grid grid-cols-2 gap-1.5 text-[12px]">
          <div className="rounded-[10px] border border-line bg-paper-2 px-2.5 py-1.5">
            <span className="block text-ink-3">指令同步</span>
            <b className="num text-[13.5px] text-ink">
              {s.synced} / {s.total}
            </b>
          </div>
          <div className="rounded-[10px] border border-line bg-paper-2 px-2.5 py-1.5">
            <span className="block text-ink-3">锁在线正常</span>
            <b className="num text-[13.5px] text-pine">{s.ok}</b>
          </div>
          <div className="rounded-[10px] border border-line bg-paper-2 px-2.5 py-1.5">
            <span className="block text-ink-3">锁离线 / 锁异常</span>
            <b className="num text-[13.5px] text-ink">
              {s.commFault} / <span className={cn(s.lockFault > 0 && 'text-clay')}>{s.lockFault}</span>
            </b>
          </div>
          <div className="rounded-[10px] border border-line bg-paper-2 px-2.5 py-1.5">
            <span className="block text-ink-3">待重试 / 锁态不符</span>
            <b className={cn('num text-[13.5px]', actionable > 0 ? 'text-clay' : 'text-ink')}>
              {s.pending + s.failed} / {s.modeMismatch}
            </b>
          </div>
          {s.consumptionLocked > 0 && (
            <div className="col-span-2 rounded-[10px] border border-clay/30 bg-clay-soft/60 px-2.5 py-1.5 text-[12px] font-semibold text-clay">
              消费禁开暂锁中：<span className="num">{s.consumptionLocked}</span> 个（风控/催结账）
            </div>
          )}
        </div>
      ) : (
        <p className="mt-1 text-[12.5px] text-ink-3">正在读取泰格衣柜同步状态……</p>
      )}
      {s && !failedText && unknown > 0 && (
        <p className="mt-1.5 text-[12.5px] font-semibold text-yuzu-deep" data-testid="locker-sync-stale">
          未回报 {s.missing} · 已过期 {s.stale}，发牌前请先试锁
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={onReconcile}
          className="tap relative h-8 rounded-full border border-line-strong bg-card px-3 text-[12px] font-semibold disabled:opacity-60"
          data-testid="locker-sync-reconcile"
        >
          立即对账状态
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onRetry}
          className="tap relative h-8 rounded-full border border-line-strong bg-card px-3 text-[12px] font-semibold disabled:opacity-60"
          data-testid="locker-sync-retry"
        >
          一键重试失败
        </button>
      </div>
    </section>
  );
}

/** 柜子清洁（免清洁卡）：前台自主查看待打扫数量并按区一键刷新（F7） */
export function CleanBox({
  zoneLabel,
  zoneDirtyCount,
  totalDirtyCount,
  canLockers,
  remote,
  busy,
  onCleanZone,
}: {
  zoneLabel: string;
  zoneDirtyCount: number;
  totalDirtyCount: number;
  canLockers: boolean;
  /** 接了柜锁控制器、能远程开柜 */
  remote: boolean;
  busy: boolean;
  onCleanZone: () => void;
}) {
  return (
    <section className={SIDE_BOX} data-testid="locker-clean">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-bold">柜子清洁（免清洁卡）</h2>
        <span className={cn('rounded-full px-2 py-0.5 text-[12px] font-semibold', totalDirtyCount > 0 ? 'bg-yuzu-soft text-yuzu-deep' : 'bg-paper-3 text-ink-3')}>
          全店待打扫 <b className="num">{totalDirtyCount}</b>
        </span>
      </div>
      <p className="mt-1 text-[12.5px] text-ink-2">
        {zoneLabel}待打扫 <b className="num text-ink">{zoneDirtyCount}</b> 个。退牌或换牌离场自动标待打扫；
        {remote ? (
          <>
            无清洁卡时按 <Kbd>F5</Kbd> 远程开柜打扫后刷新即可。
          </>
        ) : (
          '没接柜锁控制器，用清洁卡开柜打扫，扫完再刷新。'
        )}
      </p>
      {canLockers && (
        <button
          type="button"
          disabled={busy || zoneDirtyCount === 0}
          onClick={onCleanZone}
          className={cn(
            'tap relative mt-2 h-8 rounded-full border px-3 text-[12px] font-semibold disabled:opacity-50',
            zoneDirtyCount > 0 ? 'border-pine/50 bg-pine-soft text-pine' : 'border-line bg-paper-2 text-ink-3',
          )}
          data-testid="locker-zone-clean"
        >
          本区全部已打扫（{zoneDirtyCount}） <Kbd>F7</Kbd>
        </button>
      )}
    </section>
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
        <li>锁定、解锁、报修、修好了、暂停、恢复都写原因；锁定前台能做，解锁归前厅部负责人及以上，报修、修好了、暂停、恢复{NEED_TAGS}（店主在后台「岗位权限」里给）。</li>
        <li>柜况页与衣柜远程开柜 / 泰格同步权限面向前厅部（含普通员工）、总经办、技术支持部与总裁；在用的柜开之前再确认一次客人在场。</li>
        <li>写卡、清卡、远程开与释放手机柜也{NEED_TAGS}；锁牌外出不锁衣柜，反结账恢复在店默认不自动解锁。</li>
        <li>开柜、写卡、清卡没收到回话的不说没成：开柜到柜前看，写卡清卡放卡读一次核对。</li>
        <li>选中任意衣物柜、VIP 柜或手机柜后刷万能卡，可应急开柜并实时记入「万能卡」独立操作日志。</li>
      </ul>
    </details>
  );
}
