import { describe, expect, it } from 'vitest';
import { FIRST, rowAt, settle, step } from '../src/client/features/frontline/deskRowPick';

// 清单里选中的是「那一条」，不是「第几行」（内测复盘，2027-01-01）：钟房待上钟、桌台菜品行、收银台历史账单共用
describe('工位清单选中哪一行', () => {
  it('还没选过是第一行；看到清单就认定它，前面再来新的也跟着它走', () => {
    expect(rowAt([11, 12], FIRST, 'none')).toBe(0);
    const p = settle([11, 12], FIRST, 'none');
    expect(p).toEqual({ key: 11, row: 0 });
    expect(rowAt([99, 11, 12], p, 'none')).toBe(1);
  });

  it('选中第二条时第一条被别处做掉：还是原来那一条，不滑到第三条', () => {
    const p = step([11, 12, 13], settle([11, 12, 13], FIRST, 'none'), 'none', 1);
    expect(p).toEqual({ key: 12, row: 1 });
    expect(rowAt([12, 13], p, 'none')).toBe(0);
    expect(settle([12, 13], p, 'none')).toEqual({ key: 12, row: 0 });
  });

  it('选中的那条自己走了：回车直接就做的清单谁也不选，↓ 到顶上来的那条、↑ 到它上面一条', () => {
    const p = { key: 12, row: 1 };
    const left = [11, 13, 14];
    expect(rowAt(left, p, 'none')).toBe(-1);
    expect(settle(left, p, 'none')).toBe(p);
    expect(step(left, p, 'none', 1)).toEqual({ key: 13, row: 1 });
    expect(step(left, p, 'none', -1)).toEqual({ key: 11, row: 0 });
  });

  it('回车只是打开、还会再问一句的清单：停在原来那一行，行数不够就停在最后一行', () => {
    expect(rowAt([11, 13], { key: 12, row: 1 }, 'stay')).toBe(1);
    expect(settle([11], { key: 12, row: 1 }, 'stay')).toEqual({ key: 11, row: 0 });
  });

  it('清单空了从头来：下一次有了又是第一行', () => {
    expect(rowAt([], { key: 12, row: 1 }, 'none')).toBe(-1);
    expect(settle([], { key: 12, row: 1 }, 'none')).toBe(FIRST);
    expect(step([], { key: 12, row: 1 }, 'none', 1)).toBe(FIRST);
  });

  it('刚办出来、清单里还没有的那条：见到以前谁也不选，见到了就是它', () => {
    const p = { key: 20, row: 0 };
    expect(rowAt([11, 12], settle([11, 12], p, 'none'), 'none')).toBe(-1);
    expect(settle([11, 20, 12], p, 'none')).toEqual({ key: 20, row: 1 });
  });

  it('到头了：平常停住，要绕的绕回去', () => {
    expect(step([11, 12], { key: 12, row: 1 }, 'none', 1)).toEqual({ key: 12, row: 1 });
    expect(step([11, 12], { key: 12, row: 1 }, 'none', 1, true)).toEqual({ key: 11, row: 0 });
    expect(step([11, 12], { key: 11, row: 0 }, 'none', -1, true)).toEqual({ key: 12, row: 1 });
  });
});
