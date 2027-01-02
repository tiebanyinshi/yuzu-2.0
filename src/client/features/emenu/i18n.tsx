// 平板点餐页的「中 / EN」（8.0.13，docs/EMENU.md 第 11.1 节）：界面上的字两种语言各一份，菜品、分类的内容按语言取。
//
// 规则（PENDING_DECISIONS「8.0.13」EN2–EN7；8.4.x 起按「英文页面不留中文」EE1–EE7，docs/EMENU.md 第 23 节）：
//   · 切到英文：只显示英文——菜名、分类、售罄这些下面不再带中文小字（原来的 EN2），给服务员看的几处也只有英文（原来的 QZ6）；
//   · 没录英文时：菜名、分类、规格、选项、时段这几样名字照旧显示中文（不然客人分不清是哪道，后台顶上列出来补）；
//     小字、介绍、属性、单位、竖排小标题这些可有可无的不显示（原来的 EN4 显示中文）；本来就没有汉字的（如「BBQ」）照样显示；
//   · 单位、规格、常见的忌口内置了英文（@shared/emenu），后台填了的以后台的为准；
//   · 门店系统的拒绝按拒绝码给英文（errorEn），没有对应英文的写「门店系统拒绝了（拒绝码）」；
//   · 进厨房的备注仍是中文选项：这里只管显示。
// 后台的版面预览也用这一份（不包 LangProvider 时是中文）。

import { createContext, useContext } from 'react';
import { repeatAgo } from '@shared/repeat-order';
import {
  EMENU_BLOCK_LABELS,
  dishOpensAt,
  emenuHasZh,
  EMENU_MAX_CUSTOM_NOTE,
  EMENU_MAX_DISH_NOTE,
  EMENU_MAX_GUESTS,
  EMENU_MAX_LINES,
  EMENU_PIN_LENGTH,
  emenuOptionEn,
  emenuSpecLabelEn,
  emenuUnitEn,
  type EmenuBlock,
  type EmenuDishView,
  type EmenuLang,
  type EmenuSpecView,
} from '@shared/emenu';

export type Lang = EmenuLang;

const LangContext = createContext<Lang>('zh');
export const LangProvider = LangContext.Provider;
export const useLang = (): Lang => useContext(LangContext);

// ───────────────────────── 界面上的字 ─────────────────────────

const ZH = {
  // 起始页与「输入信息」
  startAria: '开始点餐',
  fieldTag: '手牌',
  fieldTable: '桌号',
  fieldGuests: '人数',
  fieldPin: '密码',
  cancel: '取消',
  startOrdering: '开始点单',
  needTag: '请输入手牌号',
  // 断网（餐厅第 3b 批）：只填桌号，单先存在这台平板上，网通了自动发给厨房
  offlineHint: '断网了：只填桌号，手牌不用填，酒水点不了；单先存在这台平板上，网通了自动发给厨房',
  offlineNeedBuffet: '断网了：只有自助餐区的桌能先点，这张桌请找服务员',
  offlineBar: (n: number) => (n > 0 ? `断网了 · ${n} 单存在这台平板上，网通了自动发给厨房 · 请别刷新页面` : '断网了 · 自助餐区的桌只填桌号照样能点 · 请别刷新页面'),
  queueBar: (n: number) => `${n} 单待补发，正在发给厨房`,
  queueRefusedBar: (n: number) => `${n} 单补发没成，请服务员处理`,
  needTable: '请输入桌号',
  needGuests: `请输入人数（1–${EMENU_MAX_GUESTS}）`,
  needPin: `请服务员输入 ${EMENU_PIN_LENGTH} 位点单密码`,
  pickTag: '是哪一张手牌？',
  network: '连不上门店系统，请稍后再试',
  keyClear: '清空',
  keyBack: '退格',
  // 顶栏
  search: '搜索',
  tagPill: '手牌',
  /** 只填桌号的这一次点餐（餐厅第 3 批）：顶栏那一块写桌号 */
  tablePill: '桌',
  tagAria: (code: string, table = false) => `${table ? '桌' : '手牌'} ${code}，点这里结束点餐`,
  orderAria: (count: number) => `订单（未下单 ${count} 份）`,
  orderPendingAria: '订单（有一单结果待确认）',
  langAria: '切换到英文',
  // 菜单
  addAria: (name: string) => `把${name}加进未下单`,
  close: '关闭',
  prevDish: '上一道',
  nextDish: '下一道',
  specSoldOut: '这个规格已售罄',
  specOff: '这个规格已下架',
  noMenuPreparing: '菜单还在准备',
  // 加菜的提示条
  pendingFirst: '上一单结果待确认，请先请服务员处理',
  dishBlocked: (name: string, why: string) => `「${name}」${why}`,
  specBlocked: (name: string, soldOut: boolean) => `「${name}」这个规格${soldOut ? '已售罄' : '已下架'}`,
  maxPerDish: '一道菜一单最多 99 份',
  onlyLeft: (name: string, n: number) => `「${name}」今天只剩 ${n} 份`,
  maxLines: `一单最多 ${EMENU_MAX_LINES} 行，请先下单再接着点`,
  added: (name: string, label: string) => `${name}${label ? `（${label}）` : ''} 加进未下单了`,
  // 搜索
  searchPlaceholder: '搜一搜想吃的菜',
  searchEmpty: '没有找到，换个字试试',
  // 订单抽屉
  tableLabel: '桌号：',
  tabCart: '未下单',
  tabOrdered: '已下单',
  cartEmpty: '还没有点菜',
  cartEmptyHint: '翻翻菜单，点菜旁边的加号',
  less: (name: string) => `${name}少一份`,
  more: (name: string) => `${name}多一份`,
  remark: '整单备注',
  remarkWith: (text: string) => `整单备注：${text}`,
  dishNote: '备注',
  dishNoteEdit: '已备注',
  dishNoteAria: (name: string) => `给${name}添加单品备注`,
  dishNotePlaceholder: `这道菜的忌口或要求（最多 ${EMENU_MAX_DISH_NOTE} 字）`,
  dishNoteClear: '清空这道菜备注',
  submit: '下单（请呼叫服务员）',
  cartNoteBefore: '这一单 ',
  cartNoteAfter: '，记在手牌上，离店时一起结',
  // 自助桌的酒水另收费（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 3 节）：小标、两行数、不给这样配的加料、断网点不了
  paidBadge: '另收费',
  splitFree: (n: number) => `自助菜品 ${n} 份（结算 ¥0）`,
  splitPaid: (n: number, money: string, tag: string) => `另收费酒水 ${n} 份，合计 ${money}${tag ? `，记入手牌 ${tag}` : ''}`,
  splitNote: '自助菜品不收钱；另收费的酒水离店时一起结',
  drinkSeparate: '酒水请单独点',
  offlineDrinks: '断网时点不了酒水',
  refusedRow: '这一样没下成，请减掉或换一样',
  goneDish: '这道菜',
  goneProblem: '已经不在菜单上，请减掉',
  blockedProblem: (why: string) => `${why}，请减掉`,
  leftProblem: (n: number) => `今天只剩 ${n} 份，请减到 ${n} 份`,
  cartHasBlocked: '有菜现在点不了，请先减掉',
  // 已下单（要点单密码，MX5）
  orderedAsk: '已下单的内容请服务员输点单密码查看',
  orderedChecking: '正在核对…',
  orderedOffline: '断网点餐时看不了已下单的内容，网通了再点这张桌查看',
  orderedEmpty: '这张手牌还没有下过单',
  orderedTable: (name: string) => `本桌自助已点 · 桌 ${name}`,
  orderedTag: (code: string) => `记在手牌 ${code} 上的`,
  orderedNone: '还没有',
  orderedDue: (money: string) => `应付 ${money}`,
  orderedTotal: '应付合计：',
  orderedAt: (time: string) => `截至 ${time}`,
  orderedRefresh: '刷新',
  // 备注抽屉
  tabAvoid: '忌口',
  tabServe: '起菜方式',
  noOptions: '没有可选的项',
  customPlaceholder: `别的要求写在这里（最多 ${EMENU_MAX_CUSTOM_NOTE} 个字）`,
  customAria: '自定义备注',
  customOpen: '自定义备注',
  remarkDone: '备注完成',
  // 确认下单、下单成功、结束点餐
  placeOrder: '下单',
  placing: '正在下单…',
  endBody: (code: string, table = false): [string, string, string] => [table ? '桌 ' : '手牌 ', code, ' 的这次点餐到这里结束，回到选桌页。'],
  endCart: (n: number) => `没下单的 ${n} 份菜留在这台平板上，3 小时内再进来还在；已经下单的不受影响。`,
  endCartLost: (n: number) => `断网点餐没有手牌，没下单的 ${n} 份菜不会留下；已经下单的不受影响。`,
  endNoCart: '已经下单的菜不受影响。',
  keepOrdering: '接着点',
  finish: '结束',
  /** 确认框里的单子：收费区的桌只有一行 */
  confirmTotal: (money: string, tag: string) => `合计 ${money}，记入手牌 ${tag}`,
  guestsFixed: '改人数请回选桌页',
  /** 下好了那一屏：门店系统记下的数（手牌只露末两位） */
  doneFree: (n: number) => `自助菜品 ${n} 份 ¥0`,
  donePaid: (n: number, money: string, tag: string) => `另收费酒水 ${n} 份 ${money} 记入手牌 ${tag}`,
  doneTotal: (money: string, tag: string) => `合计 ${money} 记入手牌 ${tag}`,
  doneTable: (name: string) => `已记在桌 ${name}`,
  // 服务员那一步：确认下单、结果待确认、没有下成、退出登录（8.1.6，QZ6：切到英文时英文在上、这里的中文在下）
  otherPending: '这台平板上还有一单结果待确认，请先处理完再下新的一单',
  pendingOtherContext: '这台平板还有一笔待确认的单，请回到原门店和账号处理；找不到原记录请联系店主',
  pendingAtDesk: '有一单结果待确认，请先处理',
  storeFailed: '这次没有下单。请保留这个页面，让服务员先核对点单记录。',
  queueFailed: '断网了，这台平板又存不下这一单（存储空间满了或被禁用），这一单没有下。请找服务员。',
  queuedRefused: (reason: string) => `断网时存在平板上的这一单，补发时门店系统没收：${reason}。请问一下客人，作废以后要的话在点单页重新点。`,
  stillPending: (reason: string) => `${reason}（原来那一单仍待确认）`,
  retryRefused: (reason: string) => `重新提交被拒绝（${reason}），但原来那一单会不会生效还不确定`,
  serverTrouble: '门店系统出了点问题',
  unsure: (reason: string) => `${reason}，这一单有没有下成暂时不确定`,
  abandoned: '原来那一单已作废，没有下成；要点的话请重新开始点单',
  checkMiss: (pin: boolean) => `暂时没有查到已经下单，原来的请求可能还在路上。可以${pin ? '输点单密码' : ''}重新提交（不会重复），或者作废后重填。`,
  checkFailed: (reason: string) => `还是确认不了：${reason}`,
  abandonUnfinished: '作废没有完成，原来那一单仍待确认',
  abandonFailed: (reason: string) => `作废没有完成，原来那一单仍待确认：${reason}`,
  notPlaced: (reason: string) => `这一单没有下成：${reason}。菜还在「未下单」里，可以改了再下单。`,
  refused: '门店系统拒绝了',
  gotIt: '知道了',
  notPlacedOnly: (reason: string) => `这一单没有下成：${reason}。`,
  notPlacedDesk: (reason: string) => `这一单没有下成：${reason}。菜留在这台平板上，回选桌页重新点这张桌。`,
  repeatLine: (name: string, quantity: number, minutes: number) => `${name} ×${quantity}（${repeatAgo(minutes)}）`,
  repeatAsk: (total: number) => `${total ? `等 ${total} 样，` : ''}这一单还没有下，还要再加一份吗？`,
  repeatNo: '先不加',
  repeatYes: '再加一份',
  repeatStopped: '刚点过同样的，先不加',
  previewOnly: '这是工作台的预览：不能下单',
  pinStep: `这一步要服务员输入 ${EMENU_PIN_LENGTH} 位点单密码`,
  thisOrder: '这一单',
  pendingAmount: (n: number, total: string) => `${n} 份 ¥${total}`,
  checkResult: '查回结果',
  resubmit: '重新提交',
  abandon: '作废重填',
  pendingHintPin: '刚才那一单没有收到门店系统的答复。请服务员处理：先查回；查不到就输密码重新提交（不会重复下单），或作废后重填。',
  pendingHint: '请先点「查回结果」；查不到就点「重新提交」（不会重复下单），或「作废重填」后改了再下。',
  notNow: '先不处理',
  // 返回 / 退出（8.1.15，TC1–TC10）：左下角的键、退出界面
  leaveKeyExit: '退出',
  leaveKeyBack: '返回',
  leaveKeyPreview: '退出预览',
  leaveStay: '留在这里',
  leaveEndNote: (code: string, n: number, table = false) =>
    n > 0 ? `${table ? '桌' : '手牌'} ${code}：没下单的 ${n} 份会清掉，已经下单的不受影响` : `${table ? '桌' : '手牌'} ${code}：已经下单的不受影响`,
  leaveHome: '返回工作台',
  signOutFull: '退出登录',
  leaveHolding: '继续按住…',
  leaveHoldSub: '按住 1.5 秒',
  leaveHoldHint: '员工的键要按住约 1.5 秒才生效（免得误触）',
  leaveStaffNote: '返回工作台：回到门店系统；退出登录：换一个账号。都要按住',
  leaveStaffNoteDevice: '退出这台平板登录的账号，回到登录页；要重新登录才能点餐。要按住',
  leaveWarnCart: (n: number) => `还有 ${n} 份没下单，离开后清掉`,
  leaveWarnPending: '有一单结果待确认：记在这台平板上，回来以后先处理它',
  leaveWho: (name: string) => `现在登录的是：${name}`,
  leaveGoing: '正在离开…',
  leavePreviewBody: '这是工作台的预览（草稿，不能下单）。退出预览回到工作台。',
  leaveKeepPreview: '接着看',
  leaveConfirm: '确认离开',
  leavePinHint: '离开平板点餐要一位点单的同事输入点单密码。',
  leaveNoPin: '连不上门店系统，核对不了点单密码：按住约 1.5 秒就能离开',
  // 读屏的说明：翻页圆点、数字键
  prevCategory: '上一个分类',
  nextCategory: '下一个分类',
  pageNo: (n: number) => `第 ${n} 页`,
  keyDot: '点',
  // 打开菜单、没有菜单、没有开启
  opening: '正在打开菜单…',
  cannotReach: '连不上门店系统',
  tryAgain: '再试一次',
  menuNotSet: '请店主在「后台 → 电子菜单」里排好分类与版面',
  emenuOff: '平板点餐没有开启',
  // 8.1.17（BW9）：选做法、加料（docs/DISHES_V8117.md 第 5 节）；这台平板点不了的出品口（BW3）
  optionsTitle: '做法',
  optionsRequired: '必选',
  optionsPickOne: '选一种',
  optionsAny: '可多选',
  optionsMore: '其他做法',
  optionsAddons: '加料',
  optionsMissing: (group: string) => `请先选「${group}」`,
  optionsAdd: '加入未下单',
  optionsLess: (name: string) => `${name} 少一份`,
  optionsMoreOne: (name: string) => `${name} 多一份`,
  addonOfLine: (name: string) => `配 ${name}`,
  specUnavailable: '这个规格请找服务员点',
  // 8.1.17（BW7）：套餐里可换的一样
  optionsSwap: (name: string) => `套餐里的${name}`,
  optionsSwapNote: '可换 · 选一种',
  optionsAsIs: '不换',
  optionsSwapGone: (name: string) => `${name}今天没有了，请换一种`,
};

const EN: typeof ZH = {
  startAria: 'Start ordering',
  fieldTag: 'Tag',
  fieldTable: 'Table',
  fieldGuests: 'Guests',
  fieldPin: 'PIN',
  cancel: 'Cancel',
  startOrdering: 'Start ordering',
  needTag: 'Please enter your tag number',
  offlineHint: 'Offline: enter the table only, no tag needed, no drinks; your order is kept on this tablet and goes to the kitchen once back online',
  offlineNeedBuffet: 'Offline: only buffet tables can order now — please ask our staff for this table',
  offlineBar: (n) =>
    n > 0
      ? `Offline · ${n} order${n === 1 ? '' : 's'} kept on this tablet, sent once back online · please do not refresh`
      : 'Offline · buffet tables can still order by table number · please do not refresh',
  queueBar: (n) => `${n} order${n === 1 ? '' : 's'} waiting to be sent to the kitchen`,
  queueRefusedBar: (n) => `${n} order${n === 1 ? '' : 's'} could not be sent — staff please check`,
  needTable: 'Please enter the table number',
  needGuests: `Please enter the number of guests (1–${EMENU_MAX_GUESTS})`,
  needPin: `Staff: please enter the ${EMENU_PIN_LENGTH}-digit order PIN`,
  pickTag: 'Which tag is yours?',
  network: 'Cannot reach the store system — please try again shortly',
  keyClear: 'Clear',
  keyBack: 'Backspace',
  search: 'Search',
  tagPill: 'Tag',
  tablePill: 'Table',
  tagAria: (code, table = false) => `${table ? 'Table' : 'Tag'} ${code} — tap to finish ordering`,
  orderAria: (count) => `Your order (${count} in cart)`,
  orderPendingAria: 'Your order (one order is being confirmed)',
  langAria: 'Switch to Chinese',
  addAria: (name) => `Add ${name}`,
  close: 'Close',
  prevDish: 'Previous dish',
  nextDish: 'Next dish',
  specSoldOut: 'This option is sold out',
  specOff: 'This option is unavailable',
  noMenuPreparing: 'MENU IS ON THE WAY',
  pendingFirst: 'Your last order is still being confirmed — please ask our staff',
  dishBlocked: (name, why) => `${name}: ${why}`,
  specBlocked: (name, soldOut) => `${name}: this option is ${soldOut ? 'sold out' : 'unavailable'}`,
  maxPerDish: 'Up to 99 of one dish per order',
  onlyLeft: (name, n) => `${name}: only ${n} left today`,
  maxLines: `Up to ${EMENU_MAX_LINES} lines per order — please place this order first`,
  added: (name, label) => `${name}${label ? ` (${label})` : ''} added`,
  searchPlaceholder: 'Search dishes',
  searchEmpty: 'No matches — try another word',
  tableLabel: 'Table: ',
  tabCart: 'Cart',
  tabOrdered: 'Ordered',
  cartEmpty: 'Nothing here yet',
  cartEmptyHint: 'Browse the menu and tap + next to a dish',
  less: (name) => `One less ${name}`,
  more: (name) => `One more ${name}`,
  remark: 'Order notes',
  remarkWith: (text) => `Order notes: ${text}`,
  dishNote: 'Note',
  dishNoteEdit: 'Noted',
  dishNoteAria: (name) => `Add note for ${name}`,
  dishNotePlaceholder: `Note for this dish (up to ${EMENU_MAX_DISH_NOTE} chars)`,
  dishNoteClear: 'Clear dish note',
  submit: 'Place order (please call our staff)',
  cartNoteBefore: 'This order ',
  cartNoteAfter: ' · charged to your tag, pay when you leave',
  paidBadge: 'Paid Separately',
  splitFree: (n) => `Buffet dishes × ${n} (¥0)`,
  splitPaid: (n, money, tag) => `Drinks × ${n}, ${money}${tag ? `, charged to tag ${tag}` : ''}`,
  splitNote: 'Buffet dishes are free; drinks are paid when you leave',
  drinkSeparate: 'Please order drinks separately',
  offlineDrinks: 'Drinks cannot be ordered offline',
  refusedRow: 'Not placed — please remove or change it',
  goneDish: 'This dish',
  goneProblem: 'No longer on the menu — please remove',
  blockedProblem: (why) => `${why} — please remove`,
  leftProblem: (n) => `Only ${n} left today — please reduce to ${n}`,
  cartHasBlocked: 'Some dishes are unavailable — please remove them first',
  orderedAsk: 'Staff: please enter the order PIN to show placed orders',
  orderedChecking: 'Checking…',
  orderedOffline: 'Placed orders cannot be shown while ordering offline — open this table again once back online',
  orderedEmpty: 'No orders on this tag yet',
  orderedTable: (name) => `Buffet orders · Table ${name}`,
  orderedTag: (code) => `On tag ${code}`,
  orderedNone: 'Nothing yet',
  orderedDue: (money) => `Due ${money}`,
  orderedTotal: 'Total due: ',
  orderedAt: (time) => `As of ${time}`,
  orderedRefresh: 'Refresh',
  tabAvoid: 'Dietary',
  tabServe: 'Serving',
  noOptions: 'No options',
  customPlaceholder: `Anything else? (up to ${EMENU_MAX_CUSTOM_NOTE} characters)`,
  customAria: 'Add a note',
  customOpen: 'Add a note',
  remarkDone: 'Done',
  placeOrder: 'Place order',
  placing: 'Placing order…',
  endBody: (code, table = false) => [table ? 'This ends ordering for table ' : 'This ends ordering for tag ', code, ' and returns to the table page.'],
  endCart: (n) => `${n} item${n === 1 ? '' : 's'} in your cart stay on this tablet for 3 hours; placed orders are not affected.`,
  endCartLost: (n) => `Ordering offline without a tag: ${n} item${n === 1 ? '' : 's'} in your cart will not be kept; placed orders are not affected.`,
  endNoCart: 'Placed orders are not affected.',
  keepOrdering: 'Keep ordering',
  finish: 'Finish',
  confirmTotal: (money, tag) => `Total ${money}, charged to tag ${tag}`,
  guestsFixed: 'Edit on table page',
  doneFree: (n) => `Buffet dishes × ${n} ¥0`,
  donePaid: (n, money, tag) => `Drinks × ${n} ${money} on tag ${tag}`,
  doneTotal: (money, tag) => `Total ${money} on tag ${tag}`,
  doneTable: (name) => `Recorded on table ${name}`,
  otherPending: 'Another order on this tablet is still unconfirmed — please resolve it first',
  pendingOtherContext: 'An order is still unconfirmed. Return to its original store and account, or contact the owner.',
  pendingAtDesk: 'An order is waiting to be confirmed — please handle it first',
  storeFailed: 'This order was not sent. Please keep this page open and ask a staff member to check your orders.',
  queueFailed: 'Offline, and this tablet cannot keep the order (storage full or blocked) — it was not placed. Please ask our staff.',
  queuedRefused: (reason) =>
    `This order was kept on the tablet while offline and the store system refused it when sending: ${reason}. Please check with the guest, cancel it, and reorder at the POS if needed.`,
  stillPending: (reason) => `${reason} (the earlier order is still unconfirmed)`,
  retryRefused: (reason) => `Resubmitting was refused (${reason}), but the earlier order may still go through`,
  serverTrouble: 'The store system ran into a problem',
  unsure: (reason) => `${reason} — not sure yet whether this order went through`,
  abandoned: 'The earlier order was cancelled and not placed — start again to order',
  checkMiss: (pin) => `No placed order found yet; the request may still be on its way. Resubmit${pin ? ' with the PIN' : ''} (no duplicate), or cancel and redo.`,
  checkFailed: (reason) => `Still cannot confirm: ${reason}`,
  abandonUnfinished: 'Cancelling did not finish — the earlier order is still unconfirmed',
  abandonFailed: (reason) => `Cancelling did not finish — the earlier order is still unconfirmed: ${reason}`,
  notPlaced: (reason) => `This order was not placed: ${reason}. Your dishes are still in the cart — adjust and order again.`,
  refused: 'Refused by the store system',
  gotIt: 'OK',
  notPlacedOnly: (reason) => `This order was not placed: ${reason}.`,
  notPlacedDesk: (reason) => `This order was not placed: ${reason}. Your dishes are kept on this tablet.`,
  repeatLine: (name, quantity, minutes) => `${name} ×${quantity} (${minutes < 1 ? 'just now' : `${minutes} min ago`})`,
  repeatAsk: (total) => `${total ? `${total} items in all. ` : ''}This order is not placed yet. Order these again?`,
  repeatNo: 'Not now',
  repeatYes: 'Order again',
  repeatStopped: 'the same items were ordered a moment ago',
  previewOnly: 'Workbench preview — ordering is off',
  pinStep: `Staff: please enter the ${EMENU_PIN_LENGTH}-digit order PIN`,
  thisOrder: 'Order',
  pendingAmount: (n, total) => `${n} item${n === 1 ? '' : 's'} · ¥${total}`,
  checkResult: 'Check result',
  resubmit: 'Resubmit',
  abandon: 'Cancel & redo',
  pendingHintPin: 'No reply from the store system. Staff: check first; if not found, resubmit with the PIN (no duplicate) or cancel & redo.',
  pendingHint: 'Tap “Check result” first; if not found, tap “Resubmit” (no duplicate) or “Cancel & redo” to change it.',
  notNow: 'Not now',
  leaveKeyExit: 'Exit',
  leaveKeyBack: 'Back',
  leaveKeyPreview: 'Leave preview',
  leaveStay: 'Stay here',
  leaveEndNote: (code, n, table = false) =>
    n > 0
      ? `${table ? 'Table' : 'Tag'} ${code}: ${n} item${n === 1 ? '' : 's'} in the cart will be cleared; placed orders are not affected`
      : `${table ? 'Table' : 'Tag'} ${code}: placed orders are not affected`,
  leaveHome: 'Back to workspace',
  signOutFull: 'Sign out',
  leaveHolding: 'Keep holding…',
  leaveHoldSub: 'HOLD 1.5 S',
  leaveHoldHint: 'Press and hold for about 1.5 seconds (to avoid accidental taps)',
  leaveStaffNote: 'Back to workspace: return to the store system. Sign out: switch account. Press and hold',
  leaveStaffNoteDevice: 'Signs this tablet out and returns to the sign-in page; ordering needs a new sign-in. Press and hold',
  leaveWarnCart: (n) => `${n} item${n === 1 ? '' : 's'} not ordered yet — cleared when you leave`,
  leaveWarnPending: 'One order is not confirmed yet: it stays on this tablet — handle it first when you are back',
  leaveWho: (name) => `Signed in as: ${name}`,
  leaveGoing: 'Leaving…',
  leavePreviewBody: 'This is a workspace preview (a draft; ordering is off). Leaving returns to the workspace.',
  leaveKeepPreview: 'Keep looking',
  leaveConfirm: 'Confirm',
  leavePinHint: 'A staff member must enter their order PIN to leave tablet ordering.',
  leaveNoPin: 'The store system cannot be reached, so the order PIN cannot be checked: press and hold for about 1.5 seconds to leave',
  prevCategory: 'Previous category',
  nextCategory: 'Next category',
  pageNo: (n) => `Page ${n}`,
  keyDot: 'Decimal point',
  opening: 'Opening the menu…',
  cannotReach: 'Cannot reach the store system',
  tryAgain: 'Try again',
  menuNotSet: 'The menu is not ready yet — please ask our staff',
  emenuOff: 'Tablet ordering is off',
  optionsTitle: 'Options',
  optionsRequired: 'Required',
  optionsPickOne: 'Choose one',
  optionsAny: 'Any',
  optionsMore: 'More',
  optionsAddons: 'Add-ons',
  optionsMissing: (group) => `Please choose: ${group}`,
  optionsAdd: 'Add to Order',
  optionsLess: (name) => `One less ${name}`,
  optionsMoreOne: (name) => `One more ${name}`,
  addonOfLine: (name) => `With ${name}`,
  specUnavailable: 'Please ask staff for this size',
  optionsSwap: (name) => `${name} in the set`,
  optionsSwapNote: 'Swap · Choose one',
  optionsAsIs: 'Keep',
  optionsSwapGone: (name) => `${name} is sold out today — please choose a swap`,
};

export type Messages = typeof ZH;
export const messages = (lang: Lang): Messages => (lang === 'en' ? EN : ZH);
/** 这一页现在的语言的词表 */
export const useM = (): Messages => messages(useLang());

/**
 * 门店系统的拒绝码 → 英文（8.1.6，QZ6；8.0.13 起只有输入手牌、桌号那一步的三种）。
 * 输入手牌、桌号那一步给客人看（只显示英文）；服务员确认下单、结果待确认那一步英文在上、门店系统原来的中文在下（bothText）。
 * 没有对应英文的拒绝码返回 null：客人那一步照门店系统给的中文显示，服务员那一步英文写「门店系统拒绝了」、下面是原来的中文。
 */
const ERRORS_EN: Record<string, string> = {
  TAG_NOT_IN_STORE: 'No guest is checked in with this tag — please check the number',
  TAG_AMBIGUOUS: 'More than one tag has these digits — please pick one',
  TAG_CHANGED: 'This guest is now on a different tag — please enter the new tag',
  TAG_AWAY_LOCKED: 'This tag is locked while the guest is out — please unlock it at the front desk first',
  TAG_SEATED: 'This tag already has another table open — clear that table first, or ask the front desk to change tables',
  TABLE_NOT_FOUND: 'Table not found — please check the number',
  TABLE_AMBIGUOUS: 'More than one table has this number — please pick one',
  TAG_REQUIRED: 'This table is not in the buffet area — please enter your wristband tag',
  TABLE_NOT_BUFFET: 'This table is on a paid bill — please enter your wristband tag or ask our staff',
  // 菜单配置第 3a 批：这张桌所在区域不能点的菜
  DISH_NOT_IN_ZONE: 'A dish cannot be ordered at this table — please remove it, or ask our staff',
  // 平板选桌、自助桌的酒水另收费（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md）
  TABLE_TAG_CHANGED: 'This table is open on another tag — please pick the table again',
  TABLE_CASHIER_OPENED: 'This table was opened at the cashier — please order from the POS',
  TABLE_DIRTY: 'This table has not been cleared yet — please clear it first',
  TABLE_MAINTENANCE: 'This table is out of service — please pick another one',
  TABLE_INACTIVE: 'This table is no longer in use — please pick another one',
  TABLE_IS_ROOM: 'This is a private room — please order from the POS',
  TABLE_NOT_IN_MENU: 'This menu does not cover this table — please pick the area and table again',
  TABLE_TURNED_OVER: 'This table has been cleared or changed since — please pick the table again',
  MENU_ENDED: 'This meal has ended — please pick the table again for the current menu',
  MENU_STOPPED: 'This menu has been turned off — please pick the table again',
  DRINK_TAG_REQUIRED: 'Drinks are charged to a wristband tag — the menu has been refreshed, please check and order again',
  DRINK_ADDON_SEPARATE: 'A drink cannot be added to a buffet dish — please order it separately',
  REPEAT_ORDER: 'The same dishes were ordered for this table a moment ago',
  EMENU_DISABLED: 'Tablet ordering is not available right now — please ask our staff',
  EMENU_CHANGED: 'The menu has just changed — please check and order again',
  DISH_SOLD_OUT: 'A dish has just sold out — please change it',
  DISH_NOT_AVAILABLE_NOW: 'A dish is not served at this time — please remove it',
  // 菜单配置第 3a 批：按餐段卖的菜、售卖时段外的菜（门店系统 takeDishLimits 拒绝）
  DISH_NOT_ON_SALE: 'A dish is not served at this time — please remove it',
  DISH_NOT_ON_MENU: 'A dish is no longer on the menu — please remove it',
  DISH_CHANGED: 'A dish has just changed — please check and order again',
  DISH_NOT_KITCHEN: 'A dish cannot be ordered here — please ask our staff',
  // 8.1.17：做法、加料、出品口
  DISH_METHOD_REQUIRED: 'A dish needs an option chosen — please choose it',
  DISH_METHOD_GROUP: 'Only one option can be chosen in a group — please choose again',
  DISH_METHOD_INVALID: 'A dish option has just changed — please choose again',
  DISH_ADDON_INVALID: 'An add-on has just changed — please choose again',
  DISH_NOTE_TOO_LONG: 'The options and note are too long — please choose fewer',
  DISH_SWAP_INVALID: 'A swap in a set has just changed — please choose again',
  OUTLET_FORBIDDEN: 'A dish cannot be ordered on this tablet — please ask our staff',
  PRICE_CHANGED: 'Prices have just changed — please check the total and confirm again',
  VISIT_CLOSED: 'This tag has already checked out',
  BILL_LOCKED: 'The cashier is settling the bill on this tag — please wait, or use another tag',
  VISIT_CHANGED: 'This tag has just been given to another guest — please order again',
  VISIT_NOT_FOUND: 'This visit was not found — please start again',
  BILL_CLOSED: 'The bill on this tag is already closed',
  ITEM_GENDER: 'A dish is only for the other area — please ask our staff',
  REMARK_TOO_LONG: 'The note is too long — please shorten it',
  REMARK_OPTION_INVALID: 'The note options have just changed — please choose them again',
  REMARK_OPTIONS_TOO_LONG: 'Too many note options — please choose fewer',
  PIN_INVALID: 'Wrong order PIN',
  PIN_LOCKED: 'Too many wrong PINs — please wait a while and try again',
  PIN_NOT_FOR_TABLET: 'This PIN cannot be used on the tablet',
  PIN_NO_PERMISSION: 'This staff member cannot place tablet orders',
  STAFF_INACTIVE: 'This staff account is disabled',
  IDEMPOTENCY_CONFLICT: 'This order number was used for something else — please order again',
  OP_ABANDONED: 'This order was cancelled',
  OFFLINE: 'Cannot reach the store system — nothing was sent; please try again',
  BUSY: 'The store system is busy — please try again shortly',
  RATE_LIMITED: 'Too many requests — please try again shortly',
  OVERLOADED: 'The store system is busy — please try again shortly',
  UNAUTHORIZED: 'This tablet is signed out — please ask our staff to sign in again',
  FORBIDDEN: 'This tablet account cannot do this — please ask our staff',
  BAD_REQUEST: 'Please check what was entered',
};
export const errorEn = (code: string): string | null => ERRORS_EN[code] ?? null;
/** 请求没有明确的答复（断网、超时、服务器出错）时的英文：中文照 lib/api 的 UncertainError */
export const uncertainEn = (reason: 'timeout' | 'network' | 'server' | 'offline'): string =>
  reason === 'timeout'
    ? 'The store system did not answer in time'
    : reason === 'network'
      ? 'The connection was interrupted'
      : reason === 'offline'
        ? 'Cannot reach the store system — nothing was sent'
        : 'The store system ran into a problem';
/** 输入手牌、桌号那一步（给客人看）：有英文的换成英文 */
export const guestErrorEn = errorEn;

/** 一段两种语言都备好的字（8.1.6）：中文时显示中文、英文时显示英文 */
export interface Both {
  zh: string;
  en: string;
}
/** 用两份词表各取一次（pick 里按语言取别的字，例如拒绝原因） */
export const both = (pick: (m: Messages, lang: Lang) => string): Both => ({ zh: pick(ZH, 'zh'), en: pick(EN, 'en') });
/**
 * 显示用：中文时只有中文，英文时只有英文（8.4.x EE4：英文页面不留中文；8.1.6 起原来是「英文\n中文」两行）。
 * 显示的地方（BiText）照旧认「\n」：有第二行时排成小一号的一行。
 */
export const bothText = (t: Both, lang: Lang): string => (lang === 'en' ? t.en : t.zh);

// ───────────────────────── 菜品、分类的内容 ─────────────────────────

/** 一个名称的两行：main 是大的那一行；mainEn 为 true 时 main 是英文（用英文字体） */
export interface NamePair {
  main: string;
  sub: string;
  mainEn: boolean;
}

/**
 * 中文、英文一对名称按语言排：中文时中文为主、英文小字；切到英文时只有一行英文，不带中文小字（8.4.x EE1）。
 * 没录英文的名字切到英文时照旧显示中文（EE2：名字不能空着，后台顶上列出来补）。
 */
export function namePair(zh: string, en: string, lang: Lang): NamePair {
  if (lang !== 'en') return { main: zh, sub: en, mainEn: false };
  return en.trim() ? { main: en, sub: '', mainEn: true } : { main: zh, sub: '', mainEn: !emenuHasZh(zh) };
}

/** 切到英文时可有可无的一段字（小字、介绍、属性、单位、竖排小标题）：录了英文用英文；没录、而中文里有汉字的不显示（EE3） */
export function optionalText(zh: string, en: string, lang: Lang): { text: string; en: boolean } {
  if (lang !== 'en') return { text: zh, en: false };
  if (en.trim()) return { text: en, en: true };
  return emenuHasZh(zh) ? { text: '', en: true } : { text: zh, en: true };
}

/**
 * 菜品的英文名用衬线展示体（8.1.14，品牌部《工作台需求汇总 1.2》第 1 条，PENDING_DECISIONS.md PC1；样式表的 .em-en-display；
 * 8.1.19 起是授权的品牌英文字体 ABC Arizona Flare，没放授权文件时是 Playfair Display，PD1；8.3.9 起统一是 Lusitana，PE1）。
 * 英文是手录的还是用翻译工具翻好经「英文对照表」导入的都一样走这里：
 * 只包住名字那几个字——名字后面的小字、份数、规格照旧用原来的字体
 */
export function EnName({ children }: { children: string }) {
  return <span className="em-en-display">{children}</span>;
}

type DishText = Pick<EmenuDishView, 'name' | 'nameEn' | 'tagline' | 'taglineEn' | 'description' | 'descriptionEn' | 'attrs' | 'attrsEn' | 'unit' | 'unitEn'>;

export const dishNames = (d: Pick<DishText, 'name' | 'nameEn'>, lang: Lang): NamePair => namePair(d.name, d.nameEn, lang);

/**
 * 名称后的小字、介绍、属性行：切到英文而且录了英文的用英文；没录的不显示（EE3，原来显示中文）。
 * en 说明取到的是不是英文，决定用哪种字体；text 为空时调用的地方整行不画。
 */
export function dishTagline(d: Pick<DishText, 'tagline' | 'taglineEn'>, lang: Lang): { text: string; en: boolean } {
  return optionalText(d.tagline, d.taglineEn, lang);
}
export function dishDescription(d: Pick<DishText, 'description' | 'descriptionEn'>, lang: Lang): { text: string; en: boolean } {
  return optionalText(d.description, d.descriptionEn, lang);
}
export function dishAttrs(d: Pick<DishText, 'attrs' | 'attrsEn'>, lang: Lang): { list: string[]; en: boolean } {
  if (lang !== 'en') return { list: d.attrs, en: false };
  if (d.attrsEn.length > 0) return { list: d.attrsEn, en: true };
  return { list: d.attrs.filter((a) => !emenuHasZh(a)), en: true };
}
/** 时价的菜，价格的位置写这两个字 */
export const marketPriceText = (lang: Lang): string => (lang === 'en' ? 'Market price' : '时价');

/** 价格后面的单位：英文是后台填的 → 内置的（份 portion）；都没有、中文里有汉字的不显示（EE3） */
export function dishUnit(d: Pick<DishText, 'unit' | 'unitEn'>, lang: Lang): { text: string; en: boolean } {
  if (lang !== 'en') return { text: d.unit, en: false };
  const text = emenuUnitEn(d.unit, d.unitEn);
  return emenuHasZh(text) ? { text: '', en: true } : { text, en: true };
}
export const specLabel = (s: Pick<EmenuSpecView, 'label' | 'labelEn'>, lang: Lang): string => (lang === 'en' ? emenuSpecLabelEn(s.label, s.labelEn) : s.label);
export const optionLabel = (option: string, lang: Lang, optionsEn: Readonly<Record<string, string>>): string => (lang === 'en' ? emenuOptionEn(option, optionsEn) : option);
/** 已售罄 / 已下架 / 当前时段不可售：两行，按语言排主次 */
/** 一天里第几分钟 → 「11:00」 */
const clock = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * 这道菜为什么不能点。给了菜的：不在 SKU 表出餐时间的写几点开卖（电子菜单第 E4 批，MU30「11:00 开卖」）
 */
export const blockLabel = (block: EmenuBlock, lang: Lang, dish?: Parameters<typeof dishOpensAt>[0]): NamePair => {
  const at = block === 'closed' && dish ? dishOpensAt(dish) : null;
  if (at !== null) return namePair(`${clock(at)} 开卖`, `Available from ${clock(at)}`, lang);
  return namePair(EMENU_BLOCK_LABELS[block].zh, EMENU_BLOCK_LABELS[block].en, lang);
};
