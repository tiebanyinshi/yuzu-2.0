// 8.2.37（店主 2026-11-30《房态中心改造》第五项，docs/V8237_ROOM_CENTER.md 第 5 节）：
//   · 补排技师（AssignDialog）：轮钟先开房、暂不指定技师（候排）的客人，有空闲技师了在房间详情里「排技师」——轮钟默认队列里第一位空闲、
//     能做这个项目的技师（改派别人要写原因），也可以改成点钟指定；挂账、派钟与登记同一条路，之后照样要技师到房核对手牌；
//   · 到房核对（ArriveDialog）：技师到了客人跟前，当面核对、自己填客人的手牌号（不带入）；对上了这一刻开始计时，对不上不开始、
//     记一条异常给前台（房态中心顶上的「到房核对异常」）。钟房的看板与房间详情共用这一个对话框。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { tierPrice, type PriceTier } from '@shared/catalog';
import type { BoardTechnician, ClockroomBoard } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import type { RoomCard, RoomCenterBoard, RoomGuestView } from '@shared/room-center';
import { spaceLabel } from '@shared/spaces';
import { CALL_TYPE_LABELS, canServe, gradeLabel, tierFor, type CallType } from '@shared/technicians';
import { api, ApiError, errorMessage } from '../../lib/api';
import { useCatalog } from '../../lib/queries';
import { useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { Button, Field, Input, Notice, Segmented, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { clockroomKey, foundPosted, roomUrl } from '../frontline/roomQueries';
import { DUAL_LABELS } from './RegisterDialog';

const dispatchable = (t: BoardTechnician) => t.active && !t.suspendedAt && (t.state === 'on' || t.state === 'rest');
const byTechNo = (a: BoardTechnician, b: BoardTechnician) => Number(a.techNo) - Number(b.techNo) || a.techNo.localeCompare(b.techNo);

/** 候排等了几分钟 */
export const awaitedMinutes = (since: string, now: number) => Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000));

export function AssignDialog({ room, guest, onClose, onDone }: { room: RoomCard; guest: RoomGuestView; onClose: () => void; onDone: (board: RoomCenterBoard | null) => void }) {
  const session = useSession();
  const catalog = useCatalog();
  const clock = useQuery({ queryKey: clockroomKey, queryFn: () => api.get<ClockroomBoard>('/api/clockroom') });
  const [callType, setCallType] = useState<CallType>('rotation');
  const [technicianId, setTechnicianId] = useState<number | null>(null);
  const [skipReason, setSkipReason] = useState('');
  const op = useFrontdeskOp<RoomCenterBoard | true>({ type: 'bill_post', visitId: guest.visitId, staffName: session.staff.displayName, pick: foundPosted });
  const pending = guest.pending!;
  const board = clock.data;
  const rules = board?.techRules;
  const item = (catalog.data?.items ?? []).find((i) => i.id === pending.itemId) ?? null;
  // 专业价 / 资深价二选一的项目（与登记同一判断）：候排时选定的那一档不变，价格跟等级时只列这一档的技师
  const dual = !!item?.catalogCategory && item.prices.length === 2 && item.prices.every((p) => p.tier === 'professional' || p.tier === 'premium');
  const pickedTier: PriceTier | null = dual ? (pending.tier ?? 'professional') : null;
  const cant = (t: BoardTechnician) => {
    if (!item || !rules) return null;
    const why = canServe(t, item, rules.tierByGrade);
    if (why) return why;
    return dual && rules.tierByGrade && pickedTier && t.grade !== pickedTier ? `是${gradeLabel(t.grade)}，做不了${DUAL_LABELS[pickedTier]}` : null;
  };
  const queue = (board?.technicians ?? []).filter((t) => t.state === 'on' && !t.busy && !t.suspendedAt && !cant(t)).sort((a, b) => a.position! - b.position!);
  const list = callType === 'rotation' ? queue : (board?.technicians ?? []).filter(dispatchable).sort(byTechNo);
  const first = queue[0] ?? null;
  const tech = list.find((t) => t.id === technicianId) ?? (callType === 'rotation' ? first : null);
  const skipping = callType === 'rotation' && !!tech && !!first && tech.id !== first.id;
  const byGrade = !!rules?.tierByGrade && !!item && item.prices.length > 1;
  const chosenTier: PriceTier | null = item
    ? (pickedTier ?? (tech && rules ? tierFor(tech, item, pending.tier ?? item.prices[0]!.tier, rules.tierByGrade) : (pending.tier ?? item.prices[0]!.tier)))
    : null;
  const unit = item && chosenTier ? tierPrice(item.prices, chosenTier) : null;
  const total = unit !== null ? unit * pending.quantity : 0;
  const problem = !item
    ? '项目已停用，请退房后重新登记'
    : !tech
      ? callType === 'rotation'
        ? '还没有空闲、能做这个项目的技师'
        : '请选择技师'
      : cant(tech)
        ? `${tech.techNo} 号${cant(tech)}`
        : unit === null
          ? '这个项目没有这一档价格'
          : skipping && board!.rules.skipNeedsReason && skipReason.trim().length < 2
            ? `轮钟应派给 ${first!.techNo} 号 ${first!.name}；要改派请写原因`
            : null;
  const submit = async () => {
    if (problem || !tech || !item || !chosenTier) return;
    const done = await op.submit((key) => ({
      url: roomUrl(room.spaceId!, 'assign'),
      body: {
        clientKey: key,
        registrationId: guest.registrationId,
        technicianId: tech.id,
        callType,
        skipReason: skipping ? skipReason.trim() : undefined,
        tier: byGrade && !dual ? undefined : chosenTier,
        expectedTotal: total,
      },
      tagCodes: [guest.tagCode],
      summary: `补排技师 ${spaceLabel(room.code, room.name)}：${item.name}（${tech.techNo} 号 ${tech.name} · ${CALL_TYPE_LABELS[callType]}）`,
      amount: total,
    }));
    if (done) onDone(done === true ? null : done);
  };
  return (
    <Dialog
      open
      onClose={op.busy ? () => {} : onClose}
      width="max-w-2xl"
      title={`排技师 · ${spaceLabel(room.code, room.name)}`}
      description={`手牌 ${guest.tagCode} · ${pending.itemName}${pending.quantity > 1 ? ` × ${pending.quantity}` : ''}：排好以后挂账、派钟，技师到房核对手牌后开始计时`}
      footer={
        <>
          <span className="mr-auto self-center text-[13px]" data-testid="rc-assign-total">
            {problem ? <span className="text-clay">{problem}</span> : <Money cents={total} className="text-[18px] font-bold text-ink" />}
          </span>
          <Button variant="ghost" onClick={onClose} disabled={op.busy}>
            取消
          </Button>
          <Button variant="primary" disabled={!!problem || op.locked} loading={op.busy} onClick={() => void submit()} data-testid="rc-assign-submit">
            排技师
          </Button>
        </>
      }
    >
      <PendingPanel op={op} onResolved={(r) => onDone(r === true ? null : r)} />
      {clock.isError && !board ? (
        <LoadFailed title="技师没取回来" onRetry={() => void clock.refetch()} retrying={clock.isFetching} />
      ) : !board || !catalog.data ? (
        <Skeleton className="h-48" />
      ) : (
        <div className="space-y-3" data-testid="rc-assign">
          <Segmented<CallType>
            size="sm"
            ariaLabel="上钟方式"
            value={callType}
            onChange={(v) => {
              setCallType(v);
              setTechnicianId(null);
            }}
            options={[
              { value: 'rotation', label: CALL_TYPE_LABELS.rotation },
              { value: 'designated', label: `${CALL_TYPE_LABELS.designated}（指定技师）` },
            ]}
          />
          {list.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line-strong px-3 py-4 text-center text-[13px] text-ink-3" data-testid="rc-assign-none">
              {callType === 'rotation' ? '还没有空闲、能做这个项目的在岗技师：等有技师下钟再排，或改成点钟让客人等钟' : '没有上牌的技师（先在钟房上牌）'}
            </p>
          ) : (
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="rc-assign-techs">
              {list.map((t) => {
                const why = cant(t);
                const on = tech?.id === t.id;
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      disabled={!!why || op.locked}
                      onClick={() => setTechnicianId(t.id)}
                      aria-pressed={on}
                      className={cn(
                        'flex min-h-11 w-full items-center gap-2 rounded-lg border px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-50',
                        on ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-line-strong',
                      )}
                      data-testid={`rc-assign-tech-${t.techNo}`}
                    >
                      <span className="num w-9 shrink-0 text-[17px] font-bold">{t.techNo}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-bold">{t.name}</span>
                        <span className={cn('block truncate text-[12px]', why ? 'text-clay' : 'text-ink-3')}>
                          {why ?? (t.busy ? (t.busy.status === 'serving' ? '在钟上，排了要等钟' : '已有待上的钟') : callType === 'rotation' ? `轮钟第 ${t.position} 位` : `今日 ${t.todayClocks} 钟`)}
                          {!why && ` · ${gradeLabel(t.grade)}`}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {skipping && (
            <Field label={`改派原因（轮钟应派给 ${first!.techNo} 号 ${first!.name}）`} htmlFor="rc-assign-skip" hint="记进钟房日志">
              <Input id="rc-assign-skip" value={skipReason} maxLength={100} onChange={(e) => setSkipReason(e.target.value)} disabled={op.locked} data-testid="rc-assign-skip" />
            </Field>
          )}
          {unit !== null && (
            <p className="text-[13px] text-ink-3">
              {pending.itemName} {formatYuan(unit)}
              {pending.quantity > 1 ? ` × ${pending.quantity}` : ''}，挂在手牌 {guest.tagCode} 的账上
            </p>
          )}
        </div>
      )}
      {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-3" data-testid="rc-assign-error" />}
    </Dialog>
  );
}

/**
 * 到房核对：技师自己填客人的手牌号（输入框是空的，不带入）。对上了开始计时；对不上不开始，写明已上报前台。
 * session 给技师、项目、房间三样用来显示；成功以后 onDone（调用方刷新自己的看板）
 */
export function ArriveDialog({
  session: s,
  room,
  onClose,
  onDone,
}: {
  session: { id: number; techNo: string; techName: string; itemName: string };
  room: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [tag, setTag] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ mismatch: boolean; message: string } | null>(null);
  const submit = async () => {
    if (!tag.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/clockroom/sessions/${s.id}/arrive`, { tagCode: tag.trim() });
      onDone();
    } catch (e) {
      setError({ mismatch: e instanceof ApiError && e.code === 'TAG_MISMATCH', message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`到房核对 · ${s.techNo} 号 ${s.techName}`}
      description={`${room ? `${room} · ` : ''}${s.itemName}：技师到客人跟前，与客人当面核对手牌，自己填上客人的手牌号；对上了这一刻开始计时`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" disabled={!tag.trim()} loading={busy} onClick={() => void submit()} data-testid="rc-arrive-submit">
            核对并开始
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        data-testid="rc-arrive"
      >
        <Field label="客人的手牌号" htmlFor="rc-arrive-tag" hint="看客人手上的手牌填，不是从单子上抄">
          <Input
            id="rc-arrive-tag"
            value={tag}
            maxLength={16}
            autoComplete="off"
            onChange={(e) => setTag(e.target.value.toUpperCase())}
            placeholder="例如 A023"
            className="num text-[20px]"
            data-autofocus
            data-testid="rc-arrive-tag"
          />
        </Field>
        {error && (
          <Notice tone={error.mismatch ? 'warning' : 'error'} title={error.message} data-testid={error.mismatch ? 'rc-arrive-mismatch' : 'rc-arrive-error'}>
            {error.mismatch && '前台会看到这条异常，核实清楚再处理；核对对上之前不能开始服务。'}
          </Notice>
        )}
      </form>
    </Dialog>
  );
}
