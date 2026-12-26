// 差评公示迁至 WCP 应用工作台（KF20–KF24，迁移 968）：纯单元测试，不依赖数据库。
// 核对：
//   · csReview.manage 默认权限严格收敛为店主（owner）、店总（store_manager）、总经办（gmo）、大客户部负责人（vip.lead）与员工（vip.staff）；
//   · 客服部与其他普通部门默认不含 csReview.manage，普通员工不进 WCP 应用工作台；
//   · WCP 应用工作台注册（ADMIN_SECTIONS.csReviews / apps / standalone）；
//   · 应用总开关默认值与归一化（normalizeCsReviewSettings）；
//   · 「结果待确认」csOpLabel 兼容多部门 deptKeys 与旧单部门 deptKey。

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect } from 'vitest';
import { test } from './steps';
import { ADMIN_GROUPS, ADMIN_SECTIONS, ADMIN_STANDALONE_SECTIONS, adminSectionOfPath, boardOfSection, visibleAdminSections } from '../src/shared/admin';
import { canMoveStatus, CS_MAX_DEPTS, CS_MAX_OWNER, CS_MAX_OWNERS, DEFAULT_CS_REVIEW_SETTINGS, normalizeCsReviewSettings } from '../src/shared/cs-reviews';
import { ALL_PERMISSIONS, PERMISSIONS, permissionsOf, type Permission } from '../src/shared/permissions';
import { hasAllPermissions, POSITIONS, positionDefaults } from '../src/shared/positions';
import { csOpLabel } from '../src/client/features/cs-reviews/csApi';

const canOf = (perms: readonly Permission[]) => (p: Permission) => perms.includes(p);

test('差评公示 WCP 权限边界与收敛（KF22）', async ({ step }) => {
  await step('csReview.manage 默认只给店主、店总、总经办、大客户部负责人与员工（及超级管理员）', () => {
    expect(PERMISSIONS['csReview.manage'].roles).toEqual(['owner', 'store_manager']);
    const allowedNonSuper = POSITIONS.filter((p) => !hasAllPermissions(p.key) && positionDefaults(p.key, ALL_PERMISSIONS).includes('csReview.manage'))
      .map((p) => p.key)
      .sort();
    expect(allowedNonSuper).toEqual(['gmo', 'vip.lead', 'vip.staff']);
    // 超级管理员（总裁、技术支持部）照旧全权限
    expect(permissionsOf({ role: 'owner', position: 'president' })).toContain('csReview.manage');
    expect(permissionsOf({ role: 'backoffice', position: 'tech.lead' })).toContain('csReview.manage');
    // 老账号：店总有，值班经理/前台店员没有
    expect(permissionsOf({ role: 'store_manager', position: null })).toContain('csReview.manage');
    expect(permissionsOf({ role: 'duty_manager', position: null })).not.toContain('csReview.manage');
    expect(permissionsOf({ role: 'clerk', position: null })).not.toContain('csReview.manage');
    // 客服部与其他普通部门默认不含管理权
    expect(positionDefaults('cs.lead', ALL_PERMISSIONS)).not.toContain('csReview.manage');
    expect(positionDefaults('cs.staff', ALL_PERMISSIONS)).not.toContain('csReview.manage');
    expect(positionDefaults('front.lead', ALL_PERMISSIONS)).not.toContain('csReview.manage');
  });
  await step('WCP 应用工作台注册与隔离：大客户部员工可见应用工作台与差评公示，普通员工进不了应用工作台', () => {
    expect(ADMIN_SECTIONS.csReviews).toEqual({
      path: '/admin/cs-reviews',
      label: '差评公示',
      perms: ['csReview.manage'],
    });
    expect(ADMIN_SECTIONS.apps.perms).toContain('csReview.manage');
    expect(ADMIN_SECTIONS.apps.perms).not.toContain('guide.view');
    expect(ADMIN_GROUPS.find((g) => g.key === 'apps')!.items).toContain('csReviews');
    expect(ADMIN_STANDALONE_SECTIONS).toContain('csReviews');
    expect(boardOfSection('csReviews')).toBe('wcp');
    expect(adminSectionOfPath('/admin/cs-reviews')).toBe('csReviews');
    expect(adminSectionOfPath('/admin/cs-reviews/settings')).toBe('csReviews');

    // 大客户部员工（无后台首页权限）可进应用工作台和差评公示
    const vipStaffPerms = positionDefaults('vip.staff', ALL_PERMISSIONS);
    expect(visibleAdminSections(canOf(vipStaffPerms), [])).toEqual(['apps', 'csReviews']);
    // 普通前厅员工进不了应用工作台和差评公示
    const frontStaffPerms = positionDefaults('front.staff', ALL_PERMISSIONS);
    expect(visibleAdminSections(canOf(frontStaffPerms), [])).not.toContain('apps');
    expect(visibleAdminSections(canOf(frontStaffPerms), [])).not.toContain('csReviews');
  });
});

test('差评公示应用开关与常量（KF20、KF21、KF23）', async ({ step }) => {
  await step('应用开关默认开启并安全归一化', () => {
    expect(DEFAULT_CS_REVIEW_SETTINGS).toEqual({ enabled: true });
    expect(normalizeCsReviewSettings(undefined)).toEqual({ enabled: true });
    expect(normalizeCsReviewSettings(null)).toEqual({ enabled: true });
    expect(normalizeCsReviewSettings({ enabled: false })).toEqual({ enabled: false });
    expect(normalizeCsReviewSettings({ enabled: true })).toEqual({ enabled: true });
    expect(CS_MAX_OWNER).toBe(200);
    expect(CS_MAX_DEPTS).toBeGreaterThanOrEqual(10);
    expect(CS_MAX_OWNERS).toBeGreaterThanOrEqual(10);
  });
  await step('csOpLabel 支持多部门 deptKeys 与旧单部门 deptKey', () => {
    const key = '11111111-1111-4111-8111-111111111111';
    expect(
      csOpLabel({
        key,
        method: 'POST',
        url: '/api/cs-reviews',
        body: { clientKey: key, occurredOn: '2026-12-15', deptKeys: ['front', 'kitchen'], content: '出菜慢且指引不清' },
      }),
    ).toBe('登记差评（2026-12-15 · 2个部门）：出菜慢且指引不清');
    expect(
      csOpLabel({
        key,
        method: 'POST',
        url: '/api/cs-reviews',
        body: { clientKey: key, occurredOn: '2026-12-15', deptKey: 'kitchen', content: '汤凉了' },
      }),
    ).toBe('登记差评（2026-12-15）：汤凉了');
    expect(
      csOpLabel({
        key,
        method: 'POST',
        url: '/api/cs-reviews',
        body: { clientKey: key, occurredOn: '2026-12-15', deptKeys: [], content: '没选部门' },
      }),
    ).toBeNull();
    expect(
      csOpLabel({
        key,
        method: 'POST',
        url: '/api/cs-reviews/12/edit',
        body: { clientKey: key, deptKeys: ['front'], content: '更正后的差评内容' },
      }),
    ).toBe('修改差评 #12：更正后的差评内容');
    expect(canMoveStatus('pending', 'closed')).toBe(true);
    expect(canMoveStatus('closed', 'closed')).toBe(true);
    expect(canMoveStatus('closed', 'pending')).toBe(false);
    expect(canMoveStatus('checking', 'pending')).toBe(false);
  });
});

test('CsImageUploader 图片删除入口不被 IconButton 的 relative 覆盖裁切', async ({ step }) => {
  const partsSource = readFileSync(resolve(import.meta.dirname, '../src/client/features/cs-reviews/csParts.tsx'), 'utf8');
  await step('CsImageUploader 提供删除图片模式、清空全部、完成与单张角标删除按钮，且不再把 absolute 传给内置 relative 的 IconButton', () => {
    expect(partsSource).not.toMatch(/<IconButton\b[^>]*\babsolute\b/);
    expect(partsSource).toContain('-delete-mode');
    expect(partsSource).toContain('-clear-all');
    expect(partsSource).toContain('-delete-done');
    expect(partsSource).toContain('-delete-item-');
    expect(partsSource).toContain('-remove-');
  });
});

test('跨页强制差评提醒覆盖全小程序所有页面与审计留痕登记', async ({ step }) => {
  await step('员工小程序全部注册页面均挂载 <nav-bar>，弹窗文案与「我已知晓」「立即回复」强制选项齐全', () => {
    const appJson = JSON.parse(readFileSync(resolve(import.meta.dirname, '../staff-miniprogram/src/app.json'), 'utf8')) as { pages: string[] };
    for (const p of appJson.pages) {
      const wxml = readFileSync(resolve(import.meta.dirname, `../staff-miniprogram/src/${p}.wxml`), 'utf8');
      expect(wxml, `${p} 缺少 <nav-bar>`).toContain('<nav-bar');
    }
    const navWxml = readFileSync(resolve(import.meta.dirname, '../staff-miniprogram/src/components/nav-bar/index.wxml'), 'utf8');
    expect(navWxml).toContain('提醒{{csAlert.myDeptNames}}有一条差评');
    expect(navWxml).toContain('我已知晓');
    expect(navWxml).toContain('立即回复');
    expect(navWxml).toContain('catchtap="onCsAlertNoop"');
    expect(navWxml).toContain('catchtouchmove="onCsAlertNoop"');
    const reviewWxml = readFileSync(resolve(import.meta.dirname, '../staff-miniprogram/src/pages/cs-review/index.wxml'), 'utf8');
    expect(reviewWxml).toContain('部门回复（必填）');
    expect(reviewWxml).toContain('勾选涉及部门员工');
  });
  await step('审计动作与审计页文案已登记 cs_review_seen 与 cs_review_edit', () => {
    const auditSrc = readFileSync(resolve(import.meta.dirname, '../src/server/lib/audit.ts'), 'utf8');
    const auditTabSrc = readFileSync(resolve(import.meta.dirname, '../src/client/features/admin/AuditTab.tsx'), 'utf8');
    expect(auditSrc).toContain("'cs_review_seen'");
    expect(auditSrc).toContain("'cs_review_edit'");
    expect(auditTabSrc).toContain('cs_review_seen:');
    expect(auditTabSrc).toContain('cs_review_edit:');
  });
});
