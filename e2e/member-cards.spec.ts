// v0.7.28 ⑦ 浏览器验收：会员实体卡。会员页「会员卡」发卡（读卡器按模拟键盘把卡号打进输入框、回车）→ 查找框刷卡找到这位会员 →
// 挂失 → 再刷这张卡：提醒已挂失、卡主是谁 → 补卡发新卡。依赖演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。可重复执行。
import { expect, test } from '@playwright/test';
import { ensureShift } from './shift';
import { loginToMain as login } from './portal';

const run = Date.now().toString(36).toUpperCase().slice(-6);

test('发卡 → 刷卡找会员 → 挂失后刷卡提醒 → 补卡', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '写数据的只在门店电脑尺寸执行一次');
  await login(page, 'linlan');
  // 8.1.15 起发卡按后台设的金额收押金（默认 20 元，现金）：收款要先开班
  await ensureShift(page);
  const phone = `199${String(Date.now()).slice(-8)}`;
  const created = await page.request.post('/api/members', { data: { name: `E2E 持卡 ${run}`, phone } });
  expect(created.ok(), await created.text()).toBe(true);
  const m = (await created.json()) as { id: number };
  const first = `C${run}01`;
  const second = `C${run}02`;

  // ① 发卡：读卡器按模拟键盘把卡号打进输入框、跟一个回车
  await page.goto(`/crm?m=${m.id}`);
  const box = page.getByTestId('member-cards');
  await expect(box).toContainText('还没有发实体卡');
  await box.getByTestId('member-card-issue-open').click();
  await page.getByTestId('member-card-no').pressSequentially(first.toLowerCase());
  await page.getByTestId('member-card-no').press('Enter');
  // 要收押金：刷完卡先停在收款方式上（原来直接提交，扫码付的押金也记成现金；试营业前排查，2026-12-31），选好再确认
  const rules = (await (await page.request.get('/api/auth/me')).json()) as { rules: { memberForm: { cardDeposit: number } } };
  const deposit = rules.rules.memberForm.cardDeposit;
  if (deposit > 0) {
    await expect(page.getByTestId('card-deposit-method')).toBeFocused();
    await expect(box.getByTestId(`member-card-${first}`)).toHaveCount(0);
    await page.getByTestId('card-deposit-method').selectOption('wechat');
    await page.getByTestId('member-card-issue-submit').click();
  }
  await expect(page.getByText('已发卡')).toBeVisible();
  await expect(box.getByTestId(`member-card-${first}`)).toHaveAttribute('data-status', 'active');
  // 押金押着（负债，不在储值余额里）；挂失不退、补卡沿用
  if (deposit > 0) await expect(box.getByTestId('member-card-deposit-held')).toContainText((deposit / 100).toFixed(2));

  // ② 查找框刷卡：找到这位会员
  const search = page.getByRole('searchbox', { name: '搜索会员' }).or(page.getByLabel('搜索会员'));
  // 限定在会员列表里：8.0.4 起列表上方「按标签筛选」下拉框的选项也是 option
  const results = page.getByRole('listbox', { name: '会员列表' }).getByRole('option');
  await search.first().fill(first);
  await expect(results.first()).toContainText(`E2E 持卡 ${run}`);
  await search.first().fill('');

  // ③ 挂失：写原因；之后刷这张卡查不到人，提醒已挂失与卡主
  await box.getByTestId(`member-card-lost-${first}`).click();
  await page.getByTestId('member-card-lost-reason').fill('客人来电说卡丢了');
  await page.getByTestId('member-card-lost-submit').click();
  await expect(box.getByTestId(`member-card-${first}`)).toHaveAttribute('data-status', 'lost');
  await search.first().fill(first);
  await expect(page.getByTestId('member-card-alert')).toContainText(`这张卡已挂失（卡主 E2E 持卡 ${run}`);
  await search.first().fill('');

  // ④ 补卡：发一张新卡；新卡刷卡找到这位会员
  await box.getByTestId('member-card-issue-open').click();
  await expect(page.getByRole('dialog')).toContainText('原卡已挂失');
  await page.getByTestId('member-card-no').fill(second);
  await page.getByTestId('member-card-issue-submit').click();
  await expect(page.getByText('已补卡')).toBeVisible();
  await expect(box.getByTestId(`member-card-${second}`)).toHaveAttribute('data-status', 'active');
  await search.first().fill(second);
  await expect(results.first()).toContainText(`E2E 持卡 ${run}`);
});

// 内测复盘（2027-01-01）：刷卡、手快输完马上回车，清单还是「最近到店」那一份，原来就打开了那里的第一位，接着充值、消费对着不相干的会员。只读
test('查找框空着刷会员卡、输手机号马上回车：不打开「最近到店」第一位，等结果回来打开刚输的那位；对上几位的不替人选', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '只在门店电脑尺寸跑一次');
  await login(page, 'linlan');
  type Row = { id: number; name: string; phone: string | null };
  const find = async (q: string) => (await (await page.request.get(`/api/members?q=${encodeURIComponent(q)}`)).json()) as Row[];
  const recent = await find('');
  const other = recent.slice(1).find((m) => /^1\d{10}$/.test(m.phone ?? ''))!;
  expect((await find(other.phone!)).map((m) => m.id)).toEqual([other.id]);

  const two = '内测复盘两位';
  await page.route(
    (u) => u.pathname === '/api/members' && !!u.searchParams.get('q'),
    async (route) => {
      await new Promise((r) => setTimeout(r, 500));
      if (new URL(route.request().url()).searchParams.get('q') === two) return route.fulfill({ json: recent.slice(0, 2) });
      await route.continue();
    },
  );
  const opened: string[] = [];
  page.on('framenavigated', (f) => {
    const m = f === page.mainFrame() ? new URL(f.url()).searchParams.get('m') : null;
    if (m && opened.at(-1) !== m) opened.push(m);
  });
  await page.goto('/crm');
  const search = page.getByLabel('搜索会员');
  const rows = page.getByRole('listbox', { name: '会员列表' }).getByRole('option');
  await expect(rows.first()).toContainText(recent[0]!.name);

  // 手机号（读卡器打的卡号走的是同一条路）：只对上一位，回来就打开，中间没打开过别人
  await search.focus();
  await page.keyboard.type(other.phone!);
  await page.keyboard.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('m')).not.toBeNull();
  expect(opened).toEqual([String(other.id)]);

  // 对上两位：结果回来不替人选；看过再按回车才打开高亮的那位
  await search.fill(two);
  await search.press('Enter');
  await expect(rows).toHaveCount(2);
  await page.waitForTimeout(300);
  expect(opened).toEqual([String(other.id)]);
  await search.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('m')).toBe(String(recent[0]!.id));
});
