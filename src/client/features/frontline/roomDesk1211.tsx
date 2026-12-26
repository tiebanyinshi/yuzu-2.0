/**
 * 房态页 2026-12-11 房态优化加的几样（docs/CRM_ROOM_FLOW.md 第 32–36 节），照这一页的做法：输两个字母、右下就地问一句、不弹窗——
 *   tx 提醒（需求 2）：给房里一位客人设叫醒等提醒，几点、写什么；到点推送给服务员 / 钟房，上面一条「客人提醒」里点完成或取消；
 *   xf 消费明细（需求 4、5）：查这张手牌的每一项，赠送 / 打折 / 改价 / 退项 / 拆项 / 转项（RoomDeskBill.tsx）；dy 打消费单（补打）；
 *   qs 指派（需求 7；店主 2026-12-14 改成派给查房员，第 49 节；同一天第二次分成清房员、查房员两套，第 50 节）：
 *      待清的房间派给今天的一位清房员、待查的派给今天的一位查房员（选人时看得到每位今天清 / 查了几间、几床）；
 *      状态小块选「待清」「待查」时下面一行写这一类几间、还没派的几间，点「一键分配」按床位均匀分，点「清房员」「查房员」打开窗口勾选今天是哪几位（RoomInspectors.tsx）；
 *      页头的「清房员」「查房员」也能打开（带还没派的间数）。不选这两类时不常驻占一行。
 * 房间上的写操作带操作编号走「结果待确认」（space_dispatch / space_state，roomQueries.ts）；
 * 提醒的完成 / 取消、一键分配本身就只生效一次（再点一次：已经处理过的直说），断网时照收银台退项的说法「再点一次核对」。
 */
import { useState } from 'react';
import { BellRing, Brush } from 'lucide-react';
import type { RoomCard as Room, RoomCenterBoard, RoomGuestView } from '@shared/room-center';
import {
  DEFAULT_REMINDER_CONTENT,
  MAX_REMINDER_CONTENT,
  CLEAN_DUTY_DONE,
  CLEAN_DUTY_STAFF,
  CLEAN_DUTY_STATUS,
  dutyOfStatus,
  parseRemindAt,
  reminderPhase,
  inspectorLoadText,
  type CleanDuty,
  type InspectorBoard,
  type RoomReminderView,
} from '@shared/room-center-1211';
import type { Permission } from '@shared/permissions';
import { api, ApiError, isRejected } from '../../lib/api';
import { serverNowMs } from '../../lib/serverClock';
import { cn, displayTimeZone, formatTime, uuid } from '../../lib/utils';
import { Badge, Button } from '../../components/ui';
import type { useRoomAction } from './roomQueries';
import { canKeepRooms, KEEP_ROOMS_WHY, roomName, type RoomTalk } from './roomDeskModel';
import { RoomBillDialog } from './RoomDeskBill';
import { DUTY_WORDS, InspectorsDialog, useRefreshInspectors, type AutoOutcome } from './RoomInspectors';

type RoomAct = ReturnType<typeof useRoomAction>;

export interface Desk1211Ctx extends RoomTalk {
  board: RoomCenterBoard | undefined;
  rooms: Room[];
  /** 选中这间房的调度动作（提醒）与房态动作（指派查房） */
  moves: RoomAct;
  state: RoomAct;
  can: (p: Permission) => boolean;
  now: number;
  refresh: (b?: RoomCenterBoard | null) => void;
  /** 点提醒里的房号：选中那间 */
  openRoom: (key: string) => void;
}

const newKey = () => uuid();

export function useDesk1211(c: Desk1211Ctx) {
  const { kit, no, say } = c;
  const [bill, setBill] = useState<{ visitId: number; roomKey: string; title: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // 打开的是哪一套的名单窗口（清房员 / 查房员）
  const [roster, setRoster] = useState<CleanDuty | null>(null);
  const refreshInspectors = useRefreshInspectors();
  // 这一套管的房（待清 / 待查，客房不在这里）与其中还没派人的：页头、状态小块下面那一行写几间，窗口里列出来
  const roomsOf = (d: CleanDuty) => c.rooms.filter((r) => !r.hotel && r.status === CLEAN_DUTY_STATUS[d]);
  const waitingOf = (d: CleanDuty) => roomsOf(d).filter((r) => !r.cleanTask);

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
      // 按门店系统的钟、门店时区算（服务端拿门店系统的钟核对「提醒时间已经过了」）
      const p = parseRemindAt(t, serverNowMs(), displayTimeZone());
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

  /** xf 消费明细（前台查看，或康美房态作用域查看房内客人消费明细） */
  const openBill = async (r: Room) => {
    if (!c.can('frontdesk.read') && !c.can('room.session') && !c.can('room.dispatch')) return no('看消费明细要「前台查看」或房态权限');
    if (!r.guests.length) return no(`${roomName(r)}没有客人`, '消费明细看的是房里客人的手牌账单');
    const g = await pickGuest(r, r.guests, '消费明细');
    if (!g) return;
    setBill({ visitId: g.visitId, roomKey: r.key, title: `消费明细 · 手牌 ${g.tagCode} · ${roomName(r)}` });
  };

  /** dy 打消费单（补打也是这个）：这一张手牌的预结单；无前台查看权限时带 room 参数走房内作用域接口 */
  const print = async (r: Room) => {
    if (!c.can('frontdesk.read') && !c.can('room.session') && !c.can('room.dispatch')) return no('打消费单要「前台查看」或房态权限');
    if (!r.guests.length) return no(`${roomName(r)}没有客人`);
    const g = await pickGuest(r, r.guests, '打消费单');
    if (!g) return;
    const url = c.can('frontdesk.read') ? `/print/prebill/${g.visitId}?auto=1` : `/print/prebill/${g.visitId}?auto=1&room=${encodeURIComponent(r.key)}`;
    if (!window.open(url, '_blank', 'popup,width=420,height=760')) return no('打印窗口被浏览器拦下了', '允许这个网站弹出窗口后再输一次 dy');
    no(`正在打手牌 ${g.tagCode} 的消费单`, '项目、数量、单价、金额、技师都在单子上');
  };

  /** qs 指派：待清的房间派给今天的一位清房员、待查的派给今天的一位查房员（已经有人的是改派）；今天活少的排前面 */
  const clean = async (r: Room) => {
    const duty = r.hotel ? null : dutyOfStatus(r.status);
    if (!duty) return no(`${roomName(r)}现在不是待清或待查`, '客房的打扫在客房那边派；技师房、床位待清时派清房员、待查时派查房员');
    const who = CLEAN_DUTY_STAFF[duty];
    const verb = DUTY_WORDS[duty].verb;
    if (!canKeepRooms(c.can)) return no(`指派${who}${KEEP_ROOMS_WHY}`);
    let b: InspectorBoard;
    try {
      b = await api.get<InspectorBoard>(`/api/room-center/inspectors?duty=${duty}`);
    } catch (e) {
      return c.fail(`${who}没取到`, e);
    }
    const list = b.staff.filter((s) => s.inspector);
    if (!list.length) {
      setRoster(duty);
      return no(`今天还没设${who}`, `先在「${who}」里勾上当天在班的康美部员工，保存以后再输 qs`);
    }
    const now = r.cleanTask;
    const options = list.filter((s) => s.id !== now?.assigneeId).sort((x, y) => x.doneBeds + x.openBeds - (y.doneBeds + y.openBeds) || x.doneRooms + x.openRooms - (y.doneRooms + y.openRooms));
    if (!options.length) return no(`今天只有 ${now?.assigneeName ?? ''} 一位${who}`, `要换人先点「${who}」多设几位`);
    const v = await kit.askFor({
      title: `${now ? '改派' : '指派'}${who} · ${roomName(r)}`,
      prompt: now ? `现在是 ${now.assigneeName} 在${verb}；换给谁（今天活少的排前面）` : `派给哪位${who}（今天活少的排前面）`,
      options: options.map((s) => ({ label: s.name, sub: `${b.attendance && !s.onDuty ? '没打上班卡 · ' : ''}${inspectorLoadText(s, duty)}`, value: String(s.id) })),
      placeholder: '姓名',
    });
    if (!v) return;
    const s = options.find((x) => String(x.id) === v) ?? options.find((x) => x.name === v.trim() || x.username === v.trim());
    if (!s) return no(`今天的${who}里没有「${v}」`);
    const ok = await c.state.run('clean-assign', { staffId: s.id }, `${now ? '改派' : '指派'}${who} ${r.code}：${s.name}`);
    refreshInspectors();
    const next = duty === 'clean' ? (c.board?.inspectStep === false ? '房间转空闲' : '房间转待查') : '房间转空闲';
    if (ok) say(`${roomName(r)}派给 ${s.name} ${verb}房`, `${verb}好了在这里回车「${CLEAN_DUTY_DONE[duty]}」，${next}，任务自动结束、记进他今天${verb}完的间数`, r.key);
  };

  /** 一键分配：没人做的待清房按床位均匀分给今天的清房员、待查房分给查房员（今天做完的 + 手上的床位最少的先拿） */
  const autoClean = async (duty: CleanDuty): Promise<AutoOutcome | null> => {
    if (busy) return null;
    const who = CLEAN_DUTY_STAFF[duty];
    const w = DUTY_WORDS[duty];
    setBusy(`auto-${duty}`);
    try {
      const r = await api.post<{ assigned: number; staff: number; board: RoomCenterBoard }>('/api/room-center/clean-assign/auto', { clientKey: newKey(), duty });
      c.refresh(r.board);
      return r.assigned
        ? { ok: true, title: `分好了：${r.assigned} 间按床位分给 ${r.staff} 位${who}`, detail: `谁${w.verb}哪间写在房间卡片上，要换人选中那间输 qs` }
        : { ok: true, title: '没有要分的', detail: `${w.status}的房间都有人在${w.verb}了` };
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NO_INSPECTOR') return { ok: false, title: `今天还没设${who}`, detail: e.message };
      const title = isRejected(e) ? '没有分' : '可能已经分好了：再点一次核对（分过的不重复分）';
      return { ok: false, title, detail: e instanceof ApiError ? e.message : undefined };
    } finally {
      refreshInspectors();
      setBusy(null);
    }
  };

  /** 状态小块下面那一行的「一键分配」：结果在右下角说；还没设这一套名单的打开名单窗口 */
  const autoFromBar = async (duty: CleanDuty) => {
    if (!canKeepRooms(c.can)) return no(`一键分配${KEEP_ROOMS_WHY}`);
    const r = await autoClean(duty);
    if (!r) return;
    if (!r.ok && r.title.startsWith('今天还没设')) setRoster(duty);
    if (r.ok) say(r.title, r.detail, null);
    else no(r.title, r.detail);
  };

  /** 状态小块选了「待清」「待查」：下面一行写这一类几间、还没派人的几间，一键分配、设名单 */
  const assignBar = (status: string | null) => {
    const duty = status ? dutyOfStatus(status) : null;
    if (!duty || !canKeepRooms(c.can)) return null;
    const who = CLEAN_DUTY_STAFF[duty];
    const w = DUTY_WORDS[duty];
    const all = roomsOf(duty).length;
    const left = waitingOf(duty).length;
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-paper-2 px-4 py-1.5 text-[12.5px]" data-testid={`room-assign-${duty}`}>
        <span className="text-ink-2">
          {w.status} <b className="num text-ink">{all}</b> 间 · 还没派{who} <b className={cn('num', left ? 'text-clay' : 'text-ink')}>{left}</b> 间
        </span>
        <Button size="sm" className="h-7 px-2.5" loading={busy === `auto-${duty}`} disabled={!left || !!busy} onClick={() => void autoFromBar(duty)} data-testid={`room-assign-auto-${duty}`}>
          一键分配
        </Button>
        <Button size="sm" variant="secondary" className="h-7 px-2.5" icon={<Brush className="size-3.5" aria-hidden />} onClick={() => setRoster(duty)} data-testid={`room-assign-roster-${duty}`}>
          {who}
        </Button>
        <span className="text-ink-3">选中一间输 qs 手动派</span>
      </div>
    );
  };

  const reminders = (c.board?.reminders ?? []).filter((x) => x.status === 'scheduled' || x.status === 'notified');
  const bars = <>{reminders.length > 0 && <RemindersBar list={reminders} now={c.now} busy={busy} canEnd={c.can('technician.dispatch')} onOpen={c.openRoom} onEnd={endReminder} />}</>;
  const dialog = (
    <>
      {bill && <RoomBillDialog visitId={bill.visitId} roomKey={bill.roomKey} title={bill.title} onClose={() => setBill(null)} onChanged={() => c.refresh()} />}
      {roster && (
        <InspectorsDialog
          key={roster}
          duty={roster}
          waiting={waitingOf(roster).map((r) => roomName(r))}
          autoBusy={busy === `auto-${roster}`}
          onAuto={() => autoClean(roster)}
          onClose={() => setRoster(null)}
          onSaved={(b) => {
            setRoster(null);
            const who = CLEAN_DUTY_STAFF[b.duty];
            const w = DUTY_WORDS[b.duty];
            const crew = b.staff.filter((s) => s.inspector);
            no(
              crew.length ? `今天的${who}：${crew.map((s) => s.name).join('、')}` : `今天的${who}都撤掉了`,
              crew.length ? `${w.status}的房间选中输 qs 指派，或在「${w.status}」下面点「一键分配」按床位均分` : `撤掉的人手上没${w.verb}完的房照旧挂着；要换人选中那间输 qs`,
            );
          }}
        />
      )}
    </>
  );
  /** 页头的「清房员」「查房员」两个按钮（店主 2026-12-14） */
  const heads =
    canKeepRooms(c.can) &&
    (['clean', 'inspect'] as const).map((d) => (
      <Button key={d} size="sm" variant="secondary" icon={<Brush className="size-4" aria-hidden />} onClick={() => setRoster(d)} data-testid={`room-roster-head-${d}`}>
        {CLEAN_DUTY_STAFF[d]}
        {waitingOf(d).length > 0 && (
          <Badge tone="clay" className="num h-[18px] px-1.5 text-[12px]">
            待派 {waitingOf(d).length}
          </Badge>
        )}
      </Button>
    ));
  return {
    remind,
    heads,
    openBill,
    print,
    clean,
    bars,
    dialog,
    assignBar,
    billOpen: !!bill,
  };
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
      {sorted.length > 6 && <span className="text-ink-3">还有 {sorted.length - 6} 条，在页头的「记录查询 → 提醒记录」里看</span>}
    </div>
  );
}
