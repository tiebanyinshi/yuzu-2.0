/**
 * 技师 12.02：新钟房的「整班上班」「整班下班」页签（docs/TECH_V1202.md 第 2 节）。
 * 选一个班次（默认离现在最近的那一班），名单是今天排了这一班的在职技师；每位记一项：
 *   · 整班上班：上班 / 休假（只管今天）/ 推迟（之后单独上牌，排到本队队尾）；
 *   · 整班下班：下班 / 加班（留在牌上，只管今天）。还在钟上的记下班，下钟时自动下牌，不用再记着。
 * 「结果」一列照服务端同一套规则（rollResult）提前写出来：停牌中、在已批准的休假里的不动，标黄。
 * 键盘：↑ ↓ 选人，← → 改这一位记的，PageUp / PageDown 换班次，回车两次确认；也可以点「确认」按钮。
 * 提交走「结果待确认」（technician_state，名单上的每位技师都认这一笔），服务端在技师队列锁里按那一刻的状态再算一遍。
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ROLL_MARK_LABELS,
  ROLL_MODE_LABELS,
  ROLL_OFF_MARKS,
  ROLL_ON_MARKS,
  ROLL_RESULT_LABELS,
  ROLL_SKIPPED,
  rollResult,
  type RollMark,
  type RollMode,
  type RollRecord,
  type RollResult,
  type RollRow,
  type RollShift,
  type ShiftRollView,
} from '@shared/clockroom-roll';
import type { TechState } from '@shared/clockroom';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { shiftTimeText } from '@shared/technician-admin';
import { api } from '../../lib/api';
import { cn, formatTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { useToast } from '../../components/Toast';
import { Button, Kbd, Notice } from '../../components/ui';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';

const MARKS: Record<RollMode, readonly RollMark[]> = { on: ROLL_ON_MARKS, off: ROLL_OFF_MARKS };
const STATE_TEXT: Record<TechState, string> = { on: '在牌上', rest: '暂离', off: '未上牌', leave: '休假' };
/** 确认前的一句话里用的短说法 */
const RESULT_SHORT: Record<RollResult, string> = {
  signed_in: '上牌',
  already: '本来就是',
  leave: '记休假',
  late: '推迟',
  signed_out: '下牌',
  after: '下钟后下牌',
  overtime: '加班',
  suspended: '停牌不动',
  leave_approved: '休假单不动',
  busy: '在钟上不能休假',
};
const doneOnFound = () => true as const;
const gap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1440;
  return Math.min(d, 1440 - d);
};
/** 默认哪一班：整班上班选开始离现在最近的，整班下班选结束离现在最近的（按一天绕圈算） */
function nearest(shifts: RollShift[], mode: RollMode, nowMinute: number) {
  const at = (s: RollShift) => (mode === 'on' ? s.shift.startMinute : s.shift.endMinute);
  return [...shifts].sort((a, b) => gap(at(a), nowMinute) - gap(at(b), nowMinute))[0] ?? null;
}
/** 「上牌 8 位、记休假 1 位、停牌不动 1 位」 */
function rollSummary(results: RollResult[]) {
  const n = new Map<RollResult, number>();
  for (const r of results) n.set(r, (n.get(r) ?? 0) + 1);
  return [...n.entries()].map(([r, c]) => `${RESULT_SHORT[r]} ${c} 位`).join('、');
}

export function useShiftRoll(o: { mode: RollMode | null; text: string; staffName: string; onDone: (title: string, body: string) => void }) {
  const toast = useToast();
  const { mode } = o;
  const q = useQuery({
    queryKey: ['clockroom', 'shift-roll', mode],
    queryFn: () => api.get<ShiftRollView>(`/api/clockroom/shift-roll?mode=${mode}`),
    enabled: mode !== null,
  });
  const view = mode && q.data?.mode === mode ? q.data : undefined;
  const [picked, setPicked] = useState<Partial<Record<RollMode, number>>>({});
  const [marks, setMarks] = useState<Record<string, RollMark>>({});
  const [cur, setCur] = useState(0);
  const [armed, setArmed] = useState<string | null>(null);
  const now = new Date();
  const shift = view && mode ? (view.shifts.find((s) => s.shift.id === picked[mode]) ?? nearest(view.shifts, mode, now.getHours() * 60 + now.getMinutes())) : null;
  const tokens = o.text.trim().split(/\s+/).filter(Boolean).map(normalizeQuery);
  const rows = shift ? shift.rows.filter((r) => tokens.every((t) => matchesQuery(t, [r.techNo, r.name, r.kind]))) : [];
  const keyOf = (r: RollRow) => `${mode}:${shift?.shift.id}:${r.technicianId}`;
  const markOf = (r: RollRow) => marks[keyOf(r)] ?? r.mark;
  const expectOf = (r: RollRow) => rollResult(mode ?? 'on', markOf(r), r);
  const setMark = (r: RollRow, m: RollMark) => {
    setArmed(null);
    setMarks((x) => ({ ...x, [keyOf(r)]: m }));
  };
  const cycle = (r: RollRow, dir: 1 | -1) => {
    const list = MARKS[mode ?? 'on'];
    setMark(r, list[(list.indexOf(markOf(r)) + dir + list.length) % list.length]!);
  };
  const op = useFrontdeskOp<RollRecord | true>({ type: 'technician_state', visitId: null, technicianId: shift?.rows[0]?.technicianId ?? null, staffName: o.staffName, pick: doneOnFound });
  const title = shift && mode ? `${ROLL_MODE_LABELS[mode]}（${shift.shift.name}）` : '';
  const summary = shift ? rollSummary(shift.rows.map(expectOf)) : '';

  const submit = async () => {
    if (!shift || !mode) return;
    setArmed(null);
    if (op.locked) return toast({ tone: 'info', title: '上一次点到结果待确认', body: '先在下面处理完' });
    const list = shift.rows;
    const done = await op.submit((key) => ({
      url: `/api/clockroom/shift-${mode}`,
      body: { clientKey: key, shiftId: shift.shift.id, marks: list.map((r) => ({ technicianId: r.technicianId, mark: markOf(r) })) },
      tagCodes: [title],
      summary: `${title}：${summary}`,
      amount: null,
      technicianIds: list.map((r) => r.technicianId),
    }));
    if (!done) return;
    setMarks((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !k.startsWith(`${mode}:${shift.shift.id}:`))));
    void q.refetch();
    o.onDone(title, done === true ? '点到核对过了，名单已刷新' : rollSummary(done.lines.map((l) => l.result)) || '没有要改的');
  };
  /** 回车：第一次说清会怎样，再按一次才点到 */
  const enter = () => {
    if (!mode) return;
    if (!shift) return toast({ tone: 'info', title: '今天没有排班', body: '到「技师 → 排班」排了班才能按班次点到；不分班的全部上牌在技师牌页签输 qb' });
    const key = `${mode}:${shift.shift.id}`;
    if (armed !== key) {
      setArmed(key);
      return toast({ tone: 'info', title: `${title}：${summary}`, body: '再按一次回车确认；要改某一位，↑ ↓ 选人、← → 改' });
    }
    void submit();
  };
  /** 页签里的方向键；处理了返回 true */
  const onKey = (e: KeyboardEvent) => {
    if (!view || !mode) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      setCur((c) => Math.max(0, Math.min(rows.length - 1, c + (e.key === 'ArrowDown' ? 1 : -1))));
      return true;
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && rows[Math.min(cur, rows.length - 1)]) {
      cycle(rows[Math.min(cur, rows.length - 1)]!, e.key === 'ArrowRight' ? 1 : -1);
      return true;
    }
    if ((e.key === 'PageDown' || e.key === 'PageUp') && shift && view.shifts.length > 1) {
      const i = view.shifts.findIndex((s) => s.shift.id === shift.shift.id);
      const next = view.shifts[(i + (e.key === 'PageDown' ? 1 : -1) + view.shifts.length) % view.shifts.length]!;
      setPicked((x) => ({ ...x, [mode]: next.shift.id }));
      setCur(0);
      setArmed(null);
      return true;
    }
    return false;
  };
  return {
    mode,
    q,
    view,
    shift,
    rows,
    cur: Math.min(cur, Math.max(0, rows.length - 1)),
    setCur,
    pick: (id: number) => {
      if (!mode) return;
      setPicked((x) => ({ ...x, [mode]: id }));
      setCur(0);
      setArmed(null);
    },
    markOf,
    expectOf,
    setMark,
    op,
    title,
    summary,
    armed: !!shift && armed === `${mode}:${shift.shift.id}`,
    submit,
    enter,
    onKey,
    disarm: () => setArmed(null),
  };
}

export function ShiftRollPanel({ roll, onResolved }: { roll: ReturnType<typeof useShiftRoll>; onResolved: () => void }) {
  const { mode, view, shift } = roll;
  if (!mode) return null;
  if (roll.q.isError && !view) {
    return (
      <Notice tone="error" title="点到名单没取到" className="m-4">
        <button type="button" className="font-semibold underline" onClick={() => void roll.q.refetch()}>
          再取一次
        </button>
      </Notice>
    );
  }
  if (!view) return <p className="p-4 text-[13px] text-ink-3">正在取今天的排班…</p>;
  const columns: DataColumn<RollRow>[] = [
    {
      key: 'tech',
      header: '技师',
      className: 'pl-4',
      cell: (r) => (
        <>
          <span className="num font-bold">{r.techNo}</span> <span className="font-semibold">{r.name}</span>
        </>
      ),
    },
    { key: 'kind', header: '工种', cellClassName: 'text-ink-2', cell: (r) => r.kind || '未分工种' },
    {
      key: 'now',
      header: '现在',
      cellClassName: 'text-ink-2',
      cell: (r) =>
        [
          r.suspended ? '停牌' : STATE_TEXT[r.state],
          r.busy ? (r.busy.status === 'serving' ? '在钟上' : '派了没到') : '',
          r.approvedLeave ? '有休假单' : '',
          r.offAfterSession ? '下钟后下牌' : '',
          r.overtime ? '加班' : '',
        ]
          .filter(Boolean)
          .join(' · '),
    },
    {
      key: 'mark',
      header: '记',
      cell: (r) => (
        <span className="inline-flex gap-1" role="group" aria-label={`${r.techNo} 号记什么`}>
          {MARKS[mode].map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={roll.markOf(r) === m}
              onClick={() => roll.setMark(r, m)}
              className={cn(
                'h-7 rounded-full border px-2.5 text-[12.5px] font-semibold',
                roll.markOf(r) === m ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2 hover:border-line-strong',
              )}
              data-testid={`roll-${r.techNo}-${m}`}
            >
              {ROLL_MARK_LABELS[m]}
            </button>
          ))}
        </span>
      ),
    },
    {
      key: 'expect',
      header: '结果',
      cellClassName: (r) => cn('font-semibold', ROLL_SKIPPED.includes(roll.expectOf(r)) ? 'text-ember-deep' : roll.expectOf(r) === 'already' ? 'text-ink-3' : 'text-ink'),
      cell: (r) => ROLL_RESULT_LABELS[roll.expectOf(r)],
    },
  ];
  const rolls = view.rolls.filter((x) => x.mode === mode);
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" data-testid="roll-shifts">
        {view.shifts.map((s) => (
          <button
            key={s.shift.id}
            type="button"
            onClick={() => roll.pick(s.shift.id)}
            aria-pressed={s.shift.id === shift?.shift.id}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold',
              s.shift.id === shift?.shift.id ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2',
            )}
          >
            {s.shift.name} <span className="num opacity-70">{shiftTimeText(s.shift)}</span> <span className="num opacity-70">{s.rows.length} 位</span>
          </button>
        ))}
        {view.shifts.length > 1 && (
          <span className="text-[12px] text-ink-3">
            <Kbd>PageUp</Kbd> <Kbd>PageDown</Kbd> 换班次
          </span>
        )}
      </div>
      {!shift ? (
        <Notice tone="info" title="今天没有排班" className="m-4">
          到「技师 → 排班」排了班才能按班次点到；不分班的全部上牌，在技师牌页签输 qb 回车。
        </Notice>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-auto" data-testid="roll-table">
            <DataTable
              columns={columns}
              rows={roll.rows}
              rowKey={(r) => r.technicianId}
              variant="plain"
              stickyHeader
              onRowClick={(r) => roll.setCur(roll.rows.indexOf(r))}
              rowLabel={(r) => `${r.techNo} 号 ${r.name}，记${ROLL_MARK_LABELS[roll.markOf(r)]}`}
              rowClassName={(r) => (roll.rows[roll.cur]?.technicianId === r.technicianId ? 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu' : undefined)}
              rowTestId={(r) => `roll-row-${r.techNo}`}
              empty={shift.rows.length ? '这个筛选下没有人；按 Esc 清空' : '这一班今天没有排人'}
              caption={roll.title}
              tableClassName="w-full min-w-[640px]"
            />
          </div>
          <div className="shrink-0 border-t border-line px-4 py-2.5" data-testid="roll-confirm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="min-w-0 flex-1 text-[13px] text-ink-2">
                <b className="text-ink">{roll.title}</b>：{roll.summary || '这一班没有人'}
                {roll.armed && <span className="ml-1 font-semibold text-yuzu-deep">· 再按一次回车确认</span>}
              </span>
              <span className="text-[12px] text-ink-3">
                <Kbd>←</Kbd> <Kbd>→</Kbd> 改 · <Kbd>Enter</Kbd> 两次确认
              </span>
              <Button variant="primary" disabled={!shift.rows.length || roll.op.locked} loading={roll.op.busy} onClick={() => void roll.submit()} data-testid="roll-submit">
                确认{ROLL_MODE_LABELS[mode]}（{shift.rows.length} 位）
              </Button>
            </div>
            <PendingPanel op={roll.op} onResolved={onResolved} />
            {roll.op.state.phase === 'error' && <Notice tone="error" title={roll.op.state.message} className="mt-2" />}
          </div>
        </>
      )}
      {rolls.length > 0 && (
        <div className="max-h-[30%] shrink-0 overflow-y-auto border-t border-line px-4 py-2" data-testid="roll-records">
          <h3 className="text-[12.5px] font-bold">今天的{ROLL_MODE_LABELS[mode]}</h3>
          <ul className="mt-1 grid gap-1 text-[12.5px] text-ink-2">
            {rolls.map((x) => (
              <li key={x.id}>
                <span className="num text-ink-3">{formatTime(x.at)}</span> <b className="text-ink">{x.shiftName}</b> · {x.staffName}：{rollSummary(x.lines.map((l) => l.result))}
                <span className="block text-ink-3">
                  {x.lines
                    .filter((l) => l.result !== 'already')
                    .map((l) => `${l.techNo} 号${RESULT_SHORT[l.result]}`)
                    .join('、') || '都本来就是，没动'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
