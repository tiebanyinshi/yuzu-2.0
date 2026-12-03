/* I05 押金规则后台可配、自动算，收银可改选档位 */
{
  /**
   * F8 的问话换成带编号的档位卡片：照「改票种」问话的真实样式（从 cs-ticket-ops 拷过来改字）。
   * pick = 推荐、默认选中的那一个（1 或 2）：推荐的就是选中的那张卡片，不另写「推荐」。I21 的独立页用同一块（43-i21.js 里另有一份，免得只拼 I21 时拿不到）。
   */
  const tierAsk = (k, pick) => {
    const ask = k.from('cs-ticket-ops', '[data-testid="ask-panel"]');
    if (!ask) return null;
    ask.setAttribute('aria-label', '押金');
    const [title, prompt] = ask.firstElementChild.children;
    title.textContent = '押金';
    prompt.textContent = '手牌 A8060 收多少押金？';
    const cards = [...ask.querySelectorAll('button')];
    cards.slice(3).forEach((b) => b.remove());
    const rows = [
      ['收到这一段（12 小时档）', '¥1,085.00'],
      ['多收一段（24 小时档）', '¥1,185.00'],
      ['自己输金额', null],
    ];
    cards.slice(0, 3).forEach((b, i) => {
      const [name, sub] = b.querySelectorAll('.block');
      name.textContent = rows[i][0];
      if (rows[i][1]) sub.textContent = rows[i][1];
      else sub.remove();
      const on = i + 1 === pick;
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('data-testid', `deposit-tier-${i + 1}`);
      b.classList.remove('border-pine', 'bg-pine-tint', 'border-line', 'bg-paper-2');
      b.classList.add(...(on ? ['border-pine', 'bg-pine-tint'] : ['border-line', 'bg-paper-2']));
    });
    return ask;
  };
  /** 底 cs-f8：把一行的押金问话换成档位问话 */
  const f8Tiers = (k, pick) => {
    const ask = tierAsk(k, pick);
    k.tid('ask-panel').replaceWith(ask);
    k.tid('cashier-search').setAttribute('placeholder', '按数字键选，或 ↑ ↓ 再回车');
    k.mark(ask, 'I05');
    return ask;
  };
  item({
    id: 'i05', group: '收银台', ids: ['I05'], short: '押金按档位自动算', kind: '改现有功能', side: '前后端',
    title: 'F8 押金：按后台规则自动算好，默认选中推荐档位，敲数字改选',
    tweak: '按新规矩去掉了：推荐那一档金额后面的「· 推荐」，默认选中的那张就是推荐的（不用重评）。',
    crop: [76, 60, 960, 840],
    now: [
      { img: 'img/now/cs-f8.png', note: 'F8 只问「收多少押金？直接回车 = ¥100.00」，金额要收银自己算、自己敲。¥100 是后台设的默认值，不是最低额；系统只核对大于 0、不超过 ¥10,000。' },
    ],
    steps: [
      { label: '在店 3 分：默认收到这一段', snap: 'cs-f8', extra: ['cs-ticket-ops'], cap: '在店 3 分，没过这一段的一半：默认选 1「收到这一段」，金额算好了（门票 ¥499 + 其他没结的 ¥586）；敲 2、3 改选。',
        patch(k) {
          f8Tiers(k, 1);
          k.go(k.byText('入场 03:33 · 在店 3分'), 1);
        } },
      { label: '在店 7 小时：默认换到下一档', snap: 'cs-f8', extra: ['cs-ticket-ops'], cap: '在店 7 小时，过了这一段的一半：默认选中换到 2「多收一段」；敲 1 照样能改回。',
        patch(k) {
          f8Tiers(k, 2);
          // 搭演示状态（不是改动，不标）：在店 7 小时
          k.swapText(k.byText('入场 03:33 · 在店 3分'), '在店 3分', '在店 7时03分');
        } },
    ],
    why: [
      '现在 F8 只问「收多少押金？」，金额要收银自己算、自己敲。改后按后台的押金规则算好，默认选中推荐的那一档，敲数字改选。',
      '门票每 12 小时一段，两段是 24 小时档，三段是 24 小时档 + 12 小时档。当前这一段过了一半，就推荐收到下一段。',
      '押金 = 这一档的门票 + 其他没结的消费（足疗 ¥198、房费 ¥388 共 ¥586）− 已押的。',
      '只换 F8 的第一问，样式照「改票种」的选项卡片；后面「为什么收」「怎么收」两问不变。没加算式、说明这些字。',
    ],
    decided: [
      '押金含其他没结的消费。',
      '不设最低 ¥100：押金至少有一张门票的钱（按档位算本来就含门票）。',
      '判断过半不算 15 分钟宽限：过 6 小时就推荐下一档。',
      '「最高档」「加一张浴票」就是「多收一段」，F8 的第 2 个选项。',
      '24 小时没回来不自动用押金结账：现有的「超时提醒」在店到 24 小时往「异常待办」记一条，由负责人手动结。',
    ],
    eng: [
      '前后端都改，不要迁移。规则放进前台规则设置（frontdesk_rules，键值存的 JSON），在后台改（见「后台配置 · 押金规则」）。',
      '算法写成纯函数放 src/shared，复用现有票价计算：当前第 n 段过了比例（默认 50%）就推荐 n+1 段，金额用 ticketPrice(票价快照, 段数) + 其他没结的 − 已押的。加报价接口 GET /api/frontdesk/visits/:id/deposit-quote，收银台 F8 和 I21 的外出收押金页都调它，只有一套算法。',
      'F8 不再读 tagDepositDefaultCents 预填；锁牌外出预填的下限（awayLockPrefill 的 minimumCents）改成这张牌此刻的门票。',
      '顺带修两个风险：两台机器同时给同一张牌收押金会收两笔（收押金时锁来访一行，按页面看到的已押金额核对）；结账不核对页面看到的押金，别的机器在结账过程中收进的现金押金会被悄悄「结账时退」（结账带上页面看到的押金合计，不一致就拒绝）。',
      '测：报价纯函数（在店 3 分 → 推荐本段；6 小时整 → 推荐下一段；有已押的扣掉；含其他消费开关关掉只算门票）；同一张牌并发收两笔押金 → 第二笔拒绝；结账时押金合计和页面不一致 → 拒绝。',
    ],
  });
}
