/* 后台配置 · 管家部「预约与接待」里的团队预约（I09，整页）：多两个小页签「团队预约」「团队套餐」；按日期看团、上传 Excel（选文件 → 预览 → 导入）、新建 / 修改一个团。页面块「管家部」照搬这几步 */
{
const SVG = (cls, paths, size = 15) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide ${cls}" aria-hidden="true">${paths}</svg>`;
const I_UP = SVG('lucide-upload', '<path d="M12 3v12"></path><path d="m17 8-5-5-5 5"></path><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>', 17);
const I_PLUS = SVG('lucide-plus', '<path d="M5 12h14"></path><path d="M12 5v14"></path>', 17);
const I_PLUS_S = SVG('lucide-plus', '<path d="M5 12h14"></path><path d="M12 5v14"></path>', 13);
const I_EDIT = SVG('lucide-pencil', '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"></path><path d="m15 5 4 4"></path>', 13);
const I_SHEET = SVG('lucide-file-spreadsheet', '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"></path><path d="M14 2v4a2 2 0 0 0 2 2h4"></path><path d="M8 13h2"></path><path d="M14 13h2"></path><path d="M8 17h2"></path><path d="M14 17h2"></path>', 18);
const I_CHECK = SVG('lucide-check', '<path d="M20 6 9 17l-5-5"></path>');
const ST = (tone, text, state) => `<span class="status status-${tone}" data-state="${state}"><i></i>${text}</span>`;
/** 12/03 这一天的团：预定号、团名、负责人、电话、人数、套餐、付款方式（自付的写在下面一行）、状态 */
const TODAY = [
  ['T012', '华南建工团建', '陈经理', '19900012012', 20, '团建 A 套餐', '全部挂主', '', ST('orange', '已到 5 / 20', 'arriving')],
  ['T013', '读书会', '林女士', '19900012013', 8, '团建 B 套餐', '部分挂主', '酒水、足疗自付', ST('gray', '未到 0 / 8', 'booked')],
  ['T015', '物流公司年会', '黄先生', '19900012015', 24, '年会套餐', '全部挂主', '', ST('green', '到齐 24 / 24', 'full')],
];
const PKGS = [
  ['团建 A 套餐', '¥398.00', '门票（含餐）、自助晚餐', true],
  ['团建 B 套餐', '¥298.00', '门票（不含餐）、简餐一份', true],
  ['年会套餐', '¥598.00', '门票（含餐）、自助晚餐、足疗 60 分钟', true],
  ['夏季团建套餐', '¥358.00', '门票（含餐）、冰饮一杯', false],
];
const COLS = ['预定号', '团名', '负责人', '电话', '人数', '到店日期', '套餐', '付款方式', '自付项目'];
/**
 * 「预约与接待」页里「预约安排」「到店服务」后面多两个小页签：团队预约、团队套餐。标题、说明条、日期切换都是页面原来的。
 * tab = 'team' | 'pkg'；mark = 背景上标不标（弹窗那几步不标）。标注顺序照图上从上到下：右上角按钮、下面那一块（小页签 + 表格）
 */
function teamPage(k, tab, mark) {
  const acts = k.q('.heading-actions');
  acts.innerHTML = `<button class="btn btn-secondary" data-act="new" data-testid="team-new">${I_PLUS}新建团队</button><button class="btn btn-primary" data-act="up" data-testid="team-upload">${I_UP}上传团队预约</button>`;
  const panel = k.q('section.panel');
  const tabs = panel.querySelector('.sectiontabs');
  [...tabs.children].forEach((b) => { b.className = ''; });
  tabs.insertAdjacentHTML('beforeend', `<button class="${tab === 'team' ? 'selected' : ''}" data-act="team" data-testid="tab-team">团队预约<span>3</span></button><button class="${tab === 'pkg' ? 'selected' : ''}" data-act="pkg" data-testid="tab-team-pkg">团队套餐<span>${PKGS.length}</span></button>`);
  let body;
  if (tab === 'pkg') {
    panel.querySelector('.panel-header').outerHTML = `<div class="panel-header"><div><h2>团队套餐</h2></div><button class="text-btn" data-testid="team-pkg-new">新增套餐${I_PLUS_S}</button></div>`;
    body = `<div class="table-scroll" data-testid="team-pkg-table"><table class="data-table"><thead><tr><th>名称</th><th>每人价</th><th>含哪些项目</th><th>启用</th><th>操作</th></tr></thead><tbody>${PKGS.map(([n, p, c, on]) => `<tr><td><strong>${n}</strong></td><td>${p}</td><td>${c}</td><td>${on ? ST('green', '启用', 'on') : ST('gray', '停用', 'off')}</td><td><div class="table-actions"><button class="text-btn">修改${I_EDIT}</button></div></td></tr>`).join('')}</tbody></table></div>`;
  } else {
    // 「接待日程」和日期切换照旧：看哪一天来哪些团
    body = `<div class="table-scroll" data-testid="team-table"><table class="data-table"><thead><tr>${['预定号', '团名', '负责人', '电话', '人数', '套餐', '付款方式', '状态', '操作'].map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${TODAY.map(([no, name, lead, tel, size, pkg, pay, self, st]) => `<tr data-booking="${no}"><td><strong>${no}</strong></td><td><strong>${name}</strong></td><td>${lead}</td><td>${tel}</td><td>${size}</td><td>${pkg}</td><td>${pay}${self ? `<small class="cell-sub">${self}</small>` : ''}</td><td>${st}</td><td><div class="table-actions"><button class="text-btn" data-edit="${no}">修改${I_EDIT}</button></div></td></tr>`).join('')}</tbody></table></div>`;
  }
  const tbl = k.html(body);
  panel.querySelector('.empty-state').replaceWith(tbl);
  // 这一块自己裁掉超出的部分，标注贴在外面套的一层（不占位置、不改样式）上才不会被裁掉
  if (mark) {
    if (tab === 'team') k.mark(acts, 'I09');
    const wrap = document.createElement('div'); panel.before(wrap); wrap.appendChild(panel);
    k.mark(wrap, 'I09');
  }
  return { panel, acts, tabs };
}
/** 「登记新预约」那个真实弹窗改标题、换内容；wide = 宽一号的弹窗（管家部现成的 modal-wide） */
function modal(k, title, wide, content, footer) {
  const box = k.q('.modal-box'); if (!box) return null;
  box.setAttribute('aria-label', title); if (wide) box.classList.add('modal-wide');
  // 真实弹窗后面那层是毛玻璃；评审页缩放显示时毛玻璃边上会映出重影，这里只留压暗，不改弹窗本身
  const scrim = k.q('.modal-scrim'); if (scrim) scrim.style.backdropFilter = 'none';
  box.querySelector('.modal-heading h2').textContent = title;
  box.querySelector('.modal-content').innerHTML = content;
  box.querySelector('.modal-footer').innerHTML = footer;
  k.mark(box, 'I09');
  return box;
}
/** 弹窗底部照真实弹窗：左边「实际操作账号由系统记录」，右边按钮 */
const FOOT = (btns) => `<span class="muted small">实际操作账号由系统记录</span>${btns}`;
const CANCEL = '<button type="button" class="btn btn-secondary">取消</button>';
item({
  id: 'a-team', wide: true, rev: 2, group: '后台配置', ids: ['I09'], short: '管家部：团队预约与套餐', kind: '新功能', side: '前后端',
  title: '管家部「预约与接待」加「团队预约」「团队套餐」两个小页签：按日期看团、上传 Excel（先预览再导入）、新建 / 修改一个团',
  now: [
    { img: 'img/now/concierge-appts.png', note: '管家部「预约与接待」是按会员一条条记的协调预约（演示库里今天没有），前台调不出来；没有团队预约、没有上传，也没有团队套餐。' },
  ],
  steps: [
    { label: '团队列表', snap: 'concierge-appts',
      cap: '「预约与接待」里多两个小页签：团队预约按日期一行一个团，状态跟着前台发牌自动变（未到、已到 5 / 20、到齐）。',
      patch(k) {
        const { panel, acts } = teamPage(k, 'team', true);
        k.go(acts.querySelector('[data-act="up"]'), 1);
        k.go(acts.querySelector('[data-act="new"]'), 3);
        k.go(panel.querySelector('[data-edit="T012"]'), 3);
        k.go(panel.querySelector('[data-act="pkg"]'), 4);
      } },
    { label: '上传', snap: 'r2d-cg-appt-new',
      cap: '上传：先下载模板，一行一个团填好，再选 Excel 文件。',
      patch(k) {
        teamPage(k, 'team', false);
        const box = modal(k, '上传团队预约', true,
          `<div class="evidence-pick-actions"><label class="btn btn-secondary small-btn" data-act="pick" data-testid="team-upload-pick">${I_UP}选择 Excel 文件<input type="file" accept=".xlsx,.csv" aria-label="选择 Excel 文件"></label><button type="button" class="text-btn" data-testid="team-upload-template">下载模板</button></div>
          <div class="form-section-title">模板</div>
          <div class="table-scroll"><table class="data-table"><thead><tr>${COLS.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody><tr><td>T016</td><td>新城物业</td><td>王主管</td><td>19900012016</td><td>15</td><td>2026/12/05</td><td>团建 A 套餐</td><td>全部挂主</td><td></td></tr></tbody></table></div>`,
          FOOT(`${CANCEL}<button class="btn btn-primary" disabled="">${I_CHECK} 预览</button>`));
        k.go(box?.querySelector('[data-act="pick"]'), 2);
      } },
    { label: '预览', snap: 'r2d-cg-appt-new',
      cap: '先预览再导入：每行写新建、更新还是有错；第 5 行的套餐不在团队套餐里，写了原因、不导入。',
      patch(k) {
        teamPage(k, 'team', false);
        const rows = [
          ['第 2 行', 'T016', '新城物业', '王主管', '19900012016', 15, '2026/12/05', '团建 A 套餐', '全部挂主', '', ST('green', '新建', 'new'), ''],
          ['第 3 行', 'T017', '青年摄影协会', '赵先生', '19900012017', 12, '2026/12/06', '团建 B 套餐', '部分挂主', '酒水自付', ST('green', '新建', 'new'), ''],
          ['第 4 行', 'T013', '读书会', '林女士', '19900012013', 10, '2026/12/03', '团建 B 套餐', '部分挂主', '酒水、足疗自付', ST('gray', '更新', 'update'), '人数 8 → 10'],
          ['第 5 行', 'T018', '东区车友会', '孙女士', '19900012018', 30, '2026/12/07', '<strong class="orange-text">团建 C 套餐</strong>', '全部挂主', '', ST('orange', '有错，不导入', 'error'), '团队套餐里没有这个套餐'],
        ];
        const box = modal(k, '上传团队预约', true,
          `<div class="form-member-summary"><span class="avatar">${I_SHEET}</span><div><strong>团队预约-12月第一周.xlsx</strong></div></div>
          <div class="table-scroll"><table class="data-table"><thead><tr><th>行</th><th>预定号 · 团名</th><th>负责人 · 电话</th><th>人数</th><th>到店日期</th><th>套餐</th><th>付款方式</th><th>这一行</th></tr></thead><tbody>${rows.map(([r, no, name, lead, tel, size, date, pkg, pay, self, st, why]) => `<tr><td>${r}</td><td><strong>${no}</strong><small class="cell-sub">${name}</small></td><td>${lead}<small class="cell-sub">${tel}</small></td><td>${size}</td><td>${date}</td><td>${pkg}</td><td>${pay}${self ? `<small class="cell-sub">${self}</small>` : ''}</td><td>${st}${why ? `<small class="cell-sub" data-why>${why}</small>` : ''}</td></tr>`).join('')}</tbody></table></div>`,
          FOOT(`<button type="button" class="btn btn-secondary" data-testid="team-upload-repick">换一个文件</button><button class="btn btn-primary" data-act="import" data-testid="team-upload-import">${I_CHECK} 导入 3 行</button>`));
        const bad = box?.querySelectorAll('tbody tr')[3]; if (bad) k.mark(bad, 'I09');
        k.go(box?.querySelector('[data-act="import"]'), 0);
      } },
    { label: '新建 / 修改', snap: 'r2d-cg-appt-new',
      cap: '列表里点「修改」或右上角「新建团队」，弹出同一个窗口，字段和模板的列一样。',
      patch(k) {
        teamPage(k, 'team', false);
        const sel = (name, opts, on) => `<select name="${name}">${opts.map((o) => `<option${o === on ? ' selected=""' : ''}>${o}</option>`).join('')}</select>`;
        const box = modal(k, '修改团队预约', false,
          `<div class="form-grid">
            <label class="field"><span>预定号 *</span><input value="T012" readonly=""></label>
            <label class="field"><span>到店日期 *</span><input type="date" value="2026-12-03"></label>
            <label class="field"><span>团名 *</span><input value="华南建工团建"></label>
            <label class="field"><span>人数 *</span><input type="number" min="5" value="20"></label>
            <label class="field"><span>负责人 *</span><input value="陈经理"></label>
            <label class="field"><span>负责人电话 *</span><input value="19900012012"></label>
            <label class="field"><span>套餐 *</span>${sel('pkg', ['团建 A 套餐', '团建 B 套餐', '年会套餐'], '团建 A 套餐')}</label>
            <label class="field"><span>付款方式 *</span>${sel('pay', ['全部挂主', '部分挂主'], '全部挂主')}</label>
            <label class="field field-wide"><span>自付项目</span><input value=""></label>
          </div>`,
          FOOT(`${CANCEL}<button class="btn btn-primary" data-act="save" data-testid="team-save">${I_CHECK} 保存</button>`));
        k.go(box?.querySelector('[data-act="save"]'), 0);
      } },
    { label: '团队套餐', snap: 'concierge-appts',
      cap: '团队套餐：名称、每人价、含哪些项目、启用；新建团队、上传预约时套餐只能从这里选。',
      patch(k) {
        const { tabs } = teamPage(k, 'pkg', true);
        k.go(tabs.querySelector('[data-act="team"]'), 0);
      } },
  ],
  why: [
    '按你的评审意见改（12-03）：做成整页 demo，四样都能点开看：团队列表、上传 Excel（选文件、预览、有错的行写原因）、新建 / 修改一个团、团队套餐。',
    '放在管家部「预约与接待」里，多两个小页签，顶上那排导航不加；哪天来哪些团用页面原来的日期切换看。管家对接团队、提前配好套餐，前台到时候按预定号调出来发牌，套餐和付款方式不用现场再问。',
    '列表一行一个团，「已到 5 / 20」跟着前台发牌自动变，管家在这里就能看到人来了多少。',
    '上传先预览：每行写清是新建、更新还是有错，有错的那行不导入、写明原因，其余照导；同一个预定号再传一次就是更新（比如改人数）。页面上不写说明句；没加签字、统计和报表，签字在前台入场时记。',
  ],
  decided: [
    '团队套餐由管家部在后台配，团队预约用 Excel 模板上传（「团队接待」那张第 4 条你已确认）。',
  ],
  ask: [
    '团队套餐在哪配？我建议就在「预约与接待」的「团队套餐」小页签里（第 5 步），管家经理能改，管家员工只能选。',
    '预约模板要哪些列？我建议：预定号、团名、负责人、电话、人数、到店日期、套餐、付款方式（全部挂主 / 部分挂主）、自付项目。',
    '每人价要不要和价目表挂钩（门票 + 项目自动算）？我建议先手填一个每人价，不自动算，算法以后再定。',
  ],
  bizAsk: [
    '团队预约谁来填：我们建议团队预定那边按模板一行一个团填好，交给管家部上传；临时加人、改日期，管家在这里改一下就行。',
    '预定号怎么给到团的负责人：我们建议管家部登记后把预定号发给负责人（短信或微信），到店报预定号或负责人姓名就能调出来。',
  ],
  eng: [
    '和「团队接待」同一份迁移：团队预约表（字段见那张）。团队套餐不建表，存现有的键值设置里一个键（名称、每人价、含的项目、启用），停用不删，旧预约照旧显示套餐名。',
    '页面：管家部「预约与接待」加两个小页签（团队预约、团队套餐），借现成的版面：日期切换、表格、状态胶囊（带 data-state）、弹窗用现成的宽弹窗；顶上导航不加，不另开后台页面。新按钮、页签都带 data-testid（team-upload、tab-team 等）。',
    '上传复用现有的表格读取（菜品导入那套：CSV / Excel，先预览、逐行写问题）；按预定号新建或更新，有错的行跳过、其余照导；已经有人到的团，人数不许改得比已到的少（保存时拒绝并说明，页面上不预先写）。',
    '权限：新建、修改、上传给管家（用管家部现有的权限）；团队套餐新增、修改、停用只给管家经理。',
    '测：① 上传 4 行（2 新建、1 更新、1 套餐不存在）→ 导入 3 行，有错那行原因对、库里没有它；② 同一预定号再传一次是更新、不是新增；③ 人数改得比已到少 → 拒绝；④ 管家员工改团队套餐 → 拒绝。',
  ],
});
}
