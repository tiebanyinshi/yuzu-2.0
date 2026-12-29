import { memberGrade } from './NativeIntegration';
import { api } from '../../lib/api';
import { downloadBlob } from '../../lib/utils';

import { useState } from 'react';
import { ArrowDownToLine, ArrowRight, CheckCircle2, ChevronRight, CircleHelp, RefreshCw, Search, ShieldCheck, Activity, ArrowUpRight } from 'lucide-react';
import type { Member, Audit } from './types';
import { CatalogManager } from './CatalogManager';
import { Dialog, Empty, amount, csv, date, dayKey, download, initial, TEAM_PICKER } from './WorkspaceParts';
import { pretty } from './workspaceTimeline';
import { StaffPicker } from '../../components/StaffPicker';
import type { WorkspaceSync } from './useWorkspaceSync';
import type { WorkspaceRecords } from './useWorkspaceRecords';

// 离开经理监管后保留上次的页签和审计条件，详情弹窗也可独立关闭。
export function useManagerView(setError: WorkspaceSync['setError']) {
  const [adminTab, setAdminTab] = useState('overview');
  const [auditActor, setAuditActor] = useState('');
  const [auditType, setAuditType] = useState('');
  const [auditFrom, setAuditFrom] = useState('');
  const [auditTo, setAuditTo] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditDetail, setAuditDetailState] = useState<Audit | null>(null);
  async function setAuditDetail(a: Audit | null) {
    if (!a) {
      setAuditDetailState(null);
      return;
    }
    try {
      const detail = await api.get<Audit>(`/api/concierge/audits/${encodeURIComponent(a.id)}`);
      setAuditDetailState(detail);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return { auditDetail, setAuditDetail, adminTab, setAdminTab, auditActor, setAuditActor, auditType, setAuditType, auditFrom, setAuditFrom, auditTo, setAuditTo, auditSearch, setAuditSearch };
}
type ManagerState = ReturnType<typeof useManagerView>;
interface Props {
  state: ManagerState;
  records: WorkspaceRecords;
  sync: Pick<WorkspaceSync, 'saveCatalogItem' | 'busy' | 'setError' | 'backup' | 'backupBusy'>;
  filteredMembers: Member[];
  openMember: (id: string) => void;
  onShowTasks: (filter: string) => void;
  onShowAppointments: () => void;
  onReviewReceipts: () => void;
}
export function ManagerView({ state, records, sync, filteredMembers, openMember, onShowTasks, onShowAppointments, onReviewReceipts }: Props) {
  const { setAuditDetail, adminTab, setAdminTab, auditActor, setAuditActor, auditType, setAuditType, auditFrom, setAuditFrom, auditTo, setAuditTo, auditSearch, setAuditSearch } = state;
  const { data, staff, balances, receipts, visits, tasks, overdue, openTasks, today, teamPeople, audits, memberName } = records;
  const { saveCatalogItem, busy, setError, backup, backupBusy } = sync;
  const selectedAudits = audits.filter(
    (a) =>
      (!auditActor || a.actorId === auditActor) &&
      (!auditType || a.objectType === auditType) &&
      (!auditFrom || dayKey(a.createdAt) >= auditFrom) &&
      (!auditTo || dayKey(a.createdAt) <= auditTo) &&
      (!auditSearch || `${a.actorName} ${a.action} ${a.objectId} ${a.reason} ${memberName(a.memberId)}`.includes(auditSearch)),
  );
  function exportMembers() {
    download(
      csv([
        [
          '服务档案编码',
          '系统姓名',
          '手机',
          '收银卡号',
          '系统档阶',
          '负责管家',
          '建档日期',
          '系统实时余额',
          '系统本金',
          '系统可用赠金',
          '导出时间',
          '历史人工核对余额',
          '历史核对时间',
          '历史核对人',
          '建档人',
          '最后修改人',
        ],
        ...filteredMembers.map((m) => {
          const b = balances.get(m.id);
          return [
            m.code,
            m.name,
            m.phone,
            m.cardNo,
            memberGrade(m),
            staff(m.ownerId),
            m.joinedAt,
            m.nativeMember ? amount(m.nativeMember.totalCents) : '待关联系统会员',
            m.nativeMember ? amount(m.nativeMember.principalCents) : '',
            m.nativeMember ? amount(m.nativeMember.bonusCents) : '',
            new Date().toISOString(),
            b ? amount(b.amountCents) : '',
            b?.checkedAt,
            b?.actorName,
            m.createdByName,
            m.updatedByName,
          ];
        }),
      ]),
      `会员档案_${today}.csv`,
    );
  }
  async function exportAudits() {
    setError('');
    try {
      const params = new URLSearchParams({
        actor: auditActor,
        type: auditType,
        from: auditFrom,
        to: auditTo,
        q: auditSearch,
      });
      const response = await window.fetch(`/api/concierge/audits/export?${params}`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('完整审计导出失败，请核对权限和网络后重试');
      downloadBlob(await response.blob(), `管家操作日志_当前筛选_${today}.csv`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <div className="sectiontabs admin-tabs">
        {[
          ['overview', '监管总览'],
          ['staffStats', '员工明细'],
          ['catalog', '常用项目'],
          ['audits', '操作日志'],
          ['team', '团队账号'],
          ['backup', '备份导出'],
        ].map(([id, label]) => (
          <button key={id} className={adminTab === id ? 'selected' : ''} onClick={() => setAdminTab(id!)}>
            {label}
          </button>
        ))}
      </div>
      {adminTab === 'overview' && (
        <>
          <div className="stats-grid">
            {[
              {
                label: '待复核票据',
                count: receipts.filter((r) => r.status === '待复核').length,
                fn: onReviewReceipts,
              },
              {
                label: '待确认预约',
                count: data.appointments.filter((a) => a.status === '待确认').length,
                fn: onShowAppointments,
              },
              {
                label: '团队逾期事项',
                count: overdue.length,
                fn: () => onShowTasks('overdue'),
              },
              {
                label: '待接收交班',
                count: tasks.filter((t) => t.kind === '交班' && t.status === '待接收').length,
                fn: () => onShowTasks('待接收'),
              },
            ].map((s) => (
              <button className="stat-card clickable-stat" key={s.label} onClick={s.fn}>
                <div className="stat-top">
                  {s.label}
                  <ArrowUpRight size={16} />
                </div>
                <div className="stat-value">
                  {s.count}
                  <small>项</small>
                </div>
                <p>点击查看对应明细</p>
              </button>
            ))}
          </div>
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>最近操作</h2>
                <span className="count-tag">实际登录账号留痕</span>
              </div>
              <button className="text-btn" onClick={() => setAdminTab('audits')}>
                全部日志
                <ArrowRight size={14} />
              </button>
            </div>
            {audits.length ? (
              <div className="audit-stream">
                {audits.slice(0, 8).map((a) => (
                  <button className="audit-stream-row" key={a.id} onClick={() => setAuditDetail(a)}>
                    <span className="avatar">{initial(a.actorName)}</span>
                    <span>
                      <strong>
                        {a.actorName}
                        <em>{a.action}</em>
                      </strong>
                      <small>
                        {a.objectType} · {a.objectId}
                        {a.reason ? ` · ${a.reason}` : ''}
                      </small>
                    </span>
                    <time>{date(a.createdAt)}</time>
                    <ChevronRight size={14} />
                  </button>
                ))}
              </div>
            ) : (
              <Empty icon={Activity} title="还没有操作日志" text="新增、修改、核对、交接等操作会由系统记录账号及前后值。" />
            )}
          </section>
        </>
      )}
      {adminTab === 'catalog' && <CatalogManager catalog={data.catalog || []} onSave={saveCatalogItem} busy={busy} />}
      {adminTab === 'staffStats' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>员工工作明细</h2>
            </div>
            <span className="muted small">录入操作与接待责任分列，不自动折算绩效</span>
          </div>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>员工</th>
                  <th>操作记录</th>
                  <th>会员建档</th>
                  <th>代录预约</th>
                  <th>上传图片</th>
                  <th>核对票据</th>
                  <th>当前负责接待</th>
                  <th>当前未完成任务</th>
                  <th>查询</th>
                </tr>
              </thead>
              <tbody>
                {data.team.map((t) => {
                  const own = audits.filter((a) => a.actorId === t.id);
                  return (
                    <tr key={t.id}>
                      <td>
                        <strong>{t.name}</strong>
                        <small className="cell-sub">
                          {t.role === 'manager' ? '经理' : '管家'}
                          {!t.active ? ' · 已停用' : ''}
                        </small>
                      </td>
                      <td>{own.length}</td>
                      <td>{new Set(own.filter((a) => a.action === '新建会员').map((a) => a.objectId)).size}</td>
                      <td>{new Set(own.filter((a) => a.action === '登记协调预约').map((a) => a.objectId)).size}</td>
                      <td>{own.filter((a) => a.action === '上传管家凭证').length}</td>
                      <td>{new Set(own.filter((a) => a.action === '消费凭证' && /"status"\s*:\s*"已确认"/.test(a.after)).map((a) => a.objectId)).size}</td>
                      <td>{visits.filter((v) => v.hostId === t.id).length}</td>
                      <td>{openTasks.filter((x) => x.assigneeId === t.id).length}</td>
                      <td>
                        <button
                          className="text-btn"
                          onClick={() => {
                            setAdminTab('audits');
                            setAuditActor(t.id);
                            setAuditType('');
                            setAuditSearch('');
                          }}
                        >
                          查操作明细
                          <ArrowRight size={13} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="panel-footer">
            <CircleHelp size={14} />
            以上操作统计限最近2000条，完整历史可在操作日志按条件导出。帮同事录入不等于负责接待，人员改派保留在操作日志。
          </div>
        </section>
      )}
      {adminTab === 'audits' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>操作日志（最近2000条）</h2>
              <span className="count-tag">{selectedAudits.length}条</span>
            </div>
            <button className="text-btn" onClick={exportAudits}>
              <ArrowDownToLine size={14} />
              导出筛选日志
            </button>
          </div>
          <div className="audit-filters">
            <StaffPicker
              label="日志操作人"
              value={Number(auditActor)}
              people={teamPeople}
              onChange={(id) => setAuditActor(id ? String(id) : '')}
              emptyText="全部操作人"
              title="按操作人看"
              className={`w-40 max-sm:w-[calc(50%-4px)] ${TEAM_PICKER}`}
              testId="concierge-filter-actor"
            />
            <select value={auditType} onChange={(e) => setAuditType(e.target.value)} aria-label="日志对象">
              <option value="">全部对象</option>
              {[...new Set(audits.map((a) => a.objectType))].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            <input type="date" value={auditFrom} onChange={(e) => setAuditFrom(e.target.value)} aria-label="日志开始日期" />
            <span>至</span>
            <input type="date" value={auditTo} onChange={(e) => setAuditTo(e.target.value)} aria-label="日志结束日期" />
            <label className="search-field">
              <Search size={15} />
              <input value={auditSearch} onChange={(e) => setAuditSearch(e.target.value)} placeholder="动作、编号、会员、原因" aria-label="搜索日志" />
            </label>
            <button
              className="text-btn"
              onClick={() => {
                setAuditActor('');
                setAuditType('');
                setAuditFrom('');
                setAuditTo('');
                setAuditSearch('');
              }}
            >
              清除
            </button>
          </div>
          {selectedAudits.length ? (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>操作时间</th>
                    <th>实际操作人</th>
                    <th>动作 / 对象</th>
                    <th>关联会员</th>
                    <th>原因</th>
                    <th className="text-right">明细</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedAudits.map((a) => (
                    <tr key={a.id}>
                      <td>{date(a.createdAt)}</td>
                      <td>
                        {a.actorName}
                        <small className="cell-sub">账号 {a.actorId.slice(0, 8)}</small>
                      </td>
                      <td>
                        {a.action}
                        <small className="cell-sub">
                          {a.objectType} · {a.objectId.slice(0, 16)}
                        </small>
                      </td>
                      <td>
                        {a.memberId ? (
                          <button className="text-btn" onClick={() => openMember(a.memberId)}>
                            {memberName(a.memberId)}
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        <span className="truncate note-preview">{a.reason || '—'}</span>
                      </td>
                      <td>
                        <div className="table-actions">
                          <button className="text-btn" onClick={() => setAuditDetail(a)}>
                            前后值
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
            <Empty icon={Activity} title="没有符合条件的操作" text="调整人员、日期、对象或搜索词后重试。" />
          )}
        </section>
      )}
      {adminTab === 'team' && (
        <section className="panel">
          <div className="panel-header">
            <h2>企业管家团队</h2>
          </div>
          <div className="info-strip">账号、密码、停用与职责统一在企业「员工账号」管理。管家经理只管理业务，不能在此修改企业权限。</div>
          <div className="record-list">
            {data.team.map((t) => (
              <article className="record-card" key={t.id}>
                <strong>{t.name}</strong>
                <span>
                  {t.login} · {t.role === 'manager' ? '管家经理' : '管家员工'} · {t.active ? '启用' : '停用'}
                </span>
              </article>
            ))}
          </div>
        </section>
      )}
      {adminTab === 'backup' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>备份与导出</h2>
              <span className="count-tag">管理员</span>
            </div>
          </div>
          <div className="backup-content">
            <div className="backup-symbol">
              <ShieldCheck size={35} />
            </div>
            <h3>保存一份完整业务备份</h3>
            <p>导出会员、预约、接待、消费凭证、支付、余额、任务、账号资料、操作日志及关联原图。导出只含管家业务与原图，不含企业密码或会话。</p>
            <div className="backup-facts">
              <span>
                <CheckCircle2 size={16} />
                结构化业务数据
              </span>
              <span>
                <CheckCircle2 size={16} />
                关联原图
              </span>
              <span>
                <CheckCircle2 size={16} />
                历史操作记录
              </span>
            </div>
            <button className="btn btn-primary" onClick={() => void backup(today)} disabled={backupBusy}>
              {backupBusy ? <RefreshCw size={17} className="spin" /> : <ArrowDownToLine size={17} />} {backupBusy ? '正在整理备份…' : '下载完整JSON备份'}
            </button>
            <small>模块导出原图合计上限20MB；超限会明确拒绝。企业数据库备份已覆盖全部管家业务与图片，恢复沿用企业备份流程。</small>
            <div className="backup-secondary">
              <button className="btn btn-secondary" onClick={exportMembers}>
                导出管家服务档案
                <ArrowRight size={14} />
              </button>
              <button className="btn btn-secondary" onClick={() => setAdminTab('audits')}>
                操作日志筛选与导出
                <ArrowRight size={14} />
              </button>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
export function AuditDialog({ state }: { state: ManagerState }) {
  const { auditDetail, setAuditDetail } = state;
  if (!auditDetail) return null;
  return (
    <Dialog title="操作记录详情" subtitle={`${auditDetail.actorName} · ${date(auditDetail.createdAt)}`} onClose={() => setAuditDetail(null)} wide>
      <div className="modal-content">
        <dl className="detail-grid">
          <div>
            <dt>实际操作账号</dt>
            <dd>{auditDetail.actorId}</dd>
          </div>
          <div>
            <dt>业务动作</dt>
            <dd>{auditDetail.action}</dd>
          </div>
          <div>
            <dt>对象 / 记录</dt>
            <dd>
              {auditDetail.objectType} · {auditDetail.objectId}
            </dd>
          </div>
          <div>
            <dt>原因</dt>
            <dd>{auditDetail.reason || '未填写'}</dd>
          </div>
        </dl>
        <div className="audit-diff">
          <section>
            <h3>变更前</h3>
            <pre>{pretty(auditDetail.before)}</pre>
          </section>
          <section>
            <h3>变更后</h3>
            <pre>{pretty(auditDetail.after)}</pre>
          </section>
        </div>
      </div>
      <div className="modal-footer">
        <span className="muted small">日志不提供修改或删除操作</span>
        <button className="btn btn-secondary" onClick={() => setAuditDetail(null)}>
          关闭
        </button>
      </div>
    </Dialog>
  );
}
