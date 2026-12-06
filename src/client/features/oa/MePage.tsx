// 「我的」（店主 2026-11-25《员工办公系统建设需求文档 v1.1》第二节，docs/OA_MOBILE.md）：手机底部第四个 Tab，电脑上在 WCP 左边一列。
// 头像、岗位与部门、假期余额、本月排班月历、人脸录入、设置（修改密码、外观、门户、退出登录）。
// 不加新接口：用现有的假期余额、我的排班、人脸录入状态三个接口（同一份数据，手机电脑一样）。
// 店主 2026-12-06 CH1、CH6：顶上的资料卡换成个人资料接口（只读：部门带上级、职务职级、工号、手机号、入职日期、门店），能换头像、恢复成姓名头像。

import { useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, KeyRound, LayoutGrid, LogOut, Palmtree, ScanFace } from 'lucide-react';
import { ROLE_LABELS } from '@shared/labels';
import type { FaceStatus, MyFace, MyLeave, MySchedule } from '@shared/oa';
import type { AvatarResult, MyProfile } from '@shared/oa-profile';
import { departmentName, positionLabel, positionOf } from '@shared/positions';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PageHeader } from '../../components/AppShell';
import { LoadFailed } from '../../components/LoadFailed';
import { ThemeMenuRow } from '../../components/ThemeSwitch';
import { useToast } from '../../components/Toast';
import { Button, Card, Skeleton } from '../../components/ui';
import { uploadPhoto } from './oaImage';
import { DayLegend, MonthGrid } from './MyScheduleCalendar';

const FACE_TEXT: Record<FaceStatus, string> = { none: '还没录入', pending: '待审核', approved: '已通过', rejected: '被退回，请重新录入' };
const halvesText = (h: number) => `${h / 2} 天`;

export function MePage() {
  const session = useSession();
  const staff = session.staff;
  const dept = staff.position ? departmentName(positionOf(staff.position).department) : null;
  return (
    <>
      <div className="max-md:hidden">
        <PageHeader dateMode="calendar" title="我的" subtitle="假期余额、本月排班、人脸录入与账号设置" />
      </div>
      <div className="mx-auto w-full max-w-3xl space-y-3 p-3 md:p-7" data-testid="oa-me">
        <ProfileCard fallback={[dept, positionLabel(staff.position) || ROLE_LABELS[staff.role]].filter(Boolean).join(' · ')} />
        <LeaveCard />
        <ScheduleCard />
        <FaceRow />
        <SettingsCard />
      </div>
    </>
  );
}

const PROFILE_KEY = ['oa', 'me', 'profile'] as const;

/** 资料卡（CH1、CH6）：头像能换、能恢复成姓名头像；资料只读，有误找人事。专用账号（不是员工）取不到资料，只显示姓名与岗位 */
function ProfileCard({ fallback }: { fallback: string }) {
  const session = useSession();
  const staff = session.staff;
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: PROFILE_KEY, queryFn: () => api.get<MyProfile>('/api/oa/me/profile'), retry: false });
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const p = q.data;
  const setAvatar = async (fn: () => Promise<AvatarResult>, done: string) => {
    setBusy(true);
    try {
      const r = await fn();
      qc.setQueryData<MyProfile>(PROFILE_KEY, (x) => (x ? { ...x, avatarUrl: r.avatarUrl } : x));
      toast({ tone: 'success', title: done });
    } catch (e) {
      // 结果不确定时刷新看现在的头像（换头像、恢复都可以再做一遍，R14）
      toast({ tone: 'error', title: '头像没有换成（或结果不确定）', body: `${errorMessage(e)}；已刷新，看一下现在的头像` });
      void qc.invalidateQueries({ queryKey: PROFILE_KEY });
    } finally {
      setBusy(false);
    }
  };
  const rows: [string, string | null][] = p
    ? [
        ['部门', p.departmentPath.join(' → ') || null],
        ['岗位', p.positionName || null],
        ['职务', [p.jobTitleName, p.grade].filter(Boolean).join(' · ') || null],
        ['工号', p.empNo],
        ['手机号', p.phone],
        ['入职日期', p.hireDate],
        ['门店', p.stores.join('、') || null],
      ]
    : [];
  return (
    <Card className="p-4" data-testid="oa-me-profile">
      <div className="flex items-center gap-4">
        {p?.avatarUrl ? (
          <img src={p.avatarUrl} alt="" className="size-14 shrink-0 rounded-full object-cover" data-testid="oa-me-avatar" />
        ) : (
          <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-yuzu text-[22px] font-bold text-on-bright">{staff.displayName.slice(0, 1)}</span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[18px] font-bold text-ink">{staff.displayName}</p>
          <p className="truncate text-[13px] text-ink-2">{fallback}</p>
          <p className="num truncate text-[12px] text-ink-3">账号 {staff.username}</p>
        </div>
        {p && (
          <div className="flex shrink-0 flex-col gap-1">
            <Button size="sm" variant="secondary" loading={busy} onClick={() => input.current?.click()} data-testid="oa-me-avatar-change">
              换头像
            </Button>
            {p.avatarUrl && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void setAvatar(() => api.post<AvatarResult>('/api/oa/me/avatar/reset', {}), '已恢复成姓名头像')}
                data-testid="oa-me-avatar-reset"
              >
                用姓名头像
              </Button>
            )}
          </div>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        data-testid="oa-me-avatar-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f)
            void setAvatar(async () => {
              const a = await uploadPhoto(f, `头像-${staff.username}.jpg`);
              return api.put<AvatarResult>('/api/oa/me/avatar', { imageId: a.id });
            }, '头像换好了');
        }}
      />
      {q.isPending ? (
        <Skeleton className="mt-3 h-16" />
      ) : p ? (
        <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1.5 border-t border-line pt-3 text-[13px] sm:grid-cols-2" data-testid="oa-me-profile-rows">
          {rows.map(([k, v]) => (
            <div key={k} className="flex min-w-0 gap-2">
              <dt className="w-16 shrink-0 text-ink-3">{k}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere] text-ink">{v ?? '—'}</dd>
            </div>
          ))}
          <p className="text-[12px] text-ink-3 sm:col-span-2">资料有误请找人事在后台改。</p>
        </dl>
      ) : null}
    </Card>
  );
}

function SectionTitle({ title, to, testId }: { title: string; to: string; testId: string }) {
  return (
    <div className="mb-2 flex items-center">
      <h2 className="mr-auto text-[15px] font-bold text-ink">{title}</h2>
      <Link to={to} data-testid={testId} className="flex items-center text-[13px] font-semibold text-pine">
        详情
        <ChevronRight className="size-4" />
      </Link>
    </div>
  );
}

function LeaveCard() {
  const q = useQuery({ queryKey: ['oa', 'my-leave'], queryFn: () => api.get<MyLeave>('/api/oa/me/leave') });
  const withBalance = new Set(q.data?.types.filter((t) => t.hasBalance).map((t) => t.id));
  const rows = q.data?.balances.filter((b) => withBalance.has(b.leaveTypeId)) ?? [];
  return (
    <Card className="p-4" data-testid="oa-me-leave">
      <SectionTitle title="假期余额" to="/oa/leave" testId="oa-me-leave-more" />
      {q.isPending ? (
        <Skeleton className="h-12" />
      ) : q.isError && !q.data ? (
        <LoadFailed title="假期余额没有取回来" onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : rows.length === 0 ? (
        <p className="text-[13px] text-ink-3">今年还没有发放的假期</p>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {rows.map((b) => (
            <div key={b.leaveTypeId} className="rounded-md bg-paper-2 px-3 py-2">
              <p className="flex items-center gap-1.5 text-[12.5px] text-ink-3">
                <Palmtree className="size-3.5" />
                {b.name}
              </p>
              <p className="num text-[18px] font-bold text-ink">{halvesText(b.grantedHalves - b.usedHalves)}</p>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function ScheduleCard() {
  // 与「我的排班」页同一个查询（这个月）
  const q = useQuery({ queryKey: ['oa', 'my-schedule', null], queryFn: () => api.get<MySchedule>('/api/oa/me/schedule') });
  return (
    <Card className="p-3 md:p-4" data-testid="oa-me-schedule">
      <SectionTitle title={q.data ? `我的排班 · ${Number(q.data.month.slice(5))} 月` : '我的排班'} to="/oa/schedule" testId="oa-me-schedule-more" />
      {q.isPending ? (
        <Skeleton className="h-64" />
      ) : q.isError && !q.data ? (
        <LoadFailed title="排班没有取回来" onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : (
        <>
          <DayLegend />
          <MonthGrid data={q.data!} />
        </>
      )}
    </Card>
  );
}

function FaceRow() {
  const q = useQuery({ queryKey: ['oa', 'my-face'], queryFn: () => api.get<MyFace>('/api/oa/face/me') });
  return (
    <Card className="p-1">
      <Row to="/oa/face" icon={<ScanFace className="size-5" />} testId="oa-me-face">
        人脸录入
        <span className="ml-auto text-[13px] text-ink-3" data-testid="oa-me-face-status">
          {q.data ? FACE_TEXT[q.data.status] : q.isError ? '没有取回来' : ''}
        </span>
      </Row>
    </Card>
  );
}

function SettingsCard() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const logout = async () => {
    await api.post('/api/auth/logout').catch(() => {});
    qc.clear();
    navigate('/login', { replace: true });
  };
  return (
    <Card className="p-1" data-testid="oa-me-settings">
      <p className="px-3 pt-2 text-[13px] font-bold text-ink-3">设置</p>
      <Row to="/crm/password" icon={<KeyRound className="size-5" />} testId="oa-me-password">
        修改密码
      </Row>
      <ThemeMenuRow />
      <Row to="/" icon={<LayoutGrid className="size-5" />} testId="oa-me-portal">
        返回门户（CRM、ERP、WCP、Design）
      </Row>
      <button
        type="button"
        onClick={logout}
        data-testid="oa-me-logout"
        className="tap relative flex h-12 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-semibold text-clay hover:bg-paper-2"
      >
        <LogOut className="size-5" />
        退出登录
      </button>
    </Card>
  );
}

function Row({ to, icon, children, testId }: { to: string; icon: ReactNode; children: ReactNode; testId: string }) {
  return (
    <Link to={to} data-testid={testId} className="tap relative flex h-12 items-center gap-3 rounded-md px-3 text-[15px] font-semibold text-ink hover:bg-paper-2">
      <span className="text-pine">{icon}</span>
      {children}
      <ChevronRight className="size-4 shrink-0 text-ink-4" />
    </Link>
  );
}
