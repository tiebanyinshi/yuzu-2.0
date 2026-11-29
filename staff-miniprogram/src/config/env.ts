// 连哪个员工小程序端口（docs/STAFF_MP.md 第 5、10 节）：按小程序的版本和跑在哪里选，小程序只连 /api/staffmp/*。
//   · 开发版，在微信开发者工具里（platform 是 devtools）：本机起的 yuzu（STAFFMP_PORT，默认 8095）；
//   · 开发版，在手机上（真机预览、真机调试，还有微信审核：审核机跑的是开发版）：sys.yuzusystem.xyz，和正式版一样。
//     以前开发版一律连 127.0.0.1，审核的手机连的是它自己，登录页一直「现在连不上门店系统」，第一次提审被驳回（2026-11-29）；
//     真机预览要连电脑上的 yuzu：在本机把 LAN_DEV_BASE 临时填成电脑的局域网地址，手机上打开「开发调试」，**不要提交、不要拿改过的代码上传**；
//   · 体验版：sys.yuzusystem.xyz/trial（正式服那台的 Caddy 去掉 /trial 转给测试服 A 演示库的员工小程序端口，连不到正式服）；
//   · 正式版：sys.yuzusystem.xyz（店主 2026-11-27 定：顾客、员工两个小程序都用这个域名；staff.yuzusystem.xyz 照旧给柚子饭堂网页）。
// 读不到跑在哪里时按手机算（连 sys.yuzusystem.xyz），不会连到 127.0.0.1。
// 门店系统是不是「模拟微信」由它自己报告（/api/staffmp/info），正式版一律不用模拟。

export type EnvVersion = 'develop' | 'trial' | 'release';

/** 开发者工具里的开发版连的地址（本机 yuzu 的员工小程序端口）；手机上不会用它 */
export const DEV_BASE = 'http://127.0.0.1:8095';

/** 真机预览连电脑上的 yuzu 时在本机临时填（如 http://192.168.1.20:8095）；提交与上传时必须空着（tests/env.test.ts 核对） */
export const LAN_DEV_BASE = '';

// 小程序后台 request、downloadFile 合法域名只填 https://sys.yuzusystem.xyz（/trial 是路径）
export const RELEASE_BASE = 'https://sys.yuzusystem.xyz';
export const TRIAL_BASE = 'https://sys.yuzusystem.xyz/trial';

export function envVersion(): EnvVersion {
  try {
    return wx.getAccountInfoSync().miniProgram.envVersion || 'develop';
  } catch {
    return 'develop';
  }
}

/** 跑在哪里：devtools（微信开发者工具）、ios、android、windows、mac……；读不到为空 */
export function platform(): string {
  try {
    const p = wx.getDeviceInfo().platform;
    if (p) return p;
  } catch {
    // 老的基础库没有 getDeviceInfo，往下用 getSystemInfoSync
  }
  try {
    return wx.getSystemInfoSync().platform || '';
  } catch {
    return '';
  }
}

export function apiBase(): string {
  const env = envVersion();
  if (env === 'trial') return TRIAL_BASE;
  if (env === 'develop') {
    if (platform() === 'devtools') return DEV_BASE;
    if (LAN_DEV_BASE) return LAN_DEV_BASE;
  }
  return RELEASE_BASE;
}

/** 小程序自己的版本号（正式版、体验版有；开发版为空），显示在「我的 → 关于」 */
export function appVersion(): string {
  try {
    return wx.getAccountInfoSync().miniProgram.version || '';
  } catch {
    return '';
  }
}
