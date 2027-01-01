// 「维护手牌池」（frontdesk.tags）的事，没有权限时页面怎么说（试营业前排查，2026-12-31）：报修 / 修好了、暂停 / 恢复、标为待修、
// 写卡、远程开手机柜都要这一项，出厂默认的前厅部负责人、总经办没有，页面却写「请值班经理用自己的账号来做」。
// 现在只写权限的名字和在哪里给，看不到按钮的也写一句。
import { readdirSync, readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect } from 'vitest';
import { test } from './steps';
import type { BoardTag } from '../src/shared/frontdesk';
import { PERMISSION_LABELS } from '../src/shared/permissions';
import type { SessionInfo } from '../src/shared/types';
import { SessionProvider } from '../src/client/lib/session';
import { CashierFaultReturnBox } from '../src/client/features/frontline/cashierDeskLockerFault';
import { buildFaultTagAsk } from '../src/client/features/frontline/issueDeskFault';
import { TAG_OP_LABELS, tagOpVerb, type TagOp } from '../src/client/features/frontline/lockerDeskModel';
import { LockerTriagePanel } from '../src/client/features/frontline/lockerDeskTriage';
import { ASK_TAGS, NEED_TAGS, TAG_POOL_NAME } from '../src/client/features/frontline/tagPoolAccess';

test('标待修、报修这些要「维护手牌池」：写权限的名字和在哪里给，不叫人去找其实也做不了的值班经理', async ({ step }) => {
  await step('名字就是后台「岗位权限」里的叫法', () => {
    expect(TAG_POOL_NAME).toBe('维护手牌池');
    expect(PERMISSION_LABELS['frontdesk.tags'].startsWith(TAG_POOL_NAME)).toBe(true);
    expect(NEED_TAGS).toBe('要「维护手牌池」权限');
    expect(ASK_TAGS).toContain('岗位权限');
  });
  await step('发卡台红牌那一问：没有这项权限的没有「标为待修」，写清请谁标；有的不多写', () => {
    const tag = { code: 'A8110', lockerFault: 'comm_fault' } as Pick<BoardTag, 'code' | 'lockerFault'>;
    expect(buildFaultTagAsk(tag, false).prompt).toContain(`标为待修${NEED_TAGS}`);
    expect(buildFaultTagAsk(tag, true).prompt).not.toContain(NEED_TAGS);
  });
  await step('红牌清池：没有这项权限的没有批量按钮，写清要什么、他还能做什么；有的照旧有按钮、没有这一句', () => {
    const tag = { id: 1, code: 'A8110', lockerFault: 'comm_fault' } as BoardTag;
    const groups = [{ groupKey: 'a', groupLabel: '男宾 A 区', items: [{ tag, fault: 'comm_fault', inUse: false }], idleCount: 1, inUseCount: 0 }];
    const html = (canTags: boolean, tab = 'off_shelf') =>
      renderToStaticMarkup(
        createElement(LockerTriagePanel, {
          storeName: '店',
          tab,
          groups,
          recovered: [],
          manualGroups: [{ key: 'male:A', tags: [tag] }],
          restoreResults: [],
          scans: [],
          canTags,
          busy: false,
        } as unknown as Parameters<typeof LockerTriagePanel>[0]),
      );
    expect(html(false)).toContain('data-testid="locker-triage-no-perm"');
    expect(html(false)).toContain(`标为待修、恢复上架${NEED_TAGS}`);
    expect(html(false)).not.toContain('triage-batch-repair');
    expect(html(true)).toContain('triage-batch-repair');
    expect(html(true)).not.toContain('locker-triage-no-perm');
    expect(html(false, 'manual')).not.toContain('triage-restore-male:A');
    expect(html(true, 'manual')).toContain('triage-restore-male:A');
  });
  await step('收银台结账后收回的故障牌：没有这项权限的写清只管放进待修盒、请谁标；有的给「顺手标为待修」', () => {
    const html = (permissions: string[]) => {
      const value = { permissions, store: { id: 1 }, staff: { id: 1, displayName: '前台' } } as unknown as SessionInfo;
      const items = [{ tagId: 1, code: 'A8110', fault: 'comm_fault', serviceStatus: 'normal' }] as Parameters<typeof CashierFaultReturnBox>[0]['items'];
      const box = createElement(CashierFaultReturnBox, { items });
      return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(SessionProvider, { value } as Parameters<typeof SessionProvider>[0], box)));
    };
    expect(html(['frontdesk.operate'])).toContain('data-testid="pay-done-repair-no-perm"');
    expect(html(['frontdesk.operate'])).toContain(`标为待修${NEED_TAGS}`);
    expect(html(['frontdesk.operate'])).not.toContain('pay-done-mark-repair-A8110');
    expect(html(['frontdesk.tags'])).toContain('pay-done-mark-repair-A8110');
    expect(html(['frontdesk.tags'])).not.toContain('pay-done-repair-no-perm');
  });
  await step('柜况、发卡台、收银台的源码里不再写「请值班经理用自己的账号」「（店长、值班经理）」', () => {
    const dir = new URL('../src/client/features/frontline/', import.meta.url);
    const bad = readdirSync(dir).filter((f) => f !== 'tagPoolAccess.ts' && /请值班经理用自己的账号|（店长、值班经理）/.test(readFileSync(new URL(f, dir), 'utf8')));
    expect(bad).toEqual([]);
  });
});

test('柜况办好、没办成的提示：「修好了」自己带「了」，拼成「X 了」「没 X」「还没 X」不多字（front3-2，原来写「A8181 修好了了」）', () => {
  const ops = Object.keys(TAG_OP_LABELS) as TagOp[];
  expect(ops.map((op) => `${tagOpVerb(op)}了`)).toEqual(['锁定了', '解锁了', '报修了', '修好了', '暂停使用了', '恢复使用了']);
  expect(`A8181 没${tagOpVerb('fixed')}`).toBe('A8181 没修好');
  // 页面上拼「了」「没」「还没」的几处都用这个词，不直接拿按钮上的名字拼
  const src = readFileSync(new URL('../src/client/features/frontline/LockerDeskPage.tsx', import.meta.url), 'utf8');
  expect(src).not.toMatch(/TAG_OP_LABELS\[[^\]]+\]\}了/);
  expect(src).not.toMatch(/没有?\$\{TAG_OP_LABELS/);
});
