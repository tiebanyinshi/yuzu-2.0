import { ReceiptArchive } from './Components';
import { money } from './format';
import { MemberInsightsView, NativeMemberPreview } from './MemberInsights';
import { zonedText } from '@shared/business-date';
import type { InsightMember } from '@shared/concierge/insights-types';
import { PraiseCenter } from './PraiseCenter';
import './profile-layout.css';
import { currentBalance, memberGrade, uniqueMembers, resourceLabel } from './NativeIntegration';
import { loadReceipt } from './api';
import { useNavigate, useParams } from 'react-router';
import { shiftDate } from '@shared/labels';
import { displayTimeZone } from '../../lib/utils';
import { serverNowMs } from '../../lib/serverClock';
import { storeToday } from '../../lib/storeTime';

import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  FileText,
  HeartHandshake,
  LayoutDashboard,
  Layers3,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Users,
  X,
  Camera,
  ClipboardList,
  Eye,
  Pencil,
  ArrowUpRight,
  Signature,
} from 'lucide-react';
import { GIFT_PANEL_CHANNELS } from '@shared/gifts';
import { GiftLedger } from '../gifts/GiftLedger';
import type { WorkspaceData, Member, Appointment, Visit, Task, Receipt } from './types';
import { ReceiptEditor, ReceiptDetail, BalanceDetail } from './ReceiptExperience';
import type { ReceiptDraft } from './ReceiptExperience';
import { Empty, Status, date, dayKey, initial, time, uid, TEAM_PICKER } from './WorkspaceParts';
import { StaffPicker } from '../../components/StaffPicker';
import { useWorkspaceSync } from './useWorkspaceSync';
import { useWorkspaceRecords } from './useWorkspaceRecords';
import { WorkspaceModal, TASK_STATUS } from './WorkspaceModal';
import type { Modal } from './WorkspaceModal';
import { MemberDrawer, useMemberDrawer } from './MemberDrawer';
import { ManagerView, AuditDialog, useManagerView } from './ManagerView';

type View = 'dashboard' | 'members' | 'appointments' | 'followup' | 'balances' | 'segments' | 'receipts' | 'receiptArchive' | 'tasks' | 'gifts' | 'manager';
// 哪一页写进地址（8.0.18 整合，与后台的二级页签同一个规矩）：/concierge 是今日工作台，其余是 /concierge/<页>。
// 刷新不回工作台，也可以把某一页的链接发给同事。地址里用的是看得懂的名字，不跟内部的旧名走
// （receipts 现在是好评中心、balances 是会员情况、segments 是会员中心）。
const VIEW_SLUG: Record<View, string> = {
  dashboard: '',
  members: 'members',
  appointments: 'appointments',
  receipts: 'praise',
  receiptArchive: 'receipts',
  followup: 'followup',
  balances: 'situation',
  segments: 'tiers',
  tasks: 'tasks',
  // 8.1.9 签赠台账（docs/GIFTS_V819.md）
  gifts: 'gifts',
  manager: 'manager',
};
const SLUG_VIEW = new Map((Object.entries(VIEW_SLUG) as [View, string][]).map(([view, slug]) => [slug, view]));
const NAV = [
  { id: 'dashboard', label: '今日工作台', icon: LayoutDashboard },
  { id: 'members', label: '会员档案', icon: Users },
  { id: 'appointments', label: '预约与接待', icon: CalendarDays },
  { id: 'receipts', label: '管家好评中心', icon: Sparkles },
  { id: 'followup', label: '重点跟进', icon: HeartHandshake },
  { id: 'balances', label: '会员情况', icon: Users },
  { id: 'tasks', label: '待办与交班', icon: ClipboardList },
  { id: 'segments', label: '会员中心', icon: Layers3 },
  { id: 'gifts', label: '签赠台账', icon: Signature },
] as const;
const TITLES: Record<View, [string, string]> = {
  dashboard: ['今日工作台', '把接待、预约与后续安排，接续在同一份会员档案中。'],
  members: ['会员档案', '查看全体系统会员，接续同一份管家服务档案。'],
  appointments: ['预约与接待', '管家协调预约；正式房间、技师占用请以前台预约为准。'],
  receipts: ['管家好评中心', '记录被客人认可的服务，让每一份好评都有依据。'],
  receiptArchive: ['消费凭证历史', '查看历史小票、识别草稿与原始图片。'],
  followup: ['重点跟进', '关注低余额与后续需求，记录实际结果。'],
  balances: ['会员情况', '从真实到访记录识别沉睡会员，安排有针对性的服务跟进。'],
  segments: ['会员中心', '按会员系统的档阶查看分布与会员名单。'],
  tasks: ['待办与交班', '让待回复、待处理和待接收的事项都有下一负责人。'],
  gifts: ['签赠台账', '签赠券的发放、核销与授权统计；与客户部、后台的签赠台账是同一份。'],
  manager: ['经理监管', '从工作汇总追到明细、操作账号与原始凭证。'],
};
// 操作编号：内网用 http://IP 打开时没有 crypto.randomUUID（只在 HTTPS / localhost 下有），统一用带降级的 uuid()（8.0.15）
export default function Workspace({ initialData }: { initialData: WorkspaceData }) {
  const sync = useWorkspaceSync(initialData);
  const { data, setData, busy, success, lastSync, syncError, refreshing, refresh, error, setError, mutate, saveCatalogItem } = sync;
  const records = useWorkspaceRecords(data);
  const { manager, today, visits, tasks, receipts, memberMap, balances, staff, memberName, balanceGroup, servedMembers, lowMembers, todayAppointments, openTasks, mine, overdue, teamPeople } = records;
  const management = useManagerView(setError);
  const drawer = useMemberDrawer();
  const { drawerId, openMember, setDrawerTab } = drawer;
  const member = drawerId ? memberMap.get(drawerId) : undefined;
  const viewSlug = useParams().view ?? '';
  const go = useNavigate();
  const wantedView = SLUG_VIEW.get(viewSlug) ?? 'dashboard';
  // 经理监管只有经理看得到；别人打开那个地址回到工作台
  const view: View = wantedView === 'manager' && data.user.role !== 'manager' ? 'dashboard' : wantedView;
  const setView = (v: View) => go(v === 'dashboard' ? '/crm/concierge' : `/crm/concierge/${VIEW_SLUG[v]}`);
  const [insightBucket, setInsightBucket] = useState<'' | 'dormant'>('');
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('all');
  const [owner, setOwner] = useState('');
  const [day, setDay] = useState(storeToday());
  const [modal, setModal] = useState<Modal | null>(null);
  const [nativePreviewId, setNativePreviewId] = useState<number | null>(null);
  const [receiptDetailId, setReceiptDetailIdState] = useState<string | null>(null);
  const [balanceDetailId, setBalanceDetailId] = useState<string | null>(null);
  const [receiptEditor, setReceiptEditor] = useState<{
    receipt?: Receipt;
    draft?: ReceiptDraft;
    key: string;
  } | null>(null);
  const [taskScope, setTaskScope] = useState('mine');
  const [taskFilter, setTaskFilter] = useState('open');
  const [receiptFilter, setReceiptFilter] = useState('all');
  const [apptTab, setApptTab] = useState('appointments');
  async function setReceiptDetailId(id: string | null) {
    if (!id) {
      setReceiptDetailIdState(null);
      return;
    }
    try {
      const r = await loadReceipt(id);
      setData((d) => ({
        ...d,
        receipts: [r, ...d.receipts.filter((x) => x.id !== id)],
      }));
      setReceiptDetailIdState(id);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  // 凭证详情开着的时候同事保存了这一张：同步回来的是新版本的摘要（没有明细），重新取完整的，
  // 不让详情悄悄变成空的
  const detailReload = useRef('');
  useEffect(() => {
    if (!receiptDetailId) return;
    const shown = data.receipts.find((r) => r.id === receiptDetailId);
    if (!shown || (shown as { items?: unknown }).items !== undefined) return;
    const mark = `${shown.id}:${shown.version}`;
    if (detailReload.current === mark) return;
    detailReload.current = mark;
    void setReceiptDetailId(receiptDetailId);
  }, [data.receipts, receiptDetailId]);
  function navigate(v: View) {
    setView(v);
    setInsightBucket('');
    setSearch('');
    setOwner('');
    setGroup('all');
  }
  function openModal(value: Omit<Modal, 'key'>) {
    const key = uid();
    setModal({ ...value, key });
    setError('');
  }
  function openSystemMember(native: InsightMember) {
    const profile = native.profiles.find((p) => memberMap.has(p.id));
    if (profile) openMember(profile.id);
    else setNativePreviewId(native.id);
  }
  function viewReceipt(r: Receipt) {
    setReceiptDetailId(r.id);
    setError('');
  }
  // 编辑前一定先取完整的这一张（整改）：列表里的是摘要，没有逐项明细与识别原文。
  // 原来直接拿列表里的去编辑——同事刚保存过、列表换成新摘要以后点「编辑」再保存，明细与原文就被清空了。
  async function editReceipt(r: Receipt) {
    setError('');
    try {
      const full = await loadReceipt(r.id);
      setData((d) => ({
        ...d,
        receipts: [full, ...d.receipts.filter((x) => x.id !== full.id)],
      }));
      setReceiptEditor({ receipt: full, key: uid() });
    } catch (e) {
      setError(`这张凭证的明细没有取到，请联网后再点编辑：${e instanceof Error ? e.message : ''}`);
    }
  }
  const matches = (m: Member) => {
    const q = search.trim().toLowerCase();
    return (
      (!q || `${m.code} ${m.name} ${m.phone} ${m.cardNo} ${memberGrade(m)} ${m.nativeMember?.memberNo || ''} ${m.serviceAlias || ''}`.toLowerCase().includes(q)) &&
      (!owner || m.ownerId === owner) &&
      (group === 'all' || (m.nativeMember && String(m.nativeMember.grade) === group))
    );
  };
  const filteredMembers = data.members.filter(matches);
  const selectedAppointments = data.appointments
    .filter((a) => dayKey(a.startAt) === day && (!owner || a.hostId === owner) && (!search || `${memberName(a.memberId)} ${a.service} ${resourceLabel(a)}`.includes(search)))
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
  const selectedReceipts = receipts.filter(
    (r) =>
      (receiptFilter === 'all' || receiptFilter === 'unconfirmed' ? !['已确认', '已作废'].includes(r.status) || receiptFilter === 'all' : r.status === receiptFilter) &&
      (!owner || r.createdByName === staff(owner)) &&
      (!search || `${r.number} ${r.store} ${memberName(r.memberId)} ${r.createdByName}`.includes(search)),
  );
  const selectedTasks = tasks.filter(
    (t) =>
      (taskScope === 'all' || t.assigneeId === data.user.id) &&
      (taskFilter === 'all' || taskFilter === 'open'
        ? taskFilter === 'all' || t.status !== '已完成'
        : taskFilter === 'overdue'
          ? t.status !== '已完成' && !!t.dueAt && new Date(t.dueAt).getTime() < Date.now()
          : taskFilter === 'handoff'
            ? t.kind === '交班'
            : t.status === taskFilter) &&
      (!search || `${t.content} ${t.result} ${memberName(t.memberId)}`.includes(search)),
  );
  const BalanceValue = ({ m }: { m: Member }) => {
    const amount = currentBalance(m, balances.get(m.id));
    return amount != null ? (
      <span className={`balance-amount ${amount < 3000000 ? 'orange-text' : ''}`}>¥ {money(amount)}</span>
    ) : (
      <span className="muted">{m.nativeMemberId ? '系统余额暂不可用' : '待关联系统会员'}</span>
    );
  };
  function MemberTable({ items, kind = 'member' }: { items: Member[]; kind?: 'member' | 'followup' }) {
    return items.length ? (
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>系统会员 / 服务档案</th>
              <th>系统档阶 / 会员号</th>
              <th>当前余额</th>
              <th>{kind === 'followup' ? '最近跟进' : '负责管家'}</th>
              <th className="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((m, i) => {
              const b = balances.get(m.id);
              const n = data.notes.find((n) => n.memberId === m.id);
              return (
                <tr key={m.id}>
                  <td>
                    <button className="member-cell" onClick={() => openMember(m.id)}>
                      <span className={`avatar avatar-${i % 3}`}>{initial(m.name)}</span>
                      <span>
                        <strong>
                          {m.name}
                          <em className="member-code">{m.code}</em>
                        </strong>
                        <small>{m.phone || '未填写手机号'}</small>
                      </span>
                    </button>
                  </td>
                  <td>
                    <span className="tier-tag">{memberGrade(m)}</span>
                    <small className="cell-sub">{m.nativeMember?.memberNo || '待关联系统会员'}</small>
                  </td>
                  <td>
                    <button className="balance-open-button" onClick={() => (m.nativeMember ? (openMember(m.id), setDrawerTab('receipts')) : b ? setBalanceDetailId(b.id) : openMember(m.id))}>
                      <BalanceValue m={m} />
                      <small>{m.nativeMember ? '系统实时' : '待关联'}</small>
                      {b && <Eye size={13} />}
                    </button>
                    {balanceGroup(m) === 'low' && <small className="cell-sub orange-text">低余额关注</small>}
                  </td>
                  <td>
                    {kind === 'followup' ? (
                      <>
                        <span className="truncate note-preview">{n?.content || '暂无服务记录'}</span>
                        <small className="cell-sub">{n?.nextAt ? `下次跟进 ${date(n.nextAt)}` : staff(m.ownerId)}</small>
                      </>
                    ) : (
                      staff(m.ownerId)
                    )}
                  </td>
                  <td>
                    <div className="table-actions">
                      <button className="text-btn" onClick={() => openMember(m.id)}>
                        查看档案
                        <ArrowRight size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    ) : (
      <Empty
        icon={Users}
        title={search || owner || group !== 'all' ? '没有符合条件的会员' : kind === 'followup' ? '暂无低余额会员' : '还没有会员档案'}
        text={kind === 'followup' ? '系统余额低于3万元的会员会显示在这里。' : '选择前台已办理会员，为其建立管家服务记录。'}
        action={!data.members.length ? '建立服务档案' : undefined}
        onAction={() => openModal({ kind: 'member' })}
      />
    );
  }
  function FilterBar({ segments = true }: { segments?: boolean }) {
    return (
      <div className="filter-bar">
        <label className="search-field">
          <Search size={17} />
          <input aria-label="搜索会员" placeholder="姓名、编码、手机、收银卡号" value={search} onChange={(e) => setSearch(e.target.value)} />
          {search && (
            <button aria-label="清空搜索" onClick={() => setSearch('')}>
              <X size={14} />
            </button>
          )}
        </label>
        <div className="filter-selects">
          {segments && (
            <select aria-label="会员档阶" value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="all">全部会员档阶</option>
              {Array.from({ length: 7 }, (_, grade) => (
                <option key={grade} value={grade}>
                  {'L' + grade}
                </option>
              ))}
            </select>
          )}
          <StaffPicker
            label="负责管家"
            value={Number(owner)}
            people={teamPeople}
            onChange={(id) => setOwner(id ? String(id) : '')}
            emptyText="全部管家"
            title="按负责管家看"
            className={`w-40 max-sm:w-full ${TEAM_PICKER}`}
            testId="concierge-filter-owner"
          />
        </div>
      </div>
    );
  }
  function AppointmentList({ items, compact = false }: { items: Appointment[]; compact?: boolean }) {
    return items.length ? (
      <div className={`appointment-list ${compact ? 'compact' : ''}`}>
        {items.map((a) => (
          <article className="appointment-row" key={a.id}>
            <div className="appointment-time">
              <strong>{time(a.startAt)}</strong>
              <small>{a.endAt ? time(a.endAt) : '到店'}</small>
            </div>
            <div className="appointment-line" />
            <div className="appointment-info">
              <button className="name-button" onClick={() => openMember(a.memberId)}>
                {memberName(a.memberId)}
                <span className="muted">{a.partySize}位</span>
              </button>
              <p>
                {dayKey(a.startAt) !== today && `${date(a.startAt, false)} · `}
                {a.service}
                {resourceLabel(a) && ` · ${resourceLabel(a)}`}
              </p>
              <small>
                <Users size={12} />
                {staff(a.hostId)}
                <span className="record-actor">录入：{a.createdByName || '已记录'}</span>
              </small>
            </div>
            <div className="appointment-tail">
              <Status value={a.status} />
              <div className="row-mini-actions">
                {['待确认', '已确认'].includes(a.status) && (
                  <button
                    className="text-btn"
                    onClick={() => {
                      const existing = visits.find((v) => v.appointmentId === a.id);
                      openModal(
                        existing
                          ? { kind: 'visit', visit: existing }
                          : {
                              kind: 'visit',
                              member: memberMap.get(a.memberId),
                              appointment: a,
                            },
                      );
                    }}
                  >
                    {visits.some((v) => v.appointmentId === a.id) ? '更新接待' : '到店接待'}
                  </button>
                )}
                <button className="icon-btn" aria-label="编辑预约" onClick={() => openModal({ kind: 'appointment', appointment: a })}>
                  <Pencil size={15} />
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
    ) : (
      <Empty icon={CalendarDays} title="暂无预约安排" text="由管家代录预约，核实资源后再确认。" action="新增预约" onAction={() => openModal({ kind: 'appointment' })} />
    );
  }
  function VisitList({ items }: { items: Visit[] }) {
    return items.length ? (
      <div className="record-list">
        {items.map((v) => (
          <article className="record-card" key={v.id}>
            <div className="record-heading">
              <button className="name-button" onClick={() => openMember(v.memberId)}>
                {memberName(v.memberId)}
                <span className="muted">{v.partySize}位</span>
              </button>
              <Status value={v.status} />
            </div>
            <p>
              {date(v.createdAt)} · 本次管家：{staff(v.hostId)}
            </p>
            {v.feedback && <div className="record-copy">反馈：{v.feedback}</div>}
            {v.pending && <div className="record-copy orange-text">未结：{v.pending}</div>}
            <div className="record-footer">
              <small>登记：{v.createdByName}</small>
              <button
                className="text-btn"
                onClick={() =>
                  openModal({
                    kind: 'task',
                    member: memberMap.get(v.memberId),
                    taskKind: '交班',
                  })
                }
              >
                创建交班
              </button>
              <button className="text-btn" onClick={() => openModal({ kind: 'visit', visit: v })}>
                {v.status === '接待中' ? '更新 / 完成' : '查看 / 调整'}
                <ArrowRight size={13} />
              </button>
            </div>
          </article>
        ))}
      </div>
    ) : (
      <Empty icon={HeartHandshake} title="暂无接待记录" text="会员到店后，一键开始本次服务。" action="开始接待" onAction={() => openModal({ kind: 'visit' })} />
    );
  }
  function TaskList({ items }: { items: Task[] }) {
    return items.length ? (
      <div className="record-list">
        {items.map((t) => {
          const late = t.status !== '已完成' && !!t.dueAt && new Date(t.dueAt).getTime() < Date.now();
          return (
            <article className={`record-card task-card ${late ? 'overdue' : ''}`} key={t.id}>
              <div className="record-heading">
                <div className="task-title">
                  <span className="tier-tag">{t.kind}</span>
                  <button className="name-button" onClick={() => openMember(t.memberId)}>
                    {memberName(t.memberId)}
                  </button>
                </div>
                <Status value={t.status} />
              </div>
              <div className="record-copy task-content">{t.content}</div>
              <p>
                {t.category} · {staff(t.assigneeId)}
                <span className={late ? 'orange-text' : ''}> · {t.dueAt ? `${date(t.dueAt)}${late ? ' 已逾期' : '前处理'}` : '未设置时限'}</span>
              </p>
              {t.result && <div className="record-copy">结果：{t.result}</div>}
              {t.nextAction && <div className="record-copy">下一步：{t.nextAction}</div>}
              <div className="record-footer">
                <small>创建：{t.createdByName}</small>
                {t.status === '待接收' && (t.assigneeId === data.user.id || manager) && (
                  <button
                    className="btn btn-secondary small-btn"
                    disabled={busy}
                    onClick={() =>
                      void mutate('saveTask', {
                        ...t,
                        version: t.version,
                        status: '已接收',
                        reason: '接收交班',
                      })
                    }
                  >
                    <Check size={13} />
                    接收交班
                  </button>
                )}
                <button className="text-btn" onClick={() => openModal({ kind: 'task', task: t })}>
                  {t.status === '已完成' ? '查看记录' : '更新 / 完成'}
                  <ArrowRight size={13} />
                </button>
              </div>
            </article>
          );
        })}
      </div>
    ) : (
      <Empty icon={ClipboardList} title="暂无符合条件的待办" text="后续联系或交班事项，可从会员档案一键创建。" action="新增待办" onAction={() => openModal({ kind: 'task' })} />
    );
  }
  function ReceiptList({ items }: { items: Receipt[] }) {
    return items.length ? (
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>消费凭证 / 会员</th>
              <th>发生时间</th>
              <th>结算金额</th>
              <th>状态</th>
              <th>上传 / 确认</th>
              <th className="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id}>
                <td>
                  <button className="name-button" onClick={() => viewReceipt(r)}>
                    {r.number || '单号待核'}
                  </button>
                  <small className="cell-sub">
                    {memberName(r.memberId)} · {r.kind} · {r.uploadIds.length}
                    张图
                  </small>
                </td>
                <td>
                  {r.occurredAt ? date(r.occurredAt) : '时间待核'}
                  <small className="cell-sub">{r.store || '门店待核'}</small>
                </td>
                <td className="balance-amount">{r.amountCents == null ? '金额待核' : `¥ ${money(r.amountCents)}`}</td>
                <td>
                  <Status value={r.status} />
                </td>
                <td>
                  {r.createdByName}
                  <small className="cell-sub">{r.confirmedByName ? `${r.confirmedByName} 已确认` : '尚未确认'}</small>
                </td>
                <td>
                  <div className="table-actions">
                    <button className="text-btn" onClick={() => viewReceipt(r)}>
                      查看消费明细
                      <ArrowRight size={13} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ) : (
      <Empty icon={Camera} title="还没有消费凭证" text="消费数据由前台收银实时同步，管家端不再拍照补录（8.1.21）；这里只查看以前拍过的小票。" />
    );
  }
  return (
    <div className="concierge-workspace">
      <div className="workspace-shell">
        <div className="workspace-main">
          <header className="concierge-toolbar">
            {/* 手机上这一排横着滑（有意的）；电脑、平板上放得下 */}
            <nav aria-label="管家业务模块" className="overflow-x-auto">
              {NAV.map((n) => (
                <button key={n.id} className={view === n.id ? 'selected' : ''} onClick={() => navigate(n.id)}>
                  <n.icon size={15} />
                  {n.label}
                </button>
              ))}
              {manager && (
                <button className={view === 'manager' ? 'selected' : ''} onClick={() => navigate('manager')}>
                  <Settings2 size={15} />
                  经理监管
                </button>
              )}
            </nav>
            <button className="btn btn-secondary small-btn" onClick={() => void refresh()} disabled={refreshing}>
              <RefreshCw size={15} />
              同步
            </button>
          </header>
          <div className="integration-note">会员资料、档阶与余额实时同步前台会员系统。</div>
          <main className="page-content">
            {success && (
              <div className="toast" role="status">
                <CheckCircle2 size={18} />
                {success}
              </div>
            )}
            {syncError && (
              <div className="alert alert-error" role="alert">
                <CircleHelp size={16} />
                <span>
                  同步暂时中断：{syncError}
                  。表单内容仍保留，保存请以成功提示为准。
                </span>
                <button onClick={() => void refresh()} className="text-btn">
                  重试
                </button>
              </div>
            )}
            {error && !modal && !receiptEditor && (
              <div className="alert alert-error" role="alert">
                <span>{error}</span>
                <button aria-label="关闭错误" onClick={() => setError('')}>
                  <X size={16} />
                </button>
              </div>
            )}
            <div className="page-heading">
              <div>
                <h1>
                  {TITLES[view][0]}
                  {view === 'dashboard' && <span className="heading-date">{zonedText(serverNowMs(), displayTimeZone(), 'M月D日星期X')}</span>}
                </h1>
                <p>{TITLES[view][1]}</p>
              </div>
              <div className="heading-actions">
                {view === 'receiptArchive' || view === 'receipts' || view === 'gifts' ? null : view === 'tasks' ? (
                  <button className="btn btn-primary" onClick={() => openModal({ kind: 'task' })}>
                    <Plus size={17} />
                    新增待办
                  </button>
                ) : view === 'manager' ? (
                  <button className="btn btn-secondary" onClick={() => void refresh()}>
                    <RefreshCw size={15} />
                    刷新监管
                  </button>
                ) : (
                  <button
                    className="btn btn-primary"
                    onClick={() =>
                      openModal({
                        kind: view === 'appointments' ? 'appointment' : 'member',
                      })
                    }
                  >
                    <Plus size={17} />
                    {view === 'appointments' ? '新增预约' : '建立服务档案'}
                  </button>
                )}
              </div>
            </div>
            {view === 'dashboard' && (
              <>
                <div className="quick-actions">
                  {[
                    {
                      title: '建立服务档案',
                      sub: '选择前台会员，补充服务信息',
                      icon: Users,
                      fn: () => openModal({ kind: 'member' }),
                    },
                    {
                      title: '代录预约',
                      sub: '确认需求，核实安排',
                      icon: CalendarDays,
                      fn: () => openModal({ kind: 'appointment' }),
                    },
                    {
                      title: '处理待办',
                      sub: `${mine.length}项等待接续`,
                      icon: ClipboardList,
                      fn: () => navigate('tasks'),
                    },
                  ].map((a) => (
                    <button className="quick-action" key={a.title} onClick={a.fn}>
                      <span>
                        <a.icon size={20} />
                      </span>
                      <div>
                        <strong>{a.title}</strong>
                        <small>{a.sub}</small>
                      </div>
                      <ArrowUpRight size={15} />
                    </button>
                  ))}
                </div>
                <section className="stats-grid">
                  {[
                    {
                      label: '服务会员',
                      value: servedMembers.length,
                      unit: '位',
                      icon: Users,
                      caption: '全员共享会员档案',
                      tone: 'green',
                      fn: () => navigate('members'),
                    },
                    {
                      label: '今日预约',
                      value: todayAppointments.length,
                      unit: '组',
                      icon: CalendarDays,
                      caption: `${todayAppointments.filter((a) => a.status === '待确认').length}组待确认`,
                      tone: 'blue',
                      fn: () => navigate('appointments'),
                    },
                    {
                      label: '低余额关注',
                      value: lowMembers.length,
                      unit: '位',
                      icon: Bell,
                      caption: '当前余额低于30,000元',
                      tone: 'orange',
                      fn: () => navigate('followup'),
                    },
                    {
                      label: '待核消费凭证',
                      value: receipts.filter((r) => !['已确认', '已作废'].includes(r.status)).length,
                      unit: '单',
                      icon: FileText,
                      caption: '识别完成后仍需人工核对',
                      tone: 'purple',
                      fn: () => {
                        navigate('receiptArchive');
                        setReceiptFilter('unconfirmed');
                      },
                    },
                  ].map((s) => (
                    <button key={s.label} className={`stat-card stat-${s.tone} clickable-stat`} onClick={s.fn}>
                      <div className="stat-top">
                        <span>{s.label}</span>
                        <span className="stat-icon">
                          <s.icon size={18} />
                        </span>
                      </div>
                      <div className="stat-value">
                        {s.value}
                        <small>{s.unit}</small>
                      </div>
                      <p>
                        {s.caption}
                        <ArrowRight size={12} />
                      </p>
                    </button>
                  ))}
                </section>
                <div className="dashboard-grid">
                  <section className="panel">
                    <div className="panel-header">
                      <div>
                        <span className="section-dot" />
                        <h2>今日预约</h2>
                        <span className="count-tag">{todayAppointments.length}</span>
                      </div>
                      <button className="text-btn" onClick={() => navigate('appointments')}>
                        全部预约
                        <ArrowRight size={14} />
                      </button>
                    </div>
                    {AppointmentList({
                      items: todayAppointments.slice(0, 4),
                      compact: true,
                    })}
                  </section>
                  <section className="panel followup-panel">
                    <div className="panel-header">
                      <div>
                        <span className="section-dot orange" />
                        <h2>我的待办与交班</h2>
                        <span className="count-tag">{mine.length}</span>
                      </div>
                      <button className="text-btn" onClick={() => navigate('tasks')}>
                        查看全部
                        <ArrowRight size={14} />
                      </button>
                    </div>
                    {mine.length ? (
                      <div className="compact-task-list">
                        {mine.slice(0, 4).map((t) => (
                          <button key={t.id} className="compact-task" onClick={() => openModal({ kind: 'task', task: t })}>
                            <span className="task-dot" />
                            <span>
                              <strong>{t.content}</strong>
                              <small>
                                {memberName(t.memberId)} · {t.dueAt ? date(t.dueAt) : '待安排时间'}
                              </small>
                            </span>
                            <Status value={t.status} />
                          </button>
                        ))}
                      </div>
                    ) : (
                      <Empty icon={ClipboardList} title="当前没有待办" text="待回复、需回访或需要交班的事项会集中显示。" />
                    )}
                    <div className="panel-footer">
                      <ShieldCheck size={14} />
                      {overdue.length}项团队逾期事项 · 接收交班后继续跟进
                    </div>
                  </section>
                </div>
                <section className="panel recent-panel">
                  <div className="panel-header">
                    <div>
                      <span className="section-dot" />
                      <h2>最近建档会员</h2>
                    </div>
                    <button className="text-btn" onClick={() => navigate('members')}>
                      全部档案
                      <ArrowRight size={14} />
                    </button>
                  </div>
                  {MemberTable({ items: data.members.slice(0, 4) })}
                </section>
              </>
            )}
            {view === 'members' && (
              <>
                <MemberInsightsView
                  mode="directory"
                  onOpen={openSystemMember}
                  onNavigate={(target) => {
                    navigate(target === 'tiers' ? 'segments' : 'balances');
                    if (target === 'dormant') setInsightBucket('dormant');
                  }}
                />
                {data.members.some((m) => !m.nativeMemberId) && (
                  <section className="panel legacy-service-panel">
                    <details>
                      <summary>未关联系统会员的历史服务档案（{data.members.filter((m) => !m.nativeMemberId).length}份）</summary>
                      <p className="insights-rule">历史记录保留；关联前不将人工余额当作当前系统余额。</p>
                      {MemberTable({ items: data.members.filter((m) => !m.nativeMemberId) })}
                    </details>
                  </section>
                )}
              </>
            )}
            {view === 'appointments' && (
              <>
                <div className="info-strip">
                  <CalendarDays size={16} />
                  <span>普通到店可不填结束时间；资源需实际核实后确认。本工具不替代各区域资源库存。</span>
                </div>
                <section className="panel">
                  <div className="sectiontabs">
                    <button className={apptTab === 'appointments' ? 'selected' : ''} onClick={() => setApptTab('appointments')}>
                      预约安排
                    </button>
                    <button className={apptTab === 'visits' ? 'selected' : ''} onClick={() => setApptTab('visits')}>
                      到店服务
                      <span>{visits.filter((v) => v.status === '接待中').length}</span>
                    </button>
                  </div>
                  <div className="panel-header appointment-header">
                    <div>
                      <h2>{apptTab === 'appointments' ? '接待日程' : '服务记录'}</h2>
                      {apptTab === 'visits' && (
                        <button className="text-btn" onClick={() => openModal({ kind: 'visit' })}>
                          无预约开始接待
                          <Plus size={13} />
                        </button>
                      )}
                    </div>
                    <div className="date-controls">
                      <button className="icon-btn" aria-label="前一天" onClick={() => setDay(shiftDate(day, -1))}>
                        <ChevronLeft size={18} />
                      </button>
                      <input aria-label="预约日期" type="date" value={day} onChange={(e) => setDay(e.target.value || today)} />
                      <button className="icon-btn" aria-label="后一天" onClick={() => setDay(shiftDate(day, 1))}>
                        <ChevronRight size={18} />
                      </button>
                      <button className="text-btn" onClick={() => setDay(today)}>
                        今天
                      </button>
                    </div>
                  </div>
                  {apptTab === 'appointments'
                    ? AppointmentList({ items: selectedAppointments })
                    : VisitList({
                        items: visits.filter((v) => dayKey(v.createdAt) === day),
                      })}
                </section>
              </>
            )}
            {view === 'receipts' && <PraiseCenter data={data} busy={busy} saveError={error ?? ''} onMutate={mutate} />}
            {view === 'receiptArchive' && (
              <>
                <div className="info-strip">
                  <ShieldCheck size={16} />
                  <span>图片先保存，再在浏览器中识别。识别结果是草稿，消费确认不自动扣余额；未核记录不计入已确认消费。</span>
                </div>
                <section className="panel">
                  <div className="panel-header">
                    <div>
                      <h2>消费凭证中心</h2>
                      <span className="count-tag">{receipts.length}单</span>
                    </div>
                    <span className="muted small">仅本系统已登记凭证</span>
                  </div>
                  <div className="filter-bar">
                    <label className="search-field">
                      <Search size={16} />
                      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="单号、会员、门店、上传人" aria-label="搜索消费凭证" />
                    </label>
                    <div className="filter-selects">
                      <select value={receiptFilter} onChange={(e) => setReceiptFilter(e.target.value)} aria-label="凭证状态">
                        <option value="all">全部状态</option>
                        <option value="unconfirmed">全部未确认</option>
                        {['待核对', '待补全', '待复核', '已确认', '已作废'].map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                      <button className="btn btn-secondary" onClick={() => setReceiptEditor({ draft: {}, key: uid() })}>
                        <Pencil size={14} />
                        手工登记
                      </button>
                    </div>
                  </div>
                  {ReceiptList({ items: selectedReceipts })}
                  <div className="table-footer">
                    当前筛选 {selectedReceipts.length} 单
                    <span>确认消费 ¥{money(selectedReceipts.filter((r) => r.status === '已确认' && r.kind === '结算单').reduce((n, r) => n + (r.amountCents || 0), 0))}</span>
                  </div>
                </section>
              </>
            )}
            {view === 'followup' && (
              <>
                <div className="info-strip warm">
                  <Bell size={16} />
                  <span>系统当前余额严格低于30,000元的会员列入重点；未关联档案不按人工金额计入。低余额不取消管家服务。</span>
                </div>
                <section className="panel">
                  <div className="panel-header">
                    <div>
                      <h2>低余额关注名单</h2>
                      <span className="count-tag orange-count">{lowMembers.length}位</span>
                    </div>
                  </div>
                  {FilterBar({ segments: false })}
                  {MemberTable({
                    items: uniqueMembers(filteredMembers)
                      .filter((m) => balanceGroup(m) === 'low')
                      .sort((a, b) => (currentBalance(a, balances.get(a.id)) ?? Number.MAX_SAFE_INTEGER) - (currentBalance(b, balances.get(b.id)) ?? Number.MAX_SAFE_INTEGER)),
                    kind: 'followup',
                  })}
                  <div className="panel-footer">
                    <HeartHandshake size={14} />
                    从会员详情创建回访任务，记录实际联系结果，不自动高频催访。
                  </div>
                </section>
              </>
            )}
            {view === 'balances' && <MemberInsightsView key={'situation-' + insightBucket} mode="situation" initialBucket={insightBucket} onOpen={openSystemMember} />}
            {view === 'segments' && <MemberInsightsView mode="tiers" onOpen={openSystemMember} />}
            {view === 'gifts' && <GiftLedger channel={GIFT_PANEL_CHANNELS.concierge} testId="concierge-gift-ledger" />}
            {view === 'tasks' && (
              <section className="panel">
                <div className="panel-header">
                  <div>
                    <h2>待办与交班</h2>
                    <span className="count-tag">{openTasks.length}项未完成</span>
                  </div>
                  <button className="text-btn" onClick={() => openModal({ kind: 'task', taskKind: '交班' })}>
                    发起交班
                    <ArrowRight size={14} />
                  </button>
                </div>
                <div className="task-toolbar">
                  <div className="segmented">
                    <button className={taskScope === 'mine' ? 'active' : ''} onClick={() => setTaskScope('mine')}>
                      我的事项
                    </button>
                    <button className={taskScope === 'all' ? 'active' : ''} onClick={() => setTaskScope('all')}>
                      团队全部
                    </button>
                  </div>
                  <select aria-label="任务状态筛选" value={taskFilter} onChange={(e) => setTaskFilter(e.target.value)}>
                    <option value="open">全部未完成</option>
                    <option value="all">全部记录</option>
                    <option value="overdue">逾期事项</option>
                    <option value="handoff">交班记录</option>
                    {TASK_STATUS.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                  <label className="search-field">
                    <Search size={15} />
                    <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索会员、事项或结果" aria-label="搜索待办" />
                  </label>
                </div>
                {TaskList({ items: selectedTasks })}
              </section>
            )}
            {view === 'manager' && manager && (
              <ManagerView
                state={management}
                records={records}
                sync={sync}
                filteredMembers={filteredMembers}
                openMember={openMember}
                onShowAppointments={() => navigate('appointments')}
                onShowTasks={(filter) => {
                  navigate('tasks');
                  setTaskScope('all');
                  setTaskFilter(filter);
                }}
                onReviewReceipts={() => {
                  navigate('receiptArchive');
                  setReceiptFilter('待复核');
                }}
              />
            )}
            {view === 'receiptArchive' && (
              <ReceiptArchive
                onSelect={(r) => {
                  setData((d) => ({
                    ...d,
                    receipts: [r, ...d.receipts.filter((x) => x.id !== r.id)],
                  }));
                  setReceiptDetailIdState(r.id);
                }}
              />
            )}
            <footer className="workspace-footer">
              <span>
                <span className="footer-dot" />
                汤崎福田 · 管家会员系统
              </span>
              <span>{lastSync ? `${time(lastSync)} 已同步 · 3秒轮询` : '正在同步团队数据'}</span>
            </footer>
          </main>
        </div>
        <nav className="mobile-bottom-nav" aria-label="手机常用入口">
          {[
            { id: 'dashboard', label: '今日', icon: LayoutDashboard },
            { id: 'members', label: '会员', icon: Users },
            { id: 'receipts', label: '好评', icon: Sparkles },
            { id: 'tasks', label: '待办', icon: ClipboardList },
          ].map((n) => (
            <button key={n.id} className={view === n.id ? 'active' : ''} onClick={() => navigate(n.id as View)}>
              <n.icon size={20} />
              <span>{n.label}</span>
              {n.id === 'tasks' && mine.length > 0 && <i />}
            </button>
          ))}
        </nav>
        {nativePreviewId != null && (
          <NativeMemberPreview
            id={nativePreviewId}
            onClose={() => setNativePreviewId(null)}
            onCreate={(native) => {
              setNativePreviewId(null);
              openModal({ kind: 'member', initialNative: native });
            }}
            onOpenService={(id) => {
              setNativePreviewId(null);
              openMember(id);
            }}
          />
        )}
        {member && (
          <MemberDrawer
            drawer={drawer}
            records={records}
            sync={sync}
            member={member}
            openModal={openModal}
            viewReceipt={viewReceipt}
            setBalanceDetailId={setBalanceDetailId}
            balance={<BalanceValue m={member} />}
            renderTasks={TaskList}
            renderReceipts={ReceiptList}
          />
        )}

        {modal && <WorkspaceModal key={modal.key} modal={modal} data={data} today={today} sync={sync} onClose={() => setModal(null)} />}
        {receiptEditor && (
          <ReceiptEditor
            key={receiptEditor.key}
            receipt={receiptEditor.receipt}
            seed={receiptEditor.draft}
            data={data}
            busy={busy}
            error={error ?? ''}
            onSaveCatalog={saveCatalogItem}
            onClose={() => {
              if (!busy) {
                setReceiptEditor(null);
                setError('');
              }
            }}
            onSave={async (p) => {
              if (await mutate('saveReceipt', p, receiptEditor.key)) {
                setReceiptEditor(null);
                return true;
              }
              return false;
            }}
          />
        )}
        {receiptDetailId && receipts.find((r) => r.id === receiptDetailId) && (
          <ReceiptDetail
            receipt={receipts.find((r) => r.id === receiptDetailId)!}
            data={data}
            onClose={() => setReceiptDetailId(null)}
            onEdit={() => {
              const r = receipts.find((x) => x.id === receiptDetailId);
              setReceiptDetailId(null);
              if (r) void editReceipt(r);
            }}
          />
        )}
        {balanceDetailId && data.balances.find((b) => b.id === balanceDetailId) && (
          <BalanceDetail
            key={balanceDetailId}
            balance={data.balances.find((b) => b.id === balanceDetailId)!}
            member={memberMap.get(data.balances.find((b) => b.id === balanceDetailId)!.memberId)}
            receipts={receipts}
            readOnly
            busy={busy}
            error={error ?? ''}
            onClose={() => {
              setBalanceDetailId(null);
              setError('');
            }}
            onReceipt={(r) => {
              setBalanceDetailId(null);
              viewReceipt(r);
            }}
            onAttach={(payload, id) => mutate('attachBalanceEvidence', payload, id)}
          />
        )}

        <AuditDialog state={management} />
      </div>
    </div>
  );
}
