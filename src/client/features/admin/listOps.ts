// 清单、勾选、钟点的小算法，几张后台页共用。

/** 第 i 个与前面（-1）或后面（1）那个换一下位置 */
export function swapped<T>(list: readonly T[], i: number, d: -1 | 1): T[] {
  const next = [...list];
  [next[i], next[i + d]] = [next[i + d]!, next[i]!];
  return next;
}

/** 勾上的集合里点一下某一个：原来有就去掉，没有就加上 */
export function flipped<T>(picked: ReadonlySet<T>, id: T): Set<T> {
  const next = new Set(picked);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** 把几个都勾上（on）或都去掉 */
export function marked<T>(picked: ReadonlySet<T>, ids: readonly T[], on: boolean): Set<T> {
  const next = new Set(picked);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** 时间框里的「14:05」→ 一天里的第几分钟；空着、没填完是 NaN（保存前由各页拦下） */
export function timeInputMinute(v: string): number {
  const [h, m] = v.split(':').map(Number);
  return Number.isInteger(h) && Number.isInteger(m) ? h! * 60 + m! : NaN;
}

/** 手填的「14:05」→ 一天里的第几分钟；格式不对、没有这个钟点的是 null */
export function clockMinute(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2])];
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}
