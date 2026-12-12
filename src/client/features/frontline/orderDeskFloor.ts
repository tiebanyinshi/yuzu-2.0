// 点单页的「本机楼层」（店主 2026-12-12 RS2，docs/DINING_ROOM_SETS.md 第 3.2 节）：
//   · 记在这台机器上（不分账号：二楼的收银机谁登录都是二楼），按门店分（能进几家店的账号换店后各是各的）；
//   · 只管还没选桌、或点给手牌 / 房号时列哪一层的菜；选了桌照桌所在的分区列（跟着桌走）。不改下单规则，服务端照旧按桌核对；
//   · 本机存不了（无痕窗口、存储关了）就当没选：列全部楼层，不报错。

import { useEffect, useState } from 'react';

const keyOf = (storeId: number) => `yuzu.orderDesk.floor.${storeId}`;

function read(storeId: number): number | null {
  try {
    const raw = localStorage.getItem(keyOf(storeId));
    const id = raw === null ? NaN : Number(raw);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

/** 本机楼层（分区编号；null 为全部楼层）与改它的办法 */
export function useDeviceFloor(storeId: number): [number | null, (id: number | null) => void] {
  const [floor, setFloor] = useState<number | null>(() => read(storeId));
  useEffect(() => setFloor(read(storeId)), [storeId]);
  const set = (id: number | null) => {
    try {
      if (id === null) localStorage.removeItem(keyOf(storeId));
      else localStorage.setItem(keyOf(storeId), String(id));
    } catch {
      // 存不了：这一次照样按选的列，下次打开回到全部楼层
    }
    setFloor(id);
  };
  return [floor, set];
}
