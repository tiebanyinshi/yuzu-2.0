// 「维护手牌池」（frontdesk.tags）的事，没有权限时页面怎么说（试营业前排查，2026-12-31）：报修 / 修好了、暂停 / 恢复、标为待修、
// 写卡、远程开手机柜都要这一项，出厂默认的前厅部负责人、总经办没有，页面却写「请值班经理用自己的账号来做」。
// 现在只写权限的名字和在哪里给，看不到按钮的也写一句。
import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect } from 'vitest';
import { test } from './steps';
import type { BoardTag } from '../src/shared/frontdesk';
import { PERMISSION_LABELS } from '../src/shared/permissions';
import { buildFaultTagAsk } from '../src/client/features/frontline/issueDeskFault';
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
    const html = (canTags: boolean) =>
      renderToStaticMarkup(
        createElement(LockerTriagePanel, { storeName: '店', tab: 'off_shelf', groups, recovered: [], scans: [], canTags, busy: false } as unknown as Parameters<typeof LockerTriagePanel>[0]),
      );
    expect(html(false)).toContain('data-testid="locker-triage-no-perm"');
    expect(html(false)).toContain(`标为待修、恢复上架${NEED_TAGS}`);
    expect(html(false)).not.toContain('triage-batch-repair');
    expect(html(true)).toContain('triage-batch-repair');
    expect(html(true)).not.toContain('locker-triage-no-perm');
  });
  await step('柜况、发卡台、收银台的源码里不再写「请值班经理用自己的账号」「（店长、值班经理）」', () => {
    const dir = new URL('../src/client/features/frontline/', import.meta.url);
    const bad = readdirSync(dir).filter((f) => f !== 'tagPoolAccess.ts' && /请值班经理用自己的账号|（店长、值班经理）/.test(readFileSync(new URL(f, dir), 'utf8')));
    expect(bad).toEqual([]);
  });
});
