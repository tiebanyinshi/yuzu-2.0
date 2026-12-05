// 业财法审批：发起（员工小程序 1.5.0，docs/STAFF_MP.md 第 11.2 节）。照网页做四种：报销（发票号、可以关联批了的出差申请）、
// 出差申请（目的地、日子、预计花费；超部门预算时选挪到下个月或走特批）、商务招待（来宾、人数）、通用事项（金额按不含税，可勾标记，
// 合同类要选内部履约执行人）。审批链由门店系统按金额与风险排。提交带操作编号，没收到结果的只能原样重提。
// 接口：GET /api/gf/meta、GET /api/gf/docs?box=mine、GET /api/gf/travel-budgets、POST /api/gf/expenses|travel|entertain|docs。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { GfDocCard, GfDocDetail, GfFlag, GfMeta } from '../../../../src/shared/govflow';
import type { TravelBudgetView } from '../../../../src/shared/govflow-expense';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { shortTime } from '../../utils/format';
import { emptyForm, FLAG_LABELS, FLAGS, NEW_TYPES, newBody, toggleFlag, travelOptions } from '../../utils/gov';
import type { NewForm, NewType } from '../../utils/gov';
import { requireMe, toLogin } from '../../utils/guard';
import { yuan } from '../../utils/money';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { largeTextOn } from '../../utils/prefs';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;
let meta: GfMeta | null = null;
let form: NewForm | null = null;
let trips: GfDocCard[] = [];

Page({
  data: {
    large: false,
    type: 'expense' as NewType,
    typeLabel: '',
    hint: '',
    state: 'loading',
    error: '',
    deptNames: [] as string[],
    deptIndex: -1,
    entityNames: [] as string[],
    entityIndex: 0,
    title: '',
    amount: '',
    note: '',
    invoiceNo: '',
    tripNames: [] as string[],
    tripIndex: 0,
    destination: '',
    startDate: '',
    endDate: '',
    priorApplied: true,
    overStandard: false,
    budget: '',
    guests: '',
    people: '',
    flags: [] as { key: GfFlag; label: string; on: boolean }[],
    contractLike: false,
    performerQuery: '',
    performerRows: [] as { id: number; name: string; on: boolean }[],
    performerName: '',
    busy: false,
    formError: '',
    pending: '',
  },

  onLoad(q: Record<string, string | undefined>) {
    const t = NEW_TYPES.find((x) => x.type === q.type) ?? NEW_TYPES[0]!;
    meta = null;
    form = null;
    trips = [];
    this.setData({ large: largeTextOn(), type: t.type, typeLabel: t.label, hint: t.hint });
  },

  async onShow() {
    me = await requireMe();
    if (!me) return;
    this.showPending();
    if (!meta) this.load();
  },

  showPending() {
    const p = me ? loadPending(me.staff.id, 'gf_create', this.data.type) : null;
    this.setData({ pending: p ? `${shortTime(new Date(p.at).toISOString())} 提交的「${p.label}」没收到门店系统的回复，可能已经提交了。` : '' });
  },

  async load() {
    try {
      const [m, mine] = await Promise.all([call<GfMeta>('GET', '/gf/meta'), this.data.type === 'expense' ? call<GfDocCard[]>('GET', '/gf/docs?box=mine') : Promise.resolve([] as GfDocCard[])]);
      meta = m;
      trips = travelOptions(mine);
      // 默认费用承担部门：与我的部门同名的那一个（没有就让他选）
      const mine0 = me && me.staff.department ? m.departments.find((d) => d.name === me!.staff.department) : undefined;
      form = emptyForm(this.data.type, me ? me.today : '', mine0 ? mine0.id : null);
      this.setData({ state: 'ready', error: '' });
      this.render();
      if (this.data.type === 'travel') this.loadBudget();
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  render() {
    if (!meta || !form) return;
    const f = form;
    const q = this.data.performerQuery.trim();
    const performer = f.performerId ? meta.staff.find((s) => s.id === f.performerId) : undefined;
    this.setData({
      deptNames: meta.departments.map((d) => d.name),
      deptIndex: meta.departments.findIndex((d) => d.id === f.departmentId),
      entityNames: ['不指定'].concat(meta.entities.map((e) => e.name)),
      entityIndex: f.entityId ? meta.entities.findIndex((e) => e.id === f.entityId) + 1 : 0,
      tripNames: ['不关联'].concat(trips.map((t) => `${t.title}${t.amountCents !== null ? ` · ¥${yuan(t.amountCents)}` : ''}`)),
      tripIndex: f.travelDocId ? trips.findIndex((t) => t.id === f.travelDocId) + 1 : 0,
      startDate: f.startDate,
      endDate: f.endDate,
      priorApplied: f.priorApplied,
      overStandard: f.overStandard,
      flags: FLAGS.map((k) => ({ key: k, label: FLAG_LABELS[k] ?? k, on: f.flags.indexOf(k) >= 0 })),
      contractLike: f.contractLike,
      performerName: performer ? performer.name : '',
      performerRows: q
        ? meta.staff
            .filter((s) => s.name.indexOf(q) >= 0 && (!me || s.id !== me.staff.id))
            .slice(0, 30)
            .map((s) => ({ id: s.id, name: s.name, on: s.id === f.performerId }))
        : [],
    });
  },

  /** 出差：这个部门这个月的差旅额度（看得到的才写） */
  async loadBudget() {
    if (!form || !form.departmentId) return this.setData({ budget: '' });
    try {
      const list = await call<TravelBudgetView[]>('GET', `/gf/travel-budgets?month=${form.startDate.slice(0, 7)}`);
      const b = list.find((x) => x.departmentId === form!.departmentId);
      this.setData({ budget: b ? `这个月部门差旅额度 ¥${yuan(b.budgetCents)}，还剩 ¥${yuan(b.remainingCents)}` : '' });
    } catch {
      this.setData({ budget: '' });
    }
  },

  onDept(e: WechatMiniprogram.PickerChange) {
    const d = meta && meta.departments[Number(e.detail.value)];
    if (form && d) form.departmentId = d.id;
    this.render();
    if (this.data.type === 'travel') this.loadBudget();
  },

  onEntity(e: WechatMiniprogram.PickerChange) {
    const i = Number(e.detail.value);
    if (form && meta) form.entityId = i > 0 ? (meta.entities[i - 1]?.id ?? null) : null;
    this.render();
  },

  onTrip(e: WechatMiniprogram.PickerChange) {
    const i = Number(e.detail.value);
    if (form) form.travelDocId = i > 0 ? (trips[i - 1]?.id ?? null) : null;
    this.render();
  },

  onInput(e: WechatMiniprogram.Input) {
    const key = String(e.currentTarget.dataset.key) as 'title' | 'amount' | 'note' | 'invoiceNo' | 'destination' | 'guests' | 'people';
    if (form) form[key] = e.detail.value;
    this.setData({ [key]: e.detail.value, formError: '' });
  },

  onDate(e: WechatMiniprogram.PickerChange) {
    const key = String(e.currentTarget.dataset.key) as 'startDate' | 'endDate';
    if (form) form[key] = String(e.detail.value);
    this.render();
    if (key === 'startDate') this.loadBudget();
  },

  onSwitch(e: WechatMiniprogram.SwitchChange) {
    const key = String(e.currentTarget.dataset.key) as 'priorApplied' | 'overStandard' | 'contractLike';
    if (form) form[key] = !!e.detail.value;
    this.render();
  },

  onFlag(e: WechatMiniprogram.TouchEvent) {
    if (form) form.flags = toggleFlag(form.flags, e.currentTarget.dataset.key as GfFlag);
    this.render();
  },

  onPerformerQuery(e: WechatMiniprogram.Input) {
    this.setData({ performerQuery: e.detail.value });
    this.render();
  },

  onPerformer(e: WechatMiniprogram.TouchEvent) {
    if (form) form.performerId = Number(e.currentTarget.dataset.id);
    this.setData({ performerQuery: '' });
    this.render();
  },

  async onSubmit() {
    if (!form || !me || this.data.busy) return;
    const checked = newBody(form);
    if ('error' in checked) return this.setData({ formError: checked.error });
    const clientKey = uuid();
    const op: PendingOp = {
      staffId: me.staff.id,
      kind: 'gf_create',
      ref: this.data.type,
      key: clientKey,
      path: checked.path,
      body: { clientKey, ...checked.body },
      at: Date.now(),
      label: `${this.data.typeLabel}：${form.title.trim()}`,
    };
    await this.send(op);
  },

  async send(op: PendingOp) {
    this.setData({ busy: true, formError: '' });
    try {
      const r = await sendPending<GfDocDetail | { docId: number }>(op);
      if (r.status === 'ok') {
        const id = 'docId' in r.data ? r.data.docId : r.data.id;
        wx.showToast({ title: '已提交', icon: 'success' });
        wx.redirectTo({ url: `/pages/gov-doc/index?id=${id}` });
        return;
      }
      if (r.status === 'confirmed') {
        wx.showToast({ title: '已提交', icon: 'success' });
        wx.redirectTo({ url: '/pages/gov/index?box=mine' });
        return;
      }
      if (r.status === 'not_sent') this.setData({ formError: SAVE_FAILED });
      else if (r.status === 'signed_out') toLogin();
      else if (r.status === 'blocked') this.setData({ formError: '上一次提交还没确定：先点上面的「再提交一次」，拿到结果再说' });
      else if (r.status === 'rejected') {
        // 出差超部门预算：问一句挪到下个月的额度还是走特批，再交一次
        if (isApiError(r.error) && r.error.code === 'GF_TRAVEL_BUDGET' && form && !form.overBudgetMode) return this.askOverBudget(messageOf(r.error));
        this.setData({ formError: messageOf(r.error) });
      } else this.setData({ formError: '没收到门店系统的回复，可能已经提交了：点上面的「再提交一次」（不会重复）' });
    } finally {
      this.setData({ busy: false });
      this.showPending();
    }
  },

  askOverBudget(message: string) {
    wx.showActionSheet({
      alertText: `${message}。超出的部分怎么办？`,
      itemList: ['挪到下个月的额度', '走特批'],
      success: (r) => {
        if (!form) return;
        form.overBudgetMode = r.tapIndex === 0 ? 'defer' : 'special';
        this.onSubmit();
      },
      fail: () => this.setData({ formError: message }),
    });
  },

  async onResend() {
    const p = me ? loadPending(me.staff.id, 'gf_create', this.data.type) : null;
    if (p) await this.send(p);
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },
});
