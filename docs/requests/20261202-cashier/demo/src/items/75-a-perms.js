/* 后台配置：岗位权限里加两项（I21 外出收押金、I12 配置专属手牌与专柜） */
{
  /** 在「设立岗位」的某个分组里，照这一组已有的一行拷一行新的；after = 插在哪一项后面（权限编号），没有就放最后 */
  const addRow = (k, pos, group, key, label, on, after) => {
    const sec = k.tid(`pos-perm-${pos}-group-${group}`);
    if (!sec) return null;
    const list = sec.querySelector('.grid');
    const row = list.querySelector('label').cloneNode(true);
    const box = row.querySelector('input');
    box.setAttribute('data-testid', `pos-perm-${pos}-${key}`); box.checked = on;
    row.querySelector('span').textContent = label;
    const ref = after && k.tid(`pos-perm-${pos}-${after}`)?.closest('label');
    if (ref) ref.after(row); else list.append(row);
    // 组头的「勾了几 / 共几」跟着变
    const cnt = sec.querySelector('h4 + span');
    const [a, b] = cnt.textContent.split('/').map((x) => Number(x.trim()));
    cnt.textContent = `${a + (on ? 1 : 0)} / ${b + 1}`;
    k.mark(row, label === AWAY ? 'I21' : 'I12');
    return row;
  };
  /** 选中的岗位（快照里下拉框的选中项没带下来）、上面的「建议 n 项」「勾了 n 项」 */
  const setPos = (k, pos, plus) => {
    k.tid('position-permissions-select').value = pos;
    const n = (b) => { b.textContent = String(Number(b.textContent) + plus); };
    n(k.tid('position-permissions-select').closest('.flex.flex-wrap').querySelector('p b'));
    n(k.tid(`pos-perm-${pos}-off`).previousElementSibling);
  };
  const AWAY = '外出收押金';
  const RESERVE = '管家部：配置专属手牌'; // 照这一组已有各项的叫法
  item({
    id: 'a-perms', rev: 2, group: '后台配置', ids: ['I21', 'I12'], short: '岗位权限加两项', kind: '改现有功能', side: '前后端',
    title: '岗位权限加两项：「外出收押金」「配置专属手牌」，照现有的行勾选',
    crop: [228, 320, 1200, 580],
    now: [
      { img: 'img/now/r2c-perm-front.png', note: '「设立岗位」选前厅部员工：收押金、锁牌外出都算在「接待发牌、同行绑牌、挂账、换牌」这一项里，单给外出收押金分不出来；管家部一组也没有配专属手牌这一项。' },
    ],
    steps: [
      { label: '前厅部员工：默认勾上「外出收押金」', snap: 'r2c-perm-front', cap: '「前台手牌与账单」里多一行「外出收押金」，前厅部员工默认勾上，娱乐部员工也一样；「管家部」里多一行配专属手牌，不勾。',
        patch(k) {
          setPos(k, 'front.staff', 1);
          addRow(k, 'front.staff', '前台手牌与账单', 'frontdesk.awayDeposit', AWAY, true, 'frontdesk.operate');
          const r = addRow(k, 'front.staff', '管家部', 'concierge.reserveTag', RESERVE, false, null);
          k.go(r, 1);
        } },
      { label: '大客户部负责人（管家经理）：勾上「配置专属手牌」', snap: 'c-perm-vip', cap: '大客户部负责人就是管家经理：管家部一组新的一行默认勾上；「外出收押金」不勾。管家员工两项都不勾。',
        patch(k) {
          setPos(k, 'vip.lead', 1);
          addRow(k, 'vip.lead', '管家部', 'concierge.reserveTag', RESERVE, true, null);
          addRow(k, 'vip.lead', '前台手牌与账单', 'frontdesk.awayDeposit', AWAY, false, 'frontdesk.operate');
        } },
    ],
    why: [
      '按你的评审意见改（12-03）：「外出收押金」默认给前厅部、娱乐部的全体员工，第 1 步换成前厅部员工。',
      '两项都照现有的行出现在对应分组，「本组全选」、计数、和建议不同的黄点照旧。',
      '「外出收押金」单独一项：收银台收押金照旧，别的地方只认这一项，权限才分得开。',
      '「配置专属手牌」放在「管家部」一组，只给管家经理、店总、总裁。',
    ],
    eng: [
      '两个权限点在 shared/permissions.ts 登记（权限、名称、分组），页面不用另写；旧岗位表（专用账号用）同一份名单，也会多这两行。',
      '各岗位的默认权限存在 position_suggestions：数据迁移只加行，front.lead、front.staff、ent.lead、ent.staff 加 frontdesk.awayDeposit，vip.lead、gmo 加 concierge.reserveTag，照 781_canteen_duties_v8244.sql 的写法，同时记 position_config_log；总裁固定拥有全部权限，不用加。',
      '外出收押金：I21 的独立页和它收押金的接口只认 frontdesk.awayDeposit；收银台 F8 收押金照旧认现在那一项（接待发牌、同行绑牌、挂账、换牌）。配置专属手牌：I12 会员详情的保存接口认 concierge.reserveTag。',
      '测：前厅部员工调外出收押金接口成功，没这一项的岗位被拒；收银台 F8 收押金照旧；大客户部员工调专属手牌的保存接口被拒、大客户部负责人成功；迁移后各岗位的建议项数和加的行对得上。',
    ],
    decided: [
      '「外出收押金」默认给前厅部、娱乐部的全体员工。',
      '收银台收押金照旧；别的地方收押金只认「外出收押金」这一项。',
      '「配置专属手牌」只给管家经理（大客户部负责人）、店总、总裁；管家员工不给，只能看。',
    ],
  });
}
