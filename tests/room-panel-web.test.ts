// 重点观察：保障包房钟控轻量化云端热页（src/client/public/room-panel/）严格满足 PAGE_CSP、Android 5+ ES5 语法兼容性与原生桥接契约；到期 2027-02-28；来源 PR #1229
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const PANEL_DIR = resolve(process.cwd(), 'src/client/public/room-panel');

describe('包房钟控轻量化云端热页（src/client/public/room-panel）', () => {
  const htmlPath = resolve(PANEL_DIR, 'index.html');
  const cssPath = resolve(PANEL_DIR, 'panel.css');
  const jsPath = resolve(PANEL_DIR, 'panel.js');

  it('静态文件齐备且 HTML 严格遵守 PAGE_CSP（无内联脚本与 on* 事件属性）', () => {
    expect(existsSync(htmlPath)).toBe(true);
    expect(existsSync(cssPath)).toBe(true);
    expect(existsSync(jsPath)).toBe(true);

    const html = readFileSync(htmlPath, 'utf8');
    expect(html).toContain('href="./panel.css"');
    expect(html).toContain('src="./panel.js"');
    // 严格只允许 1 个外链 defer 脚本标签且不含任何内联脚本文本
    const lowerHtml = html.toLowerCase();
    const firstScriptIdx = lowerHtml.indexOf('<script');
    expect(firstScriptIdx).toBeGreaterThan(-1);
    expect(lowerHtml.indexOf('<script', firstScriptIdx + 1)).toBe(-1);
    const closeTagIdx = lowerHtml.indexOf('</script', firstScriptIdx);
    expect(closeTagIdx).toBeGreaterThan(firstScriptIdx);
    expect(html.slice(firstScriptIdx, closeTagIdx)).toBe('<script src="./panel.js" defer>');
    // 不允许内联 on*= 事件处理器
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    // 不允许内联 <style>
    expect(lowerHtml).not.toContain('<style');
  });

  it('CSS 避开老 Android WebView 白屏特性（无 oklch / @layer / dvh / var(--)）', () => {
    const css = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toContain('oklch(');
    expect(css).not.toContain('@layer');
    expect(css).not.toMatch(/\d+dvh\b/);
    expect(css).not.toMatch(/var\(--/);
    // R16：屏幕上的字不小于 12px
    for (const m of css.matchAll(/font-size:\s*([\d.]+)px/g)) {
      expect(Number(m[1])).toBeGreaterThanOrEqual(12);
    }
  });

  it('JS 严格使用 ES5 语法，可在旧 Android WebView 解析并暴露原生静默热刷钩子', () => {
    const js = readFileSync(jsPath, 'utf8');
    // 剔除注释与字符串后核对无 ES6+ 致命语法（箭头函数、const/let、可选链、模板字符串、async/await、class）
    const stripped = js
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/'(?:\\.|[^'\\])*'/g, "''")
      .replace(/"(?:\\.|[^"\\])*"/g, '""');

    expect(stripped).not.toContain('=>');
    expect(stripped).not.toMatch(/\b(const|let|class|async|await)\b/);
    expect(stripped).not.toContain('?.');
    expect(stripped).not.toContain('`');
    expect(() => new Function(js)).not.toThrow();

    // 核对必要桥接标记与空闲检查函数
    expect(js).toContain('__TANGQI_ROOM_PANEL_WEB__');
    expect(js).toContain('__tangqiPanelBusy');
    expect(js).toContain('__onNativeCardScanned');
    expect(js).toContain('__tangqiApplyConfig');
    expect(js).toContain('syncDeviceCookie');
    // 显式按 UTC+8 门店时区显示时钟，不调用本机时区 toLocaleTimeString
    expect(js).toContain('getUTCHours');
    expect(js).not.toContain('toLocaleTimeString');
  });

  it('在最小 DOM 沙箱中精准按形参数量调用原生桥接，并优先共享原生 PendingOpStore', () => {
    const js = readFileSync(jsPath, 'utf8');
    const storage = new Map<string, string>();
    const nativeStore = new Map<string, string>();
    const bridgeArities: Array<{ name: string; argc: number }> = [];
    const makeEl = () => ({
      textContent: '',
      className: '',
      value: '',
      disabled: false,
      firstChild: null,
      children: [] as unknown[],
      appendChild(child: unknown) {
        this.children.push(child);
        return child;
      },
      removeChild() {},
      addEventListener() {},
    });
    const elements = new Map<string, ReturnType<typeof makeEl>>();
    for (const id of [
      'room-title',
      'offline-pill',
      'server-clock',
      'btn-refresh',
      'btn-back',
      'pending-banner',
      'pending-text',
      'btn-pending-retry',
      'notice-bar',
      'body-container',
      'modal-backdrop',
      'modal-title',
      'modal-body',
      'modal-actions',
    ]) {
      elements.set(id, makeEl());
    }

    const fakeDoc = {
      activeElement: null as { tagName: string } | null,
      getElementById(id: string) {
        return elements.get(id) ?? makeEl();
      },
      createElement() {
        return makeEl();
      },
    };
    const fakeWin: Record<string, unknown> = {
      location: { origin: 'https://sys.yuzusystem.xyz', protocol: 'https:', host: 'sys.yuzusystem.xyz' },
      localStorage: {
        getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
        setItem: (k: string, v: string) => {
          storage.set(k, String(v));
        },
        removeItem: (k: string) => {
          storage.delete(k);
        },
      },
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      TangqiNative: {
        getPanelConfigJson: function () {
          bridgeArities.push({ name: 'getPanelConfigJson', argc: arguments.length });
          return JSON.stringify({ callButtonLabel: '呼叫康美', remindMinutes: 5, cloudVersion: '8.5.295', configVersion: '2026-12-31.1' });
        },
        setWebUndoOrPending: function (_busy: boolean) {
          bridgeArities.push({ name: 'setWebUndoOrPending', argc: arguments.length });
        },
        syncDeviceCookie: function () {
          bridgeArities.push({ name: 'syncDeviceCookie', argc: arguments.length });
        },
        loadPendingOpJson: function (kind: string) {
          bridgeArities.push({ name: 'loadPendingOpJson', argc: arguments.length });
          return nativeStore.get(kind) ?? '';
        },
        savePendingOpJson: function (kind: string, key: string, path: string, bodyJson: string, summary: string) {
          bridgeArities.push({ name: 'savePendingOpJson', argc: arguments.length });
          const rec = JSON.stringify({ kind, key, origin: 'https://sys.yuzusystem.xyz', path, bodyJson, summary, createdAtMs: Date.now() });
          nativeStore.set(kind, rec);
          return rec;
        },
        clearPendingOpIfMatch: function (kind: string) {
          bridgeArities.push({ name: 'clearPendingOpIfMatch', argc: arguments.length });
          nativeStore.delete(kind);
          return true;
        },
      },
    };
    class FakeXHR {
      readyState = 0;
      status = 0;
      responseText = '';
      withCredentials = false;
      timeout = 0;
      open() {}
      setRequestHeader() {}
      send() {}
    }

    const ctx = vm.createContext({
      window: fakeWin,
      document: fakeDoc,
      XMLHttpRequest: FakeXHR,
      encodeURIComponent,
      Date,
      Math,
      JSON,
      String,
      parseInt,
      isNaN,
      Uint8Array,
    });
    vm.runInContext(js, ctx);

    expect(fakeWin.__TANGQI_ROOM_PANEL_WEB__).toBe('1');
    // 核对原生桥接调用参数个数严格匹配 Java 方法形参（严禁尾随 undefined 填满 4 个参数）
    expect(bridgeArities.find((c) => c.name === 'getPanelConfigJson')?.argc).toBe(0);
    expect(bridgeArities.find((c) => c.name === 'setWebUndoOrPending')?.argc).toBe(1);
    expect(bridgeArities.find((c) => c.name === 'loadPendingOpJson')?.argc).toBe(1);

    const isBusy = fakeWin.__tangqiPanelBusy as () => boolean;
    expect(typeof isBusy).toBe('function');
    // 初始空闲（无弹窗、无待确认、无聚焦输入）
    expect(isBusy()).toBe(false);
    // 输入框聚焦时应判定忙碌，阻止 60 秒静默热刷打断输入
    fakeDoc.activeElement = { tagName: 'INPUT' };
    expect(isBusy()).toBe(true);
    fakeDoc.activeElement = null;
    expect(isBusy()).toBe(false);
    // R15：原生共享 PendingOpStore 中伪造路径不得被接受
    nativeStore.set(
      'extend',
      JSON.stringify({
        kind: 'extend',
        key: '11111111-1111-4111-8111-111111111111',
        origin: 'https://sys.yuzusystem.xyz',
        path: '/api/admin/hack',
        bodyJson: JSON.stringify({ clientKey: '11111111-1111-4111-8111-111111111111' }),
      }),
    );
    expect(isBusy()).toBe(false);
    // 原生共享 PendingOpStore 中存在合法未确认加钟（例如从原生兜底切回或升级带入）时必须被网页识别并判定忙碌
    nativeStore.set(
      'extend',
      JSON.stringify({
        kind: 'extend',
        key: '11111111-1111-4111-8111-111111111111',
        origin: 'https://sys.yuzusystem.xyz',
        path: '/api/room-terminal/sessions/1/extend',
        bodyJson: JSON.stringify({ clientKey: '11111111-1111-4111-8111-111111111111', expectedTotal: 19800 }),
      }),
    );
    expect(isBusy()).toBe(true);
  });
});
