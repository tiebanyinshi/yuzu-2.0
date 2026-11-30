// 改菜单（员工小程序 1.8.0，WCP 应用工作台第 3 批；店主「只有出品部的人可以改菜单」，8.2.44 起认岗位的 canteen.menu）：
// 照柚子饭堂网页的改菜单——选日子（今天往前 7 天到往后 30 天）、选一餐，改菜（名字、标签，表情空着由门店按菜名带出）、备注，
// 存成草稿或发布（发布了的员工在「菜单」里看得到），已发布的能撤回。保存带操作编号与打开时的版本号（门店系统 saveMenu）：
// 别人刚改过的回「菜单刚被某某改过」，重新取一次看过最新的再改；没收到结果的存在手机上原样重提（同一个编号、同一个版本）。
// 要有对上的饭卡（菜单记哪张饭卡改的）。接口：GET /api/staffmp/canteen/menus?drafts=1，PUT /api/staffmp/canteen/menus/:date/:meal。

import type { CanteenMenu, DishTag, Meal } from '../../../../src/shared/canteen';
import type { StaffMpMe } from '../../../../src/shared/staffmp';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { MEAL_LABELS, shiftDate } from '../../utils/canteen';
import { dayLabel, shortTime, storeClock } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import type { MenuDraft } from '../../utils/menu-edit';
import {
  DISH_TAG_LABELS,
  DISH_TAGS,
  draftChanged,
  draftError,
  draftOf,
  EDIT_AHEAD_DAYS,
  EDIT_BACK_DAYS,
  EDIT_MEALS,
  MENU_LIMITS,
  menuBody,
  menuStatus,
  newDishId,
  relativeDay,
} from '../../utils/menu-edit';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { largeTextOn } from '../../utils/prefs';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;
/** 取回来的菜单（按「日期|餐次」） */
let menus: Record<string, CanteenMenu> = {};
let draft: MenuDraft = draftOf(null);
let original: MenuDraft = draftOf(null);

const keyOf = (date: string, meal: string) => `${date}|${meal}`;

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    unlinked: false,
    today: '',
    first: '',
    last: '',
    date: '',
    dateText: '',
    meal: 'lunch' as Meal,
    meals: [] as { key: Meal; label: string; status: string }[],
    status: '',
    updated: '',
    dishes: [] as { id: string; name: string; emoji: string; tags: { key: DishTag; label: string; on: boolean }[] }[],
    note: '',
    dirty: false,
    published: false,
    busy: false,
    formError: '',
    pending: '',
    nameMax: MENU_LIMITS.name,
    noteMax: MENU_LIMITS.note,
    dishMax: MENU_LIMITS.dishes,
  },

  async onLoad() {
    const today = storeClock().date;
    this.setData({ today, date: today, first: shiftDate(today, -EDIT_BACK_DAYS), last: shiftDate(today, EDIT_AHEAD_DAYS) });
  },

  async onShow() {
    this.setData({ large: largeTextOn() });
    me = await requireMe();
    if (!me) return;
    // 改到一半离开又回来：不重新取（免得冲掉没存的）；第一次进来才取
    if (this.data.state !== 'ready') await this.load();
  },

  async load() {
    try {
      const list = await call<CanteenMenu[]>('GET', `/canteen/menus?from=${this.data.first}&to=${this.data.last}&drafts=1`);
      menus = {};
      for (const m of list) menus[keyOf(m.date, m.meal)] = m;
      this.setData({ state: 'ready', error: '', unlinked: false });
      this.open(this.data.date, this.data.meal);
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      if (isApiError(e) && e.code === 'CANTEEN_NOT_LINKED') return this.setData({ state: 'ready', unlinked: true });
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  /** 打开某天某餐（丢掉手上没存的） */
  open(date: string, meal: Meal) {
    const m = menus[keyOf(date, meal)] ?? null;
    draft = draftOf(m);
    original = draftOf(m);
    const rel = relativeDay(date, this.data.today);
    this.setData({
      date,
      meal,
      dateText: `${rel ? `${rel} · ` : ''}${dayLabel(date)}`,
      meals: EDIT_MEALS.map((k) => ({ key: k, label: MEAL_LABELS[k] ?? k, status: menuStatus(menus[keyOf(date, k)] ?? null) })),
      status: menuStatus(m),
      updated: m && m.updatedByName ? `${m.updatedByName} · ${shortTime(m.updatedAt)} 改过` : '',
      formError: '',
    });
    this.paint();
    this.showPending();
  },

  /** 把手上的草稿画出来 */
  paint() {
    this.setData({
      dishes: draft.dishes.map((d) => ({ id: d.id, name: d.name, emoji: d.emoji, tags: DISH_TAGS.map((t) => ({ key: t, label: DISH_TAG_LABELS[t], on: d.tags.indexOf(t) >= 0 })) })),
      note: draft.note,
      published: draft.published,
      dirty: draftChanged(draft, original),
    });
  },

  /** 换日子、换一餐：改了没存的先问一声 */
  go(date: string, meal: Meal) {
    if (date === this.data.date && meal === this.data.meal) return;
    if (!draftChanged(draft, original)) return this.open(date, meal);
    wx.showModal({
      title: '改的还没存',
      content: '换过去，这一份改的就不要了？',
      confirmText: '不要了',
      cancelText: '先存',
      success: (r) => {
        if (r.confirm) this.open(date, meal);
      },
    });
  },

  onPrev() {
    if (this.data.date > this.data.first) this.go(shiftDate(this.data.date, -1), this.data.meal);
  },

  onNext() {
    if (this.data.date < this.data.last) this.go(shiftDate(this.data.date, 1), this.data.meal);
  },

  onPickDate(e: WechatMiniprogram.PickerChange) {
    this.go(String(e.detail.value), this.data.meal);
  },

  onMeal(e: WechatMiniprogram.TouchEvent) {
    this.go(this.data.date, e.currentTarget.dataset.key as Meal);
  },

  // ── 改 ──

  onAddDish() {
    if (draft.dishes.length >= MENU_LIMITS.dishes) return;
    draft.dishes.push({ id: newDishId(draft.dishes.map((d) => d.id)), name: '', emoji: '', tags: [] });
    this.paint();
  },

  onDishName(e: WechatMiniprogram.Input) {
    const d = draft.dishes[Number(e.currentTarget.dataset.i)];
    if (!d) return;
    d.name = e.detail.value;
    // 改了名字：原来按名字带出的表情不一定对了，交给门店重新带
    d.emoji = '';
    this.setData({ dirty: draftChanged(draft, original), formError: '' });
  },

  onTag(e: WechatMiniprogram.TouchEvent) {
    const d = draft.dishes[Number(e.currentTarget.dataset.i)];
    const t = e.currentTarget.dataset.tag as DishTag;
    if (!d) return;
    d.tags = d.tags.indexOf(t) >= 0 ? d.tags.filter((x) => x !== t) : DISH_TAGS.filter((x) => x === t || d.tags.indexOf(x) >= 0);
    this.paint();
  },

  onMove(e: WechatMiniprogram.TouchEvent) {
    const i = Number(e.currentTarget.dataset.i);
    const j = i + Number(e.currentTarget.dataset.d);
    if (j < 0 || j >= draft.dishes.length) return;
    const [d] = draft.dishes.splice(i, 1);
    draft.dishes.splice(j, 0, d!);
    this.paint();
  },

  onRemove(e: WechatMiniprogram.TouchEvent) {
    draft.dishes.splice(Number(e.currentTarget.dataset.i), 1);
    this.paint();
  },

  onNote(e: WechatMiniprogram.Input) {
    draft.note = e.detail.value;
    this.setData({ dirty: draftChanged(draft, original), formError: '' });
  },

  onUndo() {
    draft = draftOf(menus[keyOf(this.data.date, this.data.meal)] ?? null);
    this.paint();
  },

  // ── 存 ──

  onSaveDraft() {
    this.save(false);
  },

  onPublish() {
    this.save(true);
  },

  onUnpublish() {
    wx.showModal({
      title: '撤回发布？',
      content: '撤回以后员工在「菜单」里看不到这一餐，点过的赞还留着；改好了可以再发布。',
      confirmText: '撤回',
      cancelText: '先不',
      success: (r) => {
        if (r.confirm) this.save(false);
      },
    });
  },

  async save(published: boolean) {
    if (!me || this.data.busy) return;
    const ref = `${this.data.date}-${this.data.meal}`;
    if (loadPending(me.staff.id, 'menu_save', ref)) {
      this.setData({ formError: '上一次保存还没收到结果：先点上面的「原样重提」' });
      return;
    }
    const bad = draftError(draft, published);
    if (bad) return this.setData({ formError: bad });
    const clientKey = uuid();
    const what = published ? (this.data.published ? '保存' : '发布') : this.data.published ? '撤回发布' : '存草稿';
    await this.send({
      staffId: me.staff.id,
      kind: 'menu_save',
      ref,
      key: clientKey,
      method: 'PUT',
      path: `/canteen/menus/${this.data.date}/${this.data.meal}`,
      body: menuBody(draft, clientKey, published),
      at: Date.now(),
      label: `${this.data.date} ${MEAL_LABELS[this.data.meal] ?? ''}${what}`,
    });
  },

  async send(op: PendingOp) {
    this.setData({ busy: true, formError: '' });
    try {
      const r = await sendPending<CanteenMenu>(op);
      if (r.status === 'ok') {
        menus[keyOf(r.data.date, r.data.meal)] = r.data;
        if (r.data.date === this.data.date && r.data.meal === this.data.meal) this.open(r.data.date, r.data.meal);
        wx.showToast({ title: r.data.published ? '发布了' : '存好了', icon: 'success' });
      } else if (r.status === 'confirmed') {
        wx.showToast({ title: '已经存好了', icon: 'success' });
        await this.load();
      } else if (r.status === 'rejected') {
        if (isApiError(r.error) && r.error.code === 'MENU_CHANGED') {
          wx.showModal({
            title: '菜单刚被别人改过',
            content: `${messageOf(r.error)}。重新取一次最新的，你改的要再改一遍。`,
            showCancel: false,
            confirmText: '重新取',
            success: () => this.load(),
          });
        } else this.setData({ formError: messageOf(r.error) });
      } else if (r.status === 'not_sent') this.setData({ formError: SAVE_FAILED });
      else if (r.status === 'signed_out') toLogin();
      else if (r.status === 'blocked') this.setData({ formError: '上一次保存还没收到结果：先点上面的「原样重提」' });
      else wx.showToast({ title: '没收到门店系统的回复：在上面点「原样重提」', icon: 'none' });
    } finally {
      this.setData({ busy: false });
      this.showPending();
    }
  },

  showPending() {
    if (!me) return;
    const p = loadPending(me.staff.id, 'menu_save', `${this.data.date}-${this.data.meal}`);
    this.setData({ pending: p ? `${shortTime(new Date(p.at).toISOString())} 的「${p.label}」没收到门店系统的回复，可能已经存好了。` : '' });
  },

  async onResend() {
    if (!me) return;
    const p = loadPending(me.staff.id, 'menu_save', `${this.data.date}-${this.data.meal}`);
    if (!p) return this.showPending();
    await this.send(p);
  },

  onLink() {
    wx.navigateTo({ url: '/pages/meal/index' });
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },
});
