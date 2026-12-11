// 错误码登记（8.1.56，后端评估 docs/BACKEND_REVIEW_V8148.md 第 3 节）：页面要按错误码分别处理的，都登记在这里。
// 服务端的错误码共约 1,200 个，大多只是把中文提示带给员工看，页面不分辨，不逐个登记（登记了也没人用，只会多一份要维护的表）。
// 规矩（tests/error-codes.test.ts 核对）：页面里写 `code === 'X'` 的 X 必须在这里；这里的每个码服务端（或共享代码）确实会发。
// 新加一个要页面分辨的码：先在这里登记一行说明，页面再引用。

export const CLIENT_ERROR_CODES = {
  // ── 通用：重复提交、作废、过载、版本 ──
  IDEMPOTENCY_CONFLICT: '这个操作编号已用于内容不同的另一笔操作（页面换一个编号再提交）',
  OP_ABANDONED: '这次操作已在页面上确认作废，服务端拒绝晚到的同一编号',
  OVERLOADED: '服务器正忙，这次没处理；页面稍后自动重试',
  BLOB_STORE_UNAVAILABLE: '附件存储不可用（QM14，只在登记以前写库外时回）：确定没登记，不自动重发；卷修好以后再提交',
  VERSION_CONFLICT: '记录在打开页面以后被别人改过（按版本号核对）',
  // ── 商品库（docs/PRODUCT_LIBRARY.md）：归类弹窗把「会换编码」那一句确认亮出来 ──
  PRODUCT_RECODE_CONFIRM: '归类的商品里有要换到另一个一级类目的（会换成新编码）：要先确认',
  // ── 全品类价目表新增同名提醒（店主 2026-12-11，docs/PENDING_DECISIONS.md CY4）：弹框列出已有的同名项，确认后再提交 ──
  PRICE_NAME_SAME: '新增的项目与这份价目表里在用的项目同名（不管哪张表、分类、编号）：要先确认',
  PASSWORD_CHANGE_REQUIRED: '首次登录要先改密码',
  POSITION_REQUIRED: '要先选好岗位',
  POSITION_STALE: '岗位的建议权限刚被别人改过',
  // ── 8.2.37 房态中心：技师到房核对手牌填错（页面写明已上报前台） ──
  TAG_MISMATCH: '技师到房核对填的手牌号与钟单的客人对不上：不开始计时，记一条异常给前台',
  // ── 房态优化 2026-12-11：客人提醒已经完成或取消过（再点一次核对时照「已经处理过了」说） ──
  REMIND_CLOSED: '这条提醒已经完成或取消过了',
  // ── 8.2.43 饭堂门口终端：结果没收到的登记原样重提时，这台已经配对或停用了（说明第一次登记上了） ──
  TERMINAL_ALREADY_CREATED: '同一个操作编号登记的终端已经配对或停用：页面清掉待确认、请在列表里操作',
  // ── 餐厅第 1 批：厨房横幅按打印机状态码分辨缺纸（提示换好纸后自动补打） ──
  DEVICE_PAPER_OUT: '打印机缺纸（设备状态码）：厨房单等换好纸后自动按下单顺序补打',
  // ── 餐厅第 3 批：自助桌 ──
  BUFFET_UNSERVED: '自助桌清台时还有没上的菜：桌台页列出来，先去上菜或写原因全部退掉再清台',
  TAG_REQUIRED: '平板只填桌号的桌不在自助餐区：起始页把手牌那一格标出来请填',
  EMENU_PENDING_CONTEXT_CHANGED: '平板已换门店或账号：保留待确认单，回到原门店和账号再处理',
  // ── 「刚被别人改过，请刷新」：页面收到后重新取数 ──
  ASSET_CHANGED: '素材刚被改过（归档、恢复、改名、加版本）',
  BALANCE_CHANGED: '会员余额刚变过',
  BENEFIT_CHANGED: '权益项目刚被别人改过',
  BUDGET_CHANGED: '部门预算刚被别人改过',
  CARD_DEPOSIT_CHANGED: '会员押着的实体卡押金刚变过',
  CERT_CHANGED: '发票认证刚被别人改过',
  COUNT_STALE: '盘点时账面数又变了',
  HOUSEKEEPING_CHANGED: '房态在这之后又变过',
  PATROL_SETTINGS_CHANGED: '巡场设置刚被别人改过',
  PHOTO_CHANGED: '技师照片刚被别人改过',
  PO_CHANGED: '采购或到货数量刚变了',
  PRICE_CHANGED: '加清单以后改过价（采购商城、点单）',
  RULES_CHANGED: '会员规则刚被别人改过',
  SCHEDULE_CHANGED: '排班的这一格刚被别人改过',
  SPLIT_CHANGED: '会员余额或扣款规则刚变过（拆分结账）',
  STORE_PRICE_STALE: '本店价刚被改过',
  STUDIO_REV: '版面刚在别处改过',
  // ── 草稿箱 ──
  DRAFT_CHANGED: '草稿在别的页面或电脑上改过了',
  DRAFT_CLOSED: '需求单已结束审核，草稿不再保存',
  DRAFT_GONE: '草稿已删除或已过期',
  DRAFT_LIMIT: '草稿箱已满',
  // ── 导入 ──
  IMPORT_REPEAT: '这份文件已经导入过',
  IMPORT_STALE: '文件与预览时的不一样，要重新预览',
  // ── 业务上不能继续、要员工换个做法 ──
  ALREADY_UNBOUND: '这个微信已经解绑了',
  ALREADY_VOIDED: '这项已作废过',
  ATTACHMENT_INVALID: '附件不对（缺照片、格式不对）',
  CARD_DEPOSIT_REQUIRED: '发实体卡要收押金',
  DEPOSIT_INSUFFICIENT: '押金不够',
  DISH_METHOD_REQUIRED: '菜品要先选做法（共享代码在页面上先核对）',
  FACE_MISMATCH: '人脸比对没通过',
  FACE_CHANGED: '食堂刷脸：这位同事的人脸刚停用或撤回了同意（门口终端当「没认出来」播报）',
  INSUFFICIENT_STOCK: '库存不够',
  ITEM_UNAVAILABLE: '这一档价格没有这道菜或项目',
  LOCATION_OUT: '定位不在门店范围内',
  OVER_LIMIT_AUTH_REQUIRED: '超过单笔上限，要授权',
  PHONE_EXISTS: '手机号已登记为会员',
  HKD_DISABLED: '门店没设港元汇率（或刚停收港元），这笔不能收港元（页面重新取收银台规则）',
  HKD_RATE_CHANGED: '港元汇率刚改过，与页面看到的不同（页面重新取收银台规则，按新汇率核对）',
  PO_LINE_CLAIMED: '采购行已在报销单里',
  REFUND_WINDOW: '超过撤销时限只有店主能开退款单（退款区的申请模式不按它拦，批准时按批准人核对）',
  ROOM_TYPE_RESERVED: '这个房型今天剩下的房都被预订了',
  SPACE_BOOKED: '空间一小时内有预订',
  TABLE_AMBIGUOUS: '同一个号码有几张桌，要点选',
  TAG_AMBIGUOUS: '同一个数字有几张在店的手牌，要点选',
  VOID_NEEDS_GRANT: '作废要授权',
  // ── 培训资料上传 ──
  TRAINING_UPLOAD_COMPLETING: '文件正在登记',
  TRAINING_UPLOAD_EXPIRED: '上传已过期',
  TRAINING_UPLOAD_KEY_CLOCK: '上传编号时间异常（本机时间不对）',
  TRAINING_UPLOAD_KEY_INVALID: '上传编号格式已更新',
  // ── 汤崎学堂（docs/ACADEMY.md） ──
  ACADEMY_CHANGED: '题、课时或课程刚被改过（每日一练按旧版本作答会被拒，重新取今天的题）',
  ACADEMY_DAILY_GONE: '这道题今天已经练过或不在今天的题里',
  // ── 柚子饭堂的规则（员工小程序、饭堂门口终端照调；原来的手机端网页 8.2.47 停用） ──
  BUSY: '刚好有人在改这位员工的打卡，稍后再试',
  CANTEEN_CLOSED: '饭堂还没开张',
  CLIENT_KEY_USED: '这个操作编号已经用过了',
  FEEDBACK_DAILY_LIMIT: '今天跟柚子说的次数到上限了',
  MENU_CHANGED: '菜单刚被别人新建或改过',
  MENU_EMPTY: '这一餐还没有菜',
  MENU_OUT_OF_RANGE: '只能编辑往前几天以内的菜单',
  NOT_MEAL_TIME: '现在不是开饭时间',
  PATROL_OTHER_EMPLOYEE: '这台手机现在登录的是另一位员工',
  // ── 8.2.47 柚子饭堂网页停用：staff 域名上的接口一律回这个码（提示请在员工小程序里用） ──
  CANTEEN_WEB_RETIRED: '柚子饭堂网页已停用，请在员工小程序里使用',
  // ── 8.3.7 前端线第三波新版页（docs/FRONTLINE.md 第 9 节）：服务端原来就发，新版页面要分别处理，只登记、不改服务端 ──
  COMPLAINT_RESOLVED: '这一条客诉已经标过「已处理」：客诉台账「结果待确认」重提时据此查回是不是自己那一次',
  IN_PROGRESS: '同一个编号的另一次正在写（备注、偏好）：页面按结果待确认处理',
  DISH_CHANGED: '菜或出品单的状态刚被别的终端改过：页面提示刷新后再操作',
  KITCHEN_ONLY: '开始做、出餐、撤回只能由厨房在出品屏上操作：服务员那边写明去找厨房',
  TAG_NOT_IN_STORE: '这张手牌没有在店客人：页面提示核对牌号或先到发卡台接待',
  VISIT_CLOSED: '这位客人已经结账离店：页面写明不能再登记、再点',
  TRAY_CHANGED: '自助餐托盘刚有人点过（或结果不确定的那一次已经记上）：后厨总览取回新的颜色，不再重记',
  PREP_CLOSED: '这一批备菜刚有人记了用完或倒掉：后厨总览取回最新的，不再重记',
} as const;
