// 数据自检（账目、库存、附件对不对得上，cli check、备份核验、后台的数据核对都用）里的一项：查出来不对的一条都没有才算过。

/** 逐处列出来的：bad 是不对的几处，show 说成一句话；通过时写 fine，不通过时用 sep 连起来 */
export const checkItem = <T>(key: string, label: string, bad: readonly T[], show: (x: T) => string, fine = '一致', sep = '、') => ({
  key,
  label,
  ok: bad.length === 0,
  detail: bad.length ? bad.map(show).join(sep) : fine,
});

/** 只数出来几条的：没过写 wrong，过了写 good */
export const countCheck = (label: string, bad: number, wrong: string, good: string) => ({ label, ok: bad === 0, detail: bad ? wrong : good });
