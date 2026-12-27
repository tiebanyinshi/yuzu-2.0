// 充值（第二期 2a，docs/MP_RECHARGE.md）：店主勾选的套餐与自定义金额（后台开着时）；确认 → 微信支付 → 等门店系统入账
// （页面自己再查，最多 1 分钟，之后可以离开，入账后在「余额与流水」里能看到）。赠金、档阶都是预估，以到账时为准。
// 同一位会员同时只有一张待支付的单：有的话先接着付或取消。下单「结果待确认」以门店系统的回答为准（utils/recharge.ts）。
// 模拟微信支付（只在演示库）：不调 wx.requestPayment，点「模拟支付」。
import type { MpMe, MpPayParams, MpRechargeCreated, MpRechargeEstimate, MpRechargeOptions, MpRechargeOrder } from '../../../../src/shared/mp';
import type { OfficialButlerConfig } from '../../config/butler-catalog';
import { matchTierByRechargeCents, normalizeToFiveTierGrade } from '../../config/membership-catalog';
import { CURRENT_AGREEMENT, formatConfirmTime, saveOrderAgreementRecord } from '../../utils/agreement';
import { isApiError, isOffline, member, messageOf } from '../../utils/api';
import { yuan } from '../../utils/format';
import { loadMemberPerks, recordRechargeCompletion } from '../../utils/member-perks';
import type { MemberGiftItem } from '../../utils/member-perks';
import { orderCard, optionsView, parseCustomAmount, readRechargePending, resolveRechargePending, sendCreate } from '../../utils/recharge';
import type { CreateOutcome, OptionsView, OrderCard } from '../../utils/recharge';
import { uuid } from '../../utils/uuid';

type State = 'loading' | 'unbound' | 'offline' | 'error' | 'ready' | 'confirm' | 'paying' | 'waiting' | 'done' | 'pending' | 'unreadable';

interface Choice {
  planId: number | null;
  amount: number;
  bonus: number;
  title: string;
  amountText: string;
  bonusText: string;
  totalText: string;
  tierHint: string;
  estimate: string;
  coupons: string;
}

/** 付完以后等门店系统入账：2 秒查一次，最多 30 次（1 分钟） */
const POLL_MS = 2000;
const POLL_TIMES = 30;

function pay(p: MpPayParams): Promise<'paid' | 'cancel' | 'fail'> {
  return new Promise((resolve) => {
    wx.requestPayment({
      timeStamp: p.timeStamp,
      nonceStr: p.nonceStr,
      package: p.package,
      signType: p.signType,
      paySign: p.paySign,
      success: () => resolve('paid'),
      fail: (e: { errMsg?: string }) => resolve(/cancel/.test((e && e.errMsg) || '') ? 'cancel' : 'fail'),
    });
  });
}

Page({
  data: {
    state: 'loading' as State,
    message: '',
    view: null as OptionsView | null,
    customInput: '',
    customError: '',
    choice: null as Choice | null,
    order: null as OrderCard | null,
    busy: false,
    /** 勾选框默认留空，客人主动勾选同意《会员储值服务协议》后方可付款 */
    agreementChecked: false,
    agreementVersion: CURRENT_AGREEMENT.version,
    confirmedAgreementOrderNo: '',
    /** 需求六：推荐客户经理（选填，可填姓名或跳过） */
    referrerName: '',
    /** 充值完成后可联系官方会员管家团队，以及本次新获礼遇 */
    officialButler: null as OfficialButlerConfig | null,
    newGifts: [] as MemberGiftItem[],
    linkedReferrer: '',
  },
  /** 门店系统给的可充项（页面上的字由它拼出来；Page 自带的 options 是页面参数，不用它） */
  loaded: null as MpRechargeOptions | null,
  timer: 0 as unknown as ReturnType<typeof setTimeout> | 0,
  polls: 0,
  /** 从《会员储值服务协议》页返回时保留所选金额与推荐客户经理，不重新拉取重置 */
  returningFromAgreement: false,
  /** 充值前会员等级（用于入账后判定首次入档 / 升档新礼与管家分配） */
  gradeBeforeRecharge: 0,
  /** 避免同一笔单重复触发礼遇结算 */
  settledOrderNo: '',

  onShow() {
    if (this.returningFromAgreement) {
      this.returningFromAgreement = false;
      return;
    }
    // 正在付款时回到页面不打断（微信支付的界面关掉也会触发 onShow）
    if (this.data.state === 'paying') return;
    if (this.data.state === 'waiting') {
      // 等入账时切到后台再回来：onHide 停了查询，这里接着查（审查 2a 的 P3）
      if (!this.timer && this.data.order) this.startPoll(this.data.order.orderNo);
      return;
    }
    this.load();
  },

  onHide() {
    this.stopPoll();
  },

  onUnload() {
    this.stopPoll();
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },

  async load() {
    // 上次下单时结果不确定：先请门店系统确认，确认之前不能下新单
    if (readRechargePending().state !== 'none') {
      const outcome = await resolveRechargePending();
      if (outcome && (outcome.kind === 'pending' || outcome.kind === 'unreadable')) {
        this.setData({ state: outcome.kind, message: outcome.kind === 'pending' ? outcome.message : '' });
        return;
      }
      if (outcome && outcome.kind === 'abandoned') wx.showToast({ title: '上次没有下单成功，请重新选择', icon: 'none' });
    }
    try {
      const o = await member<MpRechargeOptions>('GET', '/v1/recharge');
      this.loaded = o;
      // 顺带同步当前会员等级，用于充值到账后判断是否首次入档或升档
      member<MpMe>('GET', '/v1/me')
        .then((me) => {
          if (me.bound && me.member) {
            this.gradeBeforeRecharge = normalizeToFiveTierGrade(me.member.grade.grade, me.member.grade.gradeName);
            loadMemberPerks(this.gradeBeforeRecharge);
          }
        })
        .catch(() => undefined);
      this.setData({ state: 'ready', view: optionsView(o), choice: null, customError: '' });
    } catch (e) {
      if (isApiError(e) && e.code === 'MP_NOT_BOUND') this.setData({ state: 'unbound' });
      else this.setData({ state: isOffline(e) ? 'offline' : 'error', message: messageOf(e) });
    }
  },

  // ── 选 ──

  onPlan(e: WechatMiniprogram.TouchEvent) {
    const id = Number(e.currentTarget.dataset.id);
    const o = this.loaded;
    const p = o && o.plans.filter((x) => x.planId === id)[0];
    if (!o || !p || !o.open || o.pending) return;
    if (p.blocked) {
      wx.showToast({ title: p.blocked, icon: 'none' });
      return;
    }
    const matchedTier = matchTierByRechargeCents(p.amount);
    this.setData({
      state: 'confirm',
      agreementChecked: false,
      choice: {
        planId: p.planId,
        amount: p.amount,
        bonus: p.bonus,
        title: p.name,
        amountText: yuan(p.amount),
        bonusText: p.bonus > 0 ? yuan(p.bonus) : '¥0.00',
        totalText: yuan(p.amount + p.bonus),
        tierHint: matchedTier ? `对应 ${matchedTier.code} ${matchedTier.name}（${matchedTier.bonusNote}）` : '赠金对应单笔实充金额，累计升档不补赠',
        estimate: (p.bonus > 0 ? '预估赠 ' + yuan(p.bonus) + '，' : '') + '充完 ' + p.label,
        coupons: p.coupons.length ? '另送 ' + p.coupons.join('、') : '',
      },
    });
  },

  onCustomInput(e: WechatMiniprogram.Input) {
    this.setData({ customInput: e.detail.value, customError: '' });
  },

  async onCustom() {
    const o = this.loaded;
    if (!o || !o.custom || !o.open || o.pending || this.data.busy) return;
    const r = parseCustomAmount(this.data.customInput, o.custom);
    if (!r.ok) {
      this.setData({ customError: r.message });
      return;
    }
    this.setData({ busy: true });
    try {
      const est = await member<MpRechargeEstimate>('GET', '/v1/recharge/preview?amount=' + r.cents);
      const matchedTier = matchTierByRechargeCents(r.cents);
      this.setData({
        state: 'confirm',
        agreementChecked: false,
        choice: {
          planId: null,
          amount: r.cents,
          bonus: est.bonus,
          title: '自定义金额',
          amountText: yuan(r.cents),
          bonusText: est.bonus > 0 ? yuan(est.bonus) : '¥0.00',
          totalText: yuan(r.cents + est.bonus),
          tierHint: matchedTier ? `对应 ${matchedTier.code} ${matchedTier.name}（${matchedTier.bonusNote}）` : '赠金对应单笔实充金额，累计升档不补赠',
          estimate: (est.bonus > 0 ? '预估赠 ' + yuan(est.bonus) + '，' : '') + '充完 ' + est.label,
          coupons: '',
        },
      });
    } catch (e) {
      wx.showToast({ title: messageOf(e), icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  onBack() {
    this.setData({ state: 'ready', choice: null, agreementChecked: false });
  },

  onReferrerInput(e: WechatMiniprogram.Input) {
    this.setData({ referrerName: e.detail.value });
  },

  onToggleAgreement() {
    this.setData({ agreementChecked: !this.data.agreementChecked });
  },

  onOpenButler() {
    wx.navigateTo({ url: '/pages/butler/index' });
  },

  onOpenGiftVerify(e: WechatMiniprogram.TouchEvent) {
    const id = (e.currentTarget.dataset as { id?: string }).id || '';
    wx.navigateTo({ url: id ? `/pages/gift-verify/index?id=${encodeURIComponent(id)}` : '/pages/gift-verify/index' });
  },

  onOpenGiftsList() {
    wx.navigateTo({ url: '/pages/member-gifts/index' });
  },

  onOpenAgreement() {
    this.returningFromAgreement = true;
    const amt = this.data.choice ? encodeURIComponent(this.data.choice.amountText) : '';
    wx.navigateTo({ url: `/pages/agreement/index?from=recharge&amountText=${amt}` });
  },

  onOpenOrderAgreement() {
    const orderNo = this.data.confirmedAgreementOrderNo || (this.data.order ? this.data.order.orderNo : '');
    wx.navigateTo({ url: orderNo ? `/pages/agreement/index?orderNo=${encodeURIComponent(orderNo)}` : '/pages/agreement/index' });
  },

  onCompareTiers() {
    wx.navigateTo({ url: '/pages/tier-compare/index' });
  },

  // ── 下单、付款 ──

  async onConfirm() {
    const c = this.data.choice;
    if (!c || this.data.busy) return;
    if (!this.data.agreementChecked) {
      wx.showToast({ title: '请先阅读并勾选同意《会员储值服务协议》', icon: 'none' });
      return;
    }
    this.setData({ busy: true });
    // 带上这一页显示时的绑定版本号：确认之后才解绑、换绑的，门店系统不建单（不会记到换绑以后的会员上）
    const outcome = await sendCreate({ planId: c.planId, amount: c.planId === null ? c.amount : null, bindVersion: this.loaded ? this.loaded.bindVersion : -1 }, uuid());
    this.setData({ busy: false });
    await this.afterCreate(outcome);
  },

  async afterCreate(outcome: CreateOutcome) {
    if (outcome.kind === 'created') {
      await this.payOrder(outcome.created);
    } else if (outcome.kind === 'existing') {
      // 原来那次已经建了单：显示在充值页最上面，接着付或取消
      wx.showToast({ title: '上次已经下了单，可以接着付', icon: 'none' });
      await this.load();
    } else if (outcome.kind === 'abandoned') {
      wx.showModal({ title: '这次没有下单', content: '刚才网络不好，门店系统确认这次没有下单，请再选一次。', showCancel: false });
      await this.load();
    } else if (outcome.kind === 'pending' || outcome.kind === 'unreadable') {
      this.setData({ state: outcome.kind, message: outcome.kind === 'pending' ? outcome.message : '' });
    } else {
      wx.showModal({ title: '没有下单', content: outcome.message, showCancel: false });
      await this.load();
    }
  },

  /** 拿到支付参数以后调起微信支付（模拟的点「模拟支付」）；付完等门店系统入账 */
  async payOrder(created: MpRechargeCreated) {
    const order = created.order;
    const c = this.data.choice;
    saveOrderAgreementRecord({
      orderNo: order.orderNo,
      amountCents: order.amount,
      bonusCents: c ? c.bonus : 0,
      confirmedAt: formatConfirmTime(),
    });
    this.setData({ order: orderCard(order), confirmedAgreementOrderNo: order.orderNo });
    if (order.status !== 'pending') {
      this.setData({ state: 'done' });
      return;
    }
    if (created.mock) {
      const ok = await new Promise<boolean>((resolve) =>
        wx.showModal({
          title: '模拟支付',
          content: '这是演示库：点「付款」就算付了 ' + yuan(order.amount) + '，不走真钱。',
          confirmText: '付款',
          success: (r) => resolve(!!r.confirm),
          fail: () => resolve(false),
        }),
      );
      if (!ok) {
        await this.load();
        return;
      }
      this.setData({ state: 'waiting' });
      try {
        const after = await member<MpRechargeOrder>('POST', '/v1/recharge/orders/' + order.orderNo + '/mock-pay', {});
        this.show(after);
      } catch (e) {
        wx.showToast({ title: messageOf(e), icon: 'none' });
        this.startPoll(order.orderNo);
      }
      return;
    }
    if (!created.payment) {
      wx.showModal({ title: '微信支付暂时连不上', content: '单子已经建好，稍后在充值页点「接着付」。15 分钟没付会自动关掉。', showCancel: false });
      await this.load();
      return;
    }
    this.setData({ state: 'paying' });
    const r = await pay(created.payment);
    if (r === 'paid') {
      this.setData({ state: 'waiting' });
      this.startPoll(order.orderNo);
    } else {
      if (r === 'fail') wx.showToast({ title: '没有付成功，可以接着付', icon: 'none' });
      await this.load();
    }
  },

  /** 有待支付的单：接着付（重新拿支付参数） */
  async onContinue() {
    const o = this.loaded;
    if (!o || !o.pending || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const created = await member<MpRechargeCreated>('POST', '/v1/recharge/orders/' + o.pending.orderNo + '/pay', {});
      this.setData({ busy: false });
      await this.payOrder(created);
    } catch (e) {
      this.setData({ busy: false });
      wx.showModal({ title: '没能接着付', content: messageOf(e), showCancel: false });
      await this.load();
    }
  },

  async onCancelPending() {
    const o = this.loaded;
    if (!o || !o.pending || this.data.busy) return;
    const sure = await new Promise<boolean>((resolve) =>
      wx.showModal({ title: '取消这张单', content: '还没付的单取消以后可以重新选。已经付了的门店系统照样入账。', success: (r) => resolve(!!r.confirm), fail: () => resolve(false) }),
    );
    if (!sure) return;
    this.setData({ busy: true });
    try {
      const after = await member<MpRechargeOrder>('POST', '/v1/recharge/orders/' + o.pending.orderNo + '/cancel', {});
      wx.showToast({ title: after.status === 'closed' ? '已取消' : orderCard(after).status, icon: 'none' });
    } catch (e) {
      wx.showToast({ title: messageOf(e), icon: 'none' });
    }
    this.setData({ busy: false });
    await this.load();
  },

  // ── 等入账 ──

  startPoll(orderNo: string) {
    this.stopPoll();
    this.polls = 0;
    const tick = async () => {
      this.timer = 0;
      this.polls += 1;
      try {
        const o = await member<MpRechargeOrder>('GET', '/v1/recharge/orders/' + orderNo);
        if (o.status !== 'pending') {
          this.show(o);
          return;
        }
        this.setData({ order: orderCard(o) });
      } catch {
        // 网络不好：接着等
      }
      if (this.polls >= POLL_TIMES) {
        // 1 分钟还没入账：到账通知在路上，之后可以离开，入账后在「余额与流水」里能看到
        this.setData({ state: 'done' });
        return;
      }
      this.timer = setTimeout(tick, POLL_MS);
    };
    this.timer = setTimeout(tick, POLL_MS);
  },

  stopPoll() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = 0;
  },

  show(o: MpRechargeOrder) {
    this.stopPoll();
    const card = orderCard(o);
    let officialButler = this.data.officialButler;
    let newGifts = this.data.newGifts;
    let linkedReferrer = this.data.linkedReferrer;

    // 充值成功入账后：解锁官方会员管家联系入口、关联推荐客户经理，并判定首次入会礼 / 升档新礼
    if (card.result && this.settledOrderNo !== o.orderNo) {
      this.settledOrderNo = o.orderNo;
      const matched = matchTierByRechargeCents(o.amount);
      const afterFromOrder = matched ? matched.grade : this.gradeBeforeRecharge;
      const afterGrade = Math.max(this.gradeBeforeRecharge, afterFromOrder);
      const res = recordRechargeCompletion({
        orderNo: o.orderNo,
        prevGrade: this.gradeBeforeRecharge,
        afterGrade,
        amountCents: o.amount,
        bonusCents: this.data.choice ? this.data.choice.bonus : 0,
        referrerName: this.data.referrerName,
      });
      officialButler = res.butlerUnlocked ? res.officialButler : null;
      newGifts = res.newGifts;
      linkedReferrer = res.referrerName;
    }

    this.setData({
      state: 'done',
      order: card,
      officialButler,
      newGifts,
      linkedReferrer,
    });
  },

  /** 「下单结果待确认」时再确认一次 */
  async onConfirmPending() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    const outcome = await resolveRechargePending();
    this.setData({ busy: false });
    if (outcome) await this.afterCreate(outcome);
    else await this.load();
  },

  onLedger() {
    wx.redirectTo({ url: '/pages/ledger/index' });
  },

  onBind() {
    wx.switchTab({ url: '/pages/me/index' });
  },

  onDone() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/me/index' }) });
  },
});
