/* I17 操作记录列出本次收银的操作，没付款前本人能撤销；授权改成刷权限卡或点人输密码（改动在 81-lib-cs-pay.js，「记录与授权」页面块也用） */
{
  const BTN = 'tap relative inline-flex shrink-0 select-none items-center justify-center font-semibold whitespace-nowrap transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.975] disabled:active:scale-100';
  const DANGER_OUTLINE = 'bg-card text-clay border border-clay/60 hover:border-clay hover:bg-clay-soft disabled:border-line disabled:bg-paper-2 disabled:text-ink-4';
  const CARD_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-credit-card size-5" aria-hidden="true"><rect width="20" height="14" x="2" y="5" rx="2"></rect><line x1="2" x2="22" y1="10" y2="10"></line></svg>';

  item({
    id: 'i17', rev: 2, group: '收银台', ids: ['I17'], short: '操作记录里撤销与授权方式', kind: '改现有功能', side: '前后端',
    title: '操作记录列出这次收银的打折、减免、押金，没付款前本人能撤销；授权以刷权限卡为主，经理自己能停用自己的卡',
    tweak: '按新规矩去掉了：押金那行的「已刷 POS」、撤销后的「已撤销 03:51」、读卡格的提示字、「我的权限卡」下面的说明句；「没带卡：点一位经理，再输他的密码」改成「授权人」，点人和密码照原来授权框的两格并排；底下那句「要撤掉某一步……」灰掉划掉（原来直接删）。流程、按钮没变（不用重评）。',
    crop: [384, 70, 640, 470],
    now: [
      { img: 'img/now/cs-b-trail.png', note: '操作记录只是一张列表，没有撤销；底下一行教人去明细行上「恢复原价」、敲 /bd 补单。整单打折、减免只在页面里，收款时才落账，刷新就没了，也不进记录。' },
      { img: 'img/now/cs-b-auth.png', crop: [440, 220, 560, 460], note: '当场授权要填「授权人手机号」和密码。' },
    ],
    steps: [
      {
        label: '操作记录：能撤的有「撤销」', snap: 'cs-b-trail',
        cap: '周小舟这次给 A8065 打了 9 折、整单减免 ¥50、收了押金：本人做的、还没付款的后面一个「撤销」，押金刷过 POS 没有。',
        patch(k) {
          const r = csRecTrail(k, { adjust: true });
          if (!r.undo) return;
          r.undos.forEach((b) => k.mark(b, 'I17'));
          k.mark(r.foot, 'I17');
          k.go(r.undo, 1);
        },
      },
      {
        label: '撤销以后：那条划掉', snap: 'cs-b-trail',
        cap: '撤了「演示足疗」的 9 折：金额恢复 ¥198，那条记录划掉留着。',
        patch(k) {
          const r = csRecTrail(k, { adjust: true });
          if (!r.undo) return;
          r.undos.slice(1).forEach((b) => k.mark(b, 'I17'));
          k.mark(r.foot, 'I17');
          r.rate.children[1].classList.add('line-through', 'text-ink-4');
          r.rate.setAttribute('data-state', 'undone');
          k.remove(r.undo);
          k.mark(r.rate, 'I17');
          k.toast('「演示足疗 60 分钟」已恢复原价', '', 'success');
        },
      },
      {
        label: '授权：刷权限卡，没带卡点人输密码', snap: 'cs-b-auth', crop: [440, 170, 560, 560],
        cap: '真实的当场授权框（A8065 演示足疗打 5 折）：上面一格刷权限卡；没带卡就点一位经理、输他的密码。',
        patch(k) {
          const dlg = k.q('[role="dialog"]');
          if (dlg) csRecAuth(k, dlg, ['I17', 'I17']);
        },
      },
      {
        label: '我的权限卡', snap: 'r2a-password', crop: [200, 0, 1040, 900],
        cap: '每个人自己的「修改密码」页最底下一块「我的权限卡」：尾号、在用、哪天绑的，和「停用（挂失）」。',
        patch(k) {
          const pin = k.tid('order-pin-card');
          if (!pin) return;
          const box = pin.cloneNode(true);
          box.setAttribute('data-testid', 'my-auth-card');
          box.querySelectorAll('[data-testid]').forEach((e) => e.removeAttribute('data-testid'));
          const icon = box.querySelector('span.rounded-full');
          icon.innerHTML = CARD_ICON;
          icon.classList.remove('bg-yuzu-soft', 'text-yuzu-deep');
          icon.classList.add('bg-pine-soft', 'text-pine');
          box.querySelector('p.font-bold').textContent = '我的权限卡';
          box.querySelector('p.font-bold + p')?.remove();
          const st = box.querySelector('div + p');
          st.textContent = '在用 · 尾号 7A3F · 12/2 绑定';
          st.setAttribute('data-state', 'active');
          const btn = box.querySelector('button');
          btn.className = `${BTN} ${DANGER_OUTLINE} h-10 px-4 text-sm gap-2 rounded-md mt-4`;
          btn.textContent = '停用（挂失）';
          btn.setAttribute('data-testid', 'my-auth-card-disable');
          pin.after(box);
          k.mark(box, 'I17');
          const scroller = pin.closest('.overflow-y-auto');
          if (scroller) scroller.scrollTop = scroller.scrollHeight;
        },
      },
    ],
    why: [
      '按你的评审意见改（12-03）：授权以刷权限卡为主，没带卡先点一位经理再输他的密码；新加一步「我的权限卡」，经理在自己的页面上能停用自己的卡，点了马上不认。',
      '操作记录里，本人做的、这笔还没付款的打折、赠送、改价、整单打折 / 减免 / 抹零，后面一个「撤销」；撤了那条划掉留着。已刷 POS 的押金、已交班的、结账以后的、退款、反结账都不能撤，就不出「撤销」，要退走退款、反结账。',
      '整单打折、减免、抹零现在只在页面里、不进记录；改后和单项打折一起列在操作记录里，能看能撤，收款时照现在一起提交。',
      '权限卡由人事在后台「权限卡」页绑、挂失（见那张卡片）；经理自己只能停用自己的卡，不能给自己绑。',
    ],
    eng: [
      '撤销：操作记录每条带「能不能撤」（不能撤的不出按钮，原因只在接口里），服务端按「本人（点确认的那位收银）、这笔没付款、没刷 POS、没交班」算；撤单项折扣照旧走「恢复原价」的接口，撤销不要授权（经理授权过的也不用再授权）。整单打折、减免、抹零照现在只记在收银页上（不建表、不用迁移）：操作记录把它们和单项折扣列在一起，撤销就是从页面上去掉那一条；收款时照现在一起提交，超出下限的这时授权。刷新页面会丢（现在就是这样），这次不改。',
      '授权框（AuthorizeDialog）：上面一格读卡器输入（data-testid="authorize-card"），读到卡号直接调授权接口；下面「授权人手机号」那一格换成点人（authorize-people，名单是这家店里岗位能授权这一项的在职员工，接口按用途返回，人少，不按排班筛），「授权人密码」那一格照旧，提交时带 staffId，不再填手机号。认卡的部分在「权限卡」那张卡片里。',
      '我的权限卡：修改密码页加一小块，读自己在用的卡（尾号、绑定日期）；「停用（挂失）」调一个只能挂失本人卡的接口，和人事挂失同一个状态、同样记审计；不能在这里绑卡。员工小程序里的停用后做。',
      '测：本人、没付款的单项打折撤销 → 成功；别人做的、已付款的撤销 → 拒绝；点人输密码时人和密码对不上 → 拒绝、计入失败次数；本人停用自己的卡以后刷这张卡授权 → 拒绝。',
    ],
    decided: [
      '推翻 11-27 定的「每笔操作可撤回不做」：打折、赠送、改价、整单打折 / 减免 / 抹零这几类，本人在买单前能撤。',
      '「本人」按点确认的那位收银算；经理授权过的打折，撤销也不用再授权。',
      '当场授权以刷权限卡为主；没带卡时先点一位经理再输他的密码，不凭一个密码去找人。',
      '经理在自己的后台页面（修改密码页）管自己的卡：自己点停用就马上不认。先做后台；员工小程序里的停用后做。',
      '绑卡、挂失由人事在后台「权限卡」页做，自己不能给自己绑。',
    ],
  });
}
