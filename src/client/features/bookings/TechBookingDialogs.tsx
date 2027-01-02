// 预约技师的两个弹窗（docs/TECH_1213.md 第 6 节）：
//   · 新建：预约类型、手牌号、技师号、项目与等级、日期时间、联系电话、姓名、备注、先付款；姓名、电话、技师号、预约时间必填；
//   · 一张单的下一步（登记已付款、技师接单、钟房确认）、小程序单的确认、到店、取消。
// 写操作都走前台的「结果待确认」（超时、断网、服务器出错：查回 / 原样重提 / 确认作废，不给「重试」）。
// 店主 2026-12-14（TB5，docs/TECH_1213.md 第 10 节）：技师预约从前台「预约」撤掉，原来只在那里的一报多、改时间、记爽约挪过来——
// 用前台同一个弹窗（BatchBookingDialog、BookingActionDialog），先取那一天的预约看板（技师名单、项目、预约规则）再打开。

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { describeDate } from '@shared/labels';
import { TECH_GRADE_LABELS, TECH_GRADES, type TechGrade } from '@shared/technicians';
import { TECH_BOOKING_STEP_LABELS, TECH_BOOKING_TYPE_LABELS, TECH_BOOKING_TYPES, type TechBookingList, type TechBookingRow, type TechBookingStep, type TechBookingType } from '@shared/tech-bookings';
import { MAX_BOOKING_NOTE, type BookingBoard } from '@shared/bookings';
import { shiftDate } from '@shared/labels';
import { api } from '../../lib/api';
import { useReasons, useSession } from '../../lib/session';
import { parseStoreWall } from '../../lib/storeTime';
import { formatTime } from '../../lib/utils';
import { ReasonChips } from '../../components/ReasonChips';
import { Dialog } from '../../components/Overlay';
import { useRecordHold } from '../../components/RecordHold';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice, Options, Segmented, Select, Skeleton } from '../../components/ui';
import { LoadFailed } from '../../components/LoadFailed';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { BatchBookingDialog } from './BatchBookingDialog';
import { BookingActionDialog, bookingBoardKey } from './BookingActionDialog';

export type TechBookingAction = TechBookingStep | 'mp_confirm' | 'arrive' | 'cancel' | 'push_tech';

/** 新建、改动返回的单与「结果待确认」查回的单（前台预约的形状）共有的几项 */
type Done = { id: number; bookingNo: string; businessDate: string };

const ACTION_TITLES: Record<TechBookingAction, string> = { ...TECH_BOOKING_STEP_LABELS, mp_confirm: '确认预约', arrive: '到店', cancel: '取消预约', push_tech: '推送技师确认' };
const PHONE = /^1\d{10}$/;

export function TechBookingCreateDialog({ today, onClose }: { today: string; onClose: (createdOn: string | null) => void }) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const options = useQuery({ queryKey: ['tech-bookings', today, today], queryFn: () => api.get<TechBookingList>(`/api/tech-bookings?from=${today}&to=${today}`) });
  const [type, setType] = useState<TechBookingType>('store');
  const [tag, setTag] = useState('');
  const [techNo, setTechNo] = useState('');
  const [itemId, setItemId] = useState<number | null>(null);
  const [tier, setTier] = useState<TechGrade | null>(null);
  const [day, setDay] = useState(today);
  const [time, setTime] = useState('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [payFirst, setPayFirst] = useState(false);
  const op = useFrontdeskOp<Done>({ type: 'booking_create', visitId: null, staffName: session.staff.displayName, pick: (f) => (f.type === 'booking_create' ? f.booking : null) });
  const list = options.data;
  const tech = list?.technicians.find((t) => t.techNo === techNo.trim()) ?? null;
  const items = list ? list.items.filter((i) => !tech || !tech.itemIds || tech.itemIds.includes(i.id)) : [];
  const item = items.find((i) => i.id === itemId) ?? null;
  const tagCode = normalizeTagCode(tag);
  const phoneText = phone.replace(/[\s-]/g, '');
  const missing = [!name.trim() && '姓名', !PHONE.test(phoneText) && '联系电话', !tech && '技师号', !item && '项目', !time && '预约时间'].filter(Boolean) as string[];
  const tagBad = !!tagCode && !/^[A-Z]{0,2}[0-9]{1,5}$/.test(tagCode);
  const finish = (b: Done) => {
    void qc.invalidateQueries({ queryKey: ['tech-bookings'] });
    void qc.invalidateQueries({ queryKey: ['bookings'] });
    toast({ tone: 'success', title: `已预约 ${b.bookingNo}`, body: `${describeDate(b.businessDate).md} ${tech ? `${tech.techNo} 号 ${tech.name}` : ''}` });
    onClose(b.businessDate);
  };
  const submit = async () => {
    if (missing.length || tagBad || !tech || !item) return;
    const startsAt = parseStoreWall(`${day}T${time}`)?.toISOString();
    if (!startsAt) return;
    const body = {
      bookingType: type,
      tagCode,
      technicianId: tech.id,
      itemId: item.id,
      itemTier: item.tiered ? (tier ?? (tech.grade === 'premium' ? 'premium' : 'professional')) : null,
      startsAt,
      guestPhone: phoneText,
      guestName: name.trim(),
      note: note.trim(),
      payFirst,
    };
    const b = await op.submit((key) => ({
      url: '/api/tech-bookings',
      body: { clientKey: key, ...body },
      tagCodes: ['预约技师'],
      summary: `预约技师 ${tech.techNo} 号 ${describeDate(day).md} ${time}`,
      amount: null,
      bookingPage: 'tech',
    }));
    if (b) finish(b);
  };
  return (
    <Dialog
      open
      onClose={op.busy ? () => {} : () => onClose(null)}
      title="新建技师预约"
      description="姓名、联系电话、技师号、预约时间必填"
      footer={
        <>
          <Button variant="ghost" onClick={() => onClose(null)} disabled={op.busy}>
            取消
          </Button>
          <Button variant="primary" size="lg" disabled={missing.length > 0 || tagBad || op.locked} loading={op.busy} onClick={submit} data-testid="tb-create-submit">
            预约
          </Button>
        </>
      }
    >
      <PendingPanel op={op} onResolved={finish} />
      {!list ? (
        <Skeleton className="h-60" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="tb-create">
          <Field label="预约类型" className="sm:col-span-2">
            <Segmented ariaLabel="预约类型" value={type} onChange={setType} options={TECH_BOOKING_TYPES.map((t) => ({ value: t, label: TECH_BOOKING_TYPE_LABELS[t] }))} />
          </Field>
          <Field
            label="技师号（必填）"
            htmlFor="tb-tech"
            hint={techNo.trim() ? (tech ? `${tech.techNo} 号 ${tech.name}${tech.nickname ? `（${tech.nickname}）` : ''}` : '没有这个工号的在职技师') : undefined}
          >
            <Input id="tb-tech" value={techNo} onChange={(e) => setTechNo(e.target.value)} inputMode="numeric" placeholder="例如 18" data-autofocus data-testid="tb-tech" />
          </Field>
          <Field label="手牌号" htmlFor="tb-tag" error={tagBad ? '手牌号格式不对（例如 A023、118）' : null}>
            <Input id="tb-tag" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="选填，例如 A023" data-testid="tb-tag" />
          </Field>
          <Field label="项目名称（必填）" htmlFor="tb-item" hint={tech && tech.itemIds ? '只列这位技师能做的项目' : undefined}>
            <Select
              id="tb-item"
              value={itemId ?? ''}
              onChange={(e) => {
                setItemId(Number(e.target.value) || null);
                setTier(null);
              }}
              data-testid="tb-item"
            >
              <option value="">选项目</option>
              <Options of={items} label={(i) => `${i.category} · ${i.name}（${i.minutes} 分钟）`} />
            </Select>
          </Field>
          <Field label="项目等级" hint={item && !item.tiered ? '这个项目只有一个价' : '默认按技师的等级'}>
            <Segmented
              ariaLabel="项目等级"
              value={tier ?? (tech?.grade === 'premium' ? 'premium' : 'professional')}
              onChange={setTier}
              options={TECH_GRADES.map((g) => ({ value: g, label: TECH_GRADE_LABELS[g], disabled: !item?.tiered }))}
            />
          </Field>
          <Field label="预约日期（必填）" htmlFor="tb-day">
            <Input id="tb-day" type="date" value={day} min={today} onChange={(e) => setDay(e.target.value)} data-testid="tb-day" />
          </Field>
          <Field label="预约时间（必填）" htmlFor="tb-time">
            <Input id="tb-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} data-testid="tb-time" />
          </Field>
          <Field label="姓名（必填）" htmlFor="tb-name">
            <Input id="tb-name" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} data-testid="tb-name" />
          </Field>
          <Field label="联系电话（必填）" htmlFor="tb-phone" error={phoneText && !PHONE.test(phoneText) ? '请输入 11 位手机号' : null}>
            <Input id="tb-phone" value={phone} inputMode="tel" onChange={(e) => setPhone(e.target.value)} data-testid="tb-phone" />
          </Field>
          <Field label="备注" htmlFor="tb-note" className="sm:col-span-2">
            <Input id="tb-note" value={note} maxLength={MAX_BOOKING_NOTE} onChange={(e) => setNote(e.target.value)} data-testid="tb-note" />
          </Field>
          <label className="flex items-center gap-2 text-[13.5px] sm:col-span-2">
            <input type="checkbox" checked={payFirst} onChange={(e) => setPayFirst(e.target.checked)} className="size-4" data-testid="tb-pay-first" />
            先付款（从「待支付」开始；前台收款后点「登记已付款」）
          </label>
          {missing.length > 0 && (
            <p className="text-[13px] text-ink-3 sm:col-span-2" data-testid="tb-missing">
              还要填：{missing.join('、')}
            </p>
          )}
          {op.state.phase === 'error' && (
            <Notice tone="error" className="sm:col-span-2">
              {op.state.message}
            </Notice>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** toRooms：这个账号能不能去康美养生选房派钟（列表上「去康美选房」同一个条件） */
export function TechBookingActionDialog({ row: b, action, toRooms, onClose }: { row: TechBookingRow; action: TechBookingAction; toRooms: boolean; onClose: () => void }) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const cancelReasons = useReasons('bookingCancelReasons');
  const [tag, setTag] = useState(b.tagCode);
  const [reason, setReason] = useState('');
  const op = useFrontdeskOp<Done>({
    type: 'booking_change',
    visitId: null,
    bookingId: b.id,
    staffName: session.staff.displayName,
    pick: (f) => (f.type === 'booking_change' ? f.booking : null),
  });
  // 先占住（防并发 BK29）：别处正在处理同一张预约的当场问，不等提交才说「刚被改过」
  const held = useRecordHold({ kind: 'booking', act: 'handle', id: b.id, name: `预约 ${b.bookingNo}`, why: '两边一起改，后提交的会被退回。', locked: op.busy || op.locked, onDrop: onClose });
  const tagCode = normalizeTagCode(tag);
  const ok = action === 'arrive' ? TAG_CODE_PATTERN.test(tagCode) : action === 'cancel' ? reason.trim().length >= 2 : true;
  const finish = () => {
    void qc.invalidateQueries({ queryKey: ['tech-bookings'] });
    void qc.invalidateQueries({ queryKey: ['bookings'] });
    // 前厅部登记到店、不派钟：留在这一页说清楚接下来谁办（原来照样送去康美养生，那一页弹红「没有派钟权限」。试营业前排查 2026-12-31）
    const waiting = action === 'arrive' && !toRooms;
    toast({ tone: 'success', title: `${b.bookingNo} 已${ACTION_TITLES[action]}`, body: waiting ? '等保健部、康美部派钟；派好了这一行写「已派钟」' : undefined });
    onClose();
    // 到店以后默认去康美养生选房派钟（自动带手牌、项目、固定技师与扩钟标记；店主 2026-12-16 确认）
    if (action === 'arrive' && toRooms) navigate(`/crm/room-center?booking=${b.id}`);
  };
  const submit = async () => {
    if (!ok) return;
    const step = action === 'pay' || action === 'accept' || action === 'confirm';
    const isPush = action === 'push_tech';
    const body = isPush
      ? { expectedVersion: b.version }
      : step
        ? { action, expectedVersion: b.version }
        : action === 'mp_confirm'
          ? { action: 'confirm', expectedVersion: b.version }
          : action === 'arrive'
            ? { action, tagCode }
            : { action, reason: reason.trim() };
    const r = await op.submit((key) => ({
      url: isPush ? `/api/tech-bookings/${b.id}/push-tech` : step ? `/api/tech-bookings/${b.id}/step` : `/api/bookings/${b.id}/change`,
      body: { clientKey: key, ...body },
      tagCodes: [b.bookingNo],
      summary: `${ACTION_TITLES[action]} ${b.bookingNo}`,
      amount: null,
      bookingPage: 'tech',
    }));
    if (r) finish();
  };
  return (
    <>
      {held}
      <Dialog
        open
        onClose={op.busy ? () => {} : onClose}
        title={`${ACTION_TITLES[action]} · ${b.bookingNo}`}
        description={`${formatTime(b.startsAt)} · ${b.techNo ? `${b.techNo} 号 ${b.techName}` : '不指定'} · ${b.memberName ?? b.guestName}`}
        footer={
          <>
            <Button variant="ghost" onClick={onClose} disabled={op.busy}>
              关闭
            </Button>
            <Button variant={action === 'cancel' ? 'danger' : 'primary'} size="lg" disabled={!ok || op.locked} loading={op.busy} onClick={submit} data-testid="tb-action-submit">
              {ACTION_TITLES[action]}
            </Button>
          </>
        }
      >
        <PendingPanel op={op} onResolved={finish} />
        <div className="space-y-3" data-testid="tb-action">
          {action === 'pay' && <p className="text-[13.5px]">只登记「已付款」（谁、几点登记的），钱照常在前台收；登记后到「待接单」。</p>}
          {action === 'accept' && <p className="text-[13.5px]">技师已同意接这张单；接单后到「待确认」，钟房确认后才能到店。</p>}
          {action === 'confirm' && <p className="text-[13.5px]">钟房确认这张单：确认后是「待使用」，客人来了点到店。</p>}
          {action === 'push_tech' && <p className="text-[13.5px]">向指定技师的手机端推送待确认接钟通知；技师本人确认后自动回传钟房等待客人到来。</p>}
          {action === 'mp_confirm' && <p className="text-[13.5px]">确认后顾客在小程序看到「已预约」。</p>}
          {action === 'arrive' && (
            <Field label="客人的手牌号（先在前台接待开手牌）" htmlFor="tb-arrive-tag">
              <Input id="tb-arrive-tag" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="例如 A023" data-autofocus data-testid="tb-arrive-tag" />
            </Field>
          )}
          {action === 'cancel' && (
            <Field label="取消原因" htmlFor="tb-cancel-reason">
              <ReasonChips reasons={cancelReasons} value={reason} onPick={setReason} />
              <Input id="tb-cancel-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="例如 客人改天" data-testid="tb-cancel-reason" />
              {b.status === 'arrived' && <p className="text-[12.5px] text-ink-3">客人已经到店：取消以后，给他留着的技师就放开，别的客人能约能派</p>}
            </Field>
          )}
          {op.state.phase === 'error' && <Notice tone="error">{op.state.message}</Notice>}
        </div>
      </Dialog>
    </>
  );
}

/** 那一天的预约看板（一报多、改时间、记爽约要它给的技师名单、项目与预约规则） */
function useBookingBoard(date: string) {
  return useQuery({ queryKey: bookingBoardKey(date), queryFn: () => api.get<BookingBoard>(`/api/bookings?date=${date}`) });
}

/** 看板还没取回来（或没取回来、单子不在那一天了）时先占着的弹窗 */
function BoardWait({ title, query, missing, onClose }: { title: string; query: UseQueryResult<BookingBoard>; missing: boolean; onClose: () => void }) {
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      footer={
        <Button variant="ghost" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div data-testid="tb-board-wait">
        {missing ? (
          <Notice tone="warning">这张单在那一天的预约里找不到了（可能刚改过时间），关掉后再从列表里点一次。</Notice>
        ) : query.isError ? (
          <LoadFailed title="预约看板没取回来" onRetry={() => void query.refetch()} retrying={query.isFetching} testId="tb-board-failed" />
        ) : (
          <Skeleton className="h-40" />
        )}
      </div>
    </Dialog>
  );
}

/** 改时间、记爽约（TB5：原来在前台「预约」，跟着技师预约挪过来）：前台同一个弹窗，换技师、选时段、爽约提示都照旧 */
export function TechBookingChangeDialog({ row, action, onClose }: { row: TechBookingRow; action: 'reschedule' | 'no_show'; onClose: () => void }) {
  const board = useBookingBoard(row.businessDate);
  const booking = board.data?.bookings.find((x) => x.id === row.id);
  if (board.data && booking) return <BookingActionDialog board={board.data} booking={booking} action={action} onClose={onClose} />;
  return <BoardWait title={`${action === 'reschedule' ? '改时间' : '记爽约'} · ${row.bookingNo}`} query={board} missing={!!board.data} onClose={onClose} />;
}

/** 一报多（TB5：原来在前台「预约」页头，挪到技师预约页头）：约正在看的那一天，过了的日子约今天，超出能约的天数约最远那一天 */
export function TechBatchBookingDialog({ day, today, onClose }: { day: string; today: string; onClose: (createdOn: string | null) => void }) {
  const board = useBookingBoard(today);
  if (!board.data) return <BoardWait title="一报多 · 技师预约" query={board} missing={false} onClose={() => onClose(null)} />;
  const lastDay = shiftDate(today, board.data.rules.maxDaysAhead);
  const date = day < today ? today : day > lastDay ? lastDay : day;
  return <BatchBookingDialog board={board.data} date={date} lastDay={lastDay} onClose={onClose} />;
}
