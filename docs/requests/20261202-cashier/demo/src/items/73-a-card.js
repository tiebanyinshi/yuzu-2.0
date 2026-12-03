/* 后台配置：权限卡（I17）。员工账号旁边一个单独的「权限卡」页：绑卡、挂失，每行写谁绑的、谁挂失的、什么时候 */
{
  const BTN = 'tap relative inline-flex shrink-0 select-none items-center justify-center font-semibold whitespace-nowrap transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.975] disabled:active:scale-100';
  const DANGER_OUTLINE = 'bg-card text-clay border border-clay/60 hover:border-clay hover:bg-clay-soft disabled:border-line disabled:bg-paper-2 disabled:text-ink-4';
  const SM = 'h-8 px-3 text-[13px] gap-1.5 rounded-sm';
  const BADGE = 'inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full px-2 text-[12px] leading-none font-semibold whitespace-nowrap';
  const CARD_ICON = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-credit-card ${size}" aria-hidden="true"><rect width="20" height="14" x="2" y="5" rx="2"></rect><line x1="2" x2="22" y1="10" y2="10"></line></svg>`;

  /** 侧栏「员工账号」下面加一项「权限卡」，选中它（照真实侧栏的选中样式，绿底跟着移过去） */
  function nav(k) {
    const staff = k.tid('admin-nav-staff');
    if (!staff) return null;
    const a = staff.cloneNode(true);
    a.removeAttribute('data-testid');
    a.setAttribute('href', '/admin/auth-cards');
    a.querySelector('svg').outerHTML = CARD_ICON('size-4 shrink-0');
    k.swapText(a, '员工账号', '权限卡');
    staff.classList.remove('nav-on', 'text-paper');
    staff.classList.add('text-ink-2', 'hover:bg-paper-2', 'hover:text-ink');
    staff.removeAttribute('aria-current');
    staff.after(a);
    const ind = staff.closest('nav')?.querySelector('.mo-indicator');
    if (ind) ind.style.transform = `translate3d(12px, ${a.offsetTop}px, 0px)`;
    return a;
  }
  /** 照员工列表真实的一行改：头像、姓名、岗位不动，下面一行写卡号尾号和谁绑的，右边状态和「挂失」 */
  function cardRow(k, id, sub, lost) {
    const src = k.tid(`staff-row-${id}`)?.closest('div.px-4');
    if (!src) return null;
    const r = src.cloneNode(true);
    r.querySelectorAll('[data-testid]').forEach((e) => e.removeAttribute('data-testid'));
    const me = r.querySelector('p span'); if (me) me.remove(); // 「（我）」
    r.querySelector('p.num').textContent = sub;
    const tags = r.querySelector('span.flex-wrap');
    tags.appendChild(k.html(lost ? `<span class="${BADGE} bg-clay-soft text-clay">已挂失</span>` : `<span class="${BADGE} bg-pine-soft text-pine">在用</span>`));
    const btns = r.lastElementChild; // 右边那一组按钮
    btns.innerHTML = lost ? '' : `<button type="button" class="${BTN} ${DANGER_OUTLINE} ${SM}">挂失</button>`;
    if (lost) r.classList.add('opacity-60');
    return r;
  }
  /** 整页换成「权限卡」：标题、说明、「绑卡」按钮，列表一张卡一行（挂失的也留着） */
  function page(k) {
    const a = nav(k);
    const main = k.q('main');
    if (!main) return {};
    main.querySelector('h1').textContent = '权限卡';
    main.querySelector('h1 + p').textContent = '给员工绑权限卡、挂失；每次绑卡、挂失都记下是谁、什么时候。';
    const top = main.querySelector('.space-y-4 > div');
    top.querySelector('p').textContent = '当场授权时刷这张卡，能授权什么照这个人岗位的权限。每人最多一张：卡丢了先挂失，再绑新卡。不能给自己绑。';
    const add = top.querySelector('button');
    add.querySelector('svg').outerHTML = CARD_ICON('size-4');
    k.swapText(add, '添加员工', '绑卡');
    k.remove(k.tid('staff-filters'));
    const list = k.tid('staff-list');
    const rows = [
      cardRow(k, 'zhangjl', '尾号 7A3F · 12/2 15:20 林岚绑定'),
      cardRow(k, 'xiaozhou', '尾号 22C1 · 12/2 15:24 林岚绑定'),
      cardRow(k, 'xiaozhou', '尾号 90B4 · 12/1 10:05 林岚绑定 · 12/2 15:21 林岚挂失', true),
    ].filter(Boolean);
    list.replaceChildren(...rows);
    return { a, add, list, rows };
  }

  item({
    id: 'a-card', rev: 2, group: '后台配置', ids: ['I17'], short: '权限卡页面', kind: '新功能', side: '前后端',
    title: '后台单独一个「权限卡」页：人事给员工绑卡、挂失，每次都记下是谁、什么时候',
    now: [
      { img: 'img/now/adm-staff.png', note: '后台「员工账号」只有点单密码、重置密码、编辑，没有权限卡。当场授权只能输授权人手机号加密码。' },
    ],
    steps: [
      {
        label: '「权限卡」页：一张卡一行', snap: 'adm-staff',
        cap: '侧栏「员工账号」下面多一项「权限卡」。页面照员工账号的样子：一张卡一行，写员工、岗位、卡号尾号、谁什么时候绑的，状态「在用」或「已挂失」；挂失的那行留着，写谁什么时候挂失的。在用的卡右边一个「挂失」。',
        patch(k) {
          const r = page(k);
          if (!r.list) return;
          k.mark(r.a, 'I17');
          k.mark(r.list, 'I17');
          k.go(r.add, 1);
        },
      },
      {
        label: '绑卡：选员工，在读卡器上刷卡', snap: 'adm-staff-edit',
        cap: '弹窗照现有的「编辑员工」：选员工，再请他在读卡器上刷卡，读到卡号就填上（只显示尾号）。员工里不出自己，也不出已经有在用卡的人（要换卡先挂失旧的）。',
        patch(k) {
          page(k);
          const dlg = k.q('[role="dialog"]');
          if (!dlg) return;
          dlg.style.maxHeight = '828px'; // 真实的最高 92vh（900 的 92%）
          // 整屏缩小显示时，背后那层 2px 的毛玻璃在评审页里会把页面画成好几份：只留变暗，不要毛玻璃
          const veil = dlg.previousElementSibling; if (veil) veil.style.backdropFilter = 'none';
          dlg.querySelector('header h2').textContent = '绑权限卡';
          dlg.querySelector('header p').textContent = '每人最多一张，不能给自己绑';
          const grid = dlg.querySelector('.grid.gap-4');
          const who = k.q('#s-org-dept')?.closest('div.flex-col');
          const card = k.q('#s-empno')?.closest('div.flex-col');
          if (!grid || !who || !card) return;
          who.querySelector('label').textContent = '员工';
          who.querySelector('select').innerHTML = '<option>陈茵 · 前台店员</option>';
          who.querySelector('p').textContent = '不出自己，也不出已有在用卡的人';
          card.querySelector('label').textContent = '权限卡';
          const input = card.querySelector('input');
          input.setAttribute('readonly', '');
          input.setAttribute('placeholder', '请在读卡器上刷卡');
          input.value = '尾号 5D20';
          input.setAttribute('value', '尾号 5D20');
          card.querySelector('p').textContent = '刷卡后自动填上，只显示尾号';
          grid.replaceChildren(who, card);
          k.mark(grid, 'I17');
          const save = [...dlg.querySelectorAll('footer button')].find((b) => b.textContent.trim() === '保存');
          if (save) { save.textContent = '绑上'; k.go(save, 2); }
        },
      },
      {
        label: '绑好了：多一行，写谁绑的', snap: 'adm-staff',
        cap: '陈茵这张卡马上能用，列表最上面多一行「尾号 5D20 · 12/3 04:10 林岚绑定」。卡丢了点「挂失」，再确认一次就马上不认，这一行变「已挂失」，写谁什么时候挂失的（像周小舟那张旧卡）。绑卡、挂失也都进后台的审计日志。',
        patch(k) {
          const row = cardRow(k, 'chenyin', '尾号 5D20 · 12/3 04:10 林岚绑定'); // 先照陈茵那一行做，整页换掉以后就没了
          const r = page(k);
          if (!r.list || !row) return;
          r.list.prepend(row);
          k.mark(row, 'I17');
          k.mark(r.rows[2], 'I17');
          k.toast('已给陈茵绑上权限卡', '尾号 5D20，当场授权时刷这张卡', 'success');
        },
      },
    ],
    why: [
      '按你的评审意见改（12-03）：权限卡不放在编辑员工里了，单独一个「权限卡」页；能进的是管员工账号的人（现在是人力行政部和店主），自己不能给自己绑。',
      '权限卡给任何岗位都行；卡跟人走，能授权什么还是看这个人岗位的权限。前台店员有卡也授权不了打折，只是以后岗位变了不用换卡。',
      '每人最多一张在用的卡；丢了先挂失再绑新卡。每次绑卡、挂失都写在这一行上（谁、什么时候），后台审计日志里也有，不另做一张记录表。',
      '经理自己也能在自己的页面停用自己的卡，停了马上不认（见 I17）。',
    ],
    eng: [
      '迁移：新建一张表 staff_auth_cards（staff_id、card_hash、last4、status 在用 / 已挂失、bound_by、bound_at、lost_by、lost_at）。两个部分唯一索引：每个员工只能有一张在用的、在用的 card_hash 不重复。卡号只存哈希（带服务端密钥的 HMAC），页面只给尾号。照库结构规范写 COMMENT ON TABLE，CHECK 先 NOT VALID 再 VALIDATE，重新生成 DATA_DICTIONARY；迁移号先在 ROADMAP 第 7 节登记。',
      '接口：列表、绑卡（staffId + 读到的卡号）、挂失三个，都 guard(\'staff.manage\')，不新加权限。绑卡拒绝给自己绑、拒绝已有在用卡的人、拒绝在用的卡号重复；绑卡、挂失写审计（审计动作登记加两项）。每行的绑定人、挂失人直接读表里的列。',
      '授权：当场授权的凭据多一种「刷卡」：按哈希找在用的卡认出人，之后照旧按这个人岗位核对能不能授权这一项；刷错和登录共用失败次数限制。员工停用、卡挂失后立刻不认。',
      '前端：后台「人员与行政」加一项「权限卡」（后台分区登记处加一行），页面用员工列表的行和现有弹窗；读卡器像键盘一样打出卡号，和手牌芯片号一样的读法。',
      '测：给已有在用卡的人再绑一张 → 拒绝；给自己绑 → 拒绝；挂失后刷这张卡授权 → 拒绝；没有管理员工账号权限的人调绑卡接口 → 403。',
    ],
    decided: [
      '权限卡可以给任何岗位；能授权什么照这个人岗位的权限。',
      '每人最多一张在用的卡；卡丢了先挂失，再绑新卡。',
      '在单独的「权限卡」页上绑卡、挂失；能进的是有「管理员工账号」权限的人（现在是人力行政部和店主），自己不能给自己绑。',
      '每次绑卡、挂失都记下是谁、什么时候，写在页面每一行上。',
    ],
    bizAsk: ['权限卡用什么卡？我们建议用门店读卡器能读的芯片卡（工牌或手牌同款），不另买设备。'],
  });
}
