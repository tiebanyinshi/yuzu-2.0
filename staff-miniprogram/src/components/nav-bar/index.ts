// 自己画的导航栏（docs/STAFF_MP.md 第 4 节）+ 跨页/当页差评强制提醒弹窗：
//   · 全小程序 60 个页面均挂载本组件，attached 与 pageLifetimes.show 首帧同步读取差评提醒快照（0ms 零闪漏）；
//   · 涉及部门负责人收到未确认留痕的差评提醒时，全屏强遮罩阻断底层操作，必须勾选「我已知晓」或「立即整改」并确认落库留痕后放行。

import type { CsPendingAlert } from '../../../../src/shared/cs-reviews';
import type { CsAlertChoice, CsAlertState } from '../../utils/cs-alert';
import {
  alertKeyOf,
  confirmCsAlert,
  currentCsAlertState,
  currentTopRoute,
  isCsAlertBlockedRoute,
  startCsAlertLoop,
  syncCsAlertDisplay,
  syncCsAlerts,
  watchCsAlert,
} from '../../utils/cs-alert';
import { instanceTag, isProdInstance, versionText } from '../../utils/instance';
import { goHome, isFirstPage, navMetrics } from '../../utils/nav';
import { largeTextOn } from '../../utils/prefs';
import { currentMe, hasSession, watchMe } from '../../utils/session';

/** 每个导航栏各自的监听清理函数（卸下时统一取消） */
const unwatchers = new WeakMap<object, (() => void)[]>();

function alertPatchOf(s: CsAlertState, prevKey: string, prevChoice: CsAlertChoice | '') {
  const blocked = isCsAlertBlockedRoute(currentTopRoute());
  const active = !blocked ? s.active : null;
  const nextKey = active ? alertKeyOf(active) : '';
  const choice: CsAlertChoice | '' = nextKey && nextKey === prevKey ? prevChoice : '';
  return {
    csAlertShow: !!active,
    csAlert: active,
    csAlertKey: nextKey,
    csAlertTotal: active ? s.total : 0,
    csAlertChoice: choice,
    csAlertBusy: s.submitting,
    csAlertError: active ? s.error : '',
  };
}

Component({
  options: { multipleSlots: true },
  properties: {
    title: { type: String, value: '' },
    eyebrow: { type: String, value: '' },
    large: { type: Boolean, value: false },
  },
  data: {
    statusBar: 20,
    bar: 44,
    capsuleRight: 97,
    capsuleHeight: 32,
    first: false,
    tag: '',
    prod: false,
    /** 版本 + SHA（AGENTS.md：导航栏常显，验收按它核对是哪一个提交） */
    build: '',
    largeText: false,
    csAlertShow: false,
    csAlert: null as CsPendingAlert | null,
    csAlertKey: '',
    csAlertTotal: 0,
    csAlertChoice: '' as CsAlertChoice | '',
    csAlertBusy: false,
    csAlertError: '',
  },
  lifetimes: {
    attached() {
      const m = navMetrics();
      const me = currentMe();
      const initialAlert = currentCsAlertState();
      this.setData({
        statusBar: m.statusBar,
        bar: m.bar,
        capsuleRight: m.capsuleRight,
        capsuleHeight: m.capsuleHeight,
        first: isFirstPage(),
        tag: me ? instanceTag(me.build.instance) : '',
        prod: !!me && isProdInstance(me.build.instance),
        build: me ? versionText(me.build.version, me.build.commit) : '',
        largeText: largeTextOn(),
        ...alertPatchOf(initialAlert, '', ''),
      });
      const offs: (() => void)[] = [];
      // 冷启动时先画页面、后登录：登录上了（或换了人、退出了）再更新实例标识，测试服、演示库的标识不会缺
      offs.push(
        watchMe((next) =>
          this.setData({
            tag: next ? instanceTag(next.build.instance) : '',
            prod: !!next && isProdInstance(next.build.instance),
            build: next ? versionText(next.build.version, next.build.commit) : '',
          }),
        ),
      );
      offs.push(
        watchCsAlert((next) => {
          this.setData(alertPatchOf(next, this.data.csAlertKey, this.data.csAlertChoice));
        }),
      );
      unwatchers.set(this, offs);
      syncCsAlertDisplay();
      if (hasSession()) startCsAlertLoop(false);
    },
    detached() {
      const offs = unwatchers.get(this);
      if (offs) for (const off of offs) off();
      unwatchers.delete(this);
    },
  },
  pageLifetimes: {
    show() {
      const cur = currentCsAlertState();
      this.setData({
        largeText: largeTextOn(),
        ...alertPatchOf(cur, this.data.csAlertKey, this.data.csAlertChoice),
      });
      syncCsAlertDisplay();
      if (hasSession()) {
        startCsAlertLoop(false);
        void syncCsAlerts(false);
      }
    },
  },
  methods: {
    onBack() {
      if (this.data.first) goHome();
      else wx.navigateBack({ fail: () => goHome() });
    },
    onCsAlertNoop() {
      // 强制提醒期间拦截所有蒙层点击与滑动穿透，必须勾选选项并确认留痕后才可继续操作
    },
    onCsAlertPick(e: WechatMiniprogram.TouchEvent) {
      if (this.data.csAlertBusy) return;
      const choice = String(e.currentTarget.dataset.choice || '');
      if (choice !== 'ack' && choice !== 'rectify') return;
      this.setData({ csAlertChoice: choice, csAlertError: '' });
    },
    async onCsAlertConfirm() {
      const choice = this.data.csAlertChoice;
      if ((choice !== 'ack' && choice !== 'rectify') || this.data.csAlertBusy) return;
      await confirmCsAlert(choice);
    },
  },
});
