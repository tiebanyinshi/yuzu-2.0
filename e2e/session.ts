// 用例里换账号：先离开页面，再用接口退出（docs/VERIFICATION.md 第 6 节 2026-12-20）。
// 留在原页面的话，它晚到的请求吃到 401，AuthGate 把页面换到 /login 并记下「登录后回到原页」；接着 goto('/login') 是同一个地址、
// 等于刷新，那份记录还在，下一个账号登录后被送回上一个账号停留的页面，等不到自己的落点。
// approvals、contracts 在 main 4d3ecc1 的全量 CI 上碰到过、各自修了；warehouses 在 #894 的全量 CI 上又碰到，于是收成这一个函数，
// 用例里不再直接调退出接口（npm run check:code 第 11 条）。
import type { Page } from '@playwright/test';

export async function logoutByApi(page: Page): Promise<void> {
  await page.goto('about:blank');
  await page.request.post('/api/auth/logout');
}
