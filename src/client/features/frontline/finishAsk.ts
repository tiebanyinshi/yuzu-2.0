/**
 * 提前下钟先问一句，手动下钟的三处共用：康美养生房间里的「上钟 / 下钟」（roomDeskClock.ts）、「没有房间的钟」（roomDeskLoose.tsx）、泡池的回车 / F5（PoolDeskPage.tsx）。
 *
 * 技师部 2026-12-08 需求二、PENDING_DECISIONS.md JB6「下钟二次确认 默认开」：上钟、下钟是同一个键，刚上钟再点一下钟就结束了，
 * 接口没有撤回，只能退项目重开（试营业前排查，2026-12-31：还剩 139 分钟也不问）。
 * 还没到计划下钟时刻的，写清做了几分钟、还剩几分钟，确认了才下；到钟、超时的是正常下钟，照旧一下就下，不多问。
 * 后台「钟房规则」里按门店关掉这一问（JB6 的后半句）与短时长写原因（JB7）还没开发，这里不管。
 */
import type { AskOpt, useAsk } from './deskKit';

/** 问句刚出来就跟着的第二下是连按，不是看过以后答的（JB8） */
const DOUBLE_PRESS_MS = 300;
type Clock = { techNo: string; techName: string; itemName: string; startedAt: string | null; plannedEnd: string | null };

/** 要问的那一句；到钟、超时的不用问（null）。where 写哪间房、哪张手牌 */
export function earlyFinishAsk(s: Clock, now: number, where: string): { title: string; prompt: string; options: AskOpt[] } | null {
  const left = s.plannedEnd ? Math.ceil((Date.parse(s.plannedEnd) - now) / 60_000) : null;
  if (left !== null && left <= 0) return null;
  const done = s.startedAt ? `才做了 ${Math.max(0, Math.floor((now - Date.parse(s.startedAt)) / 60_000))} 分钟` : '';
  return {
    title: `提前下钟？${s.techNo} 号 ${s.techName}`,
    prompt: `${where} · ${s.itemName}：${[left === null ? '' : `还剩 ${left} 分钟`, done].filter(Boolean).join('，')}。下了钟计时就停、不能接着做`,
    options: [
      { label: '确认下钟', sub: left === null ? '现在结束' : `还剩 ${left} 分钟就结束`, value: 'go' },
      { label: '先不下', sub: '接着做，计时不断', value: 'no' },
    ],
  };
}

/** 能不能下：到钟的直接能；没到钟的问过、确认了才能。confirmDigit：刷卡打进来的一串数字不会把「1」按下去 */
export async function confirmEarlyFinish(kit: Pick<ReturnType<typeof useAsk>, 'askFor'>, s: Clock, now: number, where: string, clock = () => performance.now()): Promise<boolean> {
  const q = earlyFinishAsk(s, now, where);
  if (!q) return true;
  for (;;) {
    const at = clock();
    if ((await kit.askFor({ ...q, confirmDigit: true })) !== 'go') return false;
    if (clock() - at >= DOUBLE_PRESS_MS) return true;
  }
}
