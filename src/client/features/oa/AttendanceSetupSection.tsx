// OA-04 后台「考勤设置」（docs/OA.md 第 7 节）：班次、打卡点、考勤组三个页签。
// 班次的时间与打卡窗口说不通的（窗口重叠、休息段不在班次里）不让存，与服务端同一个核对（shiftProblem）。
// 新建带操作编号（与批量开通一样走「结果待确认」：结果不确定的记在本机，在页面上方查回、按原内容重新提交或确认作废，确认前不能再建）；
// 修改带版本：别人先改过就提示并载入最新的；结果不确定的关掉对话框重新载入（旧请求晚到也会因为版本对不上被拒绝）。

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, LocateFixed, Plus, Search } from 'lucide-react';
import {
  departmentOfPosition,
  OA_LOCATION_RADIUS_DEFAULT,
  OA_SHIFT_NAME_MAX,
  SHIFT_WINDOW_DEFAULTS,
  shiftProblem,
  type AttendanceEmployee,
  type AttendanceSetup,
  type AttendanceSetupSaved,
  type OaAttendanceGroup,
  type OaLocation,
  type OaShift,
  type OaShiftTimes,
} from '@shared/oa';
import type { GeoInfo, GeoPlace } from '@shared/geo';
import { departmentName, ORG_DEPARTMENTS, positionLabel } from '@shared/positions';
import { clockText, parseClock, shiftTimeText } from '@shared/technician-admin';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useCan, useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { cn, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useActiveSubTab } from '../../components/SubNav';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Field, Input, Notice, Select, Skeleton } from '../../components/ui';
import { AdminPage } from '../admin/AdminShell';
import { AttendanceMonthlyTab } from './AttendanceMonthlyTab';
import { AttendanceResultsTab } from './AttendanceResultsTab';
import { FaceReviewTab } from './FaceReviewTab';
import { HolidayTab } from './HolidayTab';
import { LeaveTab } from './LeaveTab';
import { PunchRecordsTab } from './PunchRecordsTab';
import { ScheduleGrantsTab } from './ScheduleGrantsTab';
import { ScheduleTab } from './ScheduleTab';

const SETUP_KEY = ['oa', 'attendance-setup'] as const;
const TABS = [
  { key: 'shifts', label: <span data-testid="att-tab-shifts">班次</span> },
  { key: 'locations', label: <span data-testid="att-tab-locations">打卡点</span> },
  { key: 'groups', label: <span data-testid="att-tab-groups">考勤组</span> },
  { key: 'schedule', label: <span data-testid="att-tab-schedule">排班</span> },
  { key: 'grants', label: <span data-testid="att-tab-grants">排班授权</span> },
  { key: 'punches', label: <span data-testid="att-tab-punches">打卡记录</span> },
  { key: 'results', label: <span data-testid="att-tab-results">考勤结果</span> },
  { key: 'monthly', label: <span data-testid="att-tab-monthly">考勤月报</span> },
  { key: 'leave', label: <span data-testid="att-tab-leave">假种与余额</span> },
  { key: 'holidays', label: <span data-testid="att-tab-holidays">节假日</span> },
  { key: 'faces', label: <span data-testid="att-tab-faces">人脸审核</span> },
] as const;
/** 部门负责人（hr.attendanceDept）：可编排/发布本部门及下级排班、管理排班授权；打卡记录、考勤结果与月报只看 */
const DEPT_TABS = [
  { key: 'schedule', label: <span data-testid="att-tab-schedule">排班</span> },
  { key: 'grants', label: <span data-testid="att-tab-grants">排班授权</span> },
  { key: 'punches', label: <span data-testid="att-tab-punches">打卡记录</span> },
  { key: 'results', label: <span data-testid="att-tab-results">考勤结果</span> },
  { key: 'monthly', label: <span data-testid="att-tab-monthly">考勤月报</span> },
] as const;

export function AttendanceSetupSection() {
  const manage = useCan()('hr.attendance');
  const session = useSession();
  const qc = useQueryClient();
  return (
    <AdminPage
      section="attendance"
      wide
      tabs={manage ? TABS : DEPT_TABS}
      description={
        manage
          ? '班次（上下班时间、跨天班、打卡窗口）、打卡点（经纬度与有效半径）、考勤组（用哪几个打卡点、要不要 GPS / 人脸、成员）、排班与发布、排班授权、打卡记录、考勤结果、考勤月报、假种与假期余额、人脸审核。排班发布后生效；不删只停用。'
          : '本部门及下级员工的排班、发布与排班授权；打卡记录、考勤结果与考勤月报（只看）。'
      }
    >
      {/* 新建班次、打卡点、考勤组、排班保存/发布与排班授权没收到结果的：查回、按原内容重新提交或确认作废 */}
      <ErpPendingPanel
        types={manage ? ['oa_attendance_setup', 'oa_schedule_save', 'oa_schedule_publish', 'oa_schedule_grant'] : ['oa_schedule_save', 'oa_schedule_publish', 'oa_schedule_grant']}
        filter={manage ? undefined : (op) => !op.staffId || op.staffId === session.staff.id}
        className="mb-4 space-y-2"
        onFound={() => {
          void qc.invalidateQueries({ queryKey: SETUP_KEY });
          void qc.invalidateQueries({ queryKey: ['oa', 'schedule'] });
          void qc.invalidateQueries({ queryKey: ['oa', 'schedule-grants'] });
        }}
      />
      <SectionBody manage={manage} />
    </AdminPage>
  );
}

function SectionBody({ manage }: { manage: boolean }) {
  const tab = useActiveSubTab() ?? (manage ? 'shifts' : 'schedule');
  const q = useQuery({
    queryKey: SETUP_KEY,
    queryFn: () => api.get<AttendanceSetup>('/api/oa/attendance/setup'),
    enabled: manage && (tab === 'shifts' || tab === 'locations' || tab === 'groups'),
  });
  if (tab === 'grants') return <ScheduleGrantsTab />;
  if (tab === 'punches') return <PunchRecordsTab />;
  if (tab === 'results') return <AttendanceResultsTab />;
  if (tab === 'monthly') return <AttendanceMonthlyTab />;
  if (manage && tab === 'leave') return <LeaveTab />;
  if (manage && tab === 'holidays') return <HolidayTab />;
  if (manage && tab === 'faces') return <FaceReviewTab />;
  if (!manage || tab === 'schedule') return <ScheduleTab />;
  if (q.isPending) return <Skeleton className="h-60" />;
  if (q.isError && !q.data) return <LoadFailed title="考勤设置没有取回来" onRetry={() => q.refetch()} retrying={q.isFetching} />;
  const setup = q.data!;
  return tab === 'locations' ? <LocationsCard setup={setup} /> : tab === 'groups' ? <GroupsCard setup={setup} /> : <ShiftsCard setup={setup} />;
}

/**
 * 保存：成功换上最新的设置。
 * 新建：带操作编号、先记在本机再发（sendErpOp）；结果不确定的关掉对话框，到页面上方查回、按原内容重新提交或确认作废，
 * 上一次新建还待确认时不让再建（Codex 审查 8e60b6b：查不到不能断定没建上，重新填一份可能两份都建出来）。
 * 修改：带版本；别人先改过、结果不确定的关掉对话框重新载入。
 */
function useSave(onClose: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  // 记在本机的都算，包括还在路上的（Codex 审查 56b128b：只看待确认的话，切个页签回来就能再建一份）
  const pending = useErpRecorded(['oa_attendance_setup']);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (target: { create: string; summary: string } | { update: string }, body: object, ok: string) => {
    if ('create' in target && pending.length > 0) {
      setError('上一次新建结果待确认：请先关掉这个窗口，在页面上方查回、按原内容重新提交或作废');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      let next: AttendanceSetupSaved;
      if ('create' in target) {
        const key = uuid();
        next = await sendErpOp<AttendanceSetupSaved>({
          key,
          type: 'oa_attendance_setup',
          url: target.create,
          body: { ...body, clientKey: key, storeId: session.store.id },
          summary: target.summary,
          staffName: session.staff.displayName,
        });
      } else next = await api.put<AttendanceSetupSaved>(target.update, body);
      qc.setQueryData(SETUP_KEY, next);
      toast({ tone: 'success', title: next.created?.replayed ? `${ok}（之前已经建好）` : ok });
      onClose();
    } catch (err) {
      if (err instanceof UncertainError) {
        const creating = 'create' in target;
        toast({
          tone: 'info',
          title: creating ? '新建结果待确认' : `${err.message}，不确定有没有保存上`,
          body: creating ? '已记在本机：请在页面上方查回、按原内容重新提交或作废，确认前不要重新填一份。' : '已重新载入，请核对列表里是不是已经改好，没改上再重新保存',
        });
        onClose();
        void qc.invalidateQueries({ queryKey: SETUP_KEY });
      } else if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        toast({ tone: 'info', title: errorMessage(err), body: '已载入最新内容，请核对后再改' });
        onClose();
        void qc.invalidateQueries({ queryKey: SETUP_KEY });
      } else if (err instanceof ErpPendingStoreError) setError(err.message);
      else setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  return { saving, error, setError, run };
}

const StatusBadge = ({ active }: { active: boolean }) => (active ? <Badge tone="pine">启用</Badge> : <Badge tone="clay">已停用</Badge>);

function CardHead({ title, hint, onNew, newLabel, testId }: { title: string; hint: ReactNode; onNew: () => void; newLabel: string; testId: string }) {
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <div className="min-w-0 flex-1">
        <h2 className="text-[16px] font-bold text-ink">{title}</h2>
        <p className="mt-0.5 text-[13px] text-ink-3">{hint}</p>
      </div>
      <Button variant="secondary" icon={<Plus className="size-4" />} onClick={onNew} data-testid={testId}>
        {newLabel}
      </Button>
    </div>
  );
}

// ───────────────────────── 班次 ─────────────────────────

const windowText = (s: OaShiftTimes) =>
  `上班卡提前 ${s.inAdvanceMinutes} 分、上班后 ${s.inAfterMinutes} 分内${s.lateGraceMinutes ? `（${s.lateGraceMinutes} 分内不算迟到）` : ''}；下班前 ${s.outBeforeMinutes} 分起、延后 ${s.outDelayMinutes} 分`;

function ShiftsCard({ setup }: { setup: AttendanceSetup }) {
  const [editing, setEditing] = useState<OaShift | 'new' | null>(null);
  const columns: DataColumn<OaShift>[] = [
    { key: 'name', header: '班次', cell: (s) => <span className="font-bold">{s.name}</span> },
    { key: 'time', header: '上下班', cell: (s) => <span className="num">{shiftTimeText(s)}</span> },
    { key: 'rest', header: '休息', cell: (s) => (s.restStartMinute === null ? '—' : <span className="num">{shiftTimeText({ startMinute: s.restStartMinute, endMinute: s.restEndMinute! })}</span>) },
    { key: 'window', header: '打卡窗口', cell: (s) => <span className="text-[12.5px] text-ink-2">{windowText(s)}</span>, className: 'max-md:hidden' },
    { key: 'status', header: '状态', cell: (s) => <StatusBadge active={s.active} /> },
    {
      key: 'edit',
      header: '',
      align: 'right',
      cell: (s) => (
        <Button size="sm" variant="ghost" onClick={() => setEditing(s)} data-testid={`att-shift-edit-${s.name}`}>
          编辑
        </Button>
      ),
    },
  ];
  return (
    <Card className="p-5" data-testid="att-shifts">
      <CardHead
        title="班次"
        hint="下班不晚于上班就是跨天班（如 22:00–次日 06:00）；三班倒的早、中、夜班各建一个。00:00 上班的班次，上班卡可以从前一天晚上打。"
        onNew={() => setEditing('new')}
        newLabel="新建班次"
        testId="att-shift-new"
      />
      <DataTable
        columns={columns}
        rows={setup.shifts}
        rowKey={(s) => s.id}
        empty="还没有班次"
        emptyDescription="先建班次（如早班 08:00–16:00、夜班 00:00–08:00），再到考勤组与排班里用。"
        testId="att-shift-list"
      />
      <ShiftDialog target={editing} onClose={() => setEditing(null)} />
    </Card>
  );
}

const minutesField = (v: string) => (/^\d{1,3}$/.test(v) ? Number(v) : null);

function ShiftDialog({ target, onClose }: { target: OaShift | 'new' | null; onClose: () => void }) {
  const existing = target && target !== 'new' ? target : null;
  const [name, setName] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [restStart, setRestStart] = useState('');
  const [restEnd, setRestEnd] = useState('');
  const [win, setWin] = useState<Record<keyof typeof SHIFT_WINDOW_DEFAULTS, string>>(() => stringify(SHIFT_WINDOW_DEFAULTS));
  const [active, setActive] = useState(true);
  const save = useSave(onClose);
  useResetOnOpen(
    !!target,
    () => {
      setName(existing?.name ?? '');
      setStart(existing ? clockText(existing.startMinute) : '08:00');
      setEnd(existing ? clockText(existing.endMinute) : '16:00');
      setRestStart(existing?.restStartMinute != null ? clockText(existing.restStartMinute) : '');
      setRestEnd(existing?.restEndMinute != null ? clockText(existing.restEndMinute) : '');
      setWin(stringify(existing ?? SHIFT_WINDOW_DEFAULTS));
      setActive(existing?.active ?? true);
      save.setError(null);
    },
    [target],
  );
  const startMinute = parseClock(start);
  const endMinute = parseClock(end);
  const restStartMinute = restStart.trim() ? parseClock(restStart) : null;
  const restEndMinute = restEnd.trim() ? parseClock(restEnd) : null;
  const nums = Object.fromEntries(Object.entries(win).map(([k, v]) => [k, minutesField(v)])) as Record<keyof typeof SHIFT_WINDOW_DEFAULTS, number | null>;
  const times =
    startMinute !== null && endMinute !== null && Object.values(nums).every((n) => n !== null)
      ? ({ startMinute, endMinute, restStartMinute, restEndMinute, ...(nums as Record<keyof typeof SHIFT_WINDOW_DEFAULTS, number>) } satisfies OaShiftTimes)
      : null;
  const problem = !name.trim()
    ? '请填写班次的名字'
    : startMinute === null || endMinute === null
      ? '请选上下班时间'
      : (restStart.trim() && restStartMinute === null) || (restEnd.trim() && restEndMinute === null)
        ? '休息时间按 HH:MM 填'
        : !times
          ? '打卡窗口的时长填 0–999 的整数（分钟）'
          : shiftProblem(times);

  const submit = () => {
    if (!times || problem) return;
    const body = { name: name.trim(), ...times, active, version: existing?.version };
    void save.run(existing ? { update: `/api/oa/attendance/shifts/${existing.id}` } : { create: '/api/oa/attendance/shifts', summary: `新建班次「${body.name}」` }, body, `班次「${body.name}」已保存`);
  };
  const setW = (k: keyof typeof SHIFT_WINDOW_DEFAULTS) => (e: React.ChangeEvent<HTMLInputElement>) => setWin((w) => ({ ...w, [k]: e.target.value.replace(/\D/g, '') }));
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      width="max-w-2xl"
      title={existing ? `编辑班次 · ${existing.name}` : '新建班次'}
      description="上班窗口要在下班窗口开始之前结束，不然一次打卡分不清是上班还是下班。"
      footer={
        <>
          {(save.error || problem) && (
            <span className="mr-auto self-center text-[13px] text-clay" data-testid="att-shift-problem">
              {save.error ?? problem}
            </span>
          )}
          <Button variant="secondary" size="lg" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" size="lg" loading={save.saving} disabled={!!problem} onClick={submit} data-testid="att-shift-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="名字" className="sm:col-span-2">
          <Input value={name} maxLength={OA_SHIFT_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="如 早班、夜班" data-testid="att-shift-name" />
        </Field>
        <Field label="上班时间">
          <TimeSelect value={start} onChange={setStart} label="上班时间" testId="att-shift-start" />
        </Field>
        <Field label="下班时间" hint={startMinute !== null && endMinute !== null && endMinute <= startMinute ? '跨天班：下班在第二天' : undefined}>
          <TimeSelect value={end} onChange={setEnd} label="下班时间" testId="att-shift-end" />
        </Field>
        <Field label="休息开始（可不填）">
          <TimeSelect value={restStart} onChange={setRestStart} label="休息开始" optional testId="att-shift-rest-start" />
        </Field>
        <Field label="休息结束（可不填）">
          <TimeSelect value={restEnd} onChange={setRestEnd} label="休息结束" optional testId="att-shift-rest-end" />
        </Field>
      </div>
      <p className="mt-5 mb-2 text-[13px] font-bold text-ink-2">打卡窗口（分钟）</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="上班卡可提前">
          <Input value={win.inAdvanceMinutes} onChange={setW('inAdvanceMinutes')} inputMode="numeric" data-testid="att-shift-in-advance" />
        </Field>
        <Field label="迟到弹性" hint="这几分钟内不算迟到">
          <Input value={win.lateGraceMinutes} onChange={setW('lateGraceMinutes')} inputMode="numeric" />
        </Field>
        <Field label="上班后再开" hint="过了算缺上班卡">
          <Input value={win.inAfterMinutes} onChange={setW('inAfterMinutes')} inputMode="numeric" data-testid="att-shift-in-after" />
        </Field>
        <Field label="下班前开始" hint="这段打的算早退">
          <Input value={win.outBeforeMinutes} onChange={setW('outBeforeMinutes')} inputMode="numeric" />
        </Field>
        <Field label="下班卡可延后" hint="过了算缺下班卡">
          <Input value={win.outDelayMinutes} onChange={setW('outDelayMinutes')} inputMode="numeric" />
        </Field>
      </div>
      {existing && (
        <div className="mt-4">
          <ConfirmCheck checked={!active} onChange={(v) => setActive(!v)} tone="clay">
            停用这个班次（已经排上的班照旧，之后不能再排）
          </ConfirmCheck>
        </div>
      )}
    </Dialog>
  );
}

function stringify(w: Record<keyof typeof SHIFT_WINDOW_DEFAULTS, number>): Record<keyof typeof SHIFT_WINDOW_DEFAULTS, string> {
  return {
    inAdvanceMinutes: String(w.inAdvanceMinutes),
    lateGraceMinutes: String(w.lateGraceMinutes),
    inAfterMinutes: String(w.inAfterMinutes),
    outBeforeMinutes: String(w.outBeforeMinutes),
    outDelayMinutes: String(w.outDelayMinutes),
  };
}

// ───────────────────────── 打卡点 ─────────────────────────

function LocationsCard({ setup }: { setup: AttendanceSetup }) {
  const [editing, setEditing] = useState<OaLocation | 'new' | null>(null);
  const columns: DataColumn<OaLocation>[] = [
    { key: 'name', header: '打卡点', cell: (l) => <span className="font-bold">{l.name}</span> },
    { key: 'address', header: '地址', cell: (l) => l.address || '—', className: 'max-md:hidden' },
    { key: 'pos', header: '经纬度', cell: (l) => <span className="num text-[12.5px]">{`${l.lat.toFixed(6)}, ${l.lng.toFixed(6)}`}</span> },
    { key: 'radius', header: '有效半径', numeric: true, cell: (l) => `${l.radiusM} 米` },
    { key: 'status', header: '状态', cell: (l) => <StatusBadge active={l.active} /> },
    {
      key: 'edit',
      header: '',
      align: 'right',
      cell: (l) => (
        <Button size="sm" variant="ghost" onClick={() => setEditing(l)} data-testid={`att-location-edit-${l.name}`}>
          编辑
        </Button>
      ),
    },
  ];
  return (
    <Card className="p-5" data-testid="att-locations">
      <CardHead
        title="打卡点"
        hint="员工打卡时上报位置，离哪个打卡点在有效半径以内就算在范围里；都不在范围里的可以转外勤打卡。"
        onNew={() => setEditing('new')}
        newLabel="新建打卡点"
        testId="att-location-new"
      />
      <DataTable columns={columns} rows={setup.locations} rowKey={(l) => l.id} empty="还没有打卡点" emptyDescription="在门店里用手机打开这一页，点「用当前位置」最省事。" testId="att-location-list" />
      <LocationDialog target={editing} onClose={() => setEditing(null)} />
    </Card>
  );
}

function LocationDialog({ target, onClose }: { target: OaLocation | 'new' | null; onClose: () => void }) {
  const existing = target && target !== 'new' ? target : null;
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [radius, setRadius] = useState('');
  const [active, setActive] = useState(true);
  const [locating, setLocating] = useState(false);
  // 搜索地址选点（考勤排班优化第 1 条）：服务端代查，结果已经是 WGS-84
  const geo = useQuery({ queryKey: ['oa', 'geo'], queryFn: () => api.get<GeoInfo>('/api/oa/attendance/geo'), enabled: !!target, staleTime: 600_000 });
  const [keyword, setKeyword] = useState('');
  const [places, setPlaces] = useState<GeoPlace[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  // 每次打开、关闭都换一个号：定位晚到时对话框已经关了或换成了别的打卡点，就不填（Codex 审查 56b128b）
  const locateToken = useRef(0);
  const save = useSave(onClose);
  useResetOnOpen(
    !!target,
    () => {
      locateToken.current += 1;
      setLocating(false);
      setName(existing?.name ?? '');
      setAddress(existing?.address ?? '');
      setLat(existing ? existing.lat.toFixed(6) : '');
      setLng(existing ? existing.lng.toFixed(6) : '');
      setRadius(String(existing?.radiusM ?? OA_LOCATION_RADIUS_DEFAULT));
      setActive(existing?.active ?? true);
      setKeyword('');
      setPlaces(null);
      setSearchError(null);
      save.setError(null);
    },
    [target],
  );
  const latN = Number(lat);
  const lngN = Number(lng);
  const radiusN = /^\d{1,4}$/.test(radius) ? Number(radius) : null;
  const problem = !name.trim()
    ? '请填写打卡点的名字'
    : !lat.trim() || !Number.isFinite(latN) || Math.abs(latN) > 90
      ? '纬度在 -90 到 90 之间'
      : !lng.trim() || !Number.isFinite(lngN) || Math.abs(lngN) > 180
        ? '经度在 -180 到 180 之间'
        : radiusN === null || radiusN < 10 || radiusN > 3000
          ? '有效半径填 10–3000 米'
          : null;
  const locate = () => {
    if (!('geolocation' in navigator)) {
      save.setError('这台设备取不到位置，请手动填写经纬度');
      return;
    }
    setLocating(true);
    const token = locateToken.current;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (token !== locateToken.current) return;
        setLat(pos.coords.latitude.toFixed(6));
        setLng(pos.coords.longitude.toFixed(6));
        setLocating(false);
      },
      () => {
        if (token !== locateToken.current) return;
        save.setError('没取到位置（没有授权或信号不好），请手动填写经纬度');
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };
  const search = async () => {
    const q = keyword.trim();
    if (q.length < 2) return setSearchError('至少输两个字');
    setSearching(true);
    setSearchError(null);
    try {
      const r = await api.get<{ places: GeoPlace[] }>(`/api/oa/attendance/geo/search?q=${encodeURIComponent(q)}`);
      setPlaces(r.places);
      if (!r.places.length) setSearchError(`没搜到「${q}」，换个说法或用「定位当前位置」`);
    } catch (e) {
      setSearchError(errorMessage(e));
    } finally {
      setSearching(false);
    }
  };
  /** 选一个搜到的地址：写入经纬度、地图挪过去（名字、地址空着的一并带上） */
  const pick = (p: GeoPlace) => {
    setLat(p.lat.toFixed(6));
    setLng(p.lng.toFixed(6));
    if (!name.trim()) setName(p.name.slice(0, 30));
    if (!address.trim()) setAddress(p.address.slice(0, 100));
    setPlaces(null);
  };
  const submit = () => {
    if (problem) return;
    const body = { name: name.trim(), address: address.trim(), lat: latN, lng: lngN, radiusM: radiusN, active, version: existing?.version };
    void save.run(
      existing ? { update: `/api/oa/attendance/locations/${existing.id}` } : { create: '/api/oa/attendance/locations', summary: `新建打卡点「${body.name}」` },
      body,
      `打卡点「${body.name}」已保存`,
    );
  };
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={existing ? `编辑打卡点 · ${existing.name}` : '新建打卡点'}
      width="max-w-3xl"
      description="三种取点方式：在门店里「定位当前位置」；搜地址后从结果里选一个；或手动填经纬度（手机定位的 WGS-84）。保存的都是 WGS-84，打卡判定不变。"
      footer={
        <>
          {(save.error || problem) && <span className="mr-auto self-center text-[13px] text-clay">{save.error ?? problem}</span>}
          <Button variant="secondary" size="lg" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" size="lg" loading={save.saving} disabled={!!problem} onClick={submit} data-testid="att-location-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="名字">
          <Input value={name} maxLength={30} onChange={(e) => setName(e.target.value)} placeholder="如 总店大门" data-testid="att-location-name" />
        </Field>
        <Field label="有效半径（米）">
          <Input value={radius} onChange={(e) => setRadius(e.target.value.replace(/\D/g, ''))} inputMode="numeric" data-testid="att-location-radius" />
        </Field>
        <Field label="地址（可不填）" className="sm:col-span-2">
          <Input value={address} maxLength={100} onChange={(e) => setAddress(e.target.value)} />
        </Field>
        <Field label="纬度">
          <Input value={lat} onChange={(e) => setLat(e.target.value)} inputMode="decimal" placeholder="31.230416" data-testid="att-location-lat" />
        </Field>
        <Field label="经度">
          <Input value={lng} onChange={(e) => setLng(e.target.value)} inputMode="decimal" placeholder="121.473701" data-testid="att-location-lng" />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="secondary" icon={<LocateFixed className="size-4" />} loading={locating} onClick={locate} data-testid="att-location-locate">
          定位当前位置
        </Button>
      </div>
      {geo.data && (
        <div className="mt-4 space-y-2" data-testid="att-location-search">
          <p className="text-[13px] font-semibold text-ink-2">搜索地址选点</p>
          {geo.data.provider === 'off' ? (
            <p className="text-[12.5px] text-ink-3">这台服务器没开地址搜索（管理员在 .env 配 AMAP_WEB_KEY 或 GEO_PROVIDER）；可以用「定位当前位置」或手动填经纬度。</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                fullWidth={false}
                className="w-full sm:w-72"
                value={keyword}
                maxLength={60}
                onChange={(e) => setKeyword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void search();
                  }
                }}
                placeholder="输门店名称或地址，如 某某路 88 号"
                aria-label="搜索地址"
                data-testid="att-location-keyword"
              />
              <Button variant="secondary" icon={<Search className="size-4" />} loading={searching} onClick={() => void search()} data-testid="att-location-search-go">
                搜索
              </Button>
            </div>
          )}
          {searchError && <p className="text-[12.5px] text-clay">{searchError}</p>}
          {places && places.length > 0 && (
            <ul className="max-h-44 divide-y divide-line overflow-y-auto rounded-lg border border-line" data-testid="att-location-places">
              {places.map((p, i) => (
                <li key={`${p.lat},${p.lng},${i}`}>
                  <button type="button" onClick={() => pick(p)} className="w-full px-3 py-2 text-left hover:bg-paper-2" data-testid={`att-location-place-${i}`}>
                    <span className="block text-[13.5px] font-semibold text-ink">{p.name}</span>
                    <span className="block truncate text-[12px] text-ink-3">{p.address}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {existing && (
        <div className="mt-4">
          <ConfirmCheck checked={!active} onChange={(v) => setActive(!v)} tone="clay">
            停用这个打卡点（考勤组里不再用它判断范围）
          </ConfirmCheck>
        </div>
      )}
    </Dialog>
  );
}

// ───────────────────────── 考勤组 ─────────────────────────

function GroupsCard({ setup }: { setup: AttendanceSetup }) {
  const [editing, setEditing] = useState<OaAttendanceGroup | 'new' | null>(null);
  const ungrouped = setup.employees.filter((e) => e.groupId === null);
  const locName = (id: number) => setup.locations.find((l) => l.id === id)?.name ?? '—';
  const columns: DataColumn<OaAttendanceGroup>[] = [
    { key: 'name', header: '考勤组', cell: (g) => <span className="font-bold">{g.name}</span> },
    { key: 'members', header: '人数', numeric: true, cell: (g) => g.memberIds.length },
    { key: 'locations', header: '打卡点', cell: (g) => (g.locationIds.length ? g.locationIds.map(locName).join('、') : '—'), className: 'max-md:hidden' },
    {
      key: 'mode',
      header: '打卡方式',
      cell: (g) => (
        <span className="flex flex-wrap gap-1">
          {g.gpsRequired ? <Badge tone="lake">GPS</Badge> : <Badge>不限位置</Badge>}
          {g.faceRequired && <Badge tone="yuzu">人脸</Badge>}
        </span>
      ),
    },
    { key: 'status', header: '状态', cell: (g) => <StatusBadge active={g.active} /> },
    {
      key: 'edit',
      header: '',
      align: 'right',
      cell: (g) => (
        <Button size="sm" variant="ghost" onClick={() => setEditing(g)} data-testid={`att-group-edit-${g.name}`}>
          编辑
        </Button>
      ),
    },
  ];
  return (
    <div className="space-y-4">
      {ungrouped.length > 0 && (
        <Notice tone="warning" title={`还有 ${ungrouped.length} 位员工没进考勤组`}>
          <span data-testid="att-ungrouped">{ungrouped.map((e) => e.name).join('、')}</span>：员工都要归属一个考勤组，才排得了班、打得了卡。
        </Notice>
      )}
      <Card className="p-5" data-testid="att-groups">
        <CardHead title="考勤组" hint="一群共用一套打卡规则的员工。一位员工只在一个组里；加到别的组会从原来的组挪过去。" onNew={() => setEditing('new')} newLabel="新建考勤组" testId="att-group-new" />
        <DataTable columns={columns} rows={setup.groups} rowKey={(g) => g.id} empty="还没有考勤组" emptyDescription="先建打卡点，再建考勤组、把员工加进来。" testId="att-group-list" />
      </Card>
      <GroupDialog setup={setup} target={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function GroupDialog({ setup, target, onClose }: { setup: AttendanceSetup; target: OaAttendanceGroup | 'new' | null; onClose: () => void }) {
  const existing = target && target !== 'new' ? target : null;
  const [name, setName] = useState('');
  const [gps, setGps] = useState(true);
  const [face, setFace] = useState(false);
  const [active, setActive] = useState(true);
  const [locations, setLocations] = useState<number[]>([]);
  const [members, setMembers] = useState<number[]>([]);
  const save = useSave(onClose);
  useResetOnOpen(
    !!target,
    () => {
      setName(existing?.name ?? '');
      setGps(existing?.gpsRequired ?? true);
      setFace(existing?.faceRequired ?? false);
      setActive(existing?.active ?? true);
      setLocations(existing?.locationIds ?? []);
      setMembers(existing?.memberIds ?? []);
      save.setError(null);
    },
    [target],
  );
  const groupName = (id: number | null) => setup.groups.find((g) => g.id === id)?.name;
  const activeLocations = locations.filter((id) => setup.locations.find((l) => l.id === id)?.active);
  const problem = !name.trim() ? '请填写考勤组的名字' : active && gps && activeLocations.length === 0 ? '要 GPS 打卡的考勤组至少选一个启用中的打卡点' : null;
  const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const submit = () => {
    if (problem) return;
    const body = { name: name.trim(), gpsRequired: gps, faceRequired: face, active, locationIds: locations, memberIds: members, version: existing?.version };
    void save.run(
      existing ? { update: `/api/oa/attendance/groups/${existing.id}` } : { create: '/api/oa/attendance/groups', summary: `新建考勤组「${body.name}」` },
      body,
      `考勤组「${body.name}」已保存`,
    );
  };
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      width="max-w-2xl"
      title={existing ? `编辑考勤组 · ${existing.name}` : '新建考勤组'}
      footer={
        <>
          {(save.error || problem) && <span className="mr-auto self-center text-[13px] text-clay">{save.error ?? problem}</span>}
          <Button variant="secondary" size="lg" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" size="lg" loading={save.saving} disabled={!!problem} onClick={submit} data-testid="att-group-save">
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="名字">
          <Input value={name} maxLength={20} onChange={(e) => setName(e.target.value)} placeholder="如 前厅组、夜班组" data-testid="att-group-name" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <ConfirmCheck checked={gps} onChange={setGps}>
            要 GPS：在打卡点范围里才算正常打卡
          </ConfirmCheck>
          <ConfirmCheck checked={face} onChange={setFace}>
            要人脸（人脸录入审核通过后生效）
          </ConfirmCheck>
        </div>
        <div>
          <p className="mb-2 text-[13px] font-semibold text-ink-2">打卡点</p>
          {setup.locations.length === 0 ? (
            <p className="text-[13px] text-ink-3">还没有打卡点，先到「打卡点」页签建。</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {setup.locations.map((l) => (
                <Chip key={l.id} on={locations.includes(l.id)} onClick={() => setLocations((x) => toggle(x, l.id))} testId={`att-group-loc-${l.name}`}>
                  {l.name}
                  {!l.active && '（已停用）'}
                </Chip>
              ))}
            </div>
          )}
        </div>
        <MemberPicker employees={setup.employees} members={members} onChange={setMembers} otherGroup={(e) => (e.groupId !== null && e.groupId !== existing?.id ? groupName(e.groupId) : undefined)} />
        {existing && (
          <ConfirmCheck checked={!active} onChange={(v) => setActive(!v)} tone="clay">
            停用这个考勤组（成员都移出，回到「没进考勤组」）
          </ConfirmCheck>
        )}
      </div>
    </Dialog>
  );
}

/**
 * 成员：按部门分组（店主 2026-12-05「应该分好部门，找到某个部门之后选人，还可以对整个部门全选」）。
 *   · 部门按组织架构的顺序，没定岗位的放「未分部门」；可以只看某一个部门，也可以按姓名、岗位搜。
 *   · 部门标题的勾选框：全选 / 取消这个部门（搜索时只管搜出来的那几个人）；选了一部分时显示半选。
 *   · 在别的考勤组的人选进来，保存后从原来的组挪过来（一个人只在一个考勤组），标题上写着有几位。
 */
function MemberPicker({
  employees,
  members,
  onChange,
  otherGroup,
}: {
  employees: AttendanceEmployee[];
  members: number[];
  onChange: (ids: number[]) => void;
  otherGroup: (e: AttendanceEmployee) => string | undefined;
}) {
  const [search, setSearch] = useState('');
  const [dept, setDept] = useState('');
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const k = search.trim();
  const groups = useMemo(() => {
    const order = new Map<string, number>(ORG_DEPARTMENTS.map((d, i) => [d.key, i]));
    const by = new Map<string, AttendanceEmployee[]>();
    for (const e of employees) {
      const key = departmentOfPosition(e.position) ?? '';
      by.set(key, [...(by.get(key) ?? []), e]);
    }
    return [...by.entries()]
      .map(([key, list]) => ({ key, name: key ? departmentName(key) : '未分部门', all: list }))
      .sort((a, b) => (a.key === '' ? 1 : b.key === '' ? -1 : (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99) || a.name.localeCompare(b.name, 'zh')));
  }, [employees]);
  const chosen = new Set(members);
  const shown = groups
    .filter((g) => !dept || g.key === dept)
    .map((g) => ({ ...g, list: g.all.filter((e) => !k || e.name.includes(k) || positionLabel(e.position).includes(k)) }))
    .filter((g) => g.list.length > 0);
  const setMany = (ids: number[], on: boolean) => onChange(on ? [...new Set([...members, ...ids])] : members.filter((id) => !ids.includes(id)));
  const toggleFold = (key: string) =>
    setFolded((f) => {
      const next = new Set(f);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <div data-testid="att-group-members">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-[13px] font-semibold text-ink-2">成员（已选 {members.length} 人）</p>
        <Select value={dept} onChange={(e) => setDept(e.target.value)} fullWidth={false} className="w-full sm:w-40" aria-label="只看某个部门" data-testid="att-group-dept">
          <option value="">全部部门</option>
          {groups.map((g) => (
            <option key={g.key} value={g.key}>
              {g.name}（{g.all.length}）
            </option>
          ))}
        </Select>
        <div className="relative w-full sm:w-48">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜姓名或岗位" className="pl-9" data-testid="att-group-search" />
        </div>
      </div>
      <div className="max-h-80 overflow-y-auto rounded-lg border border-line">
        {shown.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-3">没有找到员工</p>
        ) : (
          shown.map((g) => {
            const ids = g.list.map((e) => e.staffId);
            const picked = ids.filter((id) => chosen.has(id)).length;
            const moving = g.list.filter((e) => chosen.has(e.staffId) && otherGroup(e)).length;
            const open = !folded.has(g.key) || !!k;
            return (
              <section key={g.key} className="border-b border-line last:border-b-0" data-testid={`att-group-dept-${g.name}`}>
                <div className="sticky top-0 z-[1] flex items-center gap-3 bg-paper-2 px-4 py-2">
                  <DeptCheck
                    checked={picked === ids.length}
                    partial={picked > 0 && picked < ids.length}
                    onChange={(on) => setMany(ids, on)}
                    label={`${picked === ids.length ? '取消' : '全选'}${g.name}${k ? '（搜出来的）' : ''}`}
                    testId={`att-group-dept-all-${g.name}`}
                  />
                  <button type="button" onClick={() => toggleFold(g.key)} aria-expanded={open} className="tap relative flex min-w-0 flex-1 items-center gap-2 text-left">
                    <span className="truncate text-[13.5px] font-bold text-ink">{g.name}</span>
                    <span className="num text-[12px] text-ink-3">
                      已选 {picked}/{ids.length}
                    </span>
                    {moving > 0 && <span className="text-[12px] text-ember">其中 {moving} 人从别的组挪过来</span>}
                    <ChevronDown className={cn('ml-auto size-4 shrink-0 text-ink-3 transition-transform', open && 'rotate-180')} />
                  </button>
                </div>
                {open &&
                  g.list.map((e) => {
                    const other = otherGroup(e);
                    const on = chosen.has(e.staffId);
                    return (
                      <label key={e.staffId} className={cn('flex cursor-pointer items-center gap-3 border-t border-line py-2.5 pr-4 pl-11', on && 'bg-pine-tint')}>
                        <input type="checkbox" checked={on} onChange={() => setMany([e.staffId], !on)} className="size-4 accent-[var(--color-pine)]" data-testid={`att-group-member-${e.name}`} />
                        <span className="min-w-0 flex-1">
                          <span className="text-[14px] font-medium text-ink">{e.name}</span>
                          <span className="ml-2 text-[12.5px] text-ink-3">{positionLabel(e.position)}</span>
                        </span>
                        {other && <span className="text-[12px] text-ember">{on ? `从「${other}」挪过来` : `在「${other}」`}</span>}
                      </label>
                    );
                  })}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}

/** 部门全选：三态勾选框（全选 / 半选 / 没选） */
function DeptCheck({ checked, partial, onChange, label, testId }: { checked: boolean; partial: boolean; onChange: (on: boolean) => void; label: string; testId: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = partial;
  }, [partial]);
  return <input ref={ref} type="checkbox" checked={checked} onChange={() => onChange(!checked)} aria-label={label} className="size-4 shrink-0 accent-[var(--color-pine)]" data-testid={testId} />;
}

/** 一天里每 15 分钟一个（00:00–23:45） */
const TIME_OPTIONS = Array.from({ length: 96 }, (_, i) => clockText(i * 15));

/**
 * 班次的时间：下拉选，每 15 分钟一档（店主 2026-12-05「时间不应该手动填写，需要可下拉选择」）。
 * 以前存的不在整刻钟上的时间（如 08:10）照样列出来，不会被改掉；可不填的多一项「不休息」。
 */
function TimeSelect({ value, onChange, label, optional, testId }: { value: string; onChange: (v: string) => void; label: string; optional?: boolean; testId: string }) {
  const options = value && !TIME_OPTIONS.includes(value) ? [...TIME_OPTIONS, value].sort() : TIME_OPTIONS;
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} data-testid={testId}>
      {optional && <option value="">不休息</option>}
      {options.map((t) => (
        <option key={t} value={t}>
          {t}
        </option>
      ))}
    </Select>
  );
}

function Chip({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      data-testid={testId}
      className={cn(
        'tap relative h-10 rounded-full border px-4 text-[13px] font-semibold transition-colors',
        on ? 'border-pine bg-pine-tint text-pine' : 'border-line-strong bg-card text-ink-2 hover:border-ink-4',
      )}
    >
      {children}
    </button>
  );
}
