/**
 * 卖实体卡（建档、发卡）收押金、还没开班时怎么走（试营业前排查，2026-12-31，front3-3）：先开班——开班那一块在表单最上面、
 * 光标先落在备用金框、回车就开班（与收银台结账同一个部件 ShiftGate focus）；开完光标落到还没填的那一格，接着卖卡。
 * 原来开班那一块在押金上面，刷完卡光标跳到收款方式，它被滚到标题栏后面，主按钮灰着也没写为什么
 */
export type CardSaleField = 'name' | 'phone' | 'card' | 'pay';

/** 开完班接着填哪一格：姓名、手机号（要填的）、卡号，按先后第一个空着的；都填了到收款方式 */
export function nextCardSaleField(v: { name: string; phone: string; phoneNeeded: boolean; cardNo: string }): CardSaleField {
  if (!v.name.trim()) return 'name';
  if (v.phoneNeeded && !v.phone.trim()) return 'phone';
  return v.cardNo.trim() ? 'pay' : 'card';
}

/** 主按钮灰着时写在按钮上的原因；null = 不拦（还在查班次的也不拦，服务端照样核对） */
export function cardShiftBlock(shift: { loading: boolean; ready: boolean; checkMessage: string | null }, action: '收押金' | '退押金'): string | null {
  if (shift.loading || shift.ready) return null;
  return shift.checkMessage ?? `先开班，再${action}`;
}
