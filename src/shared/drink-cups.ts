/**
 * 水吧的饮品一杯一行（需求方 2026-11-30 定，页面下单时自己拆）：几杯就拆成几行，以后撤一杯只撤这一杯。
 * 水吧赠饮和团队套餐也都是一行抵一次：两杯并成一行，赠了其中一杯，剩下那杯就抵不到套餐，照价多收（试营业前排查，2026-12-31）。
 * 点单页、吧台用 `dishOrderKit.ts` 的 splitDrinks（菜篮的行带键）；收银台加项、房态点单、平板点餐用这一份（行按下标挂加料）。
 * 加料、带加料的、称重的不拆；拆完超过一单的行数上限时整单照原样，不让客人为这件事下不了单。
 */
export function cupLines<L extends { quantity: number; addonOf?: number; weight?: number }>(lines: readonly L[], isCup: (l: L) => boolean, max = 30): L[] {
  const hosts = new Set(lines.flatMap((l) => (l.addonOf === undefined ? [] : [l.addonOf])));
  const startOf: number[] = [];
  const out: L[] = [];
  lines.forEach((l, i) => {
    startOf.push(out.length);
    const split = l.quantity > 1 && l.addonOf === undefined && !l.weight && !hosts.has(i) && isCup(l);
    if (!split) return out.push(l);
    for (let n = 0; n < l.quantity; n++) out.push({ ...l, quantity: 1 });
  });
  if (out.length > max) return [...lines];
  return out.map((l) => (l.addonOf === undefined ? l : { ...l, addonOf: startOf[l.addonOf]! }));
}
