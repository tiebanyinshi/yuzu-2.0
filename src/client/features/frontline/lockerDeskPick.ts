import { useState } from 'react';
import { useRowPick } from './deskRowPick';

/**
 * 柜况选中哪一个柜（衣柜、手机柜各一份；内测复盘，2027-01-01）：记的是柜号。别处把它发出去、放掉了，自己锁了、报修了，
 * 它就离开筛着的清单，这时谁也不选，要人再选一次——原来悄悄换成清单里第一个，接着按 F5、回车、刷万能卡就开到别的客人的柜上。
 * 自己换区、换筛选的从第一个重新来：set(null)
 */
export function useLockerPick(keys: readonly string[]) {
  const [scope, setScope] = useState(0);
  const at = useRowPick(keys, { scope, gone: 'none' });
  return {
    /** 第几个；没选中为 -1 */
    row: at.row,
    pick: at.pick,
    move: at.move,
    set: (key: string | null) => (key === null ? setScope((n) => n + 1) : at.pickKey(key)),
  };
}
/** 选中的柜离开了清单，还没再选就按了键 */
export const PICK_AGAIN = ['刚才选中的柜子已经不在这份清单里了', '用方向键选好再按一次，或输柜号找它'] as const;
