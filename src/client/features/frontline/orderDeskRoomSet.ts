// 点单页（OrderDeskPage）的包房套餐拆分等叫（店主 2026-12-12 Word 第 6 条，RS4，docs/DINING_ROOM_SETS.md 第 5 节）：
//   · 下单前，菜篮里选中包房套餐按 F2：问整套等叫，还是单独等叫其中几道（敲序号）；单独等叫的随下单一起发（每一行的 holdParts）；
//   · 下单以后，点菜单里选中包房套餐按 F2：问整套等叫 / 起菜，还是其中一道等叫 / 起菜（POST /api/dining/parts/flags），马上生效；
//     桌台页 F8「这道菜的标记」里「套餐里的一道」也用这里的 askPart 选是哪一道。
// 问完在这里发请求、提示（页面只把结果放回菜篮、刷新点菜单）。
import type { KitchenPartStatus, MenuDish, PendingDish, PendingPart } from '@shared/dining';
import { api, errorMessage } from '../../lib/api';
import type { useToast } from '../../components/Toast';
import type { Ask } from './deskKit';

type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
type Toast = ReturnType<typeof useToast>;

export const PART_STATE_LABELS: Record<KitchenPartStatus, string> = { queued: '待做', cooking: '在做', done: '已出餐', cancelled: '已退' };

/** 菜篮里一行的「单独等叫」写给人看：「单独等叫 白切鸡、炒青菜」 */
export const holdPartsText = (d: MenuDish | null, ids: readonly number[] | undefined) =>
  ids?.length
    ? `单独等叫 ${
        (d?.combo ?? [])
          .filter((c) => ids.includes(c.itemId))
          .map((c) => c.name)
          .join('、') || `${ids.length} 道`
      }`
    : '';

/**
 * 下单前：包房套餐整套等叫，还是单独几道。返回改成的样子；取消为 null；序号敲错了返回要提示的话
 */
export async function askCartHold(askFor: AskFor, d: MenuDish, cur: { hold?: boolean; holdParts?: number[] }): Promise<{ hold: boolean; holdParts: number[] } | string | null> {
  const combo = d.combo ?? [];
  const pick = await askFor({
    title: '等叫',
    prompt: `「${d.name}」整套等叫，还是单独等叫其中几道？`,
    options: [
      { label: cur.hold ? '取消整套等叫' : '整套等叫', value: 'all' },
      { label: '单独等叫其中几道', sub: '其余的照常做', value: 'some' },
      ...(cur.holdParts?.length ? [{ label: '不单独等叫了', value: 'none' }] : []),
    ],
  });
  if (!pick) return null;
  if (pick === 'all') return { hold: !cur.hold, holdParts: cur.holdParts ?? [] };
  if (pick === 'none') return { hold: !!cur.hold, holdParts: [] };
  const raw = await askFor({
    title: '单独等叫',
    prompt: `敲要等叫的序号（空格隔开，空着回车 = 都不单独等叫）：${combo.map((c, i) => `${i + 1} ${c.name}`).join(' · ')}`,
    placeholder: '例如 2 3',
    fallback: '',
  });
  if (raw === null) return null;
  const nums = raw
    .trim()
    .split(/[\s,，、]+/)
    .filter(Boolean)
    .map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > combo.length)) return `序号敲 1 到 ${combo.length} 之间的数`;
  return { hold: !!cur.hold, holdParts: [...new Set(nums.map((n) => combo[n - 1]!.itemId))] };
}

type PartPick = { part: PendingPart } | { head: string } | { error: string } | null;

/**
 * 选套餐里的一道（还没开始做的；等叫中的也是待做）。head 是排在前面的几项（「整套等叫」）：连同它们不超过 9 项时列出来选，
 * 多了（包房套餐最多 20 道）先选「其中一道」再敲序号。取消为 null
 */
async function pickPart(askFor: AskFor, title: string, prompt: string, head: { label: string; value: string }[], parts: PendingPart[]): Promise<PartPick> {
  const list = parts.map((x) => ({ label: `${x.hold ? '起菜' : '等叫'}：${x.name}`, sub: x.hold ? '等叫中' : PART_STATE_LABELS[x.status], value: `part:${x.id}` }));
  const fits = head.length + parts.length <= 9;
  const options = fits ? [...head, ...list] : [...head, { label: '其中一道', sub: `${parts.length} 道能等叫 / 起菜`, value: 'one' }];
  const v = fits || head.length ? await askFor({ title, prompt, options }) : 'one';
  if (v === null) return null;
  if (v.startsWith('part:')) {
    const part = parts.find((x) => `part:${x.id}` === v);
    return part ? { part } : null;
  }
  if (v !== 'one') return { head: v };
  const raw = await askFor({ title, prompt: `敲序号：${parts.map((x, i) => `${i + 1} ${x.name}${x.hold ? '（等叫中）' : ''}`).join(' · ')}`, placeholder: '例如 3', fallback: '' });
  if (raw === null) return null;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 1 && n <= parts.length ? { part: parts[n - 1]! } : { error: `序号敲 1 到 ${parts.length} 之间的数` };
}

/**
 * 下单以后：整套等叫 / 起菜（'all'），还是其中一道（那一张子项单）。取消为 null；没有能标的、序号敲错了返回要提示的话
 */
export async function askSheetHold(askFor: AskFor, name: string, p: PendingDish): Promise<'all' | PendingPart | string | null> {
  const parts = (p.parts ?? []).filter((x) => x.status === 'queued');
  const whole = p.status === 'queued' || !!p.hold;
  if (!whole && !parts.length) return `「${name}」里的菜都开始做了，不能再等叫`;
  if (!parts.length) return 'all';
  const r = await pickPart(askFor, '等叫 / 起菜', `「${name}」整套，还是其中一道？`, whole ? [{ label: p.hold ? '整套起菜' : '整套等叫', value: 'all' }] : [], parts);
  if (!r) return null;
  return 'head' in r ? 'all' : 'error' in r ? r.error : r.part;
}

/** 桌台页 F8「这道菜的标记」选了「套餐里的一道」：选哪一道。取消为 null；没有能标的、序号敲错了返回要提示的话 */
export async function askPart(askFor: AskFor, name: string, p: PendingDish): Promise<PendingPart | string | null> {
  const parts = (p.parts ?? []).filter((x) => x.status === 'queued');
  if (!parts.length) return `「${name}」里的菜都开始做了，不能再等叫`;
  const r = await pickPart(askFor, '套餐里的一道 · 等叫 / 起菜', `「${name}」里哪一道？`, [], parts);
  if (!r || 'head' in r) return null;
  return 'error' in r ? r.error : r.part;
}

/** 菜篮里 F2（包房套餐）：问好了返回这一行要改的两样；取消、敲错了（已提示）为 null */
export async function cartHold(askFor: AskFor, toast: Toast, d: MenuDish, cur: { hold?: boolean; holdParts?: number[] }) {
  const r = await askCartHold(askFor, d, cur);
  if (typeof r === 'string') toast({ tone: 'error', title: r });
  if (!r || typeof r === 'string') return null;
  return { hold: r.hold, holdParts: r.holdParts.length ? r.holdParts : undefined };
}

/** 点菜单里 F2（有单独出的子项单的套餐）：选了其中一道的在这里标好（'done'）；选整套的交回页面照原来的标（'whole'）；取消为 'done' */
export async function sheetHold(askFor: AskFor, toast: Toast, name: string, p: PendingDish): Promise<'whole' | 'done'> {
  const pick = await askSheetHold(askFor, name, p);
  if (typeof pick === 'string') toast({ tone: 'info', title: pick });
  if (pick === 'all') return 'whole';
  if (!pick || typeof pick === 'string') return 'done';
  try {
    await api.post('/api/dining/parts/flags', { ids: [pick.id], hold: !pick.hold });
    toast({ tone: 'success', title: `「${name}」里的「${pick.name}」${pick.hold ? '起菜了' : '标上等叫'}` });
  } catch (e) {
    toast({ tone: 'error', title: pick.hold ? '没起菜' : '等叫没标上', body: errorMessage(e) });
  }
  return 'done';
}
