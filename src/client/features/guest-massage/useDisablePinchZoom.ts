// 对客按摩双 APK（包房按摩 / 休息按摩）防双指/多指缩放锁：
//   · 无需升级 APK v1.0.0 外壳（GeckoView 128 ESR），纯前端跟随云端版本热更新即生效；
//   · 仅作用于 /guest-massage/* 路由，卸载时自动恢复原 viewport 与样式，不影响门店其他页面；
//   · 三重防护：
//       1) 动态锁定 <meta name="viewport"> 为 maximum-scale=1, user-scalable=no（原生关闭 GeckoView APZ 捏合缩放）；
//       2) 给 html/body 与根容器施加 touch-action: pan-x pan-y（显式不含 pinch-zoom，同时完全保留单指横/纵丝滑滑动）；
//       3) 捕获拦截多指 touchstart/touchmove（touches.length > 1）、gesture*、ctrl/meta + wheel 及缩放快捷键。

import { useEffect } from 'react';

export const GUEST_MASSAGE_LOCKED_VIEWPORT = 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
export const GUEST_MASSAGE_NO_ZOOM_CLASS = 'gm-no-zoom';

const ZOOM_KEYS = new Set(['+', '-', '=', '_', '0']);

export function installPinchZoomLock(doc: Document = document, win: Window = window): () => void {
  const html = doc.documentElement;
  html.classList.add(GUEST_MASSAGE_NO_ZOOM_CLASS);

  let meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const createdMeta = !meta;
  const prevViewport = meta?.getAttribute('content') ?? null;
  if (!meta) {
    meta = doc.createElement('meta');
    meta.name = 'viewport';
    (doc.head ?? html).appendChild(meta);
  }
  meta.setAttribute('content', GUEST_MASSAGE_LOCKED_VIEWPORT);

  const onMultiTouch = (e: TouchEvent) => {
    if (e.touches.length > 1) e.preventDefault();
  };
  const onGesture = (e: Event) => {
    e.preventDefault();
  };
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) e.preventDefault();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && ZOOM_KEYS.has(e.key)) e.preventDefault();
  };

  const captureNonPassive: AddEventListenerOptions = { passive: false, capture: true };
  doc.addEventListener('touchstart', onMultiTouch, captureNonPassive);
  doc.addEventListener('touchmove', onMultiTouch, captureNonPassive);
  doc.addEventListener('gesturestart', onGesture, captureNonPassive);
  doc.addEventListener('gesturechange', onGesture, captureNonPassive);
  doc.addEventListener('gestureend', onGesture, captureNonPassive);
  win.addEventListener('wheel', onWheel, captureNonPassive);
  win.addEventListener('keydown', onKeyDown, true);

  return () => {
    html.classList.remove(GUEST_MASSAGE_NO_ZOOM_CLASS);
    if (createdMeta) {
      meta?.remove();
    } else if (meta) {
      if (prevViewport === null) meta.removeAttribute('content');
      else meta.setAttribute('content', prevViewport);
    }
    doc.removeEventListener('touchstart', onMultiTouch, captureNonPassive);
    doc.removeEventListener('touchmove', onMultiTouch, captureNonPassive);
    doc.removeEventListener('gesturestart', onGesture, captureNonPassive);
    doc.removeEventListener('gesturechange', onGesture, captureNonPassive);
    doc.removeEventListener('gestureend', onGesture, captureNonPassive);
    win.removeEventListener('wheel', onWheel, captureNonPassive);
    win.removeEventListener('keydown', onKeyDown, true);
  };
}

export function useDisablePinchZoom(): void {
  useEffect(() => installPinchZoomLock(), []);
}
