// 店主 2026-12-20：收银台分「下单」（出单）与「补单」（不出单）两个入口。命令表两条都在、叫法分得开；
// 原「买角」的叫法敲到下单（买角原来就出单），这台电脑上放在外面的「买角」换成「下单」、留在原位；
// 「补录纸质单」挪出「加东西」、改叫「断网补录」，只有能补录的账号看得到。秒级，不连数据库。
import { expect } from 'vitest';
import { test } from './steps';
import { normalizeQuery } from '../src/shared/pinyin-initials';
import { CMDS, cmdHit, cmdsFor } from '../src/client/features/frontline/cashierDeskModel';
import { CMD_GROUPS, CMD_HINTS } from '../src/client/features/frontline/CashierDeskAllCmds';
import { checkoutCmdStop, savedPins } from '../src/client/features/frontline/cashierDeskQuickbar';

const hits = (q: string) => CMDS.filter((c) => cmdHit(c, q, normalizeQuery(q))).map((c) => c.id);

test('收银台的下单与补单命令', async ({ step }) => {
  await step('两条都在，名字不同，「全部功能」里放在一组、各有一句说明写明出不出单', () => {
    expect(CMDS.find((c) => c.id === 'order')?.name).toBe('下单');
    expect(CMDS.find((c) => c.id === 'add')?.name).toBe('补单');
    expect(CMDS.some((c) => c.id === 'buy')).toBe(false);
    const group = CMD_GROUPS.find((g) => g.ids.includes('order'));
    expect(group?.ids).toContain('add');
    expect(CMD_HINTS.order).toMatch(/出厨房单/);
    expect(CMD_HINTS.add).toMatch(/不出单/);
  });

  await step('敲「买角」「xd」到下单，敲「补单」「加项目」到补单，不会互相串', () => {
    expect(hits('买角')).toEqual(['order']);
    expect(hits('xd')).toContain('order');
    expect(hits('xd')).not.toContain('add');
    expect(hits('补单')).toEqual(['add']);
    expect(hits('加项目')).toEqual(['add']);
  });

  await step('「加东西」只剩下单、补单；断网补录在「查和其他」，旧叫法敲得到，没有补录权限的账号看不到', () => {
    expect(CMD_GROUPS.find((g) => g.title === '加东西')?.ids).toEqual(['order', 'add']);
    expect(CMD_GROUPS.find((g) => g.title === '查和其他')?.ids).toContain('backfill');
    expect(CMDS.find((c) => c.id === 'backfill')?.name).toBe('断网补录');
    expect(hits('补录纸质单')).toEqual(['backfill']);
    expect(hits('dwbl')).toEqual(['backfill']);
    expect(hits('补单')).not.toContain('backfill');
    expect(cmdsFor((p) => p === 'frontdesk.backfill').some((c) => c.id === 'backfill')).toBe(true);
    const clerk = cmdsFor(() => false);
    expect(clerk.some((c) => c.id === 'backfill')).toBe(false);
    expect(clerk).toHaveLength(CMDS.length - 1);
  });

  await step('没有结账权限的岗位（男宾、女宾、娱乐、餐饮、保健部）从客人卡进收银台：减免、代付、团购券这些一按就说清楚，不等值班经理输完密码才报没权限', () => {
    const guestPost = (p: string) => p === 'frontdesk.operate' || p === 'frontdesk.read';
    for (const id of ['discount', 'reduce', 'comp', 'price', 'proxy', 'coupon', 'single', 'leave'])
      expect(checkoutCmdStop(id, guestPost)?.title).toBe(`这个账号不能办「${CMDS.find((c) => c.id === id)!.name}」`);
    // 挂账、备注、换手牌、改票种、会员这些照旧能办，F12 有它自己的那一句；有结账权限的一样都不拦
    for (const id of ['order', 'add', 'note', 'swap', 'ticket', 'member', 'away', 'prepay', 'void', 'checkout']) expect(checkoutCmdStop(id, guestPost)).toBeNull();
    for (const c of CMDS) expect(checkoutCmdStop(c.id, () => true)).toBeNull();
  });

  await step('这台电脑存的快捷栏：买角换成下单、位置不变；没有的命令、重复的去掉；存坏了用默认', () => {
    expect(savedPins(['checkout', 'buy', 'add'])).toEqual(['checkout', 'order', 'add']);
    expect(savedPins(['buy', 'order', 'nope'])).toEqual(['order']);
    expect(savedPins('坏了')).toBeNull();
    expect(savedPins([1, 2])).toBeNull();
  });
});
