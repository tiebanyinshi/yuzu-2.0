// 多选同事（员工小程序 1.7.1）：建群（带群名）、往群里拉人共用。名单是在职同事（GET /api/oa/approval/people，与网页建群同一份），
// 搜姓名或部门，一次列 30 位；选上的排在上面（点一下去掉）。点确定发 confirm（{ ids, name }），关掉发 close；
// 发出去、出错由页面管（busy、error 传进来）。是不是在职、人数够不够，门店系统照样当场核对。

import type { ApprovalPerson } from '../../../../src/shared/oa-approval';
import { call, isApiError, messageOf } from '../../utils/api';
import { transferCandidates } from '../../utils/approval-form';
import { initialOf } from '../../utils/format';
import { toLogin } from '../../utils/guard';

let people: ApprovalPerson[] | null = null;

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    open: { type: Boolean, value: false },
    title: { type: String, value: '选同事' },
    /** 不列出来的（自己、已经在群里的） */
    exclude: { type: Array, value: [] as number[] },
    /** 要填群名（建群） */
    withName: { type: Boolean, value: false },
    /** 确定按钮上写什么（后面自动加人数） */
    confirmLabel: { type: String, value: '确定' },
    /** 人数里算不算上自己（建群算） */
    countSelf: { type: Boolean, value: false },
    /** 至少选几位（不算自己） */
    min: { type: Number, value: 1 },
    busy: { type: Boolean, value: false },
    error: { type: String, value: '' },
  },
  data: {
    state: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
    loadError: '',
    query: '',
    name: '',
    rows: [] as { id: number; name: string; department: string; initial: string; on: boolean }[],
    more: 0,
    chosen: [] as { id: number; name: string }[],
    count: 0,
  },
  observers: {
    open(open: boolean) {
      if (!open) return;
      this.setData({ query: '', name: '', chosen: [], count: 0 });
      if (people) {
        this.setData({ state: 'ready' });
        this.renderRows();
      } else this.load();
    },
  },
  methods: {
    async load() {
      this.setData({ state: 'loading' });
      try {
        people = await call<ApprovalPerson[]>('GET', '/oa/approval/people');
        this.setData({ state: 'ready' });
        this.renderRows();
      } catch (e) {
        if (isApiError(e) && e.status === 401) return toLogin();
        this.setData({ state: 'error', loadError: messageOf(e) });
      }
    },
    renderRows() {
      if (!people) return;
      const exclude = (this.data.exclude as number[]).map(Number);
      const on = this.data.chosen.map((c) => c.id);
      const { rows, more } = transferCandidates(people, this.data.query, exclude);
      this.setData({
        rows: rows.map((p) => ({ id: p.id, name: p.name, department: p.department, initial: initialOf(p.name), on: on.indexOf(p.id) >= 0 })),
        more,
        count: this.data.chosen.length + (this.data.countSelf ? 1 : 0),
      });
    },
    onQuery(e: WechatMiniprogram.Input) {
      this.setData({ query: e.detail.value });
      this.renderRows();
    },
    onName(e: WechatMiniprogram.Input) {
      this.setData({ name: e.detail.value });
    },
    onToggle(e: WechatMiniprogram.TouchEvent) {
      const id = Number(e.currentTarget.dataset.id);
      const p = people ? people.find((x) => x.id === id) : undefined;
      if (!p) return;
      const has = this.data.chosen.some((c) => c.id === id);
      this.setData({ chosen: has ? this.data.chosen.filter((c) => c.id !== id) : this.data.chosen.concat([{ id, name: p.name }]) });
      this.renderRows();
    },
    onConfirm() {
      if (this.data.busy || this.data.chosen.length < this.data.min) return;
      this.triggerEvent('confirm', { ids: this.data.chosen.map((c) => c.id), name: this.data.name.trim() });
    },
    onClose() {
      if (!this.data.busy) this.triggerEvent('close');
    },
    onRetry() {
      this.load();
    },
    noop() {},
  },
});
