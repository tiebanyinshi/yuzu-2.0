/* 后台配置 · 客显（对应 I01）：设备登记加「客显（平板）」一种和「配对收银机」；素材库加「客显 · 待机宣发」用途 */
(() => {
  /** 后台页面的内容区（main）滚到某一块：先回到顶再量，量的是排版位置，不受外面缩放影响 */
  const scrollMainTo = (el, gap) => {
    const main = el && el.closest('main'); if (!main) return;
    const absTop = (e) => { let y = 0; for (let n = e; n; n = n.offsetParent) y += n.offsetTop; return y; };
    const go = () => { main.scrollTop = 0; main.scrollTop = absTop(el) - absTop(main) - gap; };
    go(); setTimeout(go, 400);
  };
  item({
    id: 'a-display', group: '后台配置', ids: ['I01'], short: '客显的设备与宣发', kind: '新功能', side: '前后端',
    title: '客显的后台：设备登记加「客显（平板）」并配对收银机；素材库加「客显 · 待机宣发」',
    crop: [372, 44, 696, 816],
    now: [
      { img: 'img/now/adm-device-new.png', note: '后台「设备 → 登记设备」：种类只有小票打印机、标签打印机、读卡器、扫码、终端、打印服务器六种，没有客显，也没有「这台跟哪台收银机」的配对。演示库还没登记设备。' },
      { img: 'img/now/adm-library-slots.png', crop: [212, 56, 1228, 844], note: '素材库「用途」只有五个：平板菜单字体、门户横幅、门店大屏待机视频、官网首屏视频、官网分享图，没有客显用的。' },
    ],
    steps: [
      { label: '设备：加客显并配对收银机', snap: 'adm-device-new',
        cap: '种类多一个「客显（平板）」，接法跟终端一样是「本机」，不用填 IP。只多一项「配对收银机」，从已登记的收银终端里选（演示库还没登记，选项是示例）。',
        patch(k) {
          const kind = k.tid('device-kind');
          kind.appendChild(k.html('<option value="display">客显（平板）</option>'));
          kind.value = 'display';
          k.mark(kind.parentElement, 'I01');
          k.tid('device-code').value = 'DSP-SY-01';
          k.tid('device-name').value = '收银 · 客显 1';
          k.tid('device-area').value = '收银';
          const conn = k.tid('device-connection');
          conn.innerHTML = '<option value="none">本机</option>';
          // 客显不是网口设备：IP、端口、纸宽三项照现在的规矩不出现
          [k.tid('device-host'), k.tid('device-port')].forEach((e) => k.remove(e && e.parentElement));
          k.remove(k.byText('纸宽', { tag: 'label' })?.closest('.flex.flex-col'));
          // 「配对收银机」照抄「区域」那一项的写法
          const field = kind.parentElement.nextElementSibling.cloneNode(true);
          field.querySelector('label').textContent = '配对收银机';
          const sel = field.querySelector('select');
          sel.removeAttribute('data-testid');
          sel.innerHTML = '<option value="">还没定</option><option value="TRM-SY-01">收银 · 收银机 1（TRM-SY-01）</option><option value="TRM-SY-02">收银 · 收银机 2（TRM-SY-02）</option>';
          sel.value = 'TRM-SY-01';
          conn.parentElement.after(field);
          k.mark(field, 'I01');
          k.go(field, 1);
        } },
      { label: '素材库：加「客显 · 待机宣发」', snap: 'adm-library-slots', crop: [212, 56, 1228, 844],
        cap: '「用途」里照「门店大屏 · 待机视频」那张卡加一张「客显 · 待机宣发」，换素材、切回的做法都一样；没设时客显显示门店名。',
        patch(k) {
          const src = k.tid('design-slot-guide.screen.video');
          if (!src) return;
          const card = src.cloneNode(true);
          card.setAttribute('data-testid', 'design-slot-display.idle');
          k.swapText(card, '门店大屏 · 待机视频', '客显 · 待机宣发');
          k.swapText(card, '对客导览大屏还没有楼层图时循环播放（静音）；没设时显示「对客导览」', '收银台没打开手牌时，收银旁的客显循环播放（静音）；没设时显示门店名');
          src.after(card);
          k.mark(card, 'I01');
          scrollMainTo(src, 24);
        } },
    ],
    tweak: '通过后按你的意见补了：种类名写成「客显（平板）」，用另外买的红米平板（不用收银区那两台商米 Cpad）；一台收银机配一台客显；宣发先放一段循环视频。按新规矩去掉了「配对收银机」下面那行说明。（不用重评）',
    why: [
      '客显要先在后台登记、配对收银机、配好宣传视频，客显才知道显示哪一台收银机的账单。',
      '设备登记加一个种类「客显（平板）」，只多一项「配对收银机」；一台收银机只能配一台客显，重复配会被拦住。',
      '素材库加一个用途「客显 · 待机宣发」，放一段循环视频，和门店大屏的待机视频一个做法。',
      '刻意没加：亮度、翻页秒数、显示哪些字段这类选项，等真机用过再说。',
    ],
    decided: [
      '客显用另外买的红米平板，横放；目标设备里加上这一款。',
      '宣发先放一段循环视频（素材库一个用途放一份）。',
      '一台收银机配一台客显，配对时拦住重复。',
    ],
    eng: [
      '新功能，前后端。设备登记现在只有六种设备，没有客显；素材库的「用途」也没有客显用的。',
      '设备：加一个种类「客显」（编号前缀 DSP），接法照终端是「本机」；只多一列「配对的收银终端」。要迁移：设备种类的约束上追加一个值、加一列配对终端，配对终端加唯一约束（一对一）；迁移号先在 ROADMAP 登记。',
      '账号照「点餐平板」的做法：员工账号里建一个「客显」岗位的账号，只有看客显的权限；平板登录后在「本机终端」选自己是哪台客显，服务端只给它配对那台收银机的小票。',
      '素材库：照「门店大屏 · 待机视频」在登记表里加一行用途，不用迁移。',
      '测：同一台收银机配第二台客显 → 拒绝；客显账号调在店名单、结账接口 → 拒绝；没配对的客显取小票 → 取不到。',
    ],
  });
})();
