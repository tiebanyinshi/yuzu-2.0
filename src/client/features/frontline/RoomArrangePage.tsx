/**
 * CRM 房态流程优化 P04 需求 12「项目安排」（店主 2026-12-08，docs/CRM_ROOM_FLOW.md 第 10 节）：几位客人一起来，在一张表里一行一位填好
 * （手牌 → 姓名带出来、项目、技师、房间），点「一次性出单」先核对（轮钟派给谁写出来，不对可以改成点钟），确认后一次出几单。
 * 每一行就是房态中心的一次登记；提交前逐行核对，服务端整批再核一遍，任何一行不过整批不出，提示第几行。
 * 超时、断网照「结果待确认」：按原编号查回、原样重提或确认作废（挂账一类，记着这几位客人）。
 */
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Plus, Trash2 } from 'lucide-react';
import type { ClockroomBoard } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import { ROOM_BATCH_MAX, type RoomCenterBoard, type RoomGuestLookup } from '@shared/room-center';
import { CALL_TYPE_LABELS } from '@shared/technicians';
import { DataTable } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { Button, Field, IconButton, Input, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { useCatalog } from '../../lib/queries';
import { serverNowMs } from '../../lib/serverClock';
import { useSession } from '../../lib/session';
import { PendingPanel, pendingFor, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { blankRow, planArrange, roomChoices, type ArrangeRow, type PlannedRow, type RowProblem } from './roomArrangeModel';
import { OpErrorNotice } from './roomDeskConflicts';
import { canDo, dispatchable, byTechNo, roomItemsFor, roomName, techLabel } from './roomDeskModel';
import { notIdleText } from './roomDeskCrm';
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
  /** 这一次提交的是哪几行（行的 id 与手牌）：出单成功只清这几行 */
  const sent = useRef<{ id: string; tag: string }[]>([]);
  const allPending = useFrontdeskPending();
  const op = useFrontdeskOp<RoomCenterBoard | true>({ type: 'bill_post', visitId: null, staffName: session.staff.displayName, pick: foundPosted });
  const tagCheck = board?.tagCheck ?? true;
  const startNow = start === 'now' && !tagCheck;
  /** 服务端拒绝时写的第几行（details.row） */
  const badRow = op.state.phase === 'error' && typeof op.state.details?.row === 'number' ? op.state.details.row : null;

  const patch = (id: string, p: Partial<ArrangeRow>) => {
    setRows((list) => list.map((r) => (r.id === id ? { ...r, ...p } : r)));
    setProblems([]);
    setDone(null);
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
  const review = () => {
    setDone(null);
    const { plan, problems: found } = planArrange(rows, env());
    setProblems(found);
    if (found.length === 0) setConfirm(plan);
  };
  const submit = async (plan: PlannedRow[]) => {
    const total = plan.reduce((s, p) => s + p.unit, 0);
    sent.current = plan.map((p) => ({ id: rows[p.row - 1]!.id, tag: p.tagCode }));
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
          technicianId: p.tech.id,
          callType: p.callType,
          expectedTotal: p.unit,
        })),
      },
      tagCodes: plan.map((p) => p.tagCode),
      summary: `项目安排 · ${plan.length} 位：${plan.map((p) => `${p.tagCode} ${roomName(p.room)}`).join('、')}`,
      amount: total,
      visitIds: plan.map((p) => p.visitId),
    }));
    setConfirm(null);
    if (r) finished(plan.length);
  };
  /** 出单成功只清这一批提交的行；「结果待确认」期间改了手牌（换了客人）的行、新加的行留着 */
  const finished = (n: number | null) => {
    refresh();
    void clockQ.refetch();
    const out = sent.current;
    sent.current = [];
    setRows((list) => {
      const left = list.filter((r) => !out.some((o) => o.id === r.id && o.tag === r.tag.trim()));
      return left.length ? left : [nextRow(), nextRow()];
    });
    setProblems([]);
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

  const problemOf = (i: number) => problems.find((p) => p.row === i + 1)?.text ?? null;
  const itemsOf = (r: ArrangeRow) => roomItemsFor(catalog.data.items, r.guest?.zone ?? null);
  const itemOf = (r: ArrangeRow) => itemsOf(r).find((x) => x.id === r.itemId) ?? null;
  return (
    <div className="flex min-h-0 flex-col gap-3 p-4" data-testid="room-arrange">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto min-w-0">
          <h1 className="text-[18px] font-semibold text-ink">项目安排</h1>
          <p className="text-[12.5px] text-ink-3">几位客人一起来：一行一位，刷手牌、选项目、技师、房间，填完一次出单。技师不点名就按轮钟派。</p>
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

      <DataTable<ArrangeRow>
        testId="arrange-table"
        rows={rows}
        rowKey={(r) => r.id}
        rowTestId={(r) => `arrange-row-${rows.indexOf(r) + 1}`}
        rowClassName={(r) => {
          const i = rows.indexOf(r);
          return problemOf(i) || r.lookupError || badRow === i + 1 ? 'bg-clay/5' : undefined;
        }}
        tableClassName="w-full min-w-[920px]"
        columns={[
          { key: 'no', header: '行', className: 'w-10', cell: (_, i) => <span className="num font-semibold text-ink-3">{i + 1}</span> },
          {
            key: 'tag',
            header: '手牌',
            className: 'w-36',
            cell: (r, i) => (
              <Input
                aria-label={`第 ${i + 1} 行手牌`}
                value={r.tag}
                invalid={!!r.lookupError}
                placeholder="刷或敲手牌"
                enterKeyHint="done"
                onChange={(e) => patch(r.id, { tag: e.target.value, guest: null, lookupError: null })}
                onBlur={() => r.tag.trim() && !r.guest && void lookup(r)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || composing(e)) return;
                  e.preventDefault();
                  void lookup(r);
                }}
                data-testid={`arrange-tag-${i + 1}`}
              />
            ),
          },
          {
            key: 'guest',
            header: '姓名',
            cellTestId: (r) => `arrange-guest-${rows.indexOf(r) + 1}`,
            cell: (r) =>
              r.guest ? (
                <span className="font-semibold text-ink">
                  {r.guest.guest}
                  <span className="ml-1.5 text-[12px] font-normal text-ink-3">{r.guest.profile.gender}</span>
                </span>
              ) : (
                <span className="text-ink-4">刷手牌带出</span>
              ),
          },
          {
            key: 'item',
            header: '项目',
            cell: (r, i) => (
              <Select
                aria-label={`第 ${i + 1} 行项目`}
                value={r.itemId ?? ''}
                onChange={(e) => patch(r.id, { itemId: e.target.value ? Number(e.target.value) : null })}
                data-testid={`arrange-item-${i + 1}`}
              >
                <option value="">选项目</option>
                {itemsOf(r).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                    {x.durationMinutes ? ` · ${x.durationMinutes} 分钟` : ''}
                  </option>
                ))}
              </Select>
            ),
          },
          {
            key: 'tech',
            header: '技师',
            cell: (r, i) => (
              <Select
                aria-label={`第 ${i + 1} 行技师`}
                value={r.techId ?? ''}
                onChange={(e) => patch(r.id, { techId: e.target.value ? Number(e.target.value) : null })}
                data-testid={`arrange-tech-${i + 1}`}
              >
                <option value="">轮钟（自动派）</option>
                {techs.filter(canDo(itemOf(r), clock.techRules, null)).map((t) => {
                  const busy = notIdleText(t);
                  return (
                    <option key={t.id} value={t.id} disabled={!!busy && board.designatedIdleOnly}>
                      点钟 · {techLabel(t)}
                      {busy ? `（${busy}）` : ''}
                    </option>
                  );
                })}
              </Select>
            ),
          },
          {
            key: 'room',
            header: '房间',
            cell: (r, i) => {
              const earlier = rows.slice(0, i).flatMap((x) => (x.roomKey ? [x.roomKey] : []));
              const why = problemOf(i) ?? r.lookupError;
              return (
                <>
                  <Select aria-label={`第 ${i + 1} 行房间`} value={r.roomKey ?? ''} onChange={(e) => patch(r.id, { roomKey: e.target.value || null })} data-testid={`arrange-room-${i + 1}`}>
                    <option value="">选房间</option>
                    {roomChoices(board, itemOf(r), earlier).map((x) => (
                      <option key={x.key} value={x.key}>
                        {roomName(x)}
                        {x.capacity ? ` · ${x.capacity} 人间` : ''}
                        {earlier.includes(x.key) ? '（同房）' : ''}
                      </option>
                    ))}
                  </Select>
                  {why && (
                    <p className="mt-1 text-[12.5px] font-medium text-clay" role="alert" data-testid={`arrange-problem-${i + 1}`}>
                      {why}
                    </p>
                  )}
                </>
              );
            },
          },
          {
            key: 'del',
            header: <span className="sr-only">删除</span>,
            className: 'w-12',
            cell: (r, i) => (
              <IconButton label={`删除第 ${i + 1} 行`} onClick={() => setRows((list) => (list.length > 1 ? list.filter((x) => x.id !== r.id) : [nextRow()]))} data-testid={`arrange-del-${i + 1}`}>
                <Trash2 className="size-4" aria-hidden />
              </IconButton>
            ),
          },
        ]}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button icon={<Plus className="size-4" aria-hidden />} onClick={() => setRows((list) => [...list, nextRow()])} disabled={rows.length >= ROOM_BATCH_MAX} data-testid="arrange-add">
          加一行
        </Button>
        <span className="text-[12.5px] text-ink-3">一次最多 {ROOM_BATCH_MAX} 位；没填的空行不算</span>
        <Button variant="primary" size="lg" className="ml-auto" loading={op.busy} onClick={review} disabled={op.locked} data-testid="arrange-submit">
          一次性出单
        </Button>
      </div>

      {problems.length > 0 && (
        <Notice tone="error" title={`有 ${problems.length} 行要改，改好了再出单（一单都还没出）`} data-testid="arrange-problems">
          <ul className="mt-1 space-y-0.5 text-[13px]">
            {problems.map((p) => (
              <li key={p.row}>
                第 {p.row} 行：{p.text}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <OpErrorNotice state={op.state} prefix="一单都没出 · " onRoom={() => navigate('/crm/room-center')} />
      <PendingPanel op={op} onResolved={() => finished(null)} />
      {done && <Notice tone="success" title={done} data-testid="arrange-done" />}

      <Dialog
        open={confirm !== null}
        onClose={() => !op.busy && setConfirm(null)}
        title={`核对 ${confirm?.length ?? 0} 单`}
        description="轮钟的技师按此刻的排位派；要换成点钟，返回改那一行的技师"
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
                <span className="num w-10 text-ink-3">第 {p.row} 行</span>
                <span className="font-semibold">手牌 {p.tagCode}</span>
                <span>{p.guest}</span>
                <span>{p.item.name}</span>
                <span>
                  {techLabel(p.tech)}（{CALL_TYPE_LABELS[p.callType]}）
                </span>
                <span>{roomName(p.room)}</span>
                <span className="num ml-auto font-semibold">{formatYuan(p.unit)}</span>
              </li>
            ))}
            <li className="flex justify-between pt-2 font-semibold">
              <span>合计 · {startNow ? '现在开始' : '稍后上钟'}</span>
              <span className="num">{formatYuan(confirm.reduce((s, p) => s + p.unit, 0))}</span>
            </li>
          </ul>
        )}
      </Dialog>
    </div>
  );
}
