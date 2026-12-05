// 排班授权（员工小程序 1.4.0，店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）：
// 照网页 /oa/schedule/grants 做（网页那页是电脑上的表格，这里改成手机上的卡片）：人事、部门经理把「查看 / 编排 / 发布排班」
// 授给别人，管到哪些人（考勤组、部门、部门及下级、指定员工、全公司——全公司只有人事能选），有效期默认一年；能撤销（写原因）。
// 被授权的人不能再授给别人（门店系统拒绝，入口也只给人事、部门经理）。新建、撤销带操作编号，没收到结果的进「结果待确认」。
// 接口：GET/POST /api/oa/attendance/schedule-grants、POST /api/oa/attendance/schedule-grants/:id/revoke（网页同一套）。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { ScheduleGrant, ScheduleGrantPage, ScheduleGrantPerm, ScheduleGrantSaved, ScheduleScopeType } from '../../../../src/shared/oa';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { requireMe, toLogin } from '../../utils/guard';
import type { PendingOp } from '../../utils/pending';
import { listPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { largeTextOn } from '../../utils/prefs';
import { shortTime } from '../../utils/format';
import { filterGrants, GRANT_FILTERS, GRANT_NOTE_MAX, grantBody, grantFormDefaults, PERM_LABELS, SCOPE_LABELS, scopeText, scopeTypes, STATUS_LABELS, togglePerm } from '../../utils/schedule-manage';
import type { GrantFilter, GrantForm } from '../../utils/schedule-manage';
import { uuid } from '../../utils/uuid';

interface GrantRow {
  id: number;
  grantee: string;
  status: string;
  statusText: string;
  perms: string[];
  scope: string;
  valid: string;
  by: string;
  note: string;
  revokeReason: string;
  canRevoke: boolean;
}

let me: StaffMpMe | null = null;
let page: ScheduleGrantPage | null = null;
let form: GrantForm | null = null;
let gen = 0;

const PERMS: ScheduleGrantPerm[] = ['view', 'edit', 'publish'];

function rowOf(g: ScheduleGrant): GrantRow {
  return {
    id: g.id,
    grantee: g.granteeName,
    status: g.status,
    statusText: STATUS_LABELS[g.status],
    perms: g.permissions.map((p) => PERM_LABELS[p]),
    scope: scopeText(g),
    valid: `${g.validFrom} 至 ${g.validTo}`,
    by: `${g.grantorName} 授权`,
    note: g.note,
    revokeReason: g.revokeReason || '',
    canRevoke: g.canRevoke,
  };
}

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    intro: '',
    filters: GRANT_FILTERS,
    filter: 'all' as GrantFilter,
    rows: [] as GrantRow[],
    busy: false,
    actionError: '',
    pending: [] as { key: string; text: string }[],
    // 新建
    formOpen: false,
    formError: '',
    granteeNames: [] as string[],
    granteeIndex: 0,
    perms: [] as { key: ScheduleGrantPerm; label: string; on: boolean; locked: boolean }[],
    scopeNames: [] as string[],
    scopeIndex: 0,
    scopeType: 'group' as ScheduleScopeType,
    groupNames: [] as string[],
    groupIndex: 0,
    deptNames: [] as string[],
    deptIndex: 0,
    staffQuery: '',
    staffRows: [] as { id: number; name: string; on: boolean }[],
    staffPicked: 0,
    validFrom: '',
    validTo: '',
    note: '',
    noteMax: GRANT_NOTE_MAX,
  },

  onLoad() {
    page = null;
    form = null;
    this.setData({ large: largeTextOn() });
  },

  async onShow() {
    me = await requireMe();
    if (!me) return;
    this.showPending();
    if (!page) this.load();
  },

  onHide() {
    gen += 1;
  },

  onUnload() {
    gen += 1;
  },

  async load() {
    const my = ++gen;
    try {
      const p = await call<ScheduleGrantPage>('GET', '/oa/attendance/schedule-grants');
      if (my !== gen) return;
      page = p;
      this.setData({
        state: 'ready',
        error: '',
        intro:
          p.access.builtInRole === 'hr' ? '你是人事：可以把本店任何人的排班交给别人看、排、发布。' : '你是部门经理：可以把本部门（含下级部门）的排班交给别人看、排、发布。被授权的人不能再授给别人。',
      });
      this.renderList();
    } catch (e) {
      if (my !== gen) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      if (isApiError(e) && e.status === 403) return this.setData({ state: 'error', error: '只有人事和部门经理能授权排班' });
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  renderList() {
    if (!page) return;
    this.setData({ rows: filterGrants(page.grants, this.data.filter).map(rowOf) });
  },

  onFilter(e: WechatMiniprogram.TouchEvent) {
    this.setData({ filter: e.currentTarget.dataset.key as GrantFilter });
    this.renderList();
  },

  showPending() {
    if (!me) return;
    const list = listPending(me.staff.id, 'schedule_grant');
    this.setData({ pending: list.map((p) => ({ key: p.key, text: `${shortTime(new Date(p.at).toISOString())} 的「${p.label}」没收到门店系统的回复，可能已经办了。` })) });
  },

  async send(op: PendingOp, done: (saved: ScheduleGrantSaved | null) => void): Promise<boolean> {
    this.setData({ busy: true, actionError: '', formError: '' });
    try {
      const r = await sendPending<ScheduleGrantSaved>(op);
      if (r.status === 'ok' || r.status === 'confirmed') {
        done(r.status === 'ok' ? r.data : null);
        return true;
      }
      const error =
        r.status === 'not_sent'
          ? SAVE_FAILED
          : r.status === 'blocked'
            ? '上一次还没确定：先点上面的「再提交一次」，拿到结果再说'
            : r.status === 'rejected'
              ? messageOf(r.error)
              : r.status === 'signed_out'
                ? ''
                : '没收到门店系统的回复，可能已经办了：点上面的「再提交一次」（不会重复）';
      if (r.status === 'signed_out') toLogin();
      this.setData(this.data.formOpen ? { formError: error } : { actionError: error });
      return false;
    } finally {
      this.setData({ busy: false });
      this.showPending();
    }
  },

  async onResend(e: WechatMiniprogram.TouchEvent) {
    if (!me || this.data.busy) return;
    const p = listPending(me.staff.id, 'schedule_grant').find((x) => x.key === e.currentTarget.dataset.key);
    if (!p) return this.showPending();
    const ok = await this.send(p, () => wx.showToast({ title: '已办好', icon: 'success' }));
    if (ok) this.load();
  },

  // ── 撤销 ──

  onRevoke(e: WechatMiniprogram.TouchEvent) {
    const id = Number(e.currentTarget.dataset.id);
    const g = page && page.grants.find((x) => x.id === id);
    if (!g || !me || this.data.busy) return;
    wx.showModal({
      title: `撤销「${g.granteeName}」的排班授权？`,
      editable: true,
      placeholderText: '原因（可以不写），例如：分工调整',
      confirmText: '撤销',
      cancelText: '先不撤',
      success: async (r) => {
        if (!r.confirm || !me) return;
        const reason = String(r.content || '').trim();
        if (reason.length > GRANT_NOTE_MAX) {
          this.setData({ actionError: `撤销原因最多 ${GRANT_NOTE_MAX} 个字` });
          return;
        }
        const clientKey = uuid();
        const op: PendingOp = {
          staffId: me.staff.id,
          kind: 'schedule_grant',
          ref: g.id,
          key: clientKey,
          path: `/oa/attendance/schedule-grants/${g.id}/revoke`,
          body: { clientKey, storeId: me.store.id, reason },
          at: Date.now(),
          label: `撤销排班授权 · ${g.granteeName}`,
        };
        const ok = await this.send(op, () => wx.showToast({ title: '已撤销', icon: 'success' }));
        if (ok) this.load();
      },
    });
  },

  // ── 新建 ──

  /** 打开新建：照网页的默认值 */
  onNew() {
    if (!page || !me) return;
    form = grantFormDefaults(page, me.staff.id);
    this.setData({ formOpen: true, formError: '', staffQuery: '' });
    this.renderForm();
  },

  onCloseForm() {
    form = null;
    this.setData({ formOpen: false, formError: '' });
  },

  /** 能授给谁：名单里除了自己 */
  grantees() {
    return page ? page.candidates.filter((c) => !me || c.staffId !== me.staff.id) : [];
  },

  renderForm() {
    if (!page || !form) return;
    const f = form;
    const grantees = this.grantees();
    const types = scopeTypes(page.access.builtInRole === 'hr');
    const q = this.data.staffQuery.trim();
    this.setData({
      granteeNames: grantees.map((c) => c.name),
      granteeIndex: Math.max(
        0,
        grantees.findIndex((c) => c.staffId === f.granteeStaffId),
      ),
      perms: PERMS.map((p) => ({
        key: p,
        label: PERM_LABELS[p],
        on: f.permissions.indexOf(p) >= 0,
        locked: p === 'view' && (f.permissions.indexOf('edit') >= 0 || f.permissions.indexOf('publish') >= 0),
      })),
      scopeNames: types.map((t) => SCOPE_LABELS[t]),
      scopeIndex: Math.max(0, types.indexOf(f.scopeType)),
      scopeType: f.scopeType,
      groupNames: page.groups.map((g) => g.name),
      groupIndex: Math.max(
        0,
        page.groups.findIndex((g) => g.id === f.scopeGroupId),
      ),
      deptNames: page.departments.map((d) => d.name),
      deptIndex: Math.max(
        0,
        page.departments.findIndex((d) => d.key === f.scopeDeptKey),
      ),
      staffRows: page.candidates.filter((c) => !q || c.name.indexOf(q) >= 0).map((c) => ({ id: c.staffId, name: c.name, on: f.scopeStaffIds.indexOf(c.staffId) >= 0 })),
      staffPicked: f.scopeStaffIds.length,
      validFrom: f.validFrom,
      validTo: f.validTo,
      note: f.note,
    });
  },

  onGrantee(e: WechatMiniprogram.PickerChange) {
    const c = this.grantees()[Number(e.detail.value)];
    if (form && c) form.granteeStaffId = c.staffId;
    this.renderForm();
  },

  onPerm(e: WechatMiniprogram.TouchEvent) {
    if (form) form.permissions = togglePerm(form.permissions, e.currentTarget.dataset.key as ScheduleGrantPerm);
    this.renderForm();
  },

  onScopeType(e: WechatMiniprogram.PickerChange) {
    if (!page || !form) return;
    const t = scopeTypes(page.access.builtInRole === 'hr')[Number(e.detail.value)];
    if (t) form.scopeType = t;
    this.renderForm();
  },

  onGroup(e: WechatMiniprogram.PickerChange) {
    const g = page && page.groups[Number(e.detail.value)];
    if (form && g) form.scopeGroupId = g.id;
    this.renderForm();
  },

  onDept(e: WechatMiniprogram.PickerChange) {
    const d = page && page.departments[Number(e.detail.value)];
    if (form && d) form.scopeDeptKey = d.key;
    this.renderForm();
  },

  onStaffQuery(e: WechatMiniprogram.Input) {
    this.setData({ staffQuery: e.detail.value });
    this.renderForm();
  },

  onStaff(e: WechatMiniprogram.TouchEvent) {
    if (!form) return;
    const id = Number(e.currentTarget.dataset.id);
    const has = form.scopeStaffIds.indexOf(id) >= 0;
    form.scopeStaffIds = has ? form.scopeStaffIds.filter((x) => x !== id) : form.scopeStaffIds.concat([id]);
    this.renderForm();
  },

  onValidFrom(e: WechatMiniprogram.PickerChange) {
    if (form) form.validFrom = String(e.detail.value);
    this.renderForm();
  },

  onValidTo(e: WechatMiniprogram.PickerChange) {
    if (form) form.validTo = String(e.detail.value);
    this.renderForm();
  },

  onNote(e: WechatMiniprogram.Input) {
    if (form) form.note = e.detail.value;
    this.setData({ note: e.detail.value });
  },

  async onSubmit() {
    if (!form || !me || this.data.busy) return;
    const checked = grantBody(form);
    if ('error' in checked) return this.setData({ formError: checked.error });
    const grantee = this.grantees().find((c) => c.staffId === form!.granteeStaffId);
    const clientKey = uuid();
    const op: PendingOp = {
      staffId: me.staff.id,
      kind: 'schedule_grant',
      ref: 'new',
      key: clientKey,
      path: '/oa/attendance/schedule-grants',
      body: { clientKey, storeId: me.store.id, ...checked.body },
      at: Date.now(),
      label: `排班授权 · ${grantee ? grantee.name : ''}（${SCOPE_LABELS[form.scopeType]}）`,
    };
    const ok = await this.send(op, (saved) => wx.showToast({ title: saved ? `已授给${saved.grant.granteeName}` : '已授权', icon: 'success' }));
    if (!ok) return;
    form = null;
    this.setData({ formOpen: false });
    this.load();
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
});
