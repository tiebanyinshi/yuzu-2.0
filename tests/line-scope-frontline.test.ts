// 线范围检查认前端线（docs/FRONTLINE.md 第 2 节）：标题【前端线】或同名标签的 PR 只改前端线的页面、文档、用例与登记处；
// 不改服务端、共用规则、迁移、旧版页面与已有用例；主线改到前端线的目录只提醒。

import { describe, expect, it } from 'vitest';
// @ts-expect-error 检查脚本是 .mjs，没有类型声明
import { classifyFront, isFrontLinePr, isMpLinePr, isStaffLinePr, parseNameStatus, report } from '../scripts/check-line-scope.mjs';

const kind = (status: string, path: string, from?: string): string => classifyFront({ status, path, from }).kind;

describe('前端线的 PR', () => {
  it('按标题或标签认，不按分支（分支照旧是 claude/*）', () => {
    expect(isFrontLinePr({ title: '【前端线】8.3.0 收银台、发卡台、点单', labels: [] })).toBe(true);
    expect(isFrontLinePr({ title: '收银台', labels: ['前端线'] })).toBe(true);
    expect(isFrontLinePr({ title: '【主线】8.2.44', labels: ['主线'] })).toBe(false);
    expect(isFrontLinePr({ title: '【员工小程序线】x', labels: ['员工小程序线'] })).toBe(false);
    expect(isStaffLinePr({ title: '【前端线】x', labels: ['前端线'] })).toBe(false);
    expect(isMpLinePr({ branch: 'claude/x', title: '【前端线】x', labels: [] })).toBe(false);
  });

  it('自己的页面、文档、用例', () => {
    for (const p of [
      'src/client/features/frontline/CashierDesk.tsx',
      'src/client/features/frontline/parts/BillList.tsx',
      'docs/FRONTLINE.md',
      'docs/FRONTLINE_' + 'CASHIER.md',
      'docs/HANDOFF_FRONTLINE' + '1.md',
      'tests/frontline-cashier.test.ts',
      'e2e/frontline-cashier.spec.ts',
    ])
      expect(kind('A', p), p).toBe('free');
    expect(kind('R', 'src/client/features/frontline/b.tsx', 'src/client/features/frontline/a.tsx')).toBe('free');
  });

  it('登记处允许、列出来复核；不能删', () => {
    for (const p of [
      'src/client/App.tsx',
      'src/client/components/StoreRail.tsx',
      'src/client/components/storeNav.ts',
      'src/client/features/dining/DiningPage.tsx',
      'src/client/features/pay/ScanPay.tsx',
      'package.json',
      'package-lock.json',
      'CHANGELOG.md',
      'docs/ROADMAP.md',
      'docs/PENDING_DECISIONS.md',
      'docs/README.md',
    ])
      expect(kind('M', p), p).toBe('registry');
    expect(kind('D', 'src/client/App.tsx')).toBe('blocked');
  });

  it('服务端、共用规则、权限、迁移、旧版页面、已有用例、小程序线的文件一律拦下', () => {
    for (const p of [
      'src/server/modules/frontdesk/checkout.ts',
      'src/server/app.ts',
      'src/shared/permissions.ts',
      'src/shared/money.ts',
      'src/client/features/frontdesk/CashierPage.tsx',
      'src/client/features/frontdesk/pending.tsx',
      'src/client/features/dining/OrderTab.tsx',
      'src/client/lib/api.ts',
      'e2e/v8221-cashier.spec.ts',
      'tests/frontdesk.test.ts',
      'miniprogram/src/app.ts',
      'staff-miniprogram/src/app.ts',
      '.github/workflows/ci.yml',
    ])
      expect(kind('M', p), p).toBe('blocked');
    expect(kind('A', 'src/server/migrations/790_frontline_x.sql')).toBe('blocked');
    // 改名把旧版页面挪进前端线的目录也不行：两头都得是前端线的
    expect(kind('R', 'src/client/features/frontline/CashierPage.tsx', 'src/client/features/frontdesk/CashierPage.tsx')).toBe('blocked');
  });

  it('报告：前端线越界的不通过；主线改到前端线的只提醒', () => {
    const pr = { branch: 'claude/x', title: '【前端线】x', labels: [] };
    const bad = report(pr, parseNameStatus('A\tsrc/client/features/frontline/CashierDesk.tsx\nM\tsrc/server/modules/wallet.ts'));
    expect(bad.ok).toBe(false);
    expect(bad.text).toContain('前端线的 PR 改了 1 个不该改的文件');
    const good = report(pr, parseNameStatus('A\tsrc/client/features/frontline/CashierDesk.tsx\nM\tsrc/client/App.tsx\nM\tpackage.json'));
    expect(good.ok).toBe(true);
    expect(good.text).toContain('登记处');
    const mainline = report({ branch: 'claude/y', title: '【主线】y', labels: [] }, parseNameStatus('M\tsrc/client/features/frontline/CashierDesk.tsx'));
    expect(mainline.ok).toBe(true);
    expect(mainline.text).toContain('前端线的文件');
  });

  it('报告写明能不能自己合并：只动自己的文件与变更记录、排期、索引的能；动到路由、侧栏、版本号、待确认的要主线合（docs/FRONTLINE.md 第 3 节）', () => {
    const pr = { branch: 'claude/x', title: '【前端线】x', labels: ['前端线'] };
    const self = report(
      pr,
      parseNameStatus(
        'M\tsrc/client/features/frontline/CashierDeskPage.tsx\nM\tdocs/FRONTLINE_' + 'CASHIER.md\nM\te2e/frontline-cashier.spec.ts\nM\tCHANGELOG.md\nM\tdocs/ROADMAP.md\nM\tdocs/README.md',
      ),
    );
    expect(self.ok).toBe(true);
    expect(self.text).toContain('前端线可以自己合并');
    for (const p of [
      'src/client/App.tsx',
      'src/client/components/StoreRail.tsx',
      'src/client/components/storeNav.ts',
      'src/client/features/dining/DiningPage.tsx',
      'src/client/features/pay/ScanPay.tsx',
      'package.json',
      'package-lock.json',
      'docs/PENDING_DECISIONS.md',
    ]) {
      const r = report(pr, parseNameStatus(`M\tsrc/client/features/frontline/CashierDeskPage.tsx\nM\tCHANGELOG.md\nM\t${p}`));
      expect(r.ok, p).toBe(true);
      expect(r.text, p).toContain('要主线合并');
      expect(r.text, p).toContain(p);
      expect(r.text, p).not.toContain('前端线可以自己合并');
    }
    // 越界的不通过，也不写能不能自己合
    const bad = report(pr, parseNameStatus('M\tsrc/client/features/frontline/CashierDeskPage.tsx\nM\tsrc/shared/money.ts'));
    expect(bad.ok).toBe(false);
    expect(bad.text).not.toContain('自己合并');
  });
});
