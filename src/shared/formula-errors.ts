// Excel、WPS 的公式算坏了，格子里存的是 #REF!、#N/A 这类字样（店主 2026-12-26：导入时要写明是公式坏了、怎么修，不能只说「价格不对」）。
// 整格就是这几个字样才算；另存成 CSV、粘贴成文字的也认得出。

const WHY: Record<string, string> = {
  '#REF!': '公式要取数的工作表或格子被删掉了',
  '#N/A': '公式没查到对应的内容',
  '#VALUE!': '公式里用错了内容，比如拿文字去算数',
  '#DIV/0!': '公式除以了 0 或空格子',
  '#NAME?': '公式里的函数或名称认不出',
  '#NUM!': '公式算出来的数超出了范围',
  '#NULL!': '公式引用的区域写错了',
  '#SPILL!': '公式的结果没有地方放',
  '#CALC!': '公式算不出结果',
};

/** 这一格是不是公式坏了：是就返回统一写法（#REF!），不是返回 null */
export function formulaError(text: string | null | undefined): string | null {
  const t = (text ?? '').normalize('NFKC').trim().toUpperCase();
  return Object.hasOwn(WHY, t) ? t : null;
}

/** 为什么坏，给店里人看的 */
export const formulaErrorWhy = (error: string) => WHY[error] ?? '公式算不出结果';
