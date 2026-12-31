// 新版收银台换到原地址之前补的（8.3.21，docs/FRONTLINE_MERGE.md）第三批里的纯逻辑（src/client/features/frontline/cashierDeskModel.ts）：
// ① 收、退押金之前的说明（depositBlock）：没有「前台挂账」权限、要求先开班而没开班（或还在查）时说清楚，能办是 null；
// ② 单项操作能不能做（lineOpBlock）：退项要「前台更正」或自己在规定分钟内挂的（餐饮另走退菜，不在这里拦），
//    赠送、打折、改价、恢复原价要结账权限；和 lineFixable 连起来按四种人核对；
// ③ 断网补录（原「补录纸质单」，店主 2026-12-20 整理命令表改名）、价目试算、自检在命令里，不占 F 键，「/」敲拼音首字母对得上。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import type { BillLine } from '../src/shared/frontdesk';
import { pinyinInitials } from '../src/shared/pinyin-initials';
import { CMDS, depositBlock, lineFixable, lineOpBlock } from '../src/client/features/frontline/cashierDeskModel';

test('depositBlock：收、退押金之前先说为什么办不了', async ({ step }) => {
  const open = { required: true, loading: false, ready: true };

  await step('有「前台挂账」、开着班：能办（null）', () => expect(depositBlock(true, open)).toBeNull());

  await step('这个账号开不了班（男宾、女宾、娱乐、餐饮、保健部）：说清楚谁能办，不写「当前班次加载失败，请到交班页重试」（那些岗位没有交班页）', () => {
    const none = { required: true, loading: false, ready: false, mayOpen: false, checkMessage: null };
    expect(depositBlock(true, none, '办外出')).toEqual({ title: '这个账号不能办外出', body: '要当班收银的同事办：请客人带手牌到收银台' });
    // 店里不要求先开班：谁有「前台挂账」谁就能办，同服务端
    expect(depositBlock(true, { ...none, required: false }, '办外出')).toBeNull();
  });
  await step('店里不要求先开班：没开班也能办', () => expect(depositBlock(true, { required: false, loading: false, ready: true })).toBeNull());

  await step('没有「前台挂账」权限：先说权限（不管开没开班）', () => {
    expect(depositBlock(false, open)?.title).toContain('不能收、退押金');
    expect(depositBlock(false, { required: true, loading: false, ready: false })?.title).toContain('不能收、退押金');
  });
  await step('要求先开班、还没开班：写还没开班和去哪开；还在查班次：叫稍等，不说没开班', () => {
    const no = depositBlock(true, { required: true, loading: false, ready: false });
    expect(no?.title).toBe('还没开班');
    expect(no?.body).toContain('开班');
    const failed = depositBlock(true, { required: true, loading: false, ready: false, checkMessage: '当前班次加载失败' });
    expect(failed?.title).toBe('当前班次加载失败');
    expect(failed?.body).toContain('重试');
    expect(depositBlock(true, { required: true, loading: true, ready: false })?.title).toContain('正在查班次');
  });
});

const T0 = Date.parse('2026-12-03T10:00:00Z');
const line = (over: Partial<BillLine> = {}): BillLine => ({ id: 1, status: 'active', postedById: 5, postedAt: new Date(T0).toISOString(), source: 'other', ...over }) as BillLine;

test('lineOpBlock：单项操作这一项此刻能不能做（同旧版灰着的「作废」「打折」）', async ({ step }) => {
  const selfMinutes = 15;
  /** 四种人：有「前台更正」的；自己挂、还在规定分钟内；自己挂、超过了；别人挂的 */
  const fixableFor = (staffId: number, minutesLater: number, canCorrect: boolean) => lineFixable(line(), { staffId, now: T0 + minutesLater * 60_000, selfMinutes, canCorrect });
  const voidBlock = (fixable: boolean, dining = false) => lineOpBlock('void', { dining, fixable, canDiscount: true, selfMinutes });

  await step('有「前台更正」：别人挂的、早挂的都能退', () => expect(voidBlock(fixableFor(9, 120, true))).toBeNull());

  await step('自己挂的、还在规定分钟内：能退', () => expect(voidBlock(fixableFor(5, 10, false))).toBeNull());

  await step('自己挂的、超过规定分钟：不能退，写几分钟、要谁来退', () => {
    const why = voidBlock(fixableFor(5, 16, false));
    expect(why).toContain('超过 15 分钟');
    expect(why).toContain('前台更正');
  });
  await step('别人挂的、没有「前台更正」：不能退', () => expect(voidBlock(fixableFor(9, 1, false))).toContain('不是你登记的'));

  await step('餐饮的菜：这里不拦（另走退菜，页面写去餐饮点单页）', () => expect(voidBlock(false, true)).toBeNull());

  await step('赠送、打折、改价、恢复原价要结账权限；退项不看结账权限', () => {
    const o = { dining: false, fixable: true, canDiscount: false, selfMinutes };
    for (const k of ['free', 'rate', 'price', 'restore'] as const) expect(lineOpBlock(k, o)).toContain('没有结账权限');
    expect(lineOpBlock('void', o)).toBeNull();
    for (const k of ['free', 'rate', 'price', 'restore'] as const) expect(lineOpBlock(k, { ...o, canDiscount: true })).toBeNull();
  });
  await step('房费那一行的「免房费」（需求 2）：同样要结账权限，提示说不能免房费', () => {
    const o = { dining: false, fixable: true, canDiscount: false, selfMinutes };
    expect(lineOpBlock('waive', o)).toBe('这个账号没有结账权限，不能免房费：请值班经理处理');
    expect(lineOpBlock('waive', { ...o, canDiscount: true })).toBeNull();
  });
});

describe('补的命令不改 demo 的 F 键位（第三批）', () => {
  it('断网补录、价目试算、自检在命令里，没有 F 键；「/」敲 dwbl、jmss、zj 对得上', () => {
    for (const [id, name, word] of [
      ['backfill', '断网补录', 'dwbl'],
      ['trial', '价目试算', 'jmss'],
      ['checks', '自检', 'zj'],
    ] as const) {
      expect(CMDS.find((c) => c.id === id)).toMatchObject({ name, key: '' });
      expect(pinyinInitials(name)).toBe(word);
    }
    // F9 照旧是打单（「F9 直接进收款」不改键位：进收款是 F12、打开手牌后回车、或带 ?resume=checkout 过来）
    expect(CMDS.find((c) => c.key === 'F9')?.id).toBe('print');
    expect(CMDS.find((c) => c.key === 'F12')?.id).toBe('checkout');
  });
});
