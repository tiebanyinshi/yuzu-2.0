// 门店 Web 同时恢复时，先放行收款和原单核对，再到其他工作台，最后是客屏。
// 只看当前路径和本页是否有待确认，不按账号权限分类，不保留业务信息。
const priorityPages = new Set([
  '/crm',
  '/crm/cashier',
  '/crm/frontdesk',
  '/crm/dining/tables',
  '/crm/shift',
  '/crm/ledger',
  '/crm/settlement',
  '/crm/new/cashier',
  '/crm/new/frontdesk',
  '/crm/new/tables',
]);
const screenPages = new Set(['/crm/guide', '/crm/announcer', '/crm/tech-board', '/crm/new/screens', '/guide/screen', '/emenu', '/netcafe/seat', '/canteen-terminal']);

export function reconnectDelay(path: string, pending: boolean): number {
  const random = Math.random();
  const page = path.replace(/\/+$/, '');
  if (pending || priorityPages.has(page) || page.startsWith('/crm/settlement/') || /^\/print\/(checkout|prebill|refund|member-refund|prepay|shift|settlement)\//.test(page))
    return Math.round(2000 * random);
  if (screenPages.has(page) || /^\/(guest-massage|seat-screen|room-terminal|q)(\/|$)/.test(page)) return 5100 + Math.round(1400 * random);
  return 2200 + Math.round(2700 * random);
}
