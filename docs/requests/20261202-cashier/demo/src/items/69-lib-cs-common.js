/* 收银台每个屏幕都看得到的改动：卡片和页面块都调这里 */

/** I04：底部 F 键栏的「打单」改「打单并锁单」（按钮形状、键位不变）。收银台的快照里都有这一栏 */
function csF9(k, tag) {
  const bar = k.tid('fkey-bar'); if (!bar) return null;
  const b = [...bar.querySelectorAll('button')].find((x) => (x.textContent || '').includes('打单'));
  if (!b) return null;
  k.swapText(b, '打单', '打单并锁单');
  b.setAttribute('data-testid', 'fkey-print-lock');
  k.mark(b.parentElement, tag);
  return b;
}
