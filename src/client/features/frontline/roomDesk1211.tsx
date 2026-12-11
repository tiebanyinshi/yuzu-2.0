/**
 * 房态页 2026-12-11 房态优化加的几样（docs/CRM_ROOM_FLOW.md 第 31–35 节），照这一页的做法：输两个字母、右下就地问一句、不弹窗——
 *   tx 提醒（需求 2）：给房里一位客人设叫醒等提醒，几点、写什么；到点推送给服务员 / 钟房，上面一条「客人提醒」里点完成或取消；
 *   tc 提成人 / 扩钟人（需求 3）：这一单记给谁，改的要写原因、留痕；
 *   xf 消费明细（需求 4、5）：查这张手牌的每一项，赠送 / 打折 / 改价 / 退项 / 拆项 / 转项（RoomDeskBill.tsx）；dy 打消费单（补打）；
 *   qs 清扫指派（需求 7）：待清的房间派给一位服务员；上面一条「待清 N 间没人打扫」点「一键分配」按当班的人均分。
 * 房间上的写操作带操作编号走「结果待确认」（space_dispatch / space_state，roomQueries.ts）；
 * 提醒的完成 / 取消、一键分配本身就只生效一次（再点一次：已经处理过的直说），断网时照收银台退项的说法「再点一次核对」。
 */
import { useState } from 'react';
import { BellRing, Brush } from 'lucide-react';
import type { RoomCard as Room, RoomCenterBoard, RoomGuestView } from '@shared/room-center';
import {
  CREDIT_KIND_LABELS,
  DEFAULT_REMINDER_CONTENT,
  MAX_REMINDER_CONTENT,
  creditText,
  parseRemindAt,
  reminderPhase,
  type CleanStaffList,
  type CreditKind,
  type RoomReminderView,
} from '@shared/room-center-1211';
import type { Permission } from '@shared/permissions';
import { api, ApiError, isRejected } from '../../lib/api';
import { cn, formatTime, uuid } from '../../lib/utils';
import { Button } from '../../components/ui';
import type { useAsk } from './deskKit';
import type { useRoomAction } from './roomQueries';
import { roomName } from './roomDeskModel';
import { RoomBillDialog } from './RoomDeskBill';

type Kit = ReturnType<typeof useAsk>;
type RoomAct = ReturnType<typeof useRoomAction>;

export interface Desk1211Ctx {
  kit: Kit;
  board: RoomCenterBoard | undefined;
  rooms: Room[];
  /** 选中这间房的调度动作（提醒、提成人）与房态动作（清扫指派） */
  moves: RoomAct;
  state: RoomAct;
  can: (p: Permission) => boolean;
  now: number;
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  no: (title: string, body?: string) => void;
  fail: (title: string, e: unknown) => void;
  refresh: (b?: RoomCenterBoard | null) => void;
  /** 点提醒里的房号：选中那间 */
  openRoom: (key: string) => void;
}

const newKey = () => uuid();

export function useDesk1211(c: Desk1211Ctx) {
  const { kit, no, say } = c;
  const [bill, setBill] = useState<{ visitId: number; title: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const pickGuest = async (r: Room, list: RoomGuestView[], what: string) => {
    if (list.length <= 1) return list[0] ?? null;
    const v = await kit.askFor({
      title: `${what} · ${roomName(r)}`,
      prompt: '哪一位客人',
      options: list.map((g) => ({ label: `手牌 ${g.tagCode}`, sub: g.guest && g.guest !== `手牌 ${g.tagCode}` ? g.guest : undefined, value: String(g.visitId) })),
      placeholder: '手牌号',
    });
    return list.find((g) => String(g.visitId) === v || g.tagCode.toUpperCase() === v?.trim().toUpperCase()) ?? null;
  };

  /** tx 设提醒：哪位客人、几点、写什么 */
  const remind = async (r: Room) => {
    if (!c.can('technician.dispatch')) return no('设提醒要「钟房派钟」权限');
    if (r.status !== 'in_use' || !r.guests.length || r.hotel || r.usage) return no(`${roomName(r)}没有客人`, '提醒设给技师房、床位上的客人');
    const g = await pickGuest(r, r.guests, '设提醒');
    if (!g) return;
    let at: number | null = null;
    while (at === null) {
      const t = await kit.askFor({ title: `设提醒 · 手牌 ${g.tagCode} · ${roomName(r)}`, prompt: '几点提醒？写 7:30、0730、7点30，或 +30（30 分钟以后）', placeholder: '时间' });
      if (t === null) return;
      const p = parseRemindAt(t, Date.now());
      if ('error' in p) no(p.error);
      else at = p.at;
    }
    const content = await kit.askFor({
      title: `设提醒 · 手牌 ${g.tagCode} · ${formatTime(new Date(at).toISOString())}`,
      prompt: `提醒什么？直接回车是「${DEFAULT_REMINDER_CONTENT}」`,
      options: [DEFAULT_REMINDER_CONTENT, '送醒酒茶', '提醒退房', '提醒加钟'].map((x) => ({ label: x, value: x })),
      fallback: DEFAULT_REMINDER_CONTENT,
      placeholder: `内容（${MAX_REMINDER_CONTENT} 个字以内）`,
    });
    if (content === null) return;
    const text = content.trim().slice(0, MAX_REMINDER_CONTENT) || DEFAULT_REMINDER_CONTENT;
    const when = new Date(at).toISOString();
    const ok = await c.moves.run('reminders', { visitId: g.visitId, remindAt: when, content: text }, `设提醒 ${r.code} 手牌 ${g.tagCode}：${formatTime(when)} ${text}`);
    if (ok) say(`已设提醒：${formatTime(when)} ${text}`, `手牌 ${g.tagCode} · ${roomName(r)}；到点推送给服务员和钟房，上面「客人提醒」里点完成`, r.key);
  };

  /** 提醒的完成 / 取消（上面「客人提醒」那一条里点） */
  const endReminder = async (x: RoomReminderView, how: 'done' | 'cancel') => {
    if (busy) return;
    const word = how === 'done' ? '完成' : '取消';
    let note = '';
    if (how === 'cancel') {
      const v = await kit.askFor({
        title: `取消提醒 · ${x.room} 手牌 ${x.tagCode}`,
        prompt: `「${formatTime(x.remindAt)} ${x.content}」不提醒了？写一下原因（选填）`,
        placeholder: '原因',
        fallback: '',
      });
      if (v === null) return;
      note = v.trim();
    }
    setBusy(`r${x.id}`);
    try {
      c.refresh(await api.post<RoomCenterBoard>(`/api/room-center/rooms/${x.spaceId}/reminders/${x.id}/${how}`, { clientKey: newKey(), note }));
      no(`提醒${word}了：${x.room} 手牌 ${x.tagCode}`, `${formatTime(x.remindAt)} ${x.content}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'REMIND_CLOSED') {
        c.refresh();
        return no('这条提醒已经处理过了', e.message);
      }
      c.fail(isRejected(e) ? `提醒没有${word}` : `提醒可能已经${word}：再点一次核对（处理过的会直说）`, e);
    } finally {
      setBusy(null);
    }
  };

  /** tc 提成人 / 扩钟人 */
  const credit = async (r: Room) => {
    if (!c.can('technician.dispatch')) return no('填提成人、扩钟人要「钟房派钟」权限');
    const regs = r.guests.filter((g) => g.registrationId !== null);
    if (!regs.length) return no(`${roomName(r)}没有登记的客人`, '提成人、扩钟人记在房态登记的单子上；补单时也能填');
    const g = await pickGuest(r, regs, '提成人 / 扩钟人');
    if (!g) return;
    const cur = (k: CreditKind) => g.credits?.find((x) => x.kind === k && (k === 'commission' || x.sessionId !== null));
    const kind = (await kit.askFor({
      title: `提成人 / 扩钟人 · 手牌 ${g.tagCode}`,
      prompt: '记哪一样（记给谁拿提成，跟着这一单走，改了留痕）',
      options: (['commission', 'extend'] as const).map((k) => ({ label: CREDIT_KIND_LABELS[k], sub: cur(k) ? `现在：${creditText(cur(k)!)}` : '还没填', value: k })),
    })) as CreditKind | null;
    if (kind !== 'commission' && kind !== 'extend') return;
    let sessionId: number | null = null;
    if (kind === 'extend') {
      const ss = g.sessions.filter((s) => s.clocks > 1 || s.status !== 'waiting');
      const list = ss.length ? ss : g.sessions;
      if (!list.length) return no(`手牌 ${g.tagCode} 还没有钟`, '扩钟人记在某一钟上：派了钟再填');
      const v =
        list.length === 1
          ? String(list[0]!.id)
          : await kit.askFor({
              title: `扩钟人 · 手牌 ${g.tagCode}`,
              prompt: '记在哪一钟上',
              options: list.map((s) => ({ label: `${s.itemName}`, sub: `${s.techNo} 号 ${s.techName}${s.clocks > 1 ? ` · ${s.clocks} 钟` : ''}`, value: String(s.id) })),
            });
      if (!v) return;
      sessionId = Number(v);
    }
    const before = g.credits?.find((x) => x.kind === kind && (kind === 'commission' || x.sessionId === sessionId));
    const no2 = await kit.askFor({
      title: `${CREDIT_KIND_LABELS[kind]} · 手牌 ${g.tagCode}`,
      prompt: `${before ? `现在是 ${creditText(before)}；` : ''}敲工号（技师号也行）回车；${before ? '敲 0 清掉' : ''}`,
      placeholder: '工号',
    });
    if (no2 === null) return;
    const personNo = no2.trim() === '0' ? '' : no2.trim().replace(/^[#＃]/, '');
    if (!personNo && !before) return no('没填工号', '不记的话按 Esc');
    let note = '';
    if (before) {
      const v = await kit.askFor({ title: `改${CREDIT_KIND_LABELS[kind]} · 手牌 ${g.tagCode}`, prompt: '为什么改？（至少 2 个字，记进操作记录）', placeholder: '原因' });
      if (v === null) return;
      if (v.trim().length < 2) return no('改的要写原因，至少 2 个字');
      note = v.trim();
    }
    const ok = await c.moves.run(
      'credits',
      { registrationId: g.registrationId, kind, sessionId, personNo, note },
      `${CREDIT_KIND_LABELS[kind]} ${r.code} 手牌 ${g.tagCode}：${personNo || '清掉'}${note ? `（${note}）` : ''}`,
    );
    if (ok) say(`${CREDIT_KIND_LABELS[kind]}${personNo ? `记为 ${personNo}` : '清掉了'}`, `手牌 ${g.tagCode} · ${roomName(r)}${before ? '；原来的留在记录里' : ''}`, r.key);
  };

  /** xf 消费明细 */
  const openBill = async (r: Room) => {
    if (!c.can('frontdesk.read')) return no('看消费明细要「前台查看」权限');
    if (!r.guests.length) return no(`${roomName(r)}没有客人`, '消费明细看的是房里客人的手牌账单');
    const g = await pickGuest(r, r.guests, '消费明细');
    if (!g) return;
    setBill({ visitId: g.visitId, title: `消费明细 · 手牌 ${g.tagCode} · ${roomName(r)}` });
  };

  /** dy 打消费单（补打也是这个）：这一张手牌的预结单 */
  const print = async (r: Room) => {
    if (!c.can('frontdesk.read')) return no('打消费单要「前台查看」权限');
    if (!r.guests.length) return no(`${roomName(r)}没有客人`);
    const g = await pickGuest(r, r.guests, '打消费单');
    if (!g) return;
    if (!window.open(`/print/prebill/${g.visitId}?auto=1`, '_blank', 'popup,width=420,height=760')) return no('打印窗口被浏览器拦下了', '允许这个网站弹出窗口后再输一次 dy');
    no(`正在打手牌 ${g.tagCode} 的消费单`, '项目、数量、单价、金额、技师都在单子上');
  };

  /** qs 清扫指派：待清的房间派给一位服务员（已经有人的是改派） */
  const clean = async (r: Room) => {
    if (!c.can('room.housekeep')) return no('指派清扫要「客房打扫、维修」权限');
    if (r.status !== 'dirty' || r.hotel) return no(`${roomName(r)}现在不是待清`, '客房的打扫在客房那边派；技师房、床位待清时才能指派');
    let list: CleanStaffList;
    try {
      list = await api.get<CleanStaffList>('/api/room-center/clean-staff');
    } catch (e) {
      return c.fail('能打扫的人没取到', e);
    }
    if (!list.staff.length) return no('没有能打扫的人', '后台给服务员开「客房打扫、维修」权限');
    const now = r.cleanTask;
    const v = await kit.askFor({
      title: `${now ? '改派' : '指派'}清扫 · ${roomName(r)}`,
      prompt: now ? `现在是 ${now.assigneeName} 在打扫；换给谁` : '派给谁打扫（当班的排前面，手上间数少的靠前）',
      options: list.staff
        .filter((s) => s.id !== now?.assigneeId)
        .map((s) => ({ label: s.name, sub: `${list.attendance ? (s.onDuty ? '当班' : '没打卡') : '当班'} · 手上 ${s.open} 间`, value: String(s.id) })),
      placeholder: '姓名',
    });
    if (!v) return;
    const s = list.staff.find((x) => String(x.id) === v) ?? list.staff.find((x) => x.name === v.trim() || x.username === v.trim());
    if (!s) return no(`没有「${v}」`);
    const ok = await c.state.run('clean-assign', { staffId: s.id }, `${now ? '改派' : '指派'}清扫 ${r.code}：${s.name}`);
    if (ok) say(`${roomName(r)}派给 ${s.name} 打扫`, '打扫好了在这里回车「清洁完成」，房间转空闲，任务自动结束', r.key);
  };

  /** 一键分配：没人打扫的待清房，按当班的人手上间数均分 */
  const autoClean = async () => {
    if (busy) return;
    setBusy('auto');
    try {
      const r = await api.post<{ assigned: number; staff: number; board: RoomCenterBoard }>('/api/room-center/clean-assign/auto', { clientKey: newKey() });
      c.refresh(r.board);
      no(r.assigned ? `分好了：${r.assigned} 间分给 ${r.staff} 位` : '没有要分的', r.assigned ? '谁打扫哪间写在房间卡片上；要换人选中那间输 qs' : '待清的房间都有人在打扫了');
    } catch (e) {
      c.fail(isRejected(e) ? '没有分' : '可能已经分好了：再点一次核对（分过的不重复分）', e);
    } finally {
      setBusy(null);
    }
  };

  const reminders = (c.board?.reminders ?? []).filter((x) => x.status === 'scheduled' || x.status === 'notified');
  const unassigned = c.rooms.filter((r) => r.status === 'dirty' && r.cleanTask === null);
  const bars = (
    <>
      {reminders.length > 0 && <RemindersBar list={reminders} now={c.now} busy={busy} canEnd={c.can('technician.dispatch')} onOpen={c.openRoom} onEnd={endReminder} />}
      {unassigned.length > 0 && c.can('room.housekeep') && (
        <p className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-paper-2 px-4 py-1.5 text-[12.5px] font-semibold text-ink-2" data-testid="room-clean-bar">
          <Brush className="size-3.5 text-ink-3" aria-hidden />
          待清 {unassigned.length} 间还没人打扫：
          {unassigned
            .slice(0, 8)
            .map((r) => roomName(r))
            .join('、')}
          {unassigned.length > 8 ? ' 等' : ''}
          <Button size="sm" variant="secondary" className="ml-auto" loading={busy === 'auto'} onClick={() => void autoClean()} data-testid="room-clean-auto">
            一键分配
          </Button>
        </p>
      )}
    </>
  );
  const dialog = bill && <RoomBillDialog visitId={bill.visitId} title={bill.title} onClose={() => setBill(null)} onChanged={() => c.refresh()} />;
  return { remind, credit, openBill, print, clean, bars, dialog, billOpen: !!bill };
}

/** 上面一条「客人提醒」：到点的标红（待处理），快到的标黄；点房号选中那间，完成 / 取消在这里点 */
function RemindersBar({
  list,
  now,
  busy,
  canEnd,
  onOpen,
  onEnd,
}: {
  list: RoomReminderView[];
  now: number;
  busy: string | null;
  canEnd: boolean;
  onOpen: (key: string) => void;
  onEnd: (x: RoomReminderView, how: 'done' | 'cancel') => void;
}) {
  const sorted = [...list].sort((a, b) => a.remindAt.localeCompare(b.remindAt));
  const due = sorted.filter((x) => reminderPhase(x, now) === 'due').length;
  return (
    <div className={cn('shrink-0 border-b border-line px-4 py-1.5 text-[12.5px]', due ? 'bg-clay/10' : 'bg-paper-2')} data-testid="room-reminders">
      <span className={cn('mr-2 inline-flex items-center gap-1 font-bold', due ? 'text-clay' : 'text-ink-2')}>
        <BellRing className="size-3.5" aria-hidden />
        客人提醒 {sorted.length}
        {due ? `（${due} 条到点待处理）` : ''}
      </span>
      {sorted.slice(0, 6).map((x) => {
        const ph = reminderPhase(x, now);
        return (
          <span key={x.id} className="mr-3 inline-flex items-center gap-1.5 py-0.5" data-testid={`room-reminder-${x.id}`}>
            <button type="button" className="font-semibold text-pine underline-offset-2 hover:underline" onClick={() => onOpen(`s${x.spaceId}`)}>
              {x.room}
            </button>
            <span className={cn('num', ph === 'due' ? 'font-bold text-clay' : ph === 'soon' ? 'font-semibold text-ember-deep' : 'text-ink-2')}>
              {formatTime(x.remindAt)} {x.tagCode} {x.content}
              {ph === 'due' ? ' · 待处理' : ''}
            </span>
            {canEnd && (
              <>
                <Button size="sm" variant={ph === 'due' ? 'primary' : 'secondary'} className="h-7 px-2" disabled={!!busy} onClick={() => onEnd(x, 'done')} data-testid={`room-reminder-done-${x.id}`}>
                  完成
                </Button>
                <Button size="sm" variant="ghost" className="h-7 px-2" disabled={!!busy} onClick={() => onEnd(x, 'cancel')}>
                  取消
                </Button>
              </>
            )}
          </span>
        );
      })}
      {sorted.length > 6 && <span className="text-ink-3">还有 {sorted.length - 6} 条，在「房态记录 → 提醒记录」里看</span>}
    </div>
  );
}
