import { MemberIdentityFields, ResourceFields } from './NativeIntegration';
import { useCan } from '../../lib/session';

import { useState } from 'react';
import type { FormEvent } from 'react';
import { CalendarDays, Check, HeartHandshake, RefreshCw, ShieldCheck, ClipboardList, KeyRound } from 'lucide-react';
import type { WorkspaceData, TeamUser, Member, Appointment, Visit, Task, NativeMemberSummary } from './types';
import { Dialog, Field, iso, initial, localTime, TeamPicker } from './WorkspaceParts';
import { Options } from '../../components/ui';
import type { WorkspaceSync } from './useWorkspaceSync';

export type Modal = {
  kind: 'member' | 'appointment' | 'visit' | 'task' | 'staff' | 'password';
  key: string;
  member?: Member;
  initialNative?: NativeMemberSummary;
  appointment?: Appointment;
  visit?: Visit;
  task?: Task;
  staff?: TeamUser;
  taskKind?: '回访' | '交班';
};
const APPT_STATUS = ['待确认', '已确认', '已到店', '已完成', '已取消', '未到店'];
export const TASK_STATUS = ['待处理', '处理中', '待接收', '已接收', '已完成'];

interface Props {
  modal: Modal;
  data: WorkspaceData;
  today: string;
  sync: Pick<WorkspaceSync, 'busy' | 'error' | 'setError' | 'mutate'>;
  onClose: () => void;
}
export function WorkspaceModal({ modal, data, today, sync, onClose }: Props) {
  const { busy, error, setError, mutate } = sync;
  const canNative = useCan();
  const [dirty, setDirty] = useState(false);
  function closeModal() {
    if (busy) return;
    if (dirty && !confirm('还有未保存的内容，确定关闭吗？')) return;

    onClose();
    setError('');
  }
  async function submitModal(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const fd = new FormData(e.currentTarget);
    const s = (k: string) => String(fd.get(k) || '').trim();
    let action = '',
      p: Record<string, unknown> = {};
    try {
      if (modal.kind === 'member') {
        if (!modal.member && !s('nativeMemberId')) {
          setError('请先选择前台已办理的系统会员，再建立服务档案。');
          return;
        }
        if (!s('phone') && !s('cardNo')) {
          setError('手机号和收银卡号至少填写一项。');
          return;
        }
        p = {
          ...(fd.has('nativeMemberId') ? { nativeMemberId: s('nativeMemberId') } : {}),
          name: s('name'),
          phone: s('phone'),
          cardNo: s('cardNo'),
          ownerId: s('ownerId'),
          cardTier: s('cardTier'),
          serviceAlias: s('serviceAlias'),
          preferences: s('preferences'),
          source: s('source'),
          joinedAt: s('joinedAt'),
        };
        if (modal.member) {
          action = 'updateMember';
          p = {
            ...p,
            id: modal.member.id,
            version: modal.member.version,
            changeReason: s('changeReason'),
          };
        } else {
          action = 'createMember';
        }
      }
      if (modal.kind === 'appointment') {
        action = modal.appointment ? 'updateAppointment' : 'createAppointment';
        p = {
          ...(fd.has('nativeBookingId') ? { nativeBookingId: s('nativeBookingId') } : {}),
          memberId: s('memberId'),
          startAt: iso(s('startAt')),
          endAt: iso(s('endAt')),
          partySize: Number(s('partySize')),
          service: s('service'),
          resource: s('resource'),
          resourceKey: s('resourceKey'),
          resourceCategory: s('resourceCategory'),
          resourceGroup: s('resourceGroup'),
          status: s('status'),
          hostId: s('hostId'),
          note: s('note'),
        };
        if (s('endAt') && String(p.endAt) <= String(p.startAt)) {
          setError('结束时间需晚于开始时间。');
          return;
        }
        if (modal.appointment)
          p = {
            ...p,
            id: modal.appointment.id,
            version: modal.appointment.version,
            changeReason: s('changeReason'),
          };
      }
      if (modal.kind === 'visit') {
        action = 'saveVisit';
        p = {
          ...(modal.visit ? { id: modal.visit.id, version: modal.visit.version } : {}),
          memberId: s('memberId'),
          appointmentId: s('appointmentId'),
          hostId: s('hostId'),
          partySize: Number(s('partySize')),
          status: s('status'),
          feedback: s('feedback'),
          pending: s('pending'),
          reason: s('reason'),
        };
      }
      if (modal.kind === 'task') {
        action = 'saveTask';
        p = {
          ...(modal.task ? { id: modal.task.id, version: modal.task.version } : {}),
          memberId: s('memberId'),
          kind: s('kind'),
          category: s('category'),
          content: s('content'),
          assigneeId: s('assigneeId'),
          dueAt: iso(s('dueAt')),
          status: s('status'),
          result: s('result'),
          nextAction: s('nextAction'),
          reason: s('reason'),
        };
      }
      if (modal.kind === 'staff') {
        action = modal.staff ? 'updateStaff' : 'createStaff';
        p = modal.staff
          ? {
              id: modal.staff.id,
              name: s('name'),
              role: s('role'),
              active: fd.get('active') === 'on',
            }
          : {
              name: s('name'),
              login: s('login'),
              password: s('password'),
              role: s('role'),
            };
      }
      if (modal.kind === 'password') {
        action = 'setStaffPassword';
        p = { id: modal.staff!.id, login: s('login'), password: s('password') };
      }
      if (await mutate(action, p, modal.key)) {
        onClose();
      }
    } catch {
      setError('请检查日期和字段内容。');
    }
  }
  const memberSelect = (selected = '', name = 'memberId', required = true) => (
    <select name={name} defaultValue={selected} required={required}>
      <option value="">选择会员</option>
      <Options of={data.members} label={(m) => `${m.code} · ${m.name}${m.phone ? ` · ${m.phone}` : ''}`} />
    </select>
  );
  const staffSelect = (selected = '', name = 'hostId', required = false) => <TeamPicker key={modal.key} team={data.team} name={name} selected={selected} required={required} />;

  return (
    <Dialog
      title={
        modal.kind === 'member'
          ? modal.member
            ? '编辑服务档案'
            : '建立管家服务档案'
          : modal.kind === 'appointment'
            ? modal.appointment
              ? '查看 / 调整预约'
              : '登记新预约'
            : modal.kind === 'visit'
              ? modal.visit
                ? '更新本次接待'
                : '开始到店接待'
              : modal.kind === 'task'
                ? modal.task
                  ? '处理待办 / 交班'
                  : '新建待办 / 交班'
                : modal.kind === 'password'
                  ? '设置员工登录密码'
                  : modal.staff
                    ? '编辑团队成员'
                    : '新增独立员工账号'
      }
      onClose={closeModal}
    >
      <form onSubmit={submitModal} onChange={() => setDirty(true)}>
        <div className="modal-content">
          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}
          {modal.kind === 'member' && (
            <>
              <p className="form-intro">选择前台已办理的系统会员，补充管家服务信息。服务档案从000001编号，不另建会员身份。</p>
              {modal.member && (
                <div className="form-member-summary">
                  <span className="avatar">{initial(modal.member.name)}</span>
                  <div>
                    <strong>{modal.member.name}</strong>
                    <small>服务档案编码 {modal.member.code}</small>
                  </div>
                </div>
              )}
              <div className="form-grid">
                <MemberIdentityFields key={modal.key} member={modal.member} initialNative={modal.initialNative} />
                <Field label="当前负责管家">{staffSelect(modal.member?.ownerId || '', 'ownerId')}</Field>
                <Field label="系统建档日期 *">
                  <input name="joinedAt" type="date" required defaultValue={modal.member?.joinedAt || today} />
                </Field>
                <Field label="会员来源">
                  <input name="source" maxLength={100} defaultValue={modal.member?.source} placeholder="现场接待、同事介绍等" />
                </Field>
                <Field label="备注（客户主动表达的偏好）" wide>
                  <textarea name="preferences" rows={3} maxLength={1000} defaultValue={modal.member?.preferences} placeholder="服务、时段、房型等偏好，选填" />
                </Field>
                {modal.member && (
                  <Field label="本次修改原因 *" wide>
                    <input name="changeReason" required maxLength={500} placeholder="说明需要补充或调整的内容" />
                  </Field>
                )}
              </div>
            </>
          )}
          {modal.kind === 'appointment' && (
            <>
              <div className="form-grid">
                {canNative('booking.manage') && (
                  <Field label="关联前台正式预约编号（可选）" hint="仅关联同一企业会员的正式预约；本页的协调状态不会修改前台资源占用。">
                    <input name="nativeBookingId" type="number" min="1" defaultValue={modal.appointment?.nativeBookingId || ''} />
                  </Field>
                )}
                <Field label="预约会员 *" wide>
                  {memberSelect(modal.appointment?.memberId || modal.member?.id)}
                </Field>
                <Field label="到店时间（中国时间） *">
                  <input name="startAt" type="datetime-local" required defaultValue={localTime(modal.appointment?.startAt)} />
                </Field>
                <Field label="结束时间（普通到店可留空）">
                  <input name="endAt" type="datetime-local" defaultValue={modal.appointment?.endAt ? localTime(modal.appointment.endAt) : ''} />
                </Field>
                <ResourceFields key={modal.key} options={data.resourceOptions || []} appointment={modal.appointment} />
                <Field label="接待人数 *">
                  <input name="partySize" type="number" min={1} max={1000} required defaultValue={modal.appointment?.partySize || 1} />
                </Field>
                <Field label="当前状态 *">
                  <select name="status" defaultValue={modal.appointment?.status || '待确认'}>
                    {APPT_STATUS.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </Field>
                <Field label="本次负责管家">{staffSelect(modal.appointment?.hostId || modal.member?.ownerId || data.user.id)}</Field>
                <Field label="特殊要求与说明" wide>
                  <textarea name="note" rows={3} maxLength={1000} defaultValue={modal.appointment?.note} placeholder="未落实的需求注明待核实" />
                </Field>
                {modal.appointment && (
                  <Field label="本次变更 / 取消原因 *" wide>
                    <input name="changeReason" required maxLength={500} placeholder="填写实际变更或取消依据" />
                  </Field>
                )}
              </div>
              <div className="detail-notice">
                <CalendarDays size={15} />
                已确认或已到店的同一资源时段不能重叠；待确认不锁资源。同会员不同项目不会一概阻止。
              </div>
              {modal.appointment && (
                <p className="form-history">
                  原录入人：{modal.appointment.createdByName} · 最后修改：
                  {modal.appointment.updatedByName || modal.appointment.createdByName}
                  {modal.appointment.changeReason && ` · ${modal.appointment.changeReason}`}
                </p>
              )}
            </>
          )}
          {modal.kind === 'visit' && (
            <>
              <input type="hidden" name="appointmentId" value={modal.visit?.appointmentId || modal.appointment?.id || ''} />
              <div className="form-grid">
                <Field label="接待会员 *" wide>
                  {memberSelect(modal.visit?.memberId || modal.member?.id || modal.appointment?.memberId)}
                </Field>
                <Field label="本次负责管家 *">{staffSelect(modal.visit?.hostId || modal.appointment?.hostId || data.user.id, 'hostId', true)}</Field>
                <Field label="实际接待人数 *">
                  <input name="partySize" type="number" min={1} max={1000} required defaultValue={modal.visit?.partySize || modal.appointment?.partySize || 1} />
                </Field>
                <Field label="当前服务状态 *">
                  <select name="status" defaultValue={modal.visit?.status || '接待中'}>
                    <option>接待中</option>
                    <option>已完成</option>
                  </select>
                </Field>
                <Field label="客户反馈与服务说明" wide>
                  <textarea name="feedback" rows={3} maxLength={2000} defaultValue={modal.visit?.feedback} placeholder="没有特殊情况可留空，不要求抄录消费项目" />
                </Field>
                <Field label="未结事项" wide>
                  <textarea name="pending" rows={2} maxLength={1000} defaultValue={modal.visit?.pending} placeholder="还有哪些需求或安排需要后续处理" />
                </Field>
                {modal.visit && (
                  <Field label="本次调整说明" wide>
                    <input name="reason" maxLength={500} placeholder="服务更新或更正原因" />
                  </Field>
                )}
              </div>
              <div className="detail-notice">
                <HeartHandshake size={15} />
                操作人和时间自动记录。有未结事项时，请另建待办或交班，指定下一负责人。
              </div>
            </>
          )}
          {modal.kind === 'task' && (
            <>
              <div className="form-grid">
                <Field label="关联会员 *" wide>
                  {memberSelect(modal.task?.memberId || modal.member?.id)}
                </Field>
                <Field label="事项类型 *">
                  <select name="kind" defaultValue={modal.task?.kind || modal.taskKind || '回访'}>
                    <option>回访</option>
                    <option>交班</option>
                  </select>
                </Field>
                <Field label="任务类别 *">
                  <select name="category" defaultValue={modal.task?.category || '服务跟进'}>
                    {['服务跟进', '预约回告', '体验回访', '余额提醒', '返充协作', '问题处理', '跨班接续'].map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </Field>
                <Field label="下一负责人 / 接收人 *">{staffSelect(modal.task?.assigneeId || data.user.id, 'assigneeId', true)}</Field>
                <Field label="处理期限（中国时间） *">
                  <input name="dueAt" type="datetime-local" required defaultValue={localTime(modal.task?.dueAt || new Date(Date.now() + 86400000).toISOString())} />
                </Field>
                <Field label="需要做什么 *" wide>
                  <textarea name="content" required rows={3} maxLength={1500} defaultValue={modal.task?.content} placeholder="写清需求、已确认安排和下一动作" />
                </Field>
                <Field label="当前状态 *">
                  <select name="status" defaultValue={modal.task?.status || (modal.taskKind === '交班' ? '待接收' : '待处理')}>
                    {TASK_STATUS.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </Field>
                <Field label="实际处理结果" wide hint="完成任务时需写明结果；未联系上也应如实记录。">
                  <textarea name="result" rows={2} maxLength={1000} defaultValue={modal.task?.result} placeholder="已处理、已联系待继续、未联系上等实际结果" />
                </Field>
                <Field label="后续安排" wide>
                  <input name="nextAction" maxLength={1000} defaultValue={modal.task?.nextAction} placeholder="需继续跟进时明确下一步" />
                </Field>
                {modal.task && (
                  <Field label="本次调整 / 改派原因" wide>
                    <input name="reason" maxLength={500} placeholder="改派、延期或修正时说明原因" />
                  </Field>
                )}
              </div>
              <div className="detail-notice">
                <ClipboardList size={15} />
                交班建议选择“待接收”，由接收人点击接收；保存完成结果不等于发出了客户消息。
              </div>
            </>
          )}
          {modal.kind === 'staff' && (
            <>
              <div className="form-grid">
                <Field label="员工姓名 *">
                  <input name="name" required maxLength={60} defaultValue={modal.staff?.name} />
                </Field>
                <Field label="角色 *">
                  <select name="role" defaultValue={modal.staff?.role || 'butler'}>
                    <option value="butler">管家员工</option>
                    <option value="manager">管理员 / 管家经理</option>
                  </select>
                </Field>
                {!modal.staff && (
                  <>
                    <Field label="员工登录标识 *">
                      <input name="login" required minLength={3} maxLength={80} autoComplete="off" placeholder="手机号或员工账号" />
                    </Field>
                    <Field label="初始密码 *" hint="建议至少12位，使用字母与数字。">
                      <input name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
                    </Field>
                  </>
                )}
                {modal.staff && (
                  <Field label="账户状态">
                    <label className="checkbox-label">
                      <input name="active" type="checkbox" defaultChecked={modal.staff.active} />
                      启用此成员
                    </label>
                  </Field>
                )}
              </div>
              <div className="detail-notice">
                <ShieldCheck size={15} />
                全部管家共享会员资料。管理员另可管理账号、监管日志及导出备份；实际录入人自动取登录账号。
              </div>
            </>
          )}
          {modal.kind === 'password' && (
            <>
              <div className="form-member-summary">
                <span className="avatar">{initial(modal.staff!.name)}</span>
                <div>
                  <strong>{modal.staff!.name}</strong>
                  <small>设置或重置后请通过安全渠道告知本人</small>
                </div>
              </div>
              <div className="form-grid">
                <Field label="员工登录标识 *">
                  <input name="login" required minLength={3} maxLength={80} defaultValue={modal.staff?.login || ''} autoComplete="off" />
                </Field>
                <Field label="新密码 *" hint="至少12位，后台不会回显原密码。">
                  <input name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
                </Field>
              </div>
              <div className="detail-notice">
                <KeyRound size={15} />
                当前站点的外部访问范围另行控制，配置密码不会自动开放私有站点。
              </div>
            </>
          )}
        </div>
        <div className="modal-footer">
          <span className="muted small">{dirty ? '还有未保存的修改' : '实际操作账号由系统记录'}</span>
          <button type="button" className="btn btn-secondary" onClick={closeModal} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy || (['appointment', 'visit', 'task'].includes(modal.kind) && !data.members.length)}>
            {busy ? <RefreshCw size={15} className="spin" /> : <Check size={15} />} {busy ? '正在保存…' : '保存'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
