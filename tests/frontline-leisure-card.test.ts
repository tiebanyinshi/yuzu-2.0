// 新版休闲娱乐认刷卡（src/client/features/frontline/leisureDeskModel.ts，需求方 2026-12-01）：刷到的牌能不能开台、刷到以后交给哪一步。
// 认读卡器、去重、恢复框里的字是共用部件 deskCard.ts 的事（tests/frontline-deskcard.test.ts）。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import type { TagCardFound } from '../src/shared/frontdesk-risk';
import { leisureCardLookup, leisureCardProblem, leisureSwipePaused, leisureSwipeRoute } from '../src/client/features/frontline/leisureDeskModel';

const found = (over: Partial<TagCardFound> & { lockReason?: string | null } = {}): TagCardFound => ({
  found: true,
  cardUid: 'E2EC50001',
  tag: { id: 1, code: 'A8071', zone: 'male', kind: 'normal', vipLevel: null, locked: false, lockReason: over.lockReason ?? null, active: true } as TagCardFound['tag'],
  state: 'in_use',
  visit: { id: 9, visitNo: 'V20261201-0001' },
  ...over,
});

describe('休闲娱乐 · 刷到的牌能不能开台', () => {
  it('在店的客人：能用', () => {
    expect(leisureCardProblem(found())).toBeNull();
  });
  it('没发出去的空牌、停用、锁定：写原因', () => {
    expect(leisureCardProblem(found({ state: 'free', visit: null }))).toBe('手牌 A8071 没有在店的客人（还没发出去：先在发卡台接待发牌），不能开台');
    expect(leisureCardProblem(found({ state: 'inactive', visit: null }))).toBe('手牌 A8071 已停用，没有在店的客人，不能开台');
    expect(leisureCardProblem(found({ state: 'locked', visit: null, lockReason: '丢失' }))).toBe('手牌 A8071 已锁定（丢失），没有在店的客人，不能开台');
  });
});

describe('休闲娱乐 · 按芯片号查手牌（看岗位）', () => {
  const bound = async (uid: string) => ({ found: true, cardUid: uid, tag: found().tag, state: 'in_use', visit: found().visit }) as const;
  it('有前台「查看在店手牌」：照常查', async () => {
    await expect(leisureCardLookup(true, bound)('E2EC50001')).resolves.toMatchObject({ found: true });
  });
  it('没有：像牌号的当牌号（扫了印着牌号的码），芯片号写明是权限的事', async () => {
    const lookup = leisureCardLookup(false, bound);
    await expect(lookup('a8071')).resolves.toEqual({ found: false, cardUid: 'a8071' });
    await expect(lookup('E2EC50001')).rejects.toThrow('你的岗位查不了芯片号');
  });
});

describe('休闲娱乐 · 刷到一张牌交给哪一步', () => {
  it('没在做别的：等于敲了牌号回车', () => {
    expect(leisureSwipeRoute({ askTitle: null, askingTag: false, flowTag: null })).toEqual({ kind: 'swipe' });
  });
  it('正在问「刷客人的手牌」：填进去', () => {
    expect(leisureSwipeRoute({ askTitle: '开台 · NB03', askingTag: true, flowTag: null })).toEqual({ kind: 'fill' });
  });
  it('问别的（开哪一台、结束、撤单原因）：不读，提示是哪一步', () => {
    expect(leisureSwipeRoute({ askTitle: '撤单 · NB03 · 手牌 A8071', askingTag: false, flowTag: 'A8071' })).toEqual({ kind: 'busy', text: leisureSwipePaused('撤单 · NB03 · 手牌 A8071') });
    expect(leisureSwipePaused('开台 · 手牌 A8071')).toContain('正在「开台 · 手牌 A8071」这一步，刷卡没有读');
  });
  it('正在提交（没在问）：不读，等这一步做完', () => {
    expect(leisureSwipeRoute({ askTitle: null, askingTag: false, flowTag: 'A8071' })).toEqual({ kind: 'busy', text: '正在给手牌 A8071 开台或结束，刷卡没有读；等这一步做完再刷' });
  });
});
