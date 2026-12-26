// 一周排班的草稿、保存与发布：电脑周表（ScheduleTab）与手机排班管理（MobileScheduleManagePage）共用，两边只各画各的格子。
// 保存与发布都带操作编号、先记在本机再发（sendErpOp）；没收到结果的在页面上方查回，确认前不让重复提交。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { shiftDate } from '@shared/labels';
import type { SchedulePublishResult, ScheduleWeek } from '@shared/oa';
import { ApiError, api, errorMessage } from '../../lib/api';
import { sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { useSubmit } from '../../lib/useSubmit';
import { uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import {
  EMPTY_CELL,
  mondayOf,
  sameScheduleCell,
  scheduleCellKey,
  ScheduleCellDialog,
  SchedulePublishDialog,
  scheduleWeekUrl,
  submitScheduleDraft,
  type ScheduleDraftCell,
  type ScheduleDraftEdit,
} from './ScheduleDialogs';

/** 两边各自的说法（手机上短一些） */
export interface ScheduleWords {
  /** 上一次保存、发布还没有结论时点了保存、发布 */
  savePending: string;
  publishPending: string;
  /** 存好草稿、已发布下面那一句 */
  saved: string;
  published: string;
  /** 没有改动可发布 */
  nothing: string;
  /** 没收到结果 */
  saveUncertain: string;
  publishUncertain: string;
}

/** mine：本机记着的哪些操作要在这一页确认（考勤管理员看得到别人提交的） */
export function useScheduleDraft(mine: (op: { staffId?: number }) => boolean, words: ScheduleWords) {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  const [groupId, setGroupId] = useState<number | null>(null);
  const [monday, setMonday] = useState<string | null>(null);
  // 记在本机的保存或发布（还在路上、结果待确认）：确认前不让重复提交
  const pendingSave = useErpRecorded(['oa_schedule_save']).filter(mine);
  const pendingPublish = useErpRecorded(['oa_schedule_publish']).filter(mine);
  const [draft, setDraft] = useState<Map<string, ScheduleDraftEdit>>(new Map());
  const [editing, setEditing] = useState<{ staffId: number; date: string; cell: ScheduleDraftCell; expected: ScheduleDraftCell } | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [doing, setDoing] = useState<'copy' | 'save' | 'publish'>('save');
  const { busy, error, setError, submit } = useSubmit((e) => {
    if (!(e instanceof ApiError && e.code === 'SCHEDULE_CHANGED')) return errorMessage(e);
    toast({ tone: 'info', title: errorMessage(e), body: '已载入最新的排班，请重新排' });
    reload();
  });
  const start = (what: typeof doing, ...args: Parameters<typeof submit>) => {
    setDoing(what);
    return submit(...args);
  };
  const q = useQuery({ queryKey: ['oa', 'schedule', groupId, monday], queryFn: () => api.get<ScheduleWeek>(scheduleWeekUrl(groupId, monday)) });
  const w = q.data;
  const from = monday ?? (w ? mondayOf(w.today) : null);
  if (w && monday === null) setMonday(mondayOf(w.today));
  if (w?.group && groupId === null) setGroupId(w.group.id);

  const dates = useMemo(() => (from ? Array.from({ length: 7 }, (_, i) => shiftDate(from, i)) : []), [from]);
  const original = useMemo(() => new Map((w?.cells ?? []).map((c) => [scheduleCellKey(c.staffId, c.date), c])), [w]);
  const savedCell = (k: string): ScheduleDraftCell => {
    const o = original.get(k);
    return o ? { shiftIds: o.shiftIds, consecutive: o.consecutive } : EMPTY_CELL;
  };
  const cellOf = (staffId: number, date: string): ScheduleDraftCell => {
    const k = scheduleCellKey(staffId, date);
    return draft.get(k)?.cell ?? savedCell(k);
  };
  /** 把一格的改动写进 map；改之前的样子只记第一次的（保存时服务端拿它核对有没有被别人改过） */
  const edited = (map: Map<string, ScheduleDraftEdit>, k: string, cell: ScheduleDraftCell) => map.set(k, { cell, expected: map.get(k)?.expected ?? savedCell(k) });
  const dirty = [...draft.entries()].filter(([, v]) => !sameScheduleCell(v.cell, v.expected));

  const reset = () => {
    setDraft(new Map());
    setError(null);
  };
  const reload = () => {
    reset();
    void qc.invalidateQueries({ queryKey: ['oa', 'schedule'] });
  };
  const go = (next: string) => {
    if (busy) return;
    if (dirty.length && !window.confirm('这一周改了还没保存的格子会丢掉，确定翻周吗？')) return;
    reset();
    setMonday(next);
  };
  const pickGroup = (id: number) => {
    if (busy) return;
    if (dirty.length && !window.confirm('改了还没保存的格子会丢掉，确定换考勤组吗？')) return;
    reset();
    setGroupId(id);
  };
  const openEditor = (staffId: number, date: string) => {
    const k = scheduleCellKey(staffId, date);
    setEditing({ staffId, date, cell: cellOf(staffId, date), expected: draft.get(k)?.expected ?? savedCell(k) });
  };

  const save = async () => {
    if (!w?.group || !from || !dirty.length) return;
    if (pendingSave.length) {
      setError(words.savePending);
      return;
    }
    const { group } = w;
    await start(
      'save',
      async () => {
        const { changed } = await submitScheduleDraft({
          dirty,
          storeId: session.store.id,
          groupId: group.id,
          groupName: group.name,
          from,
          staffId: session.staff.id,
          staffName: session.staff.displayName,
        });
        toast({ tone: 'success', title: `排班草稿已保存（${changed} 格）`, body: words.saved });
        reload();
      },
      () => {
        toast({ tone: 'info', title: '保存结果待确认', body: words.saveUncertain });
        reload();
      },
    );
  };

  const publish = async () => {
    if (!w?.group || !from) return;
    if (pendingPublish.length) {
      setError(words.publishPending);
      setPublishOpen(false);
      return;
    }
    // 一次发布今天起整个排班范围（不按周，店主 2026-12-05）
    const { group, today, publishTo: to } = w;
    const key = uuid();
    await start(
      'publish',
      async () => {
        const r = await sendErpOp<SchedulePublishResult>({
          key,
          type: 'oa_schedule_publish',
          url: '/api/oa/attendance/schedule/publish',
          body: { clientKey: key, storeId: session.store.id, groupId: group.id, from: today, to },
          summary: `发布排班 · ${group.name}（${today} 起全部待发布）`,
          staffName: session.staff.displayName,
          staffId: session.staff.id,
        });
        toast({
          tone: 'success',
          title: r.cellCount > 0 ? `排班已发布（${r.staffCount} 人 · ${r.cellCount} 格）` : words.nothing,
          body: r.cellCount > 0 ? words.published : undefined,
        });
        reload();
      },
      () => {
        toast({ tone: 'info', title: '发布结果待确认', body: words.publishUncertain });
        reload();
      },
    );
    setPublishOpen(false);
  };

  const editingCell = editing?.cell ?? EMPTY_CELL;
  const dialogs = (
    <>
      <ScheduleCellDialog
        target={editing}
        cell={editingCell}
        shifts={(w?.shifts ?? []).filter((s) => s.active || editingCell.shiftIds.includes(s.id))}
        name={w?.members.find((m) => m.staffId === editing?.staffId)?.name ?? ''}
        onClose={() => setEditing(null)}
        onDone={(cell) => {
          if (!editing) return;
          const k = scheduleCellKey(editing.staffId, editing.date);
          setDraft((d) => new Map(d).set(k, { cell, expected: d.get(k)?.expected ?? editing.expected }));
          setEditing(null);
        }}
      />
      <SchedulePublishDialog
        open={publishOpen}
        groupName={w?.group?.name ?? ''}
        from={w?.today ?? ''}
        to={w?.publishTo ?? ''}
        unpublishedCount={w?.unpublishedTotal ?? 0}
        loading={busy && doing === 'publish'}
        onClose={() => setPublishOpen(false)}
        onConfirm={() => void publish()}
      />
    </>
  );

  return {
    q,
    w,
    from,
    dates,
    original,
    shiftById: new Map((w?.shifts ?? []).map((s) => [s.id, s])),
    draft,
    setDraft,
    dirty,
    cellOf,
    edited,
    /** 有一件事正在办（翻周、换组、改格子都先不让点）；哪一件看 working */
    busy,
    working: busy ? doing : null,
    error,
    start,
    saveBlocked: pendingSave.length > 0,
    reset,
    reload,
    go,
    pickGroup,
    openEditor,
    save,
    openPublish: () => setPublishOpen(true),
    dialogs,
  };
}
