/**
 * 前端线第二波：新钟房的「待派钟」页签（需求方 2026-12-01 第 8 条）。
 * 先放柚子现成的「待派钟」：前台点了要技师的项目、还没选技师的明细（钟房看板的 pending），就地选技师补派——
 * 不另收费（前台点的时候已经挂过账），接口同旧版钟房的补派（POST /api/clockroom/lines/:id/assign，走「结果待确认」）。
 * demo 的等候名单（房态登记了、还没有技师或房间的客人）要主线加接口，做好以后要不要和这里并成一个，由主线和店主定。
 */
import type { BoardTechnician, ClockroomBoard, PendingLine } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { cn, formatTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Money } from '../../components/Money';
import type { useToast } from '../../components/Toast';
import type { useFrontdeskOp } from '../frontdesk/pending';
import type { useAsk } from './deskKit';
import { byTechNo, cantServe, dispatchable, rotationQueue, techLabel } from './roomDeskModel';

type Ctx = {
  board: ClockroomBoard | undefined;
  items: ServiceItem[];
  kit: ReturnType<typeof useAsk>;
  toast: ReturnType<typeof useToast>;
  op: ReturnType<typeof useFrontdeskOp<ClockroomBoard | true>>;
  onDone: (line: PendingLine, tech: BoardTechnician, call: CallType) => void;
};

/** 补派一条待派钟：第一项轮钟（轮到谁），下面列能派的技师；选了排第一以外的，问点钟还是轮钟改派（照柚子：改派写原因） */
export async function dispatchPending(line: PendingLine, c: Ctx) {
  const { kit, toast } = c;
  const rules = c.board?.techRules;
  const techs = c.board?.technicians ?? [];
  const item = c.items.find((i) => i.id === line.itemId) ?? null;
  if (!item) return toast({ tone: 'error', title: `「${line.itemName}」在价目表里找不到了`, body: '请到旧版钟房补派' });
  const queue = rotationQueue(techs, item, rules, line.tier);
  const list = techs.filter(dispatchable).sort(byTechNo);
  const v = await kit.askFor({
    title: `补派 · 手牌 ${line.tagCode} · ${line.itemName}${line.quantity > 1 ? ` × ${line.quantity}` : ''}`,
    prompt: '前台已经点了、挂过账，补派不另收费。按数字键选，或敲 #工号；「轮钟」是按排位自动定',
    options: [
      { label: '轮钟', sub: queue[0] ? `轮到 ${techLabel(queue[0])}` : '现在没有空闲、会做的', value: 'rotation' },
      ...list.slice(0, 8).map((t) => ({
        label: techLabel(t),
        sub: cantServe(t, item, rules, line.tier) ?? (t.busy ? (t.busy.status === 'serving' ? '在钟上，点钟要等钟' : '派了还没到房，点钟要等钟') : t.state === 'rest' ? '暂离' : '空闲'),
        value: String(t.id),
      })),
    ],
    placeholder: '#工号',
  });
  if (v === null) return;
  let tech: BoardTechnician | undefined;
  let call: CallType = 'rotation';
  let skipReason: string | undefined;
  if (v === 'rotation') {
    tech = queue[0];
    if (!tech) return toast({ tone: 'info', title: `${line.itemName}现在没有空闲、会做的技师`, body: '客人点名的话敲 #工号（在钟上的要等钟）' });
  } else {
    const typed = /^[#＃jJ]/.test(v);
    tech = list.find((x) => String(x.id) === v) ?? techs.find((x) => x.techNo.toUpperCase() === v.replace(/^[#＃jJ]/, '').toUpperCase());
    if (!tech) return toast({ tone: 'error', title: `没有 ${v.replace(/^[#＃jJ]/, '')} 号技师` });
    const why = cantServe(tech, item, rules, line.tier);
    if (why) return toast({ tone: 'error', title: `${tech.techNo} 号${why}` });
    if (typed || !queue[0] || tech.busy) call = 'designated';
    else if (queue[0].id === tech.id) call = 'rotation';
    else {
      const how = await kit.askFor({
        title: `${techLabel(tech)} · 算点钟还是轮钟`,
        prompt: `轮钟现在轮到 ${techLabel(queue[0])}。客人点名要他，还是轮钟改派给他？`,
        options: [
          { label: '客人点名（点钟）', sub: '记点钟，按点钟算提成', value: 'designated' },
          { label: '轮钟改派', sub: c.board?.rules.skipNeedsReason ? '记轮钟，要写改派原因' : '记轮钟', value: 'rotation' },
        ],
      });
      if (how === 'designated') call = 'designated';
      else if (how === 'rotation') {
        const r = await kit.askFor({ title: `轮钟改派 · ${techLabel(tech)}`, prompt: `为什么不派 ${techLabel(queue[0])}？至少 2 个字`, placeholder: '改派原因' });
        if (r === null) return;
        if (c.board?.rules.skipNeedsReason && r.trim().length < 2) return toast({ tone: 'error', title: '写一下原因，至少 2 个字' });
        skipReason = r.trim() || undefined;
      } else return;
    }
  }
  const t = tech;
  const done = await c.op.submit((key) => ({
    url: `/api/clockroom/lines/${line.lineId}/assign`,
    body: { clientKey: key, technicianId: t.id, callType: call, startNow: !t.busy, skipReason },
    tagCodes: [line.tagCode],
    summary: `补派 ${line.itemName} × ${line.quantity}（${techLabel(t)} · ${CALL_TYPE_LABELS[call]}，前台已点、不另收费）`,
    amount: 0,
    visitIds: [line.visitId],
  }));
  if (done) c.onDone(line, t, call);
}

/** 「待派钟」页签：按点单先后列出来；选中的那一行回车或按 F9 补派 */
export function ClockPendingTable({ lines, cur, onPick, onDispatch }: { lines: PendingLine[]; cur: number; onPick: (i: number) => void; onDispatch: (line: PendingLine) => void }) {
  const columns: DataColumn<PendingLine>[] = [
    { key: 'tag', header: '手牌', className: 'pl-4', cellClassName: 'num font-bold', cell: (l) => l.tagCode },
    { key: 'guest', header: '客人', cell: (l) => l.guest },
    { key: 'item', header: '项目', cell: (l) => `${l.itemName}${l.quantity > 1 ? ` × ${l.quantity}` : ''}` },
    { key: 'amount', header: '金额', numeric: true, cell: (l) => <Money cents={l.amount} /> },
    { key: 'at', header: '点单', cellClassName: 'text-ink-2', cell: (l) => `${formatTime(l.postedAt)} · ${l.postedByName}` },
    {
      key: 'go',
      header: '',
      cell: (l) => (
        <button
          type="button"
          onClick={() => onDispatch(l)}
          className="tap relative h-8 rounded-full border border-line px-3 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
          data-testid={`pending-go-${l.lineId}`}
        >
          补派
        </button>
      ),
    },
  ];
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="clock-pending">
      <p className="border-b border-line px-4 py-2 text-[12.5px] text-ink-3">
        前台点了要技师的项目、还没选技师的（已经挂过账，补派不另收费）。↑ ↓ 选，回车或 F9 补派。
        {lines.length ? `共 ${lines.length} 条，合计 ${formatYuan(lines.reduce((a, l) => a + l.amount, 0))}` : ''}
      </p>
      <DataTable
        columns={columns}
        rows={lines}
        rowKey={(l) => l.lineId}
        variant="plain"
        stickyHeader
        onRowClick={(l) => onPick(lines.indexOf(l))}
        rowLabel={(l) => `手牌 ${l.tagCode} ${l.itemName}`}
        rowClassName={(l) => cn(lines.indexOf(l) === cur && 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu')}
        rowTestId={(l) => `pending-${l.lineId}`}
        empty="没有待派的钟：前台点的要技师的项目都派出去了"
        caption="待派钟"
        tableClassName="w-full min-w-[640px]"
      />
    </div>
  );
}
