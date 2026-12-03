/* I12 专属手牌：管家经理在会员详情里配，分专号专柜、专号不专柜；配好以后随机配牌不派、本人到场才能发。发卡台那一处在 82-lib-fd.js（fdReserved） */
{
/** 会员详情里资料下面加一行「专属手牌」：二选一、一个牌号框、保存（照管家部「选择系统会员」那一行的写法） */
function i12Box(k, tag, kind, code) {
  const facts = k.q('.native-preview-facts'); if (!facts) return null;
  const opt = (v, label) => `<button type="button" role="radio" aria-checked="${kind === v}" class="${kind === v ? 'active' : ''}" data-testid="reserved-kind-${v}">${label}</button>`;
  const box = k.html(`<div class="field" data-testid="member-reserved-tag" data-kind="${kind}"><span>专属手牌</span><div class="inline-form"><div class="segmented" role="radiogroup" aria-label="专属手牌">${opt('tag_locker', '专号专柜')}${opt('tag_only', '专号不专柜')}</div><input value="${code}" aria-label="专属手牌牌号" data-testid="reserved-tag-code"><button type="button" class="btn btn-secondary" data-testid="reserved-tag-save">保存</button></div></div>`);
  facts.after(box);
  return k.mark(box, tag);
}
item({
  id: 'i12', rev: 2, group: '发卡台', ids: ['I12'], short: '专属手牌', kind: '新功能', side: '前后端',
  title: '专属手牌由管家经理在会员详情里配：分专号专柜、专号不专柜；配好以后随机配牌不派，本人到场才能发',
  now: [
    { img: 'img/now/concierge-member.png', note: '管家部「会员档案」能看到前台办的全部系统会员（这位是 L4 望岳·初，权益里有「专属锁牌号」），但没有地方配专属手牌。', crop: [800, 0, 640, 900] },
    { img: 'img/now/fd-tags.png', note: '发卡台随机配牌只排除锁定、停用、维修和在用的牌；没有「这张牌留给某位会员」，高等级会员的牌可能被派给普通客人。', crop: [88, 76, 872, 560] },
  ],
  steps: [
    { label: '专号专柜', snap: 'concierge-member', crop: [800, 0, 640, 900], cap: '会员详情里多一行「专属手牌」：选专号专柜，填牌号 C8568，柜号就是它。',
      patch(k) {
        const box = i12Box(k, 'I12', 'tag_locker', 'C8568');
        k.go(box?.querySelector('[data-testid="reserved-kind-tag_only"]'), 1);
      } },
    { label: '专号不专柜', snap: 'concierge-member', crop: [800, 0, 640, 900], cap: '选专号不专柜：只有牌号（举例 8888），没有柜子。',
      patch(k) {
        const box = i12Box(k, 'I12', 'tag_only', '8888');
        k.go(box?.querySelector('[data-testid="reserved-tag-save"]'), 2);
      } },
    { label: '发卡台', snap: 'fd-tags', crop: [88, 76, 872, 560], cap: 'C8568 照「不能发」的样子划线：随机配牌不派它，本人到场记上会员才能发。',
      patch(k) { fdReserved(k, 'I12', 'C8568'); } },
  ],
  why: [
    '按你的评审意见改（12-03）：分「专号专柜」「专号不专柜」两种。专号专柜的柜号就是牌号，不另填；专号不专柜只有牌号。去掉第一轮另填的「专柜」。',
    '会员详情里只多一行「专属手牌」：先选哪一种，再填一个牌号、保存；配好以后随机配牌不派这张牌，本人到场记上会员才能发。',
    '发卡台「手牌」视图里，专属的牌照「不能发」的样子划线，不加字、不加按钮；鼠标停上去照旧写着给谁留的。',
  ],
  eng: [
    '现状：一牌一柜，柜号就是牌号；系统里没有单独的「柜子」，柜子就是手牌（hand_tags，004_frontdesk.sql 建表，后来只加过柜型、芯片号、停用维修、锁定类别几列；docs/LOCKERS_V8149.md 第 1 节）。所以专号专柜不用另存柜号；专号不专柜的牌在系统里也是一张手牌，只是不当柜子用。',
    '迁移只给 hand_tags 加两列：reserved_member_id（保留给哪位会员，外键同时建索引）、reserve_kind（tag_locker 专号专柜 / tag_only 专号不专柜；两列同时有或同时空，CHECK 先 NOT VALID 再 VALIDATE）。不建保留表、不加到期时间；谁配的、什么时候配的记审计。',
    '后端：管家部会员详情加一个保存接口（带操作编号，权限「配置专属手牌」，见 a-perms），牌号要在手牌池里、没停用、没保留给别人，现在有客人在用也能配；自动配牌排除保留牌，发牌事务里核对记的会员就是保留的会员才放行。前端：会员详情加一行（二选一、一个牌号框、保存，照「选择系统会员」那一行的写法），发卡台保留牌照「不能发」的格子、带 data-reserved，手牌池只读显示。',
    '专号不专柜的衣物柜等业务答复：要另配一个柜，就要在来访上多记一个柜号，这是另一处改动，答复以后再定，这次不做。',
    '测：配了专号专柜以后，自动配牌不派这张牌；散客或别的会员用这张牌发牌被拒，本人记上会员能发；管家员工调保存接口被拒；同一张牌配给第二位会员被拒。',
  ],
  decided: [
    '配专属手牌的是管家经理（大客户部负责人）、店总、总裁；管家员工只能看。',
    '分专号专柜、专号不专柜两种：专号专柜柜号就是牌号；专号不专柜只有牌号，没有柜号。',
  ],
  ask: [
    '本人到场怎么核对？我建议发卡台记会员时用会员码或手机验证码，核对上才发这张牌。',
    '保留有没有期限？我建议不设期限、不自动解除；会员降档或不再享有时，由管家经理在会员详情里取消。',
  ],
  bizAsk: [
    '专号不专柜的客人，衣物放哪？发牌时要不要另给一个柜？我们建议照普通客人随机配一个柜。',
  ],
});
}
