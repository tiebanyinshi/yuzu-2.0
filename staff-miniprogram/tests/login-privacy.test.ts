// 登录页的隐私同意（第 2 轮提审被驳回：「默认自动同意《用户服务协议》及《隐私政策》……不得默认强制用户同意」，2026-11-29）：
//   · 没有「同意并登录」「登录即同意」这类默认同意的字样，按钮只写「登录」；
//   · 「我已阅读并同意《用户隐私保护指引》」默认不勾，点书名号打开微信官方的指引；
//   · 带 agreePrivacyAuthorization 的按钮只在勾上以后出现；没勾时的按钮只提示先勾选（不发请求、不触发隐私授权），
//     登录的两个处理函数自己也先核对勾没勾。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = fileURLToPath(new URL('../src/pages/login/', import.meta.url));
const wxml = readFileSync(dir + 'index.wxml', 'utf8');
const ts = readFileSync(dir + 'index.ts', 'utf8');
const buttons = wxml.match(/<button\b[^>]*>[^<]*<\/button>/g) ?? [];

describe('登录页的隐私同意', () => {
  it('不再默认同意：没有「同意并登录」「登录即同意」', () => {
    expect(wxml).not.toContain('同意并登录');
    expect(wxml).not.toContain('登录即同意');
    expect(buttons.filter((b) => />登录<\/button>$/.test(b))).toHaveLength(2);
  });

  it('勾选框默认不勾，文字与书名号的指引都在', () => {
    expect(ts).toMatch(/privacyAgreed: false,/);
    expect(wxml).toContain('我已阅读并同意<text class="link-inline" catchtap="onPrivacy">《用户隐私保护指引》</text>');
    expect(wxml).toMatch(/bindtap="onTogglePrivacy" aria-role="checkbox" aria-checked="\{\{privacyAgreed\}\}"/);
    expect(ts).toContain('wx.openPrivacyContract(');
  });

  it('带隐私授权的按钮只在勾上以后出现；没勾时的按钮只提示', () => {
    const agree = buttons.filter((b) => b.includes('agreePrivacyAuthorization'));
    expect(agree.length).toBe(2);
    for (const b of agree) expect(b).toContain('wx:if="{{privacyAgreed}}"');
    const plain = buttons.filter((b) => b.includes('wx:else') && (b.includes('>登录<') || b.includes('微信一键登录')));
    expect(plain.length).toBe(2);
    for (const b of plain) {
      expect(b).toContain('bindtap="onNeedPrivacy"');
      expect(b).not.toContain('agreePrivacyAuthorization');
    }
  });

  it('登录、微信一键登录先核对勾没勾', () => {
    for (const fn of ['async onWechat() {', 'async onLogin() {']) {
      const body = ts.slice(ts.indexOf(fn), ts.indexOf(fn) + 200);
      expect(body, fn).toContain('if (!this.data.privacyAgreed) return this.onNeedPrivacy();');
    }
    expect(ts).toContain('请先阅读并勾选同意《用户隐私保护指引》');
  });
});
