// WCP 应用工作台 → 技师手机端（/admin/tech-mobile，docs/TECH_MOBILE.md）：
//   · 概览与预约回执：今日预约接钟确认看板、已关联技师数、已绑定设备数、待审换机与申诉数；
//   · 技师关联：将技师名册关联到保健部 WCP 员工账号（复用 technicians.staff_id），含手机号/姓名自动匹配建议；
//   · 一机一人与换机审批：管理已绑定设备与审批员工在汤崎 OA 小程序提交的换机申请；
//   · 提成申诉：复核技师在手机端提交的提成异议；
//   · 设置：应用总开关、一人一机策略、提醒与提成可见开关（?tab=settings 直达）。

import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { TECH_CONFIRM_STATUS_LABELS, type TechConfirmStatus } from '@shared/tech-bookings';
import { TECH_MOBILE_DISPUTE_STATUS_LABELS, type TechMobileAdminOverview, type TechMobileDisputeRow, type TechMobileLinkRow, type TechMobileLinksView } from '@shared/tech-mobile';
import { api, errorMessage } from '../../lib/api';
import { useKeyedSubmit, useSubmit } from '../../lib/useSubmit';
import { useLivePoll } from '../../lib/livePoll';
import { useCan } from '../../lib/session';
import { formatDateTime, formatTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { AdminPage } from '../admin/AdminShell';
import { TechMobileDevicesTab } from './TechMobileDevicesTab';
import { TechMobileSettingsTab } from './TechMobileSettingsTab';
import { MyCallInsCard } from './MyCallInsCard';

type Tab = 'overview' | 'links' | 'devices' | 'disputes' | 'settings';

const CONFIRM_TONE: Record<TechConfirmStatus, 'ember' | 'pine' | 'clay'> = {
  pending: 'ember',
  confirmed: 'pine',
  declined: 'clay',
};

const DISPUTE_TONE = { open: 'ember', resolved: 'pine', rejected: 'clay' } as const;

export function TechMobileAdminPage() {
  const can = useCan();
  const manage = can('techMobile.manage');
  const approve = can('techMobile.deviceApprove');
  const [search] = useSearchParams();
  const asked = search.get('tab');
  const allowed: Tab[] = ['overview', ...(manage ? (['links'] as const) : []), 'devices', ...(manage ? (['disputes', 'settings'] as const) : [])];
  const [tab, setTab] = useState<Tab>(allowed.includes(asked as Tab) ? (asked as Tab) : 'overview');

  const overview = useQuery({
    queryKey: ['tech-mobile', 'overview'],
    queryFn: () => api.get<TechMobileAdminOverview>('/api/admin/tech-mobile/overview'),
  });

  useLivePoll(
    async () => {
      if (tab === 'overview') await overview.refetch();
    },
    [tab],
    { intervalMs: 30_000 },
  );

  return (
    <AdminPage
      section="techMobile"
      description="门店技师归属保健部，在汤崎 OA 员工小程序「工作台 → 功能模块 → 技师手机端」查看本人钟单、提成、收派钟提醒、确认预约接钟，并按一人一机规则在小程序内提交换机审批。"
    >
      <div className="space-y-5" data-testid="tech-mobile-admin">
        {can('techMobile.use') && <MyCallInsCard />}
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          ariaLabel="技师手机端管理"
          options={[
            { value: 'overview', label: '概览与预约回执' },
            ...(manage ? [{ value: 'links' as const, label: '技师账号关联' }] : []),
            {
              value: 'devices',
              label: overview.data?.counts.pendingRebinds ? `一机一人与换机（${overview.data.counts.pendingRebinds}）` : '一机一人与换机',
            },
            ...(manage
              ? [
                  {
                    value: 'disputes' as const,
                    label: overview.data?.counts.openDisputes ? `提成申诉（${overview.data.counts.openDisputes}）` : '提成申诉',
                  },
                  { value: 'settings' as const, label: '设置' },
                ]
              : []),
          ]}
        />

        {tab === 'overview' && <OverviewTab overview={overview.data} loading={overview.isLoading} failed={overview.isError} onRetry={() => void overview.refetch()} />}
        {tab === 'links' && manage && <LinksTab />}
        {tab === 'devices' && <TechMobileDevicesTab canApprove={approve} />}
        {tab === 'disputes' && manage && <DisputesTab />}
        {tab === 'settings' && manage && (overview.data ? <TechMobileSettingsTab settings={overview.data.settings} /> : <Skeleton className="h-60" />)}
      </div>
    </AdminPage>
  );
}

function OverviewTab({ overview, loading, failed, onRetry }: { overview: TechMobileAdminOverview | undefined; loading: boolean; failed: boolean; onRetry: () => void }) {
  const c = overview?.counts;
  const cols: DataColumn<TechMobileAdminOverview['todayBookings'][number]>[] = [
    { key: 'time', header: '预约时间', cell: (r) => <span className="num font-semibold">{formatTime(r.startsAt)}</span> },
    {
      key: 'tech',
      header: '指定技师',
      cell: (r) => <span className="font-semibold text-ink">{r.techNo ? `${r.techNo} 号 ${r.techName}` : '未指定'}</span>,
    },
    {
      key: 'guest',
      header: '客人 / 项目',
      cell: (r) => (
        <div>
          <p className="text-ink">
            {r.guestName}
            {r.tagCode && <span className="ml-1.5 text-[12px] text-ink-3">手牌 {r.tagCode}</span>}
          </p>
          <p className="text-[12px] text-ink-3">
            {r.itemName} · {r.bookingNo}
          </p>
        </div>
      ),
    },
    {
      key: 'confirm',
      header: '手机端确认状态',
      cell: (r) =>
        r.techConfirmStatus ? (
          <div>
            <Badge tone={CONFIRM_TONE[r.techConfirmStatus]}>{TECH_CONFIRM_STATUS_LABELS[r.techConfirmStatus]}</Badge>
            {r.techDeclineReason && <p className="mt-1 text-[12px] text-clay">原因：{r.techDeclineReason}</p>}
          </div>
        ) : (
          <Badge tone="ink">未推送</Badge>
        ),
    },
    {
      key: 'receipt',
      header: '确认人 / 回执时间',
      cell: (r) =>
        r.techConfirmedAt ? (
          <span className="num text-[12px] text-ink-2">
            {r.techConfirmedByName ?? '本人'} · {formatDateTime(r.techConfirmedAt)}
          </span>
        ) : (
          <span className="text-[12px] text-ink-3">—</span>
        ),
    },
  ];

  return (
    <div className="space-y-5" data-testid="tm-overview-tab">
      {overview && !overview.settings.enabled && <Notice tone="warning">技师手机端当前处于关闭状态，请在「设置」页签开启后再通知保健部技师使用。</Notice>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="已关联技师 / 在职" value={c ? `${c.linkedTechnicians} / ${c.activeTechnicians}` : '—'} />
        <StatCard label="已绑一人一机设备" value={c ? `${c.boundDevices} 台` : '—'} />
        <StatCard label="待审批换机申请" value={c ? `${c.pendingRebinds} 条` : '—'} highlight={!!c?.pendingRebinds} />
        <StatCard label="今日预约待确认 / 已确认" value={c ? `${c.todayBookingsPending} / ${c.todayBookingsConfirmed}` : '—'} />
      </div>

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <SectionTitle>今日技师预约接钟回执</SectionTitle>
            <p className="mt-0.5 text-[12.5px] text-ink-3">钟房录入预约推送至技师手机端，本人确认后实时回传钟房等待客人到来</p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={onRetry}>
              刷新
            </Button>
            <Link to="/crm/tech-bookings" className="inline-flex items-center gap-1 text-[13px] font-semibold text-pine hover:underline">
              前往钟房预约 <ArrowRight className="size-4" />
            </Link>
          </div>
        </div>
        <DataTable columns={cols} rows={overview?.todayBookings} rowKey={(r) => r.id} loading={loading} failed={failed} onRetry={onRetry} empty="今日暂无技师预约" testId="tm-overview-bookings" />
      </Card>
    </div>
  );
}

function StatCard({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <Card className="p-4">
      <p className="text-[12px] text-ink-3">{label}</p>
      <p className={`num mt-1 text-[22px] font-bold ${highlight ? 'text-clay' : 'text-ink'}`}>{value}</p>
    </Card>
  );
}

function LinksTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['tech-mobile', 'links'],
    queryFn: () => api.get<TechMobileLinksView>('/api/admin/tech-mobile/links'),
  });
  const { busy: busyId, submit } = useKeyedSubmit<number>((e) => toast({ tone: 'error', title: '保存关联失败', body: errorMessage(e) }));

  async function saveLink(technicianId: number, staffId: number | null) {
    await submit(technicianId, async () => {
      await api.put(`/api/admin/tech-mobile/links/${technicianId}`, { staffId });
      toast({ tone: 'success', title: staffId === null ? '已解除技师与员工账号的关联' : '技师与 WCP 员工账号已关联' });
      void qc.invalidateQueries({ queryKey: ['tech-mobile'] });
    });
  }

  const cols: DataColumn<TechMobileLinkRow>[] = [
    {
      key: 'tech',
      header: '技师档案',
      cell: (r) => (
        <div>
          <p className="font-semibold text-ink">
            {r.techNo} 号 · {r.name}
            {r.nickname && <span className="ml-1 text-[12px] font-normal text-ink-3">（{r.nickname}）</span>}
          </p>
          <p className="text-[12px] text-ink-3">
            {r.kind || '未分工种'}
            {r.phoneMask && ` · ${r.phoneMask}`}
          </p>
        </div>
      ),
    },
    {
      key: 'linked',
      header: '当前关联 WCP 员工账号',
      cell: (r) =>
        r.linked ? (
          <div>
            <p className="font-medium text-ink">
              {r.linked.displayName} <span className="text-[12px] text-ink-3">({r.linked.username})</span>
            </p>
            <p className="text-[12px] text-ink-3">
              {r.linked.department ?? '未分部门'} · {r.linked.positionTitle ?? '未选岗位'} · {r.linked.deviceBound ? '已绑手机' : '未绑手机'}
            </p>
          </div>
        ) : r.suggestion ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="ember">建议匹配：{r.suggestion.displayName}</Badge>
            <Button size="sm" variant="primary" loading={busyId === r.technicianId} onClick={() => void saveLink(r.technicianId, r.suggestion!.staffId)}>
              一键关联
            </Button>
          </div>
        ) : (
          <span className="text-[13px] text-ink-3">未关联</span>
        ),
    },
    {
      key: 'pick',
      header: '指定或更换关联账号',
      align: 'right',
      cell: (r) => (
        <div className="flex items-center justify-end gap-2">
          <Select
            aria-label={`为 ${r.techNo} 号技师选择 WCP 员工账号`}
            value={r.linked ? String(r.linked.staffId) : ''}
            disabled={busyId === r.technicianId}
            onChange={(e) => {
              const v = e.target.value;
              void saveLink(r.technicianId, v ? Number(v) : null);
            }}
            className="w-52"
            data-testid={`tm-link-select-${r.technicianId}`}
          >
            <option value="">不关联</option>
            {(q.data?.staffOptions ?? []).map((s) => (
              <option key={s.id} value={s.id} disabled={!!s.linkedTechNo && s.linkedTechNo !== r.techNo}>
                {s.displayName}（{s.department ?? '无部门'}
                {s.linkedTechNo && s.linkedTechNo !== r.techNo ? ` · 已绑${s.linkedTechNo}号` : ''}）
              </option>
            ))}
          </Select>
        </div>
      ),
    },
  ];

  return (
    <Card className="space-y-3 p-4" data-testid="tm-links-tab">
      <div>
        <SectionTitle>技师名册 ↔ WCP 员工账号关联</SectionTitle>
        <p className="mt-0.5 text-[12.5px] text-ink-3">技师统一挂在保健部；关联后，本人在汤崎 OA 小程序即可接收预约确认、收派钟提醒与本人提成</p>
      </div>
      <DataTable
        columns={cols}
        rows={q.data?.rows}
        rowKey={(r) => r.technicianId}
        loading={q.isLoading}
        failed={q.isError}
        onRetry={() => void q.refetch()}
        empty="本店暂无在职技师档案"
        testId="tm-links-table"
      />
    </Card>
  );
}

function DisputesTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['tech-mobile', 'disputes'],
    queryFn: () => api.get<{ disputes: TechMobileDisputeRow[] }>('/api/admin/tech-mobile/disputes'),
  });
  const [target, setTarget] = useState<{ row: TechMobileDisputeRow; status: 'resolved' | 'rejected' } | null>(null);
  const { busy, submit } = useSubmit((e) => toast({ tone: 'error', title: '处理申诉失败', body: errorMessage(e) }));

  async function decide(note: string) {
    if (!target) return;
    await submit(async () => {
      await api.post(`/api/admin/tech-mobile/disputes/${target.row.id}/resolve`, { status: target.status, resolveNote: note });
      toast({ tone: 'success', title: target.status === 'resolved' ? '已标记为复核处理完成' : '已驳回该提成申诉' });
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ['tech-mobile'] });
    });
  }

  const cols: DataColumn<TechMobileDisputeRow>[] = [
    {
      key: 'tech',
      header: '技师',
      cell: (r) => (
        <span className="font-semibold text-ink">
          {r.techNo} 号 {r.techName}
        </span>
      ),
    },
    { key: 'summary', header: '关联明细', cell: (r) => <span className="text-[13px] text-ink-2">{r.summary || '综合异议'}</span> },
    { key: 'note', header: '申诉说明', cell: (r) => <span className="text-[13px] text-ink">{r.note}</span> },
    {
      key: 'status',
      header: '状态',
      cell: (r) => (
        <div>
          <Badge tone={DISPUTE_TONE[r.status]}>{TECH_MOBILE_DISPUTE_STATUS_LABELS[r.status]}</Badge>
          {r.resolveNote && <p className="mt-1 text-[12px] text-ink-3">{r.resolveNote}</p>}
        </div>
      ),
    },
    { key: 'at', header: '提交时间', cell: (r) => <span className="num text-[12px] text-ink-3">{formatDateTime(r.createdAt)}</span> },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      cell: (r) =>
        r.status === 'open' ? (
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="primary" onClick={() => setTarget({ row: r, status: 'resolved' })} data-testid={`tm-dispute-resolve-${r.id}`}>
              复核已处理
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setTarget({ row: r, status: 'rejected' })} data-testid={`tm-dispute-reject-${r.id}`}>
              驳回
            </Button>
          </div>
        ) : (
          <span className="text-[12px] text-ink-3">{r.resolvedByName ?? '—'}</span>
        ),
    },
  ];

  return (
    <div className="space-y-3" data-testid="tm-disputes-tab">
      <Card className="space-y-3 p-4">
        <div>
          <SectionTitle>技师提成申诉</SectionTitle>
          <p className="mt-0.5 text-[12.5px] text-ink-3">技师端提成明细只读；提交申诉后由保健部或前台核对结账单与提成规则并给出结论</p>
        </div>
        <DataTable
          columns={cols}
          rows={q.data?.disputes}
          rowKey={(r) => r.id}
          loading={q.isLoading}
          failed={q.isError}
          onRetry={() => void q.refetch()}
          empty="暂无提成申诉"
          testId="tm-disputes-table"
        />
      </Card>
      <ReasonDialog
        open={!!target}
        title={target ? `${target.status === 'resolved' ? '复核处理' : '驳回'}「${target.row.techNo} 号 ${target.row.techName}」的提成申诉` : '复核申诉'}
        description="复核结论会留痕并通过站内通知发送给技师本人。"
        label="复核说明"
        confirmLabel={target?.status === 'resolved' ? '确认已处理' : '确认驳回'}
        danger={target?.status === 'rejected'}
        busy={busy}
        testId="tm-dispute-dialog"
        onClose={() => setTarget(null)}
        onConfirm={(note) => void decide(note)}
      />
    </div>
  );
}
