// 流程场景（docs/EVOLUTION.md 附「流程场景清单」）：每个场景写明出处；步骤只按界面上的字找路，鼠标优先（新员工先点看得见的按钮，
// 不会快捷键），快捷键只在界面上写着的时候才用。会写数据的场景尽量自己收尾（取消发牌、结掉自己发的牌……），可在同一个演示库上重复跑。
// 场景按 npm run verify -- --serve 灌的五块演示数据（seed-demo、库存、前台、结账、旧系统）写：餐饮、技师、客房一开始是空的，
// 由 C 开头的配置场景照业务描述从后台配出来（这正是配置人员开业前要做的），F 开头的流程场景接着用。
import { openNav, type ProbeContext, type Scenario } from './probe';

/** 这一轮跑的记号：建的档案名字带上它，重复跑不撞名 */
const RUN = String(Date.now()).slice(-5);
const STATION = '热菜';
const DISH = `番茄牛腩饭${RUN}`;
/** F08 建的桌台：像桌号（字母加数字），点单页敲它回车先当桌号找 */
const TABLE = `T${RUN.slice(-3)}`;
/** F11 配的足浴房房号（演示库里没有能做足疗的房） */
const FOOT_ROOM = 'F301';
/** C08 建的两间客房（房号、楼层）：F12 每台设备用一间 */
const HOTEL_ROOMS = [
  [`8${RUN.slice(-3)}`, '8'],
  [`9${RUN.slice(-3)}`, '9'],
] as const;
const STAFF_NAME = `新同事${RUN}`;

/** 发卡台发一张男宾手牌，返回牌号（F01、F04、F09 共用） */
async function issueOneTag(c: ProbeContext, label = '发卡台'): Promise<string> {
  const p = c.page;
  await c.step(`从主导航进「${label}」`, () => openNav(p, label));
  await c.checkFits(label);
  await c.step('点「男」人数格，敲 1', async () => {
    await p.getByText('男', { exact: true }).first().click();
    await p.keyboard.type('1', { delay: 120 });
  });
  const go = p.getByRole('button', { name: /发牌\s*1\s*张/ });
  await c.step('看得见「发牌 1 张」按钮', () => go.waitFor());
  await c.step('点「发牌 1 张」', () => go.click());
  return c.step('提示「已发 1 张：牌号」', async () => {
    const t = await p
      .getByText(/已发 1 张/)
      .first()
      .innerText({ timeout: 30_000 });
    const code = /([A-Z]?\d{3,5})/.exec(t)?.[1];
    if (!code) throw new Error(`提示里没有牌号：${t}`);
    return code;
  });
}

/** 收银台敲牌号打开一组 */
async function openTagAtCashier(c: ProbeContext, code: string): Promise<void> {
  const p = c.page;
  await c.step('从主导航进「收银台」', () => openNav(p, '收银台'));
  await c.checkFits('收银台');
  await c.step(`在命令栏敲牌号 ${code} 回车`, async () => {
    const box = p.getByPlaceholder(/敲牌号/);
    await box.click();
    await box.pressSequentially(code, { delay: 90 });
    await box.press('Enter');
    await p.getByText(`手牌`).first().waitFor();
    await p.getByText(code, { exact: true }).first().waitFor();
  });
}

/** 收银台加一个项目：界面上没有「加项目」按钮，只能在命令栏敲项目名 */
async function addItemAtCashier(c: ProbeContext, code: string, item: string): Promise<void> {
  const p = c.page;
  const hasButton = await p.getByRole('button', { name: /加项目|加项|添加项目/ }).count();
  // F1（#494）起命令栏占位字写了「敲项目名加项目」
  const hinted = await p.getByPlaceholder(/敲项目名加项目/).count();
  if (!hasButton && !hinted) c.find('不好懂', '收银台没有看得见的「加项目」按钮，「更多」里也没有；只能在命令栏直接敲项目名（占位字只写「敲牌号回车或滴卡打开 · 敲 / 输命令」，没说能敲项目）');
  await c.step(`在命令栏敲项目名「${item}」`, async () => {
    const box = p.getByPlaceholder(/敲牌号|敲项目|命令/);
    await box.click();
    await box.pressSequentially(item, { delay: 90 });
    await p.getByText(new RegExp(`Enter 加到 ${code}`)).waitFor();
  });
  await c.step('回车加到这张手牌', async () => {
    await p.keyboard.press('Enter');
    await p
      .getByText(new RegExp(`${item}.*加到 ${code}|已加`))
      .first()
      .waitFor();
  });
}

/** 收银台现金收刚好、结清 */
async function payCashExact(c: ProbeContext): Promise<void> {
  const p = c.page;
  await c.step('点右下「结账」', () => p.getByRole('button', { name: /^结账/ }).last().click());
  // 第一下按钮写「人民币现金 收 ¥…」，点了按钮改叫「确认用「人民币现金」收 ¥…」（CashierDeskFooter）：两种叫法都认
  const take = p.getByRole('button', { name: /人民币现金.*收/ });
  await c.step('点「人民币现金 收 ¥…」', () => take.click());
  await c.step('按钮改成「确认用「人民币现金」收 ¥…」：鼠标再点一次', async () => {
    const again = p.getByRole('button', { name: /确认用「人民币现金」收/ });
    await again.waitFor();
    await again.click();
  });
  await c.step('看到「收齐了，核对一下再结清」，点「结清」', async () => {
    await p.getByText('收齐了，核对一下再结清').waitFor();
    const settle = p.getByRole('button', { name: /^结清/ });
    // 汇总出来 600 毫秒内点「结清」不算（防回车连按，cashierDeskSettle.ts），按钮看着却是能点的：先点一下看看
    await settle.click();
    const stillThere = await p
      .getByText('收齐了，核对一下再结清')
      .waitFor({ state: 'hidden', timeout: 3_000 })
      .then(() => false)
      .catch(() => true);
    if (stillThere) {
      c.find('不好懂', '收银台结清汇总刚出来时点「结清」不算数（防连按停 0.6 秒），按钮看着能点、点了没反应也没提示；手快的要点第二次');
      await settle.click();
    }
  });
  await c.step('看到「已结清」与结账单号', () =>
    p
      .getByText(/已结清 · JZ/)
      .first()
      .waitFor({ timeout: 30_000 }),
  );
}

/** 当班：没开班先去交班页开班（收款都要先开班） */
async function ensureShift(c: ProbeContext): Promise<void> {
  const p = c.page;
  await c.step('从主导航进「交班」', () => openNav(p, '交班'));
  const open = p.getByRole('button', { name: '开班', exact: true });
  await c.step('看清是开班还是当班中', () =>
    open
      .or(p.getByText(/当班中/).first())
      .first()
      .waitFor(),
  );
  if (await open.isVisible()) {
    await c.step('备用金空着直接点「开班」', async () => {
      await open.click();
      await p
        .getByText(/当班中/)
        .first()
        .waitFor({ timeout: 30_000 });
    });
  }
}

async function searchMember(c: ProbeContext, name: string): Promise<void> {
  const p = c.page;
  await c.step('从主导航进「会员」', () => openNav(p, '会员'));
  await c.step(`搜索框敲「${name}」`, () =>
    p
      .getByPlaceholder(/手机号/)
      .first()
      .fill(name),
  );
  await c.step('点搜出来的这位会员', async () => {
    await p.getByText(new RegExp(name)).first().click();
    await p.getByRole('button', { name: /充值/ }).first().waitFor();
  });
}

/** 给一桌点 C02 的菜、下单（F08、F09 共用）：没有桌台先在后台建，空桌先开台 */
async function orderDishAtTable(c: ProbeContext): Promise<void> {
  const p = c.page;
  /** 点到哪一桌：一般是 TABLE；A8062 已经是别的桌的主牌（同一个库重复跑）就点到那一桌 */
  let table = TABLE;
  if (new URL(p.url()).pathname.startsWith('/admin'))
    await p
      .getByRole('link', { name: /返回 CRM/ })
      .first()
      .click();
  // SM17 起餐厅的菜必须点到桌台（服务端 TABLE_REQUIRED「…是餐厅的菜，要选桌台再点」），挂手牌点不了；演示库没有桌台，
  // 照开业前要做的先在后台建一张，再到前台「桌台」开台，回点单页敲桌号点菜。分区照默认（第一个分区）：菜默认只在勾了的出餐位置能点，
  // 不分区的桌「还没分到出餐位置」点不了（dish-locations.ts）
  await c.step(`后台「CRM 设置 → 餐饮 → 桌台」：没有就新建桌台「${TABLE}」（分区照默认）`, async () => {
    await openNav(p, 'CRM 设置');
    await p.getByRole('link', { name: '餐饮', exact: true }).first().click();
    await p
      .getByRole('link', { name: '桌台', exact: true })
      .or(p.getByRole('tab', { name: '桌台', exact: true }))
      .first()
      .click();
    const add = p.getByRole('button', { name: '新建桌台' });
    await add.waitFor();
    if (
      await p
        .getByText(TABLE, { exact: true })
        .first()
        .isVisible()
        .catch(() => false)
    )
      return;
    await add.click();
    const d = p.getByRole('dialog');
    await d.getByLabel('桌号').fill(TABLE);
    if ((await d.getByLabel('分区').inputValue()) === '') c.find('不好懂', '新建桌台的「分区」默认是「不分区」，不分区的桌点不了写了出餐位置的菜');
    await d.getByRole('button', { name: '保存' }).click();
    await d.waitFor({ state: 'hidden', timeout: 15_000 });
  });
  await c.step(`前台「餐饮 → 桌台」敲桌号 ${TABLE} 回车开台（空桌才开，已在用餐的直接用）`, async () => {
    await p.goto('/crm');
    await openNav(p, '餐饮');
    await p
      .getByRole('link', { name: '桌台', exact: true })
      .or(p.getByRole('tab', { name: '桌台', exact: true }))
      .first()
      .click();
    const box = p.getByPlaceholder(/敲桌号/).last();
    await box.click();
    await box.pressSequentially(TABLE, { delay: 90 });
    await box.press('Enter');
    const asked = await p
      .getByText(/几位？/)
      .first()
      .waitFor({ timeout: 5_000 })
      .then(() => true)
      .catch(() => false);
    if (asked) {
      await p.keyboard.press('Enter');
      // 散桌、包厢挂手牌：第三步问「感应主牌」，敲在店手牌 A8062（演示库前台数据里在店的牌）
      // （「这一页的规矩」折着的那段里也有「感应主牌」几个字，按输入框的占位字认）
      const tagBox = p.getByPlaceholder('感应手牌，或敲手牌号');
      if (
        await tagBox
          .waitFor({ timeout: 3_000 })
          .then(() => true)
          .catch(() => false)
      ) {
        await tagBox.pressSequentially('A8062', { delay: 90 });
        await tagBox.press('Enter');
      }
      const done = p.getByText(new RegExp(`${TABLE} 已开台`)).first();
      const busy = p.getByText(/手牌 A8062 已经在 \S+ 用餐/).first();
      await done.or(busy).waitFor({ timeout: 15_000 });
      if (await busy.isVisible()) {
        table = /已经在 (\S+) 用餐/.exec(await busy.innerText())![1]!;
        await p.keyboard.press('Escape');
      }
    }
  });
  await c.step('回「点单」页签', () =>
    p
      .getByRole('link', { name: '点单', exact: true })
      .or(p.getByRole('tab', { name: '点单', exact: true }))
      .first()
      .click(),
  );
  await c.checkFits('点单');
  if (
    await p
      .getByText('后台还没有建菜')
      .isVisible()
      .catch(() => false)
  )
    c.find('小差距', '点单页：后台还没有建菜（要先跑 C01、C02 或照提示去后台建）');
  await c.step(`底部输入框敲桌号 ${table} 回车`, async () => {
    const box = p.getByPlaceholder(/手牌|桌号|感应/).last();
    await box.click();
    await box.pressSequentially(table, { delay: 90 });
    await box.press('Enter');
    await p.getByText(new RegExp(table)).first().waitFor();
  });
  await c.step(`点菜「${DISH.replace(RUN, '')}…」`, () =>
    p
      .getByText(/番茄牛腩饭/)
      .first()
      .click(),
  );
  await c.step('点「下单」', () => p.getByRole('button', { name: /^下单/ }).last().click());
  await c.step('看到下单成功（记到桌）', () =>
    p
      .getByText(/已下单|下单成功/)
      .first()
      .waitFor({ timeout: 30_000 }),
  );
  await c.checkFits('点单（下单后）');
}

export const SCENARIOS: Scenario[] = [
  // ───────────── 前台 ─────────────
  {
    id: 'F01',
    title: '前台发牌：来了一位男宾，发一张手牌，再取消',
    source: 'docs/FRONTLINE.md 第 6 节；docs/FRONTLINE_FRONTDESK.md；飞书需求 RQ「发卡台」',
    role: 'xiaozhou',
    devices: ['d3', 'd3s', 'pad'],
    run: async (c) => {
      const p = c.page;
      const code = await issueOneTag(c);
      // 新发的这一组要先在右边「在店已登记」里选中（展开）了再点：页面刷新前展开的还是上一组，点了会去取消上一组（S2 2026-12-21 新库复跑碰到过）
      await c.step(`右边在店已登记里选中的是 ${code} 这一组，有「取消整组」`, async () => {
        await p.getByRole('button', { name: new RegExp(`^${code}`), pressed: true }).waitFor();
        await p
          .getByRole('button', { name: /取消整组/ })
          .first()
          .waitFor();
      });
      await c.step('点「取消整组」', () =>
        p
          .getByRole('button', { name: /取消整组/ })
          .first()
          .click(),
      );
      const asked = await c.step('点了先问一句（核对牌号）', () =>
        p
          .getByText(new RegExp(`取消手牌 ${code}`))
          .first()
          .isVisible({ timeout: 3_000 })
          .catch(() => false),
      );
      if (!asked) c.find('缺陷', '发卡台「取消整组」点了不先核对牌号就取消', true);
      await c.step('确认取消', async () => {
        const btn = p.getByRole('button', { name: /确认|取消发牌/ }).first();
        if (await btn.isVisible().catch(() => false)) await btn.click();
        else await p.keyboard.press('1');
        await p.getByText(`已取消 ${code}`).first().waitFor({ timeout: 30_000 });
      });
    },
  },
  {
    id: 'F02',
    title: '开班：新的一班先登记备用金开班',
    source: 'docs/ROADMAP.md 第 8 节（收款前要先开班）；docs/EVALUATION.md 第 2 节（前台：交班）',
    role: 'ajie',
    devices: ['d3'],
    run: async (c) => {
      await ensureShift(c);
      await c.step('交班页写着「当班中」', () =>
        c.page
          .getByText(/当班中/)
          .first()
          .waitFor(),
      );
    },
  },
  {
    id: 'F03',
    title: '加项与结账：自己发一张牌 → 收银台加「搓背」→ 现金收刚好 → 结清',
    source: 'docs/FRONTLINE_CASHIER.md 第 2 节；docs/CASHIER_MERGE.md；飞书需求「收银」',
    role: 'xiaozhou',
    devices: ['d3', 'd3s', 'pad'],
    run: async (c) => {
      await ensureShift(c);
      const code = await issueOneTag(c);
      await openTagAtCashier(c, code);
      await addItemAtCashier(c, code, '搓背');
      await payCashExact(c);
    },
  },
  {
    id: 'F04',
    title: '会员充值：老会员续充，自定义金额现金入账',
    source: 'docs/MEMBERSHIP.md；docs/EVALUATION.md 第 2 节；飞书需求 Q35（M4 续充最低）',
    role: 'xiaozhou',
    devices: ['d3', 'd3s'],
    run: async (c) => {
      const p = c.page;
      await ensureShift(c);
      await searchMember(c, '韩松');
      await c.step('点「充值」', () => p.getByRole('button', { name: /^充值/ }).first().click());
      // F1（#494）起低于续充最低的套餐灰掉、卡片上写原因：灰掉的点不了，就不点了。
      // 会员档位比套餐列表晚到，灰掉是渲染后才出现的：先等套餐卡片出来，再等几秒看「不到…最低」（不等就判会竞态，S2 2026-12-21）
      const greyed = await c.step('低于续充最低的套餐灰掉、写原因', async () => {
        const plan = p.getByRole('button', { name: /常泡 500/ });
        await plan.waitFor();
        const why = await p
          .getByText(/不到(首充|续充)最低/)
          .first()
          .waitFor({ timeout: 5_000 })
          .then(() => true)
          .catch(() => false);
        return why && (await plan.isDisabled());
      });
      // 续充最低已定（M4：店主 2026-12-13 选保持 ¥5,000）：灰掉并写原因就是对的，不再记发现
      if (!greyed) {
        await c.step('先点一个套餐「常泡 500」、选现金、下一步', async () => {
          await p.getByRole('button', { name: /常泡 500/ }).click();
          await p.getByText('现金', { exact: true }).click();
          await p.getByRole('button', { name: /下一步/ }).click();
        });
      }
      const blocked =
        !greyed &&
        (await c.step('套餐低于续充最低时能不能往下走', () =>
          p
            .getByText(/不到续充最低/)
            .first()
            .isVisible({ timeout: 3_000 })
            .catch(() => false),
        ));
      if (blocked) c.find('缺陷', '会员充值页低于续充最低的套餐没有灰掉：点了只在底部一行小字「这笔不到续充最低」、按钮没反应（#494 修过，又回来了）', true);
      await c.step('改选「自定义金额」，实收填 5000', async () => {
        await p.getByText('自定义金额').click();
        await p
          .getByRole('textbox', { name: /实收|金额/ })
          .first()
          .fill('5000');
        await p.getByText('现金', { exact: true }).click();
        await p.getByRole('button', { name: /下一步/ }).click();
      });
      await c.step('核对页勾「我已核实……到账」', () => p.getByText(/我已核实/).click());
      await c.step('点「确认入账」', () => p.getByRole('button', { name: /确认入账/ }).click());
      await c.step('看到充值完成', () =>
        p
          .getByText(/充值成功|已入账|完成/)
          .first()
          .waitFor({ timeout: 30_000 }),
      );
    },
  },
  {
    id: 'F05',
    title: '反结账：值班经理把刚结的一单反结账（写原因）',
    source: 'docs/CASHIER_MERGE.md 第 1.2 节；docs/ROADMAP.md 第 8、9 节（只有店长能反结账，48 小时内）',
    role: 'zhangjl',
    devices: ['d3', 'pad'],
    run: async (c) => {
      const p = c.page;
      await ensureShift(c);
      const code = await issueOneTag(c);
      await openTagAtCashier(c, code);
      await addItemAtCashier(c, code, '搓背');
      await payCashExact(c);
      await c.step('点「历史账单」', () =>
        p
          .getByRole('tab', { name: /历史账单/ })
          .or(p.getByRole('button', { name: /历史账单/ }))
          .first()
          .click(),
      );
      await c.step('最上面一单点「处理」', () => p.getByRole('button', { name: '处理' }).first().click());
      await c.step('点「退款 / 反结账」', () => p.getByRole('button', { name: '退款 / 反结账' }).click());
      await c.step('点「反结账」', () => p.getByRole('button', { name: '反结账', exact: true }).click());
      await c.step('填原因、确认', async () => {
        const d = p.getByRole('dialog').last();
        const reason = d.getByRole('textbox').first();
        await reason.fill('流程测试：收错了');
        await d
          .getByRole('button', { name: /确认|反结账/ })
          .last()
          .click();
      });
      await c.step('看到「已反结账」', () =>
        p
          .getByText(/已反结账|反结账成功|手牌.*回到/)
          .first()
          .waitFor({ timeout: 30_000 }),
      );
    },
  },
  {
    id: 'F06',
    title: '退款单：已结的一单退一份饮料（按原收款方式退现金）',
    source: 'docs/CASHIER_MERGE.md；飞书需求 Q33（部分退款按项退）',
    role: 'zhangjl',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await ensureShift(c);
      const code = await issueOneTag(c);
      await openTagAtCashier(c, code);
      await addItemAtCashier(c, code, '柚子气泡水');
      await payCashExact(c);
      await c.step('点「历史账单」', () =>
        p
          .getByRole('tab', { name: /历史账单/ })
          .or(p.getByRole('button', { name: /历史账单/ }))
          .first()
          .click(),
      );
      await c.step('最上面一单点「处理」', () => p.getByRole('button', { name: '处理' }).first().click());
      await c.step('点「退款 / 反结账」', () => p.getByRole('button', { name: '退款 / 反结账' }).click());
      await c.step('点「部分退款（开退款单）」', () => p.getByRole('button', { name: /部分退款/ }).click());
      await c.step('勾「柚子气泡水」', () =>
        p
          .getByRole('checkbox', { name: /柚子气泡水/ })
          .or(p.getByLabel(/柚子气泡水/))
          .first()
          .check(),
      );
      await c.step('点原因「顾客取消」', () =>
        p
          .getByRole('button', { name: '顾客取消' })
          .or(p.getByText('顾客取消', { exact: true }))
          .first()
          .click(),
      );
      await c.step('点「确认退款」', () => p.getByRole('button', { name: '确认退款' }).click());
      await c.step('看到退款单号', () =>
        p
          .getByText(/TK\d|退款单|已退款/)
          .first()
          .waitFor({ timeout: 30_000 }),
      );
    },
  },
  {
    id: 'F07',
    title: '交班：当班的人点钱、提交实点、交班',
    source: 'docs/ROADMAP.md 第 8 节；e2e/shift-drawers.spec.ts 的业务说明；飞书需求「交班」',
    role: 'ajie',
    devices: ['d3', 'd3s'],
    run: async (c) => {
      const p = c.page;
      await ensureShift(c);
      // 上一次跑到一半（实点已交、还没交班）的，直接交班
      if (!(await p.getByRole('button', { name: '确认交班' }).isVisible())) {
        await c.step('「实点现金」填 0', () =>
          p
            .getByRole('textbox', { name: /实点/ })
            .or(p.getByLabel(/实点现金/))
            .first()
            .fill('0'),
        );
        await c.step('点「提交实点」', () => p.getByRole('button', { name: '提交实点' }).click());
        await c.step('提交前问一句（实点交了不能改）', async () => {
          const d = p.getByRole('dialog');
          if (await d.isVisible({ timeout: 3_000 }).catch(() => false))
            await d
              .getByRole('button', { name: /确认|提交/ })
              .last()
              .click();
          else c.find('不好懂', '交班「提交实点」点了直接提交，页面写着「实点提交以后不能再改」却不再确认一次');
        });
      }
      await c.step('点「确认交班」', () =>
        p
          .getByRole('button', { name: /确认交班|^交班/ })
          .last()
          .click(),
      );
      await c.step('确认交班', async () => {
        const d = p.getByRole('dialog');
        if (await d.isVisible({ timeout: 3_000 }).catch(() => false))
          await d
            .getByRole('button', { name: /确认|交班/ })
            .last()
            .click();
      });
      await c.step('看到已交班', () =>
        p
          .getByText(/已交班/)
          .first()
          .waitFor({ timeout: 30_000 }),
      );
    },
  },

  // ───────────── 后台配置（照业务描述新配） ─────────────
  {
    id: 'C01',
    title: '配餐饮：新建出品档口「热菜」',
    source: 'docs/MENU_CONFIG.md；厨房屏空状态的提示（「店长在后台『餐饮 → 餐饮设置 → 出品档口』建」，F1 #494 起）',
    role: 'linlan',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await c.step('从主导航进「CRM 设置」', () => openNav(p, 'CRM 设置'));
      await c.step('照厨房屏的提示找「餐饮 → 餐饮设置 → 出品档口」', async () => {
        await p.getByRole('link', { name: '餐饮', exact: true }).first().click();
        const named = await p
          .getByText('出品档口', { exact: true })
          .first()
          .waitFor({ timeout: 5_000 })
          .then(() => true)
          .catch(() => false);
        if (!named) c.find('不好懂', '厨房屏写「后台『餐饮 → 餐饮设置 → 出品档口』」，后台对不上这个路径');
        await p.getByRole('button', { name: '新建档口' }).waitFor();
      });
      if (
        await p
          .getByText(STATION, { exact: true })
          .first()
          .isVisible()
          .catch(() => false)
      )
        return;
      await c.step('点「新建档口」，填「热菜」，保存', async () => {
        await p.getByRole('button', { name: '新建档口' }).click();
        const d = p.getByRole('dialog');
        await d.getByLabel('档口名称').fill(STATION);
        await d.getByRole('button', { name: '保存' }).click();
        await d.waitFor({ state: 'hidden' });
      });
    },
  },
  {
    id: 'C02',
    title: '配餐饮：新增一道菜（挂「热菜」档口，售价 38，全天卖）',
    source: 'docs/MENU_CONFIG.md；后台「菜品管理」空状态说明',
    role: 'linlan',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await c.step('进「CRM 设置 → 餐饮 → 菜品管理」', async () => {
        await openNav(p, 'CRM 设置');
        await p.getByRole('link', { name: '餐饮', exact: true }).first().click();
        await p
          .getByRole('link', { name: '菜品管理' })
          .or(p.getByRole('tab', { name: '菜品管理' }))
          .first()
          .click();
      });
      await c.step('点「新增菜品」', () => p.getByRole('button', { name: '新增菜品' }).first().click());
      // 表单 2026-12 改过：没有「出品口与小类」了，菜跟着「档口1（主档口）」算餐厅 / 水吧 / 果吧；餐厅的菜必须填「分类」（选了档口才能填）
      await c.step(`填菜名「${DISH}」、档口1选「${STATION}」、分类「热菜」、售价 38`, async () => {
        const d = p.getByRole('dialog');
        await d.getByLabel('菜名', { exact: true }).fill(DISH);
        await d.getByLabel(/^档口1/).selectOption({ label: STATION });
        const group = d.getByLabel('分类', { exact: true });
        await group.fill('热菜');
        await d.getByLabel('售价', { exact: true }).fill('38');
      });
      await c.step('点「新增」保存', async () => {
        const d = p.getByRole('dialog');
        await d.getByRole('button', { name: '新增', exact: true }).click();
        await d.waitFor({ state: 'hidden', timeout: 15_000 });
      });
      await c.step('菜品表里有这道菜', () => p.getByText(DISH).first().waitFor());
    },
  },
  {
    id: 'C03',
    title: '配价目：新增一个收银项目「拔罐」¥68',
    source: 'docs/PRODUCT_LIBRARY.md；后台「价目与套餐 → 消费项目」说明',
    role: 'linlan',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await c.step('进「CRM 设置 → 价目与套餐」', async () => {
        await openNav(p, 'CRM 设置');
        await p.getByRole('link', { name: '价目与套餐' }).first().click();
      });
      await c.step('点「新增项目」', () => p.getByRole('button', { name: '新增项目' }).click());
      await c.step('填名称、价格、分类', async () => {
        const d = p.getByRole('dialog');
        await d.getByLabel(/名称/).first().fill(`拔罐${RUN}`);
        await d
          .getByLabel(/标准价|价格/)
          .first()
          .fill('68');
        const cat = d.getByLabel(/分类/).first();
        if (await cat.isVisible().catch(() => false)) {
          const tag = await cat.evaluate((e) => e.tagName);
          if (tag === 'SELECT') await cat.selectOption({ index: 1 });
        }
      });
      await c.step('保存', async () => {
        const d = p.getByRole('dialog');
        await d
          .getByRole('button', { name: /保存|新增|确定/ })
          .last()
          .click();
        await d.waitFor({ state: 'hidden', timeout: 15_000 });
      });
      await c.step('列表里有「拔罐」', () => p.getByText(`拔罐${RUN}`).first().waitFor());
    },
  },
  {
    id: 'C04',
    title: '配票种：新增一种「夜场票」（6 小时）',
    source: 'docs/ROADMAP.md 第 8 节；后台「价目与套餐 → 门票」说明（2026-12-05 新规则）',
    role: 'linlan',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await c.step('进「CRM 设置 → 价目与套餐 → 门票」', async () => {
        await openNav(p, 'CRM 设置');
        await p.getByRole('link', { name: '价目与套餐' }).first().click();
        await p
          .getByRole('link', { name: '门票' })
          .or(p.getByRole('tab', { name: '门票' }))
          .first()
          .click();
      });
      await c.step('点「新增票种」', () => p.getByRole('button', { name: '新增票种' }).click());
      await c.step('填票名与价格', async () => {
        const d = p.getByRole('dialog');
        await d
          .getByLabel(/名称|票种/)
          .first()
          .fill(`夜场票${RUN}`);
        const price = d.getByRole('textbox', { name: /价|¥/ }).first();
        await price.fill('98');
      });
      await c.step('保存', async () => {
        const d = p.getByRole('dialog');
        await d
          .getByRole('button', { name: /保存|新增|确定/ })
          .last()
          .click();
        await d.waitFor({ state: 'hidden', timeout: 15_000 });
      });
      await c.step('票种列表里有它', () => p.getByText(`夜场票${RUN}`).first().waitFor());
    },
  },
  {
    id: 'C05',
    title: '配员工：新建一个前台店员账号（第一次登录改密码）',
    source: 'docs/EVALUATION.md 第 2 节（店主在后台「员工账号」新建）；docs/STAFF_MP.md',
    role: 'linlan',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await c.step('找「员工账号」：先在 CRM 设置里找', async () => {
        await openNav(p, 'CRM 设置');
        const inCrm = await p.getByRole('link', { name: /员工/ }).count();
        if (!inCrm) {
          c.find('不好懂', '「CRM 设置」里没有员工入口（人员在门户的 WCP 板块）；EVALUATION.md 第 2 节还写「店主在后台『员工账号』新建」，配置人员照文档在 CRM 设置里找不到');
          await p.goto('/');
          await p
            .getByRole('link', { name: /WCP/ })
            .or(p.getByRole('button', { name: /WCP/ }))
            .first()
            .click();
        }
        await p
          .getByRole('link', { name: /员工账号|员工/ })
          .first()
          .click();
      });
      await c.step('点「添加员工」', () =>
        p
          .getByRole('button', { name: /添加员工|新建员工|新增员工/ })
          .first()
          .click(),
      );
      await c.step('填手机号（就是登录账号）、姓名，选部门、岗位「前台店员」', async () => {
        const d = p.getByRole('dialog');
        await d.getByLabel('手机号').fill(`1990009${RUN.padStart(4, '0').slice(-4)}`);
        await d.getByLabel('姓名').fill(STAFF_NAME);
        const dept = d.getByLabel('部门');
        const opts = (await dept.locator('option').allInnerTexts()).map((o) => o.trim());
        const front = opts.find((o) => /前台|前厅/.test(o));
        if (!front) c.find('不好懂', `添加员工的「部门」里没有前台、前厅（只有：${opts.slice(1).join('、')}）`);
        await dept.selectOption({ label: front ?? opts[1] });
        const posNames = (await d.getByRole('radio').or(d.getByRole('button')).allInnerTexts()).join(' ');
        // 岗位旁的提示写了前台店员选哪个，也算找得到（F5）
        const hint = (await d.getByTestId('staff-position-hint').allInnerTexts()).join(' ');
        if (!/前台店员|收银/.test(`${posNames} ${hint}`)) c.find('不好懂', `添加员工选完部门，岗位里与旁边都没写「前台店员」怎么选（岗位：${posNames}）`);
        await d.getByRole('radio', { name: '员工', exact: true }).click();
      });
      await c.step('保存', async () => {
        const d = p.getByRole('dialog');
        await d.getByRole('button', { name: '保存' }).click();
        await p
          .getByText(/临时密码/)
          .first()
          .waitFor({ timeout: 15_000 });
      });
      await c.step('员工列表里有这位', () => p.getByText(STAFF_NAME).first().waitFor());
    },
  },
  {
    id: 'C06',
    title: '配优惠：新建一张「满 300 减 30」代金券模板',
    source: 'docs/COUPONS.md；后台「会员与营销 → 券」说明',
    role: 'linlan',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await c.step('进「CRM 设置 → 券 → 券模板」', async () => {
        await openNav(p, 'CRM 设置');
        await p.getByRole('link', { name: '券', exact: true }).first().click();
        await p
          .getByRole('link', { name: '券模板' })
          .or(p.getByRole('tab', { name: '券模板' }))
          .or(p.getByRole('button', { name: '券模板' }))
          .first()
          .click();
      });
      await c.step('点新建券模板', () =>
        p
          .getByRole('button', { name: /新建|新增|加一张|加一个/ })
          .first()
          .click(),
      );
      await c.step('填名称、面额 30、门槛 300', async () => {
        const d = p.getByRole('dialog');
        await d.getByLabel(/名称/).first().fill(`满300减30·${RUN}`);
        await d
          .getByLabel(/面额|金额|减/)
          .first()
          .fill('30');
        await d
          .getByLabel(/门槛|满/)
          .first()
          .fill('300');
      });
      await c.step('保存', async () => {
        const d = p.getByRole('dialog');
        await d
          .getByRole('button', { name: /保存|新建|创建|确定/ })
          .last()
          .click();
        await d.waitFor({ state: 'hidden', timeout: 15_000 });
      });
      await c.step('模板列表里有它', () => p.getByText(`满300减30·${RUN}`).first().waitFor());
    },
  },
  {
    id: 'C07',
    title: '配技师：建一位技师（工号、姓名、等级）',
    source: 'docs/TECHNICIANS_V8115.md；后台「技师 → 技师名册」',
    role: 'linlan',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await c.step('进「CRM 设置 → 技师 → 技师名册」', async () => {
        await openNav(p, 'CRM 设置');
        await p.getByRole('link', { name: '技师', exact: true }).first().click();
        await p
          .getByRole('link', { name: '技师名册' })
          .or(p.getByRole('tab', { name: '技师名册' }))
          .or(p.getByRole('button', { name: '技师名册' }))
          .first()
          .click();
      });
      await c.step('点新建技师', () =>
        p
          .getByRole('button', { name: /新建技师|新增技师|添加技师|加一位/ })
          .first()
          .click(),
      );
      await c.step('填工号、姓名', async () => {
        const d = p.getByRole('dialog');
        await d
          .getByLabel(/工号/)
          .first()
          .fill(`9${RUN.slice(-2)}`);
        await d
          .getByLabel(/姓名|名字/)
          .first()
          .fill(`技师${RUN}`);
      });
      await c.step('保存', async () => {
        const d = p.getByRole('dialog');
        await d
          .getByRole('button', { name: /保存|新建|添加|确定/ })
          .last()
          .click();
        await d.waitFor({ state: 'hidden', timeout: 15_000 });
      });
      await c.step('名册里有这位', () => p.getByText(`技师${RUN}`).first().waitFor());
    },
  },
  {
    id: 'C08',
    title: '配客房：开客房功能、建一个房型和两间房',
    source: 'docs/ROOMS*.md；后台「房间 → 客房」说明（客房房型、客房房间；店主 2026-12-15 FJ1）；飞书需求 Q17',
    role: 'linlan',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await c.step('进「CRM 设置 → 房间」', async () => {
        await openNav(p, 'CRM 设置');
        await p.getByRole('link', { name: '房间', exact: true }).first().click();
      });
      // 店主 2026-12-16（JG1、JG2）起「客房」页签平时不画在页签条上：入口在「价格表」页下面「原来的配置 → 客房」，点进去页签才出来
      await c.step('点「客房」：页签条上没有就点下面「原来的配置 → 客房」', async () => {
        const tab = p
          .getByRole('link', { name: '客房', exact: true })
          .or(p.getByRole('tab', { name: '客房', exact: true }))
          .or(p.getByRole('button', { name: '客房', exact: true }))
          .first();
        if (!(await tab.isVisible({ timeout: 3_000 }).catch(() => false))) {
          c.find('不好懂', '「房间」页的「客房」页签平时不显示，入口在「价格表」页下面「原来的配置 → 客房」；叫「原来的」像旧功能，配置人员容易漏');
          await p.getByRole('navigation', { name: '原来的配置' }).getByRole('link', { name: /^客房/ }).click();
        } else await tab.click();
        await p.getByText('房型与房价', { exact: true }).waitFor();
        await p
          .getByRole('button', { name: /新建房型|新增房型|加一个房型|添加房型/ })
          .filter({ visible: true })
          .first()
          .waitFor();
      });
      await c.step('点新建房型', () =>
        p
          .getByRole('button', { name: /新建房型|新增房型|加一个房型|添加房型/ })
          // 「价格表」页签（藏着）的「原来的配置」里也有一个「新建房型」：只点看得见的
          .filter({ visible: true })
          .first()
          .click(),
      );
      await c.step('填房型名与全天房价', async () => {
        const d = p.getByRole('dialog');
        await d
          .getByLabel(/名称|房型/)
          .first()
          .fill(`标准间${RUN}`);
        await d
          .getByRole('textbox', { name: /全天|房价|价/ })
          .first()
          .fill('388');
        await d
          .getByRole('button', { name: /保存|新建|确定/ })
          .last()
          .click();
        await d.waitFor({ state: 'hidden', timeout: 15_000 });
      });
      // 建两间：F12 在两台设备上各入住、退房一间（退了房是待清，要清房员、查房员走完才空闲，探针不替他们做）
      for (const [no, floor] of HOTEL_ROOMS) {
        await c.step(`同一页签点「新建房间」，填房号 ${no}、选房型、保存`, async () => {
          await p.getByRole('button', { name: '新建房间' }).click();
          const d = p.getByRole('dialog');
          await d.getByLabel('房号').fill(no);
          await d.getByLabel('楼层').fill(floor);
          await d.getByLabel('房型').selectOption({ index: 0 });
          await d.getByRole('button', { name: '保存' }).click();
          await d.waitFor({ state: 'hidden', timeout: 15_000 });
        });
      }
      await c.step('「规则 → 客房」里客房功能是开着的（关着就点「开启」）', async () => {
        await p
          .getByRole('link', { name: '规则', exact: true })
          .or(p.getByRole('tab', { name: '规则', exact: true }))
          .first()
          .click();
        const on = p.getByRole('radiogroup', { name: '客房功能' }).getByRole('radio', { name: '开启' });
        await on.waitFor();
        if ((await on.getAttribute('aria-checked')) !== 'true') await on.click();
      });
      await c.step('回前台「康美养生 → 客房」看得到这间房', async () => {
        await p
          .getByRole('link', { name: /返回 CRM/ })
          .first()
          .click();
        await openNav(p, '康美养生');
        await p
          .getByRole('button', { name: /^客房/ })
          .or(p.getByRole('tab', { name: /^客房/ }))
          .first()
          .click();
        const seen = await p
          .getByText(HOTEL_ROOMS[0][0])
          .first()
          .isVisible({ timeout: 5_000 })
          .catch(() => false);
        if (!seen)
          c.find(
            '不好懂',
            '后台「房间 → 客房」新建的客房，前台「康美养生 → 客房」看不到（康美养生只列「空间台账」里的房间）；配置人员照客房页的说明建了房，前台却没有，不知道还要去「空间台账」再建一遍或挂接',
            true,
          );
      });
    },
  },

  // ───────────── 餐饮、技师、客房（用 C 场景配出来的） ─────────────
  {
    id: 'F08',
    title: '餐饮点单：服务员在手持机上给一桌点一道菜、下单（先建桌台、开台）',
    source: 'docs/FRONTLINE_ORDER.md；docs/FRONTLINE_TABLES.md；docs/DEVICES.md（商米 V3 点单）；SM17（餐厅的菜要选桌台再点）',
    role: 'linlan',
    devices: ['v3', 'd3'],
    run: (c) => orderDishAtTable(c),
  },
  {
    id: 'F09',
    title: '厨房出单：热菜档口屏上把刚下的菜「开始做 → 做好」',
    source: 'docs/FRONTLINE_KITCHEN.md；飞书需求 RQ-016 A06（厨房水吧流程待现场调研）',
    role: 'linlan',
    devices: ['d3', 'pad'],
    run: async (c) => {
      const p = c.page;
      // SM22（待确认）起厨房屏默认停用：餐厅的菜出单就算已出餐，档口屏上没有「开始做」（顶上一条说怎么启用）。
      // 这里只在一次性演示库里照那条说明先启用，再自己下一单（F08 那单下的时候屏还停着，已算出餐）
      await c.step('后台「CRM 设置 → 餐饮 → 餐饮设置」：厨房屏停用的点「启用」、保存餐饮规则', async () => {
        await openNav(p, 'CRM 设置');
        await p.getByRole('link', { name: '餐饮', exact: true }).first().click();
        await p
          .getByRole('link', { name: '餐饮设置', exact: true })
          .or(p.getByRole('tab', { name: '餐饮设置', exact: true }))
          .first()
          .click();
        const on = p.getByRole('radiogroup', { name: '厨房屏' }).getByRole('radio', { name: '启用' });
        await on.waitFor();
        if ((await on.getAttribute('aria-checked')) === 'true') return;
        await on.click();
        await p.getByRole('button', { name: '保存餐饮规则' }).click();
        await p.getByText('餐饮规则已保存').first().waitFor({ timeout: 15_000 });
      });
      await orderDishAtTable(c);
      await c.step('进「餐饮 → 厨房出品」', async () => {
        await openNav(p, '餐饮');
        await p
          .getByRole('link', { name: '厨房出品' })
          .or(p.getByRole('tab', { name: '厨房出品' }))
          .first()
          .click();
      });
      await c.checkFits('厨房出品');
      await c.step('总控里选「热菜」，点「进这个档口」', async () => {
        await p.getByText(STATION, { exact: true }).first().click();
        await p.getByRole('button', { name: /进这个档口/ }).click();
      });
      const soon = await p.getByText(/暂未开放/).count();
      if (soon >= 3) c.find('不好懂', `厨房档口屏上有 ${soon} 处「暂未开放」（先出几份、合锅、改传菜口、改标准时长……），厨师第一次看会以为坏了；没做的建议先不显示`);
      await c.step('点刚下的这道菜「开始做」', () =>
        p
          .getByRole('button', { name: /开始做/ })
          .first()
          .click(),
      );
      await c.step('状态变「在做」', () => p.getByText('在做', { exact: true }).first().waitFor());
      await c.step('点「做好」', () =>
        p
          .getByRole('button', { name: /F5\s*做好/ })
          .first()
          .click(),
      );
      await c.step('看到做好（送传菜口 / 待上菜）', () =>
        p
          .getByText(/做好了|已做好|待上菜|传菜口/)
          .first()
          .waitFor({ timeout: 30_000 }),
      );
    },
  },
  {
    id: 'F10',
    title: '技师上牌：钟房让新建的技师上牌（排进轮钟）',
    source: 'docs/FRONTLINE_CLOCKROOM.md；飞书需求 TK（技师项目与提成，部分待确认）',
    role: 'linlan',
    devices: ['d3', 'd3s'],
    run: async (c) => {
      const p = c.page;
      await c.step('从主导航进「钟房」', () => openNav(p, '钟房'));
      await c.checkFits('钟房');
      if (
        await p
          .getByText('还没有技师')
          .first()
          .isVisible()
          .catch(() => false)
      )
        c.find('小差距', '钟房：还没有技师（要先在后台技师名册建，C07）');
      await c.step('点底部「qb 全部上牌」', () => p.getByRole('button', { name: /全部上牌/ }).click());
      // F1（#494）起鼠标点 = 输 qb 回车：先列出上谁、跳过谁，再点一次才上（和键盘一致）
      if (
        await p
          .getByText(/^全部上牌：/)
          .first()
          .isVisible({ timeout: 3_000 })
          .catch(() => false)
      )
        await c.step('再点一次「全部上牌」确认', () => p.getByRole('button', { name: /全部上牌/ }).click());
      const moved = await p
        .getByText(/上牌了|已上牌|^上牌 \d+ 位|^没有可以上牌的/)
        .first()
        .waitFor({ timeout: 3_000 })
        .then(() => true)
        .catch(() => false);
      if (!moved) {
        c.find('不好懂', '钟房底部「qb 全部上牌」用鼠标点了只往输入框里填「qb」，没上牌也没提示要再按回车');
        await p.keyboard.press('Escape');
      }
      await c.step(`点这位技师，再点右栏「F2 上牌」`, async () => {
        await p
          .getByText(/技师\d{5}/)
          .first()
          .click();
        // 上一次跑过、已经在牌上的先下牌再上
        const off = p.getByRole('button', { name: /F2\s*下牌$/ }).first();
        if (await off.isVisible()) {
          await off.click();
          await p
            .getByRole('button', { name: /F2\s*上牌$/ })
            .first()
            .waitFor();
        }
        await p
          .getByRole('button', { name: /F2\s*上牌$/ })
          .first()
          .click();
      });
      await c.step('提示「上牌了」，排进队', () =>
        p
          .getByText(/上牌了/)
          .first()
          .waitFor({ timeout: 15_000 }),
      );
    },
  },
  {
    id: 'F11',
    title: '技师派钟：在「康美养生」给一张手牌安排「足疗」，派给在牌的技师',
    source: 'docs/FRONTLINE_ROOMS.md 第 2 节（刷手牌开始安排、敲项目、回车派钟）；飞书需求 TK（技师项目，部分待确认）',
    role: 'linlan',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      // 演示库没勾「需要技师的项目」：康美养生敲「足疗」会说「是普通项目，这里派不了技师，先在后台『技师 → 需要技师的项目』勾上」。
      // 照这句提示先配（开业前配置人员也要做这一步），再去派钟
      await c.step('后台「CRM 设置 → 技师 → 需要技师的项目」：「足疗」没勾的勾上、保存', async () => {
        await openNav(p, 'CRM 设置');
        await p.getByRole('link', { name: '技师', exact: true }).first().click();
        await p
          .getByRole('link', { name: '需要技师的项目', exact: true })
          .or(p.getByRole('tab', { name: '需要技师的项目', exact: true }))
          .first()
          .click();
        const boxes = p.getByRole('checkbox', { name: /^足疗.*需要技师$/ });
        await boxes.first().waitFor();
        let changed = false;
        for (const box of await boxes.all()) {
          if (!(await box.isChecked())) {
            await box.check();
            changed = true;
          }
        }
        if (changed) {
          await p.getByRole('button', { name: '保存需要技师的项目' }).click();
          await p.getByText('需要技师的项目已保存').first().waitFor({ timeout: 15_000 });
        }
      });
      // 演示库只有 C08 建的客房，客房做不了足疗：敲「足疗」回车只能「排队等房」。照价格表上的提示配一间足浴房（开业前配置人员也要做）：
      // 新建房间类型「足浴包房」（业态写「足浴」）→ 把还没归组的「足浴房」归进去、房费先选「不收」→「改房号」写 F301、放一层
      await c.step('后台「房间 → 价格表」：建房间类型「足浴包房」（业态 足浴），「足浴房」归进去、房号 F301', async () => {
        await p.getByRole('link', { name: '房间', exact: true }).first().click();
        await p.getByRole('button', { name: '新建房间类型' }).waitFor();
        const row = () => p.getByRole('row').filter({ has: p.getByText('足浴房', { exact: true }) });
        if (
          await row()
            .getByText(FOOT_ROOM)
            .first()
            .isVisible()
            .catch(() => false)
        ) {
          await p
            .getByRole('link', { name: /返回 CRM/ })
            .first()
            .click();
          return;
        }
        const d = p.getByRole('dialog');
        if (
          !(await p
            .getByText('足浴包房', { exact: true })
            .first()
            .isVisible()
            .catch(() => false))
        ) {
          await p.getByRole('button', { name: '新建房间类型' }).click();
          await d.getByLabel('房间类型').fill('足浴包房');
          await d.getByLabel('业态').fill('足浴');
          await d.getByRole('button', { name: /^保存/ }).click();
          await d.waitFor({ state: 'hidden', timeout: 15_000 });
        }
        await row().getByRole('button', { name: '改', exact: true }).first().click();
        await d.getByLabel('房间类型').selectOption({ label: '足浴包房' });
        await d.getByRole('radiogroup', { name: '怎么收' }).getByRole('radio', { name: '不收' }).click();
        await d.getByRole('button', { name: /^保存/ }).click();
        await d.waitFor({ state: 'hidden', timeout: 15_000 });
        await row().getByRole('button', { name: '改房号' }).first().click();
        await d.getByLabel('房号').fill(FOOT_ROOM);
        await d.getByLabel('新建的放在哪一层').selectOption({ label: '一层' });
        await d.getByRole('button', { name: '看看会改什么' }).click();
        await d.getByRole('button', { name: '确认改房号' }).click();
        await d.waitFor({ state: 'hidden', timeout: 15_000 });
        await p
          .getByRole('link', { name: /返回 CRM/ })
          .first()
          .click();
      });
      await c.step('主导航「康美养生」', () => openNav(p, '康美养生'));
      await c.checkFits('康美养生');
      const box = p.getByPlaceholder(/手牌|房号|项目/).last();
      await c.step('底部输入框敲手牌 A8062 回车', async () => {
        await box.click();
        await box.pressSequentially('A8062', { delay: 90 });
        await box.press('Enter');
        await p.getByText(/这一单 · 安排项目/).waitFor();
      });
      await c.step('敲「足疗」回车', async () => {
        await box.pressSequentially('足疗', { delay: 90 });
        await box.press('Enter');
      });
      if (
        await p
          .getByText(/是普通项目，这里派不了技师/)
          .first()
          .isVisible({ timeout: 3_000 })
          .catch(() => false)
      ) {
        // F1（#494）起提示写清原因与去处；演示库没勾「需要技师的项目」，派钟照旧走不下去
        c.find('小差距', '康美养生敲「足疗」：提示「是普通项目，这里派不了技师，先在后台『技师 → 需要技师的项目』勾上」——演示库要先配这一项（建议加一个配置场景）');
        await c.step('项目找得到（要先配：需要技师的项目）', async () => {
          throw new Error('「足疗」不是需要技师的项目');
        });
      }
      if (
        await p
          .getByText(/没有找到「足疗」/)
          .first()
          .isVisible({ timeout: 3_000 })
          .catch(() => false)
      ) {
        c.find(
          '不好懂',
          '康美养生敲「足疗」提示「没有找到」，可价目里明明有「足疗 45 分钟」：它不是「需要技师的项目」（后台「技师 → 需要技师的项目」没勾）。提示没说为什么、去哪配，前台和配置人员都想不到',
          true,
        );
        await c.step('项目找得到（要先配：需要技师的项目）', async () => {
          throw new Error('没有找到「足疗」');
        });
      }
      // 敲完项目回车先自动排房：右下问「选房间 · 自动排房」，推荐的房（上面配的足浴房）已填好，页面写着「回车确认」
      await c.step(`选房间：推荐 ${FOOT_ROOM} 已填好，回车确认`, async () => {
        await p
          .getByText(/^选房间 · 自动排房/)
          .first()
          .waitFor();
        if (
          !(await p
            .getByText(new RegExp(`推荐 ${FOOT_ROOM}`))
            .first()
            .isVisible())
        )
          c.find('不好懂', `康美养生自动排房没推荐配好的足浴房 ${FOOT_ROOM}`);
        await p.keyboard.press('Enter');
      });
      // 房间定了，右下大按钮写「派钟 · 通知 X 号到 房号」：鼠标点它
      await c.step('右下点「派钟 · 通知…」', async () => {
        await p.getByRole('button', { name: /^派钟 · 通知/ }).click();
        await p
          .getByText(/已派钟|派给/)
          .first()
          .waitFor({ timeout: 15_000 });
      });
    },
  },
  {
    id: 'F12',
    title: '客房入住与退房：给在店客人开一间客房（C08 建的），再退房',
    source: 'docs/FRONTLINE_ROOMS.md P-3（空闲的客房回车：刷手牌就入住）；后台「客房规则」入住默认押金；飞书需求 Q17（客房押金规则）',
    role: 'linlan',
    devices: ['d3', 'pad'],
    run: async (c) => {
      const p = c.page;
      await c.step('主导航「康美养生」，点「客房」页签', async () => {
        await openNav(p, '康美养生');
        await p
          .getByText(/^客房\s*\d+$/)
          .first()
          .click();
      });
      await c.checkFits('康美养生');
      const room = await c.step('点一间「空闲」的客房', async () => {
        const card = p.getByRole('button', { name: /客房\s*空闲/ }).first();
        const no = /\d{3,5}/.exec(await card.innerText())?.[0] ?? '';
        await card.click();
        return no;
      });
      const btn = await p.getByRole('button', { name: /^(入住|办理入住|开房)/ }).count();
      if (!btn) c.find('不好懂', '康美养生选中空闲客房后右栏没有「入住」按钮（只有退房、标待清、维修……），要知道「选中按回车」才能入住；鼠标操作的人找不到入口', true);
      await c.step('按回车，问「刷客人的手牌」', async () => {
        await p.keyboard.press('Enter');
        await p
          .getByText(/刷客人的手牌/)
          .first()
          .waitFor();
      });
      await c.step('敲手牌 A8062 回车', async () => {
        await p.keyboard.type('A8062', { delay: 90 });
        await p.keyboard.press('Enter');
        await p
          .getByText(/挂到手牌 A8062/)
          .first()
          .waitFor({ timeout: 15_000 });
      });
      if (await p.getByText(/收押金.*新版不做/).count())
        c.find(
          '小差距',
          '客房入住提示「续住、收押金、预离新版不做」：后台「客房规则」的「入住默认押金」配了也不会在入住时收，押金要另到收银台「押金」命令收；配置项和前台做法对不上，配置人员会以为配好了（RF48 已记，S2 2026-12-21 定不升档）',
        );
      await c.step('点「F6 退房」', () =>
        p
          .getByRole('button', { name: /F6\s*退房/ })
          .first()
          .click(),
      );
      await c.step('就地问「确认退房」，点它', async () => {
        await p
          .getByText(/确认退房/)
          .first()
          .click();
        await p
          .getByText(new RegExp(`${room}[^]*?(待清|已退房)`))
          .first()
          .waitFor({ timeout: 15_000 });
      });
    },
  },

  // ───────────── 库存与采购（ERP） ─────────────
  {
    id: 'F13',
    title: '库存日常：物资经办给餐饮部领 2 卷卷纸',
    source: 'docs/EVALUATION.md 第 2 节（lixiao：领料、退回、盘点）；docs/INVENTORY*.md（两级库存）',
    role: 'lixiao',
    devices: ['d3', 'pad'],
    run: async (c) => {
      const p = c.page;
      await c.step('门户点「ERP」，进「库存」', async () => {
        if (new URL(p.url()).pathname === '/') await p.getByRole('link', { name: /^ERP/ }).click();
        await p.getByRole('link', { name: /^库存/ }).first().click();
      });
      await c.checkFits('ERP 库存');
      await c.step('点「部门领料」', () => p.getByText('部门领料', { exact: true }).first().click());
      await c.step('领料部门点「餐饮」，填领料人', async () => {
        await p.getByRole('main').getByText('餐饮', { exact: true }).first().click();
        await p.getByLabel('领料人').fill('厨房阿明');
      });
      await c.step('「添加物料」敲「卷纸」回车', async () => {
        const box = p.getByLabel('添加物料');
        await box.fill('卷纸');
        await p.getByText(/M012/).first().waitFor(); // 搜到了再回车（人看到下拉里有它才按）
        await box.press('Enter');
        await p
          .getByText(/明细\s*1\s*行/)
          .first()
          .waitFor();
      });
      await c.step('光标落在这一行的数量上，敲 2', async () => {
        await p.keyboard.type('2');
        await p.getByRole('button', { name: '确认领料' }).waitFor();
      });
      await c.step('点「确认领料」', () => p.getByRole('button', { name: '确认领料' }).click());
      await c.step('看到领料单', () =>
        p
          .getByText(/LY\d{8}|领料已生效/)
          .first()
          .waitFor({ timeout: 30_000 }),
      );
    },
  },
  {
    id: 'F14',
    title: '采购日常：采购经办给一家供应商建一张采购单、提交确认',
    source: 'docs/EVALUATION.md 第 2 节（zhouyi：采购单、需求单、按单收货）；docs/INBOUND.md',
    role: 'zhouyi',
    devices: ['d3'],
    run: async (c) => {
      const p = c.page;
      await c.step('门户点「ERP」，进「采购」', async () => {
        if (new URL(p.url()).pathname === '/') await p.getByRole('link', { name: /^ERP/ }).click();
        await p.getByRole('link', { name: '采购', exact: true }).first().click();
      });
      await c.checkFits('采购');
      await c.step('点「新建采购单」', () =>
        p
          .getByRole('link', { name: '新建采购单' })
          .or(p.getByRole('button', { name: '新建采购单' }))
          .first()
          .click(),
      );
      await c.step('供应商点开，搜「净序」，点「净序纸品清洁」', async () => {
        await p.getByLabel('供应商', { exact: true }).click();
        const list = p.getByRole('dialog', { name: '选供应商' });
        await list.getByLabel('搜供应商').fill('净序');
        await list.getByRole('button', { name: /净序纸品清洁/ }).click();
      });
      await c.step('「添加物料」敲「卷纸」回车', async () => {
        const box = p.getByLabel('添加物料');
        await box.fill('卷纸');
        await p.getByText(/M012/).first().waitFor(); // 搜到了再回车（人看到下拉里有它才按）
        await box.press('Enter');
        await p
          .getByText(/明细\s*1\s*行/)
          .first()
          .waitFor();
      });
      await c.step('光标落在采购数量上，敲 1（单价按上次带出）', () => p.keyboard.type('1'));
      if (
        await p
          .getByText(/模拟口径|模拟规则/)
          .first()
          .isVisible()
          .catch(() => false)
      )
        c.find('经营规则', '新建采购单上「价格口径：含税到货价（模拟口径，待确认）」「提交后需负责人确认 · 模拟规则」：开业前要定采购价格口径与确认规则，不然员工看到「模拟」不敢用');
      await c.step('点「提交确认」', () => p.getByRole('button', { name: '提交确认' }).click());
      await c.step('看到采购单号', () =>
        p
          .getByText(/CG\d{8}-\d{4}/)
          .first()
          .waitFor({ timeout: 30_000 }),
      );
    },
  },
];
