// 错误码登记（8.1.56，后端评估 docs/BACKEND_REVIEW_V8148.md 第 3 节）：页面要按错误码分别处理的，都登记在这里。
// 服务端的错误码共约 1,200 个，大多只是把中文提示带给员工看，页面不分辨，不逐个登记（登记了也没人用，只会多一份要维护的表）。
// 规矩（tests/error-codes.test.ts 核对）：页面里写 `code === 'X'` 的 X 必须在这里；这里的每个码服务端（或共享代码）确实会发。
// 新加一个要页面分辨的码：先在这里登记一行说明，页面再引用。

export const CLIENT_ERROR_CODES = {
  // ── 通用：重复提交、作废、过载、版本 ──
  IDEMPOTENCY_CONFLICT: '这个操作编号已用于内容不同的另一笔操作（页面换一个编号再提交）',
  OP_ABANDONED: '这次操作已在页面上确认作废，服务端拒绝晚到的同一编号',
  BAD_REQUEST: '请求里少了或写错了东西，动账之前就拒绝了。平板重提「结果待确认」的单没输够点单密码也是它：那一单还是待确认，不能当没下成',
  OVERLOADED: '服务器正忙，这次没处理；页面稍后自动重试',
  BLOB_STORE_UNAVAILABLE: '附件存储不可用（QM14，只在登记以前写库外时回）：确定没登记，不自动重发；卷修好以后再提交',
  MASTER_OPEN_IN_PROGRESS: '同一操作编号的万能卡开柜请求仍在向柜锁下发中：页面保留待确认记录，请稍候查回结果',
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
  // ── 查房员（店主 2026-12-14，docs/CRM_ROOM_FLOW.md 第 49 节；第 50 节起另有清房员一套）：没设名单时打开设人的窗口；别人刚改过名单时换成库里现在的 ──
  NO_INSPECTOR: '今天还没设清房员 / 查房员（details.duty 是哪一套）：一键分配不派，页面打开那一套的名单窗口',
  INSPECTORS_CHANGED: '今天的清房员 / 查房员在打开窗口以后被别人改过：窗口换成库里现在的名单再勾',
  // ── 包房终端 / 对客按摩双 APK（旧座位屏已于 2026-12-22 废除，保留终端未绑与呼叫提示码） ──
  TERMINAL_NOT_BOUND: '这台终端还没绑房间 / 床位：页面引导去选房间或床位绑定（对客按摩电视：回到出终端号，后台绑定）',
  // ── 对客按摩电视的设备绑定（店主 2026-12-23，docs/ROOM_TERMINAL.md 第 11 节）──
  TERMINAL_ACCOUNT_OFF: '对客按摩电视背后的终端号账号停用了（或没有「包房终端」权限）：电视提示联系店长',
  GM_DEVICE_TAKEN: '这个位置已经绑了一台同种对客按摩 APK：后台问要不要换成这台',
  CALL_OPEN: '这台终端已经呼叫过服务顾问、还没响应完：照「正在赶来」提示，不再呼叫一次',
  // ── 对客按摩双 APK（包房按摩 / 休息按摩，2026-12-19 + 2026-12-20 实时钟房同步）：员工固定权限卡解锁与技师上下班同步 ──
  UNLOCK_REQUIRED: '下单/加钟前需先呼叫服务员二次确认并刷固定权限卡解锁',
  UNLOCK_EXPIRED: '权限卡解锁已使用或超时失效，需员工重新刷固定权限卡解锁',
  SEAT_TECH_OFF: '所选技师已下班、休假或未上牌：页面立即刷新最新钟房列表并提示换选技师',
  // ── 8.2.43 饭堂门口终端：结果没收到的登记原样重提时，这台已经配对或停用了（说明第一次登记上了） ──
  TERMINAL_ALREADY_CREATED: '同一个操作编号登记的终端已经配对或停用：页面清掉待确认、请在列表里操作',
  // ── 餐厅第 1 批：厨房横幅按打印机状态码分辨缺纸（提示换好纸后自动补打） ──
  DEVICE_PAPER_OUT: '打印机缺纸（设备状态码）：厨房单等换好纸后自动按下单顺序补打',
  // ── 餐厅第 3 批：自助桌 ──
  BUFFET_UNSERVED: '自助桌清台时还有没上的菜：桌台页列出来，先去上菜或写原因全部退掉再清台',
  TAG_REQUIRED: '平板只填桌号的桌不在自助餐区：起始页把手牌那一格标出来请填',
  MENU_ENDED: '平板选的菜单不管这一餐了（电子菜单第 E3 批，MU10）：选桌页请服务员选这一餐的菜单',
  MENU_STOPPED: '平板选的菜单刚停用了（电子菜单第 E3 批）：选桌页请服务员重新选菜单',
  TABLE_CASHIER_OPENED: '选桌页点的桌是收银开的收费台（MU24）：平板上不能点，请在点单页点',
  TABLE_CHANGED: '选桌页清台：确认时看到的那拨客人已经被别的平板清台了（桌上可能已是下一拨客人），不清新开的：刷新选桌页',
  TABLE_TAG_CHANGED: '平板带手牌下单：这张桌的平板手牌开台连的不是这张牌（选桌页刚换了手牌，#643）：服务员回选桌页重新点这张桌',
  TAG_LOCKED: '选桌页换手牌（MU20）：这次开台已经下过单，菜记在原来那张手牌上，不能换：清台后用新手牌重新开台',
  TAG_TABLE: '平板手牌开的台（电子菜单第 E3 批，MU6）：菜记在手牌上，收银那边不能在这张桌点菜、结账、转挂账、并台；能撤台、清台',
  TAG_SEATED: '平板开台：这张手牌已经在别的桌开着台（一张手牌只开一张桌）：到那张桌接着点，或先在那张桌清台',
  TABLE_NOT_IN_MENU: '平板开台：这张桌不在服务员选的菜单管的位置：换一份菜单或换一张桌',
  TABLE_IS_ROOM: '平板开台：包房在收银台开台（MU11），平板选桌页不列包房',
  TABLE_NOT_DINING: '选桌页点的桌已经没有客人在用餐（别的平板清了台、客人离店）：选桌页刷新，按空桌交给客人',
  EMENU_PENDING_CONTEXT_CHANGED: '平板已换门店或账号：保留待确认单，回到原门店和账号再处理',
  // ── 菜品 SKU 表第 3.1 节：点单点不了的菜，原因下面带「去菜品管理改」直达那道菜（details 带编号；features/dining/DishBlockedNotice） ──
  DISH_NOT_IN_ZONE: '菜不在这张桌、这个吧台的出餐位置（details.itemIds 是哪几道）',
  DISH_NOT_ON_SALE: '菜现在不在出餐时间（details.itemId 是哪一道）',
  ROOM_ORDER_CATEGORY: '菜在房间里不能点：菜品表「其他包房」没勾（details.itemIds 是哪几道）',
  // ── 「刚被别人改过，请刷新」：页面收到后重新取数 ──
  ASSET_CHANGED: '素材刚被改过（归档、恢复、改名、加版本）',
  BALANCE_CHANGED: '会员余额刚变过',
  BENEFIT_CHANGED: '权益项目刚被别人改过',
  BUDGET_CHANGED: '部门预算刚被别人改过',
  CARD_DEPOSIT_CHANGED: '会员押着的实体卡押金刚变过',
  CERT_CHANGED: '发票认证刚被别人改过',
  COUNT_STALE: '盘点时账面数又变了',
  COUNT_SPOT_TAKEN: '部门盘点：这一处别人正在盘（页面给「我来接着盘」）',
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
  IMPORT_STALE: '文件与预览时的不一样，要重新预览；SKU 物料信息导入里选的「同一样」对不上了（ES51），页面照现在的重新核对',
  CHOICE_REQUIRED: '还有要逐条选的没选：供应商导入已有的几家更不更新（ES12）、SKU 物料信息导入名称和规格相同的几行是不是同一样（ES51），后者页面照现在的重新核对、列出来',
  IMPORT_CHANGED: '看完变更清单以后，要改的那几条被别人改过（菜品图文批量上传，店主 2026-12-14 MU28）：页面收起清单、重新算；价格表导入（JG54）照现在的再预览一遍、问题列在框里',
  IMPORT_INVALID: '价格表导入锁里重算还有要处理的（有人在用的房、表里的错，JG54），或写入时撞上数据库保护（重名、重号，事务已回滚，2026-12-18）：导入框照现在的再预览一遍，问题列在框里「在这里改」',
  IMPORT_KIND_TABLES: '空间台账导入选的是《桌台列表》：桌台在「餐饮 → 桌台」的批量导入里导（店主 2026-12-13，TZ16），页面给一个去那里的链接',
  IMPORT_KIND_RETIRED: '空间台账导入选的是不再收的旧模版（《娱乐设备》，店主 2026-12-15 FJ25）：写明改导《台位与价格》，页面给导出它的按钮；结果待确认的旧请求先按操作编号查回',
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
  PREPAY_CHANGED: '外出收预付（AW3）：锁里重算的各张应收与页面看到的不同，details.dues 带各张新的应收（收款区按新的数接着收）',
  PO_LINE_CLAIMED: '采购行已在报销单里',
  REFUND_WINDOW: '超过撤销时限只有店主能开退款单（退款区的申请模式不按它拦，批准时按批准人核对）',
  ROOM_TYPE_RESERVED: '这个房型今天剩下的房都被预订了',
  ROOM_CATEGORY_AVAILABLE: '所选目标房型仍有空闲房间，不需要排队等房（页面提示空房号并引导直接开房）',
  WAIT_TOO_SHORT: '普通客人等候未满 20 分钟，暂不能手动加入优先保护',
  WAIT_NOT_WAITING: '该排队记录已留房或已结束，不能再加入优先保护',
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
  SIMILAR_MATERIAL: '新增 SKU 时已经有名称相同或很相近的：页面列出是哪几样，确认不是同一样再建',
  REVERT_CHANGED: '退回全部覆盖以前资料又变了、没退：页面重新列一遍会退什么，重新勾确认',
  // ── 差评公示（WCP 应用工作台，迁移 968，docs/CS_REVIEWS.md） ──
  CS_REVIEWS_CLOSED: '差评公示应用总开关已关闭：非管理员访问被拦截，页面提示联系管理员在 WCP 应用工作台开启',
  // ── 小程序充值走通联（docs/MP_RECHARGE.md 第 10.3 节）：到账通知里的差错借贷记调整（VSP907、VSP908）记成这个码，后台「线上充值」的通联提醒按它写「差错调整」 ──
  ALLINPAY_ADJUST: '通联的差错借贷记调整通知（只记、不动余额）：后台「线上充值」提醒店主到通联商户后台核对',
  // ── 申购留货（docs/DEPT_ASSETS.md 第 7 节） ──
  HOLD_TAKEN: '这样发会用掉别的部门申购留好的货：弹窗列出留给了谁，库管写原因后才放行',
  // ── 亮会员码结账（docs/CASHIER_REVAMP.md 第 22 节） ──
  PHONE_LAST4_MISMATCH: '客人报的手机后 4 位对不上会员留的号码：换储值付款的当场凭证时授权没有用掉，页面留着授权，改对了接着用',
} as const;
