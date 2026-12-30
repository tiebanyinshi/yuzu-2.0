// 连哪个网关（docs/MINIPROGRAM.md 第 6 节）：按小程序的版本选，小程序只连网关，不直接连门店。
//   · 开发版（微信开发者工具、真机预览）：本机起的网关（node dist/gateway/index.js，默认 8300 端口）；
//     真机预览时手机连不到 127.0.0.1，把 DEV_GATEWAY 改成电脑的局域网地址，手机上打开「开发调试」；
//   · 体验版：测试网关（连演示库）；正式版：正式网关。
//   店主 2026-11-27：顾客、员工两个小程序都用 sys.yuzusystem.xyz（api. 子域名撤掉）。正式服那台的 Caddy 把 /v1/* 转给正式网关、
//   /trial/v1/* 去掉 /trial 转给测试网关（docs/DEPLOY_GATEWAY.md 第 0、1.1 节），所以体验版的地址多一段 /trial。
// 网关是不是「模拟微信」由网关自己报告（/v1/health），正式版一律不用模拟。

export type EnvVersion = 'develop' | 'trial' | 'release';

/** 开发版连的网关：改成自己电脑的地址时不要提交 */
export const DEV_GATEWAY = 'http://127.0.0.1:8300';

const GATEWAYS: Record<EnvVersion, string> = {
  develop: DEV_GATEWAY,
  // 小程序后台 request、downloadFile 合法域名填 https://sys.yuzusystem.xyz（只填域名，不带 /trial）
  trial: 'https://sys.yuzusystem.xyz/trial',
  release: 'https://sys.yuzusystem.xyz',
};

export function envVersion(): EnvVersion {
  try {
    return wx.getAccountInfoSync().miniProgram.envVersion || 'develop';
  } catch {
    return 'develop';
  }
}

function devicePlatform(): string {
  try {
    if (typeof wx.getDeviceInfo === 'function') {
      const p = wx.getDeviceInfo().platform || '';
      if (p) return p;
    }
  } catch {
    // 低版本基础库兜底到 getSystemInfoSync
  }
  try {
    return wx.getSystemInfoSync().platform || '';
  } catch {
    return '';
  }
}

/**
 * 是否处于「真机 develop + 默认 DEV_GATEWAY（127.0.0.1:8300）」自动回落正式网关的只读保护模式。
 * - 2026-12-30 0.6.2 正式版审核驳回教训（常见拒绝情形 3.3）：提交 712f63ca3 曾误删 96848c94e 的真机 develop 兜底，
 *   导致微信审核员在真手机（android / ios / ohos）打开提审包（envVersion='develop'）时请求本机 http://127.0.0.1:8300 必然失败，
 *   首页门店卡片报错。且 trial 演示服门店资料不全，故真机 develop + 默认 DEV_GATEWAY 时必须自动回落到正式网关 GATEWAYS.release。
 * - 同时响应 Codex P1（PR #1192）：当此兜底生效时，api.ts 仅放行只读 GET 与无状态的 /v1/login，
 *   拦截所有业务写 POST（下单、充值、绑定、预约、领券、客服等），防止开发者默认真机预览误向正式门店写入。
 * - 桌面微信开发者工具模拟器（devtools）、mac/windows 桌面端，以及开发者显式修改 DEV_GATEWAY 为局域网地址时仍严格走 DEV_GATEWAY。
 * - 严禁再次删除此兜底逻辑。
 */
export function isReleaseFallback(v: EnvVersion = envVersion()): boolean {
  if (v !== 'develop' || DEV_GATEWAY !== 'http://127.0.0.1:8300') return false;
  const p = devicePlatform().toLowerCase();
  return p === 'android' || p === 'ios' || p === 'ohos';
}

export function gatewayBase(): string {
  const v = envVersion();
  return isReleaseFallback(v) ? GATEWAYS.release : GATEWAYS[v];
}

/** 版本号（正式版、体验版有；开发版为空），显示在「我的」页底部 */
export function appVersion(): string {
  try {
    return wx.getAccountInfoSync().miniProgram.version || '';
  } catch {
    return '';
  }
}
