/**
 * CRM 房态流程优化 P04 需求 12「项目安排」（店主 2026-12-08，docs/CRM_ROOM_FLOW.md 第 10 节）：几位客人一起来，在一张表里一行一位填好
 * （手牌 → 姓名带出来、项目、技师、房间），点「一次性出单」先核对（轮钟派给谁写出来，不对可以改成点钟），确认后一次出几单。
 * 每一行就是房态中心的一次登记；提交前逐行核对，服务端整批再核一遍，任何一行不过整批不出，提示第几行。
 * 超时、断网照「结果待确认」：按原编号查回、原样重提或确认作废（挂账一类，记着这几位客人）。
 * 第二份文档 P03（店主 2026-12-09，第 15 节）：改成一列一位客人的看板（RoomArrangeColumn），选房、选项目用弹窗（roomArrangePickers），
 * 敲字或按分类都能选，用不了的房间置灰写原因；出单前核对不过的列描红并滚到眼前；Ctrl + Enter 出单、「复制」同项目同房间再加一位。
 * 店主 2026-12-10：技师默认轮排，没人空的不拦，先开房候排（钟房补排技师）；点钟在技师框里敲工号回车；过夜是「不过夜 / 过夜」两个按钮。
 * 店主 2026-12-11：过夜的那一列可以拍「留夜确认单」（选填）：出单成功以后挂到那一位的登记单上，挂不上的在康美养生的房间详情里补传。
 * 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 42 节）：有人在用、还没满的多人间能选，选的时候再确认一次，出单按同房加人。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Plus } from 'lucide-react';
import type { ClockroomBoard } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import { asksOvernight, NIGHT_SLIP, ROOM_BATCH_MAX, type RoomCard, type RoomCenterBoard, type RoomGuestLookup } from '@shared/room-center';
import type { ImageRef } from '@shared/requests';
import { CALL_TYPE_LABELS } from '@shared/technicians';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Field, Input, Kbd, Notice, Segmented, Skeleton } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { useCatalog } from '../../lib/queries';
import { serverNowMs } from '../../lib/serverClock';
import { useSession } from '../../lib/session';
import { PendingPanel, pendingFor, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { ArrangeColumn } from './RoomArrangeColumn';
import { bindNightSlips } from './NightSlip';
import { autoArrange, blankRow, planArrange, roomPicks, type ArrangeRow, type AutoPick, type PlannedRow, type RowProblem } from './roomArrangeModel';
import { ItemPickerDialog, RoomPickerDialog } from './roomArrangePickers';
import { OpErrorNotice } from './roomDeskConflicts';
import { canDo, dispatchable, byTechNo, fitsItem, heldFor, roomItemsFor, roomName, techLabel } from './roomDeskModel';
import { foundPosted, useClockroom, useRefreshRoomCenter, useRoomCenter } from './roomQueries';

const BATCH_URL = '/api/room-center/arrange-batch';
let rowSeq = 0;
const nextRow = () => blankRow(`r${++rowSeq}`);

export function RoomArrangePage() {
  const session = useSession();
  const navigate = useNavigate();
  const boardQ = useRoomCenter();
  const clockQ = useClockroom();
  const catalog = useCatalog();
  const refresh = useRefreshRoomCenter();
  const board = boardQ.data;
  const clock: ClockroomBoard | undefined = clockQ.data;
  const techs = useMemo(() => [...(clock?.technicians ?? [])].filter(dispatchable).sort(byTechNo), [clock]);
  const [rows, setRows] = useState<ArrangeRow[]>(() => [nextRow(), nextRow()]);
  const [seller, setSeller] = useState(session.staff.username);
  const [start, setStart] = useState<'later' | 'now'>('later');
  const [problems, setProblems] = useState<RowProblem[]>([]);
  const [confirm, setConfirm] = useState<PlannedRow[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  /** 点「自动排房」的结果：排上的几位（哪一间、为什么）、没排上的几位；null 是没点过或之后又改过 */
  const [autoNote, setAutoNote] = useState<{ picks: AutoPick[]; left: RowProblem[]; empty: string | null } | null>(null);
  /** 正在给哪一位选房间 / 项目（弹窗） */
  const [picking, setPicking] = useState<{ id: string; what: 'room' | 'item' } | null>(null);
  /** 这一次提交的是哪几行（行的 id 与手牌）：出单成功只清这几行；过夜拍了留夜确认单的，出单成功以后挂到那一位的登记单上 */
  const sent = useRef<{ id: string; tag: string; visitId: number; spaceId: number | null; photos: ImageRef[] }[]>([]);
  /** 留夜确认单还在上传的那几列（行的 id）：传完才出单 */
  const [slipBusy, setSlipBusy] = useState<ReadonlySet<string>>(new Set());
  /** 出单成功了、留夜确认单没挂上的（手牌与原因）：单照样出了，去房间详情里补传 */
  const [slipErr, setSlipErr] = useState<string[]>([]);
  const allPending = useFrontdeskPending();
  const op = useFrontdeskOp<RoomCenterBoard | true>({ type: 'bill_post', visitId: null, staffName: session.staff.displayName, pick: foundPosted });
  const tagCheck = board?.tagCheck ?? true;
  const startNow = start === 'now' && !tagCheck;
  /** 服务端拒绝时写的第几行（details.row） */
  const badRow = op.state.phase === 'error' && typeof op.state.details?.row === 'number' ? op.state.details.row : null;
  // 核对不过（本机的或服务端写的第几位）：把第一位要改的那一列滚到眼前
  const firstBad = problems[0]?.row ?? badRow;
  useEffect(() => {
    if (firstBad === null) return;
    document.querySelector(`[data-testid="arrange-col-${firstBad}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [firstBad, problems]);

  const patch = (id: string, p: Partial<ArrangeRow>) => {
    setRows((list) => list.map((r) => (r.id === id ? { ...r, ...p } : r)));
    setProblems([]);
    setDone(null);
    if ('roomKey' in p) setAutoNote(null);
  };
  const lookup = async (r: ArrangeRow) => {
    const tag = r.tag.trim();
    if (!tag) return patch(r.id, { guest: null, lookupError: null });
    // 查回来时这一行的手牌已经改了（又刷了另一张）：旧的结果不盖新输入
    const settle = (p: Partial<ArrangeRow>) => setRows((list) => list.map((x) => (x.id === r.id && x.tag.trim() === tag ? { ...x, ...p } : x)));
    try {
      const g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(tag)}`);
      settle({ guest: g, tag: g.tagCode, lookupError: null });
    } catch (e) {
      settle({ guest: null, lookupError: errorMessage(e) });
    }
  };

  const env = () => ({
    items: catalog.data?.items ?? [],
    rooms: board?.rooms ?? [],
    techs,
    rules: clock?.techRules,
    capacityCheck: board?.capacityCheck ?? true,
    designatedIdleOnly: board?.designatedIdleOnly ?? true,
    defaultMinutes: clock?.rules.defaultMinutes ?? 60,
    now: serverNowMs(),
    pendingVisit: (visitId: number) => !!pendingFor(allPending, 'bill_post', visitId),
  });
  /**
   * 自动排房（店主 2026-12-12，docs/CRM_ROOM_FLOW.md 第 43 节）：给还没选房间的几位（only 给了的只排那一位）按人数、空房挑房，
   * 同来的尽量同一间；跳过后台「不加入自动排房」的房间与留给别的排队客人的房间。排上的写在那一列（「自动排房」），出单时记进排房记录
   */
  const autoRooms = (only: string | null = null) => {
    if (!board) return;
    const { picks, left } = autoArrange(rows, { ...env(), excluded: board.autoExcluded ?? [], heldVisit: (r) => heldFor(board.waits, r)?.visitId ?? null }, only);
    if (picks.length) {
      setRows((list) =>
        list.map((r) => {
          const p = picks.find((x) => x.id === r.id);
          const room = p ? board.rooms.find((x) => x.key === p.roomKey) : undefined;
          return p ? { ...r, roomKey: p.roomKey, join: false, autoRoom: true, ...(room && !asksOvernight(room.kind, room.businessType) ? { overnight: false } : {}) } : r;
        }),
      );
    }
    setProblems([]);
    setDone(null);
    const empty =
      picks.length || left.length ? null : rows.some((r) => r.tag.trim() || r.guest || r.itemId !== null) ? '每一位都选好房间了：要重排先点那一列房间旁边的 × 去掉' : '先刷手牌或选项目，再自动排房';
    setAutoNote({ picks, left, empty });
  };
  const review = () => {
    setDone(null);
    const uploading = rows.flatMap((r, i) => (slipBusy.has(r.id) && r.overnight ? [{ row: i + 1, text: `${NIGHT_SLIP}还在上传，传完再出单（不拍也行：选填）` }] : []));
    if (uploading.length) return setProblems(uploading);
    const { plan, problems: found } = planArrange(rows, env());
    setProblems(found);
    if (found.length === 0) setConfirm(plan);
  };
  const submit = async (plan: PlannedRow[]) => {
    // 候排的这次不挂账（补排技师时按技师定价挂）
    const total = plan.reduce((s, p) => s + (p.awaitTech ? 0 : p.unit), 0);
    const waiting = plan.filter((p) => p.awaitTech).length;
    sent.current = plan.map((p) => ({ id: rows[p.row - 1]!.id, tag: p.tagCode, visitId: p.visitId, spaceId: p.room.spaceId, photos: p.overnight ? rows[p.row - 1]!.photos : [] }));
    const r = await op.submit((key) => ({
      url: BATCH_URL,
      body: {
        clientKey: key,
        sellerNo: seller.trim(),
        start: startNow ? 'now' : 'later',
        rows: plan.map((p) => ({
          tagCode: p.tagCode,
          spaceId: p.room.spaceId,
          itemId: p.item.id,
          ...(p.sendTier ? { tier: p.sendTier } : {}),
          ...(p.tech ? { technicianId: p.tech.id } : { awaitTech: true }),
          callType: p.callType,
          overnight: p.overnight,
          // 店主 2026-12-12：有人在用的多人间，选房时确认过同房加人
          ...(p.join ? { join: true } : {}),
          ...(p.autoRoom ? { autoRoom: true } : {}),
          expectedTotal: p.unit,
        })),
      },
      tagCodes: plan.map((p) => p.tagCode),
      summary: `项目安排 · ${plan.length} 位${waiting ? `（${waiting} 位候排）` : ''}：${plan.map((p) => `${p.tagCode} ${roomName(p.room)}`).join('、')}`,
      amount: total,
      visitIds: plan.map((p) => p.visitId),
    }));
    setConfirm(null);
    if (r) finished(plan.length, r === true ? null : r);
  };
  /** 出单成功以后挂留夜确认单（一位一位挂；挂不上的不影响已经出的单，列出来去房间详情里补传） */
  const bindSlips = async (out: typeof sent.current, board: RoomCenterBoard | null) => {
    const errs: string[] = [];
    let last = board;
    for (const o of out) {
      if (!o.photos.length || o.spaceId === null) continue;
      const got = await bindNightSlips(o.spaceId, o.visitId, o.photos, last);
      if (got.board) {
        last = got.board;
        refresh(got.board);
      }
      if (got.error) errs.push(`手牌 ${o.tag}：${got.error}`);
    }
    setSlipErr(errs);
  };
  /** 出单成功只清这一批提交的行；「结果待确认」期间改了手牌（换了客人）的行、新加的行留着 */
  const finished = (n: number | null, board: RoomCenterBoard | null = null) => {
    refresh(board);
    void clockQ.refetch();
    const out = sent.current;
    sent.current = [];
    setSlipErr([]);
    void bindSlips(out, board);
    setRows((list) => {
      const left = list.filter((r) => !out.some((o) => o.id === r.id && o.tag === r.tag.trim()));
      return left.length ? left : [nextRow(), nextRow()];
    });
    setProblems([]);
    setAutoNote(null);
    setDone(n === null ? '这一批核对过了：已经出单' : `已出 ${n} 单：康美养生、钟房跟着更新`);
  };

  if (boardQ.isError || clockQ.isError || catalog.isError) {
    return (
      <div className="p-4">
        <LoadFailed
          title="房态、钟房或项目没取回来"
          onRetry={() => {
            void boardQ.refetch();
            void clockQ.refetch();
            void catalog.refetch();
          }}
        >
          取回来以后才能安排；已经填的不会丢。
        </LoadFailed>
      </div>
    );
  }
  if (!board || !clock || !catalog.data) {
    return (
      <div className="space-y-2 p-4" aria-busy>
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  const items = catalog.data.items;
  const problemOf = (i: number) =>
    problems.find((p) => p.row === i + 1)?.text ?? (badRow === i + 1 && op.state.phase === 'error' ? op.state.message.replace(/^第 \d+ [位行]：/, '') : null) ?? rows[i]!.lookupError;
  const itemOf = (r: ArrangeRow) => items.find((x) => x.id === r.itemId) ?? null;
  const roomOf = (r: ArrangeRow) => board.rooms.find((x) => x.key === r.roomKey) ?? null;
  const active = picking ? rows.find((r) => r.id === picking.id) : undefined;
  const activeN = active ? rows.indexOf(active) + 1 : 0;
  const activeRoom = active ? roomOf(active) : null;
  return (
    <div
      className="flex min-h-0 flex-col gap-3 p-4"
      data-testid="room-arrange"
      onKeyDown={(e) => {
        // Ctrl + Enter 一次性出单（选房、选项目、核对的弹窗开着时不接）
        if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || composing(e) || picking || confirm) return;
        e.preventDefault();
        review();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto min-w-0">
          <h1 className="text-[18px] font-semibold text-ink">项目安排</h1>
          <p className="text-[12.5px] text-ink-3">几位客人一起来：一列一位，刷手牌、选房间、项目、技师，填完一次出单。技师默认轮排：没人空的先开房候排，钟房补排。</p>
        </div>
        <Field label="出单员工号" htmlFor="arrange-seller" className="w-40">
          <Input id="arrange-seller" value={seller} onChange={(e) => setSeller(e.target.value)} maxLength={32} data-testid="arrange-seller" />
        </Field>
        <Field label="开始时间" hint={tagCheck ? '技师到房核对手牌后开始计时' : undefined}>
          {tagCheck ? (
            <span className="flex h-11 items-center text-[13px] font-semibold text-ink-2">稍后上钟</span>
          ) : (
            <Segmented
              ariaLabel="开始时间"
              value={start}
              onChange={setStart}
              options={[
                { value: 'later', label: '稍后上钟' },
                { value: 'now', label: '现在开始' },
              ]}
            />
          )}
        </Field>
      </div>

      <p className="hidden flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-3 sm:flex" data-testid="arrange-hints">
        <span>
          <Kbd>Enter</Kbd> 查手牌；选房、选项目的框里敲房号 / 名称回车直接选
        </span>
        <span>
          <Kbd>Ctrl</Kbd> + <Kbd>Enter</Kbd> 一次性出单
        </span>
        <span>复制：同项目、同房间再加一位（几位客人做一样的）</span>
        <span>自动排房：给还没选房间的几位按人数挑空房，同来的尽量同一间</span>
        <span>一次最多 {ROOM_BATCH_MAX} 位，没填的空列不算</span>
      </p>

      <div className="scroll-thin -mx-4 flex items-start gap-3 overflow-x-auto px-4 pb-2" data-testid="arrange-columns">
        {rows.map((r, i) => (
          <ArrangeColumn
            key={r.id}
            n={i + 1}
            row={r}
            item={itemOf(r)}
            room={roomOf(r)}
            party={r.roomKey ? rows.filter((x) => x.roomKey === r.roomKey).length : 1}
            techs={techs}
            rules={clock.techRules}
            designatedIdleOnly={board.designatedIdleOnly}
            problem={problemOf(i)}
            canCopy={rows.length < ROOM_BATCH_MAX}
            onTag={(tag) => patch(r.id, { tag, guest: null, lookupError: null })}
            onLookup={() => void lookup(r)}
            onRoom={() => setPicking({ id: r.id, what: 'room' })}
            onClearRoom={() => patch(r.id, { roomKey: null, join: false, autoRoom: false })}
            onItem={() => setPicking({ id: r.id, what: 'item' })}
            onClearItem={() => patch(r.id, { itemId: null, tier: null })}
            onTier={(tier) => patch(r.id, { tier })}
            onTech={(techId) => patch(r.id, { techId, techText: '' })}
            onTechText={(techText) => patch(r.id, { techText })}
            onNight={(overnight) => patch(r.id, { overnight })}
            onPhotos={(photos) => patch(r.id, { photos })}
            onSlipBusy={(busy) =>
              setSlipBusy((cur) => {
                if (busy === cur.has(r.id)) return cur;
                const next = new Set(cur);
                if (busy) next.add(r.id);
                else next.delete(r.id);
                return next;
              })
            }
            onCopy={() =>
              setRows((list) =>
                list.length >= ROOM_BATCH_MAX
                  ? list
                  : list.flatMap((x) => (x.id === r.id ? [x, { ...nextRow(), itemId: x.itemId, tier: x.tier, roomKey: x.roomKey, join: x.join, overnight: x.overnight }] : [x])),
              )
            }
            onDelete={() => setRows((list) => (list.length > 1 ? list.filter((x) => x.id !== r.id) : [nextRow()]))}
          />
        ))}
        <button
          type="button"
          onClick={() => setRows((list) => [...list, nextRow()])}
          disabled={rows.length >= ROOM_BATCH_MAX}
          className="tap relative flex min-h-40 w-[120px] shrink-0 flex-col items-center justify-center gap-1 self-stretch rounded-xl border border-dashed border-line-strong text-[13px] font-semibold text-ink-3 transition-colors hover:border-pine hover:text-ink disabled:opacity-50"
          data-testid="arrange-add"
        >
          <Plus className="size-5" aria-hidden />
          加一位
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[12.5px] text-ink-3">{rows.filter((r) => r.tag.trim() || r.itemId !== null || r.roomKey !== null).length} 位已填</span>
        <Button size="lg" className="ml-auto" onClick={() => autoRooms()} disabled={op.busy || op.locked} data-testid="arrange-auto">
          自动排房
        </Button>
        <Button variant="primary" size="lg" loading={op.busy} onClick={review} disabled={op.locked} kbd="Ctrl+Enter" data-testid="arrange-submit">
          一次性出单
        </Button>
      </div>

      {autoNote && <AutoNote note={autoNote} roomOf={(key) => board.rooms.find((x) => x.key === key)} />}
      {problems.length > 0 && (
        <Notice tone="error" title={`有 ${problems.length} 位要改（标红的那几列），改好了再出单（一单都还没出）`} data-testid="arrange-problems">
          <ul className="mt-1 space-y-0.5 text-[13px]">
            {problems.map((p) => (
              <li key={p.row}>
                第 {p.row} 位：{p.text}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <OpErrorNotice state={op.state} prefix="一单都没出 · " onRoom={() => navigate('/crm/room-center')} />
      <PendingPanel op={op} onResolved={() => finished(null)} />
      {done && <Notice tone="success" title={done} data-testid="arrange-done" />}
      {slipErr.length > 0 && (
        <Notice tone="error" title={`单已经出了，${slipErr.length} 位的${NIGHT_SLIP}没挂上：去康美养生选中那间房，在这位客人下面点「拍照补传」`} data-testid="arrange-slip-error">
          <ul className="mt-1 space-y-0.5 text-[13px]">
            {slipErr.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Notice>
      )}

      <Dialog
        open={confirm !== null}
        onClose={() => !op.busy && setConfirm(null)}
        title={`核对 ${confirm?.length ?? 0} 单`}
        description="轮钟的技师按此刻的排位派，没人空的先开房候排、钟房补排技师；要换成点钟，返回改那一位的技师"
        width="max-w-2xl"
        footer={
          <>
            <Button onClick={() => setConfirm(null)} disabled={op.busy}>
              返回修改
            </Button>
            <Button variant="primary" loading={op.busy} onClick={() => confirm && void submit(confirm)} data-testid="arrange-confirm">
              确认出单（{confirm?.length ?? 0} 单）
            </Button>
          </>
        }
      >
        {confirm && (
          <ul className="divide-y divide-line text-[13px]" data-testid="arrange-review">
            {confirm.map((p) => (
              <li key={p.row} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2" data-testid={`arrange-review-${p.row}`}>
                <span className="num w-10 text-ink-3">第 {p.row} 位</span>
                <span className="font-semibold">手牌 {p.tagCode}</span>
                <span>{p.guest}</span>
                <span>{p.item.name}</span>
                {p.tech ? (
                  <span>
                    {techLabel(p.tech)}（{CALL_TYPE_LABELS[p.callType]}）
                  </span>
                ) : (
                  <Badge tone="yuzu">轮排 · 先开房候排</Badge>
                )}
                <span>{roomName(p.room)}</span>
                {p.join && <Badge tone="yuzu">同房加人</Badge>}
                {p.overnight && <Badge tone="lake">过夜</Badge>}
                {p.awaitTech ? <span className="ml-auto text-[12.5px] text-ink-3">钟房补排技师时挂账</span> : <span className="num ml-auto font-semibold">{formatYuan(p.unit)}</span>}
              </li>
            ))}
            <li className="flex flex-wrap justify-between gap-x-3 pt-2 font-semibold">
              <span>
                合计 · {startNow ? '现在开始' : '稍后上钟'}
                {confirm.some((p) => p.awaitTech) && (
                  <span className="ml-2 text-[12.5px] font-normal text-ink-3">候排的 {confirm.filter((p) => p.awaitTech).length} 位不算在内，补排技师、技师到房以后开始</span>
                )}
              </span>
              <span className="num">{formatYuan(confirm.reduce((s, p) => s + (p.awaitTech ? 0 : p.unit), 0))}</span>
            </li>
          </ul>
        )}
      </Dialog>

      <RoomPickerDialog
        open={picking?.what === 'room' && !!active}
        title={`第 ${activeN} 位 · 选房间`}
        who={`第 ${activeN} 位${active?.guest ? `（手牌 ${active.guest.tagCode}）` : ''}`}
        picks={
          active
            ? roomPicks(
                env(),
                itemOf(active),
                rows.filter((x) => x.id !== active.id).map((x) => x.roomKey),
              )
            : []
        }
        categories={board.categories}
        value={active?.roomKey ?? null}
        onPick={({ room, join }) => {
          if (active) patch(active.id, { roomKey: room.key, join, autoRoom: false, ...(!asksOvernight(room.kind, room.businessType) ? { overnight: false } : {}) });
          setPicking(null);
        }}
        onAuto={() => {
          if (active) autoRooms(active.id);
          setPicking(null);
        }}
        onClose={() => setPicking(null)}
      />
      <ItemPickerDialog
        open={picking?.what === 'item' && !!active}
        title={`第 ${activeN} 位 · 选项目`}
        items={roomItemsFor(items, active?.guest?.zone ?? null)}
        rules={clock.techRules}
        value={active && itemOf(active) ? { item: itemOf(active)!, tier: active.tier } : null}
        roomWhy={(i) => (activeRoom && !fitsItem(i, activeRoom) ? `不在 ${roomName(activeRoom)} 做` : null)}
        onPick={(item, tier) => {
          if (active)
            patch(active.id, {
              itemId: item.id,
              tier,
              ...(active.itemId !== item.id && active.techId !== null && !canDo(item, clock.techRules, null)(techs.find((t) => t.id === active.techId)!) ? { techId: null } : {}),
            });
          setPicking(null);
        }}
        onClear={() => {
          if (active) patch(active.id, { itemId: null, tier: null });
        }}
        onClose={() => setPicking(null)}
      />
    </div>
  );
}

/** 「自动排房」排了谁、进哪一间、为什么（同一间的几位写在一行）；没排上的写原因 */
function AutoNote({ note, roomOf }: { note: { picks: AutoPick[]; left: RowProblem[]; empty: string | null }; roomOf: (key: string) => RoomCard | undefined }) {
  if (note.empty) return <Notice tone="info" title={note.empty} data-testid="arrange-auto-note" />;
  const groups = [...new Set(note.picks.map((p) => p.roomKey))].map((key) => ({ key, list: note.picks.filter((p) => p.roomKey === key) }));
  const title = note.picks.length
    ? `已自动排房 ${note.picks.length} 位${note.left.length ? `，${note.left.length} 位没排上` : ''}：不合适点那一列的房间换一间`
    : `没排上：${note.left.length} 位都没有合适的空房`;
  return (
    <Notice tone={note.left.length ? 'warning' : 'success'} title={title} data-testid="arrange-auto-note">
      <ul className="mt-1 space-y-0.5 text-[13px]">
        {groups.map((g) => {
          const room = roomOf(g.key);
          return (
            <li key={g.key}>
              第 {g.list.map((p) => p.row).join('、')} 位 → {room ? roomName(room) : g.key}（{g.list[0]!.why}）
            </li>
          );
        })}
        {note.left.map((p) => (
          <li key={`left-${p.row}`} className="text-clay">
            第 {p.row} 位没排上：{p.text}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
