// 排序、配对题（学堂 8.3.4，员工小程序 1.9.0；docs/STAFF_MP.md 第 11 节 1.9.0 的进度）：测验、每日一练、课中小测共用。
//   · 排序：按先后点（先点最早的那一项），点已经排上的取消它、后面的往前挪；「重排」清空；
//   · 配对：左边每一项点开，从右边选一项；一个右边只配一个（选给别的会从原来那项挪过来）。
// 改了发 change（{ chosen }）；交不交、对不对由页面管。亮出答案（revealed）以后按 answer 标对错，不能再改。

import type { AcademyQuestionKind } from '../../../../src/shared/academy-markup';
import type { SeqView } from '../../utils/academy';
import { seqView, setMatch, toggleOrder } from '../../utils/academy';

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    /** order | match */
    kind: { type: String, value: 'order' },
    /** 排序：打乱后的选项；配对：左边 */
    options: { type: Array, value: [] as string[] },
    /** 配对：打乱后的右边 */
    rights: { type: Array, value: [] as string[] },
    chosen: { type: Array, value: [] as number[] },
    /** 亮出答案以后对的下标串 */
    answer: { type: Array, value: [] as number[] },
    revealed: { type: Boolean, value: false },
    /** 交卷没收到回复的时候不让改（再交一次交的是原来那一份） */
    disabled: { type: Boolean, value: false },
  },
  data: { view: null as SeqView | null },
  observers: {
    'kind, options, rights, chosen, answer, revealed'(kind: string, options: string[], rights: string[], chosen: number[], answer: number[], revealed: boolean) {
      this.setData({ view: seqView(kind as AcademyQuestionKind, options, rights, chosen, revealed ? answer : null) });
    },
  },
  methods: {
    locked(): boolean {
      return this.data.disabled || this.data.revealed;
    },
    onOrder(e: WechatMiniprogram.TouchEvent) {
      if (this.locked()) return;
      const k = Number((e.currentTarget.dataset as { k: number }).k);
      this.triggerEvent('change', { chosen: toggleOrder(this.data.chosen as number[], k) });
    },
    onMatch(e: WechatMiniprogram.PickerChange) {
      if (this.locked()) return;
      const left = Number((e.currentTarget.dataset as { k: number }).k);
      const right = Number(e.detail.value);
      this.triggerEvent('change', { chosen: setMatch(this.data.chosen as number[], (this.data.options as string[]).length, left, right) });
    },
    onClear() {
      if (this.locked()) return;
      this.triggerEvent('change', { chosen: [] });
    },
  },
});
