// 打卡围栏（WCP RD-05，docs/V8232_WCP.md「RD-05 打卡：定位范围内才可打卡」，员工小程序 1.2.2）：与网页的打卡页同一套入口状态。
//   · 只对要定位的考勤组（gpsRequired）；不要定位的照旧（free），取到位置就记下；
//   · 正在取位置：按钮不可点，写「正在获取定位…」；取不到（拒绝授权、手机没给微信定位、信号差）：置灰，写原因；
//   · 范围外：置灰，「不在打卡范围内，请到达打卡点后再打卡」+「距最近的打卡点「某某」约 850 米（范围 200 米）」，考勤组允许外勤的仍可改外勤；
//   · 范围内：可点，「在打卡点「某某」范围内 · 约 N 米」；
//   · 几个打卡点时与服务端一致：在任何一个的范围里就算范围内，显示覆盖到的那个（最近的）；都不在显示最近的。
// 页面只做引导，提交时门店系统照样按打卡点再算一次距离（范围外拒绝 LOCATION_OUT）。纯函数，tests/fence.test.ts 核对。

import type { PunchGroupInfo } from '../../../src/shared/oa';

/** 两点间的距离（米，球面近似）：与门店系统的 distanceMeters（src/shared/oa.ts）逐字一样，tests/fence.test.ts 核对 */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.pow(Math.sin(dLng / 2), 2);
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

/** 取位置的状态：还没取、正在取、取到了、取不到（denied 拒绝授权、system 手机没给微信定位、other 信号差等） */
export type FixState = { state: 'idle' } | { state: 'locating' } | { state: 'ok'; lat: number; lng: number } | { state: 'failed'; why: 'denied' | 'system' | 'other' };

export type FenceGate = 'free' | 'locating' | 'failed' | 'out' | 'in';

export interface FenceView {
  gate: FenceGate;
  /** 主按钮能不能点（free、in） */
  canPunch: boolean;
  /** 第一行（状态） */
  title: string;
  /** 第二行（距离、怎么办）；没有为空 */
  detail: string;
  /** 颜色：ok 绿、warn 橙、error 红、空为普通 */
  tone: 'ok' | 'warn' | 'error' | '';
  /** 拒绝了定位授权：给「去打开定位」 */
  needSetting: boolean;
}

/** 按考勤组的打卡点与这次取到的位置，算出打卡入口的状态 */
export function fenceView(group: PunchGroupInfo | null, fix: FixState): FenceView {
  if (!group || !group.gpsRequired) return { gate: 'free', canPunch: true, title: '', detail: '', tone: '', needSetting: false };
  if (fix.state === 'idle' || fix.state === 'locating') return { gate: 'locating', canPunch: false, title: '正在获取定位…', detail: '', tone: '', needSetting: false };
  if (fix.state === 'failed') {
    const detail =
      fix.why === 'denied'
        ? '打卡要核对位置：请允许微信使用你的位置'
        : fix.why === 'system'
          ? '到手机的「设置 → 微信 → 位置」里打开，再回来'
          : '到窗边或室外，打开手机的定位，点「重新定位」';
    return { gate: 'failed', canPunch: false, title: '获取定位失败，请检查手机定位权限', detail, tone: 'error', needSetting: fix.why === 'denied' };
  }
  if (!group.locations.length) return { gate: 'out', canPunch: false, title: '不在打卡范围内', detail: '考勤组还没设打卡点，请找人事设打卡点', tone: 'warn', needSetting: false };
  const measured = group.locations.map((l) => ({ name: l.name, radiusM: l.radiusM, distance: distanceMeters(fix, l) })).sort((a, b) => a.distance - b.distance);
  const covering = measured.find((l) => l.distance <= l.radiusM);
  if (covering) return { gate: 'in', canPunch: true, title: `在打卡点「${covering.name}」范围内 · 约 ${covering.distance} 米`, detail: '', tone: 'ok', needSetting: false };
  const nearest = measured[0]!;
  return {
    gate: 'out',
    canPunch: false,
    title: '不在打卡范围内，请到达打卡点后再打卡',
    detail: `距最近的打卡点「${nearest.name}」约 ${nearest.distance} 米（范围 ${nearest.radiusM} 米）`,
    tone: 'warn',
    needSetting: false,
  };
}

/** wx.getLocation 失败的原因：拒绝授权、手机没给微信定位（或没同意隐私指引）、别的（信号差、超时） */
export function fixFailure(errMsg: string): 'denied' | 'system' | 'other' {
  if (/system permission|privacy/i.test(errMsg)) return 'system';
  if (/auth|deny|denied/i.test(errMsg)) return 'denied';
  return 'other';
}
