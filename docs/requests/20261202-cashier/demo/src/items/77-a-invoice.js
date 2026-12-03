/* 后台配置 · 对外接口（对应 I20、I19）：门店开关里加「结账单上的开票码」和「客人扫码自己提交开票申请」；验券不改 */
(() => {
  /** 后台页面的内容区（main）滚到某一块：先回到顶再量，量的是排版位置，不受外面缩放影响 */
  const scrollMainTo = (el, gap) => {
    const main = el && el.closest('main'); if (!main) return;
    const absTop = (e) => { let y = 0; for (let n = e; n; n = n.offsetParent) y += n.offsetTop; return y; };
    const go = () => { main.scrollTop = 0; main.scrollTop = absTop(el) - absTop(main) - gap; };
    go(); setTimeout(go, 400);
  };
  item({
    id: 'a-invoice', group: '后台配置', ids: ['I20', 'I19'], short: '开票码与验券的设置', kind: '改现有功能', side: '前后端',
    title: '对外接口：门店开关加「结账单上的开票码」和「客人扫码自己提交开票申请」，默认都关',
    crop: [300, 60, 1060, 440],
    now: [
      { img: 'img/now/adm-integrations.png', crop: [300, 60, 1060, 700], note: 'ERP 的「对外接口」（/admin/integrations）：扫码收款、平台验券、开票服务商都只看运行环境配没配；这台演示库全是「没配置」，开票服务商连要配什么都还没写（代码里只有模拟实现）。' },
      { img: 'img/now/adm-integrations-sw.png', note: '「门店开关」只有扫码收款、验券和对账时间三项，没有开票码相关的设置。' },
    ],
    steps: [
      { label: '门店开关加两项开票设置', snap: 'adm-integrations-sw',
        cap: '在对账时间下面加两项：「结账单上的开票码」选不打 / 自建页 / 服务商的码，默认不打；「客人扫码自己提交开票申请」默认不勾，等店主定 CW14。上面验券那两项不改，照旧和这两项一起按「保存」。',
        patch(k) {
          const recon = k.q('#sw-recon')?.parentElement;
          const voucher = k.tid('sw-platform-voucher')?.closest('label');
          const pick = k.q('select[aria-label="哪一样"]');
          if (!recon || !voucher || !pick) return;
          // 「结账单上的开票码」：照「对账时间」那一项的写法，下拉框照抄页面里已有的那个
          const field = recon.cloneNode(true);
          field.querySelector('label').textContent = '结账单上的开票码';
          field.querySelector('label').removeAttribute('for');
          const sel = pick.cloneNode(true);
          sel.setAttribute('aria-label', '结账单上的开票码');
          sel.innerHTML = '<option value="off">不打</option><option value="self">自建页</option><option value="provider">服务商的码</option>';
          sel.value = 'off';
          field.querySelector('input').replaceWith(sel);
          // 「客人扫码自己提交开票申请」：照「验券」那一项的勾选框
          const self = voucher.cloneNode(true);
          const box = self.querySelector('input'); box.removeAttribute('data-testid'); box.checked = false; box.removeAttribute('checked');
          k.swapText(self, '结账登记团购券时「验券」，每天自动对账', '客人扫码自己提交开票申请');
          const block = k.html('<div class="space-y-3"></div>');
          block.append(field, self);
          recon.after(block);
          k.mark(block, 'I20');
          scrollMainTo(k.byText('门店开关', { tag: 'h2' }), 20);
        } },
    ],
    tweak: '通过后把你的答复写进了「已定」，demo 没变。（不用重评）',
    why: [
      '在「门店开关」里加两项：结账单上打不打开票码、客人能不能扫码自己提交开票申请；默认都关，服务商接好了再开。',
      '验券那块不改：美团、抖音要商户号和平台应用配好后，直接滴券才生效；没配时 F11 照旧问平台、手敲。',
    ],
    decided: [
      '开票码先默认「不打」，服务商联调好再改。',
      '放开「客人扫码自己提交」：客人可以自己申请，开票的人照旧处理；开关默认关。',
    ],
    eng: [
      '改现有功能，前后端。两项和现有门店开关存在同一份规则设置里，不用迁移；改设置照旧只有店主。',
      '开票码的有效期、能扫几次先用代码里的默认值，不放进后台。',
      '测：接口级：两项默认关；没有「修改经营规则设置」权限的人改 → 拒绝。',
    ],
  });
})();
