// 装成应用（PWA）的清单（店主 2026-12-20，docs/STORE_APPS.md 第 2 节，PENDING_DECISIONS AP1–AP3）：
// Mac 用 Chrome / Edge 打开柚子点「安装柚子」，iPhone / iPad 用 Safari「分享 → 添加到主屏幕」，装好是一个独立窗口、没有地址栏。
// 页面照旧从服务器拿（不加离线缓存：服务器更新以后不留旧页面，「结果待确认」的规矩不变）。
// 名字带实例：正式服叫「柚子」，测试服、演示这些不作数的另起名字，同一台设备上装了几套也分得清（AGENTS.md「每套实例核对 YUZU_INSTANCE」）。

import { INSTANCE_LABELS, type InstanceKind } from './instance';

/** 主屏幕图标下面的短名字 */
export const APP_SHORT_NAMES: Record<InstanceKind, string> = {
  prod: '柚子',
  shadow: '柚子·影子',
  test: '柚子·测试',
  demo: '柚子·演示',
  dev: '柚子·开发',
  trial: '柚子·试用',
  unset: '柚子·未设置',
};

/** 和 src/client/index.html 的 theme-color 一致（页面底色） */
export const APP_THEME_COLOR = '#F6F3EC';

export interface AppManifest {
  id: string;
  name: string;
  short_name: string;
  description: string;
  lang: string;
  dir: 'ltr';
  start_url: string;
  scope: string;
  display: 'standalone';
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: 'image/png'; purpose: 'any' | 'maskable' }[];
}

export function appManifest(instance: InstanceKind): AppManifest {
  return {
    // id 定下来就不改：改了等于另一个应用，已经装好的要重装
    id: '/',
    name: instance === 'prod' ? '柚子 yuzu' : `柚子 yuzu（${INSTANCE_LABELS[instance]}）`,
    short_name: APP_SHORT_NAMES[instance],
    description: '汤泉门店经营系统',
    lang: 'zh-CN',
    dir: 'ltr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: APP_THEME_COLOR,
    theme_color: APP_THEME_COLOR,
    icons: [
      { src: '/icons/app-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/app-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/app-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
