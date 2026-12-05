// 通用审批模型（8.3.64，店主 2026-12-05「创建时还支持提供可选择一些市面上的通用审批模型……可支持自定义删减编辑」；docs/OA_APPROVAL_V2.md 第 3 节）：
// 新建模板时选一个模型，带出表单字段、审批节点与抄送，之后在设计器里随意增删改；也可以选「空白模板」从头搭。
// 按需求文档第三章表 2 的功能区与典型单据，加上常见 OA 里常用的几样（转正、调岗、出差借款等）。只是起点，不是内置模板：建出来的都是自建模板。

import type { ApprovalField, ApprovalNode, ApprovalZone, CcSpec2 } from './oa-approval';

export interface ApprovalModel {
  key: string;
  zone: ApprovalZone;
  name: string;
  icon: string;
  description: string;
  fields: ApprovalField[];
  flow: ApprovalNode[];
  cc: CcSpec2[];
}

const URGENCY = ['一般', '紧急', '特急'];
const attachments = (label = '附件', required = false): ApprovalField => ({ key: 'attachments', label, type: 'attachments', max: 9, ...(required ? { required } : {}) });
const deptHead: ApprovalNode = { id: 'n1', label: '部门主管审批', approver: { kind: 'dept_head' } };

export const APPROVAL_MODELS: ApprovalModel[] = [
  // ── 工单 ──
  {
    key: 'task',
    zone: 'workorder',
    name: '工作任务单',
    icon: 'clipboard',
    description: '布置日常任务：内容、完成时限、负责人',
    fields: [
      { key: 'title', label: '任务名称', type: 'text', required: true, max: 40 },
      { key: 'content', label: '任务内容', type: 'textarea', required: true },
      { key: 'owner', label: '负责人', type: 'text', required: true, max: 20 },
      { key: 'deadline', label: '完成时限', type: 'date', required: true },
      { key: 'urgency', label: '紧急程度', type: 'select', options: URGENCY, required: true },
      attachments(),
    ],
    flow: [deptHead],
    cc: [],
  },
  {
    key: 'dispatch',
    zone: 'workorder',
    name: '派工单',
    icon: 'send',
    description: '把一项工作派给指定的人：地点、要求时间、派给谁',
    fields: [
      { key: 'title', label: '工作内容', type: 'text', required: true, max: 40 },
      { key: 'place', label: '地点', type: 'text', required: true, max: 40 },
      { key: 'due', label: '要求完成时间', type: 'datetime', required: true },
      { key: 'detail', label: '要求说明', type: 'textarea' },
      { key: 'urgency', label: '紧急程度', type: 'select', options: URGENCY, required: true },
      attachments(),
    ],
    flow: [deptHead, { id: 'n2', label: '执行人确认', approver: { kind: 'self_select' } }],
    cc: [],
  },
  {
    key: 'task_check',
    zone: 'workorder',
    name: '工单验收',
    icon: 'check',
    description: '工单做完以后验收：关联工单、验收结果、照片',
    fields: [
      { key: 'title', label: '工单名称', type: 'text', required: true, max: 40 },
      { key: 'ref', label: '工单编号', type: 'text', max: 30 },
      { key: 'result', label: '验收结果', type: 'select', options: ['合格', '不合格', '部分合格'], required: true },
      { key: 'note', label: '验收说明', type: 'textarea' },
      attachments('现场照片'),
    ],
    flow: [deptHead],
    cc: [],
  },
  // ── 维修单 ──
  {
    key: 'repair',
    zone: 'repair',
    name: '维修申请',
    icon: 'wrench',
    description: '设备设施报修：位置、故障、照片，部门主管确认后交工程部',
    fields: [
      { key: 'title', label: '报修设备 / 设施', type: 'text', required: true, max: 40 },
      { key: 'place', label: '位置', type: 'text', required: true, max: 40 },
      { key: 'fault', label: '故障描述', type: 'textarea', required: true },
      { key: 'urgency', label: '紧急程度', type: 'select', options: URGENCY, required: true },
      attachments('故障照片'),
    ],
    flow: [deptHead, { id: 'n2', label: '工程部受理', approver: { kind: 'position', position: 'eng.lead' } }],
    cc: [],
  },
  {
    key: 'repair_dispatch',
    zone: 'repair',
    name: '维修派工',
    icon: 'hammer',
    description: '工程部派维修人员：维修单、派给谁、预计完成',
    fields: [
      { key: 'title', label: '维修内容', type: 'text', required: true, max: 40 },
      { key: 'ref', label: '维修单编号', type: 'text', max: 30 },
      { key: 'worker', label: '维修人员', type: 'text', required: true, max: 20 },
      { key: 'due', label: '预计完成', type: 'datetime', required: true },
      { key: 'detail', label: '说明', type: 'textarea' },
    ],
    flow: [{ id: 'n1', label: '工程部负责人', approver: { kind: 'position', position: 'eng.lead' } }],
    cc: [],
  },
  {
    key: 'repair_check',
    zone: 'repair',
    name: '维修验收',
    icon: 'badge-check',
    description: '维修完成验收：结果、费用、照片；费用超过 2000 元加总经办',
    fields: [
      { key: 'title', label: '维修内容', type: 'text', required: true, max: 40 },
      { key: 'ref', label: '维修单编号', type: 'text', max: 30 },
      { key: 'result', label: '验收结果', type: 'select', options: ['合格', '不合格'], required: true },
      { key: 'cost', label: '维修费用', type: 'money', min: 0 },
      { key: 'note', label: '说明', type: 'textarea' },
      attachments('完工照片'),
    ],
    flow: [deptHead, { id: 'n2', label: '总经办审批', approver: { kind: 'gmo' }, when: { field: 'cost', op: 'gt', value: 200_000 } }],
    cc: [],
  },
  // ── 行政 ──
  {
    key: 'car',
    zone: 'admin',
    name: '用车申请',
    icon: 'car',
    description: '公务用车：事由、目的地、时间、人数，人力行政部安排',
    fields: [
      { key: 'title', label: '用车事由', type: 'text', required: true, max: 40 },
      { key: 'destination', label: '目的地', type: 'text', required: true, max: 40 },
      { key: 'start', label: '出发时间', type: 'datetime', required: true },
      { key: 'end', label: '返回时间', type: 'datetime', required: true },
      { key: 'people', label: '乘车人数', type: 'number', min: 1, max: 60, required: true },
    ],
    flow: [deptHead, { id: 'n2', label: '行政安排', approver: { kind: 'position', position: 'hr.lead' } }],
    cc: [],
  },
  {
    key: 'seal_apply',
    zone: 'admin',
    name: '用章申请',
    icon: 'stamp',
    description: '用印：印章类型、文件名称、份数、用途',
    fields: [
      { key: 'sealType', label: '印章类型', type: 'select', options: ['公章', '合同章', '财务章', '法人章'], required: true },
      { key: 'title', label: '文件名称', type: 'text', required: true, max: 40 },
      { key: 'copies', label: '份数', type: 'number', min: 1, max: 100, required: true },
      { key: 'purpose', label: '用途', type: 'textarea', required: true },
      attachments('文件', true),
    ],
    flow: [deptHead, { id: 'n2', label: '总经办审批', approver: { kind: 'gmo' } }],
    cc: [],
  },
  {
    key: 'goods',
    zone: 'admin',
    name: '物品领用',
    icon: 'package',
    description: '办公用品等物品领用：名称、数量、用途',
    fields: [
      { key: 'title', label: '物品名称', type: 'text', required: true, max: 40 },
      { key: 'qty', label: '数量', type: 'number', min: 1, max: 100000, required: true },
      { key: 'purpose', label: '用途', type: 'textarea', required: true },
      { key: 'date', label: '期望领取日期', type: 'date' },
    ],
    flow: [deptHead],
    cc: [],
  },
  // ── 人事 ──
  {
    key: 'onboard',
    zone: 'hr',
    name: '入职申请',
    icon: 'user-plus',
    description: '新员工入职：姓名、职位、入职日期、试用期，部门主管与人事审批',
    fields: [
      { key: 'title', label: '员工姓名', type: 'text', required: true, max: 20 },
      { key: 'job', label: '职位', type: 'text', required: true, max: 20 },
      { key: 'date', label: '入职日期', type: 'date', required: true },
      { key: 'probation', label: '试用期', type: 'select', options: ['无', '1 个月', '2 个月', '3 个月', '6 个月'], required: true },
      attachments('入职资料'),
    ],
    flow: [deptHead, { id: 'n2', label: '人事审批', approver: { kind: 'position', position: 'hr.lead' } }],
    cc: [],
  },
  {
    key: 'offboard',
    zone: 'hr',
    name: '离职申请',
    icon: 'user-minus',
    description: '员工离职：最后工作日、原因、交接人',
    fields: [
      { key: 'date', label: '最后工作日', type: 'date', required: true },
      { key: 'reason', label: '离职原因', type: 'textarea', required: true },
      { key: 'handover', label: '工作交接人', type: 'text', required: true, max: 20 },
    ],
    flow: [deptHead, { id: 'n2', label: '上级部门主管', approver: { kind: 'parent_head' } }, { id: 'n3', label: '人事审批', approver: { kind: 'position', position: 'hr.lead' } }],
    cc: [],
  },
  {
    key: 'regular',
    zone: 'hr',
    name: '转正申请',
    icon: 'award',
    description: '试用期满转正：转正日期、工作总结',
    fields: [{ key: 'date', label: '转正日期', type: 'date', required: true }, { key: 'summary', label: '试用期工作总结', type: 'textarea', required: true }, attachments()],
    flow: [deptHead, { id: 'n2', label: '人事审批', approver: { kind: 'position', position: 'hr.lead' } }],
    cc: [],
  },
  {
    key: 'transfer',
    zone: 'hr',
    name: '调岗申请',
    icon: 'shuffle',
    description: '调岗：现岗位、拟调岗位、生效日期、原因',
    fields: [
      { key: 'from', label: '现岗位', type: 'text', required: true, max: 20 },
      { key: 'to', label: '拟调岗位', type: 'text', required: true, max: 20 },
      { key: 'date', label: '生效日期', type: 'date', required: true },
      { key: 'reason', label: '原因', type: 'textarea', required: true },
    ],
    flow: [deptHead, { id: 'n2', label: '人事审批', approver: { kind: 'position', position: 'hr.lead' } }, { id: 'n3', label: '总经办审批', approver: { kind: 'gmo' } }],
    cc: [],
  },
  // ── 财务 ──
  {
    key: 'payment',
    zone: 'finance',
    name: '付款申请',
    icon: 'banknote',
    description: '对外付款：收款方、金额、事由；5000 元以上加总经办，最后财务审核',
    fields: [
      { key: 'payee', label: '收款方', type: 'text', required: true, max: 40 },
      { key: 'amount', label: '付款金额', type: 'money', min: 1, required: true },
      { key: 'title', label: '付款事由', type: 'text', required: true, max: 40 },
      { key: 'date', label: '期望付款日期', type: 'date' },
      attachments('合同 / 发票'),
    ],
    flow: [
      deptHead,
      { id: 'n2', label: '总经办审批', approver: { kind: 'gmo' }, when: { field: 'amount', op: 'gt', value: 500_000 } },
      { id: 'n3', label: '财务审核', approver: { kind: 'position', position: 'finance.lead' } },
    ],
    cc: [],
  },
  {
    key: 'loan',
    zone: 'finance',
    name: '借款申请',
    icon: 'wallet',
    description: '员工借支：金额、事由、预计还款日期；3000 元以上加总经办',
    fields: [
      { key: 'amount', label: '借款金额', type: 'money', min: 1, required: true },
      { key: 'title', label: '借款事由', type: 'text', required: true, max: 40 },
      { key: 'repay', label: '预计还款日期', type: 'date', required: true },
    ],
    flow: [
      deptHead,
      { id: 'n2', label: '总经办审批', approver: { kind: 'gmo' }, when: { field: 'amount', op: 'gt', value: 300_000 } },
      { id: 'n3', label: '财务审核', approver: { kind: 'position', position: 'finance.lead' } },
    ],
    cc: [],
  },
  {
    key: 'reimburse',
    zone: 'finance',
    name: '费用报销',
    icon: 'receipt',
    description: '日常费用报销（正式报销走「业财法审批 → 报销」，这里适合零星小额、需要先审后办的）',
    fields: [
      { key: 'category', label: '费用类型', type: 'select', options: ['交通', '餐饮', '办公', '招待', '其他'], required: true },
      { key: 'amount', label: '金额', type: 'money', min: 1, required: true },
      { key: 'title', label: '事由', type: 'text', required: true, max: 40 },
      attachments('发票', true),
    ],
    flow: [deptHead, { id: 'n2', label: '财务审核', approver: { kind: 'position', position: 'finance.lead' } }],
    cc: [],
  },
  // ── 通用 ──
  {
    key: 'general_apply',
    zone: 'general',
    name: '通用申请',
    icon: 'file-text',
    description: '其他事项：标题、内容、附件，部门主管审批',
    fields: [{ key: 'title', label: '标题', type: 'text', required: true, max: 40 }, { key: 'content', label: '内容', type: 'textarea', required: true }, attachments()],
    flow: [deptHead],
    cc: [],
  },
  {
    key: 'certificate',
    zone: 'general',
    name: '证明开具',
    icon: 'scroll',
    description: '在职、收入等证明：类型、用途、份数，人事开具',
    fields: [
      { key: 'kind', label: '证明类型', type: 'select', options: ['在职证明', '收入证明', '工作证明', '其他'], required: true },
      { key: 'title', label: '用途', type: 'text', required: true, max: 40 },
      { key: 'copies', label: '份数', type: 'number', min: 1, max: 10, required: true },
    ],
    flow: [{ id: 'n1', label: '人事开具', approver: { kind: 'position', position: 'hr.lead' } }],
    cc: [],
  },
];

/** 空白模板：一个标题、一个说明、一级部门主管 */
export const BLANK_MODEL: Omit<ApprovalModel, 'key' | 'zone' | 'name'> = {
  icon: 'file-text',
  description: '',
  fields: [
    { key: 'title', label: '标题', type: 'text', required: true, max: 40 },
    { key: 'content', label: '内容', type: 'textarea' },
  ],
  flow: [deptHead],
  cc: [],
};
