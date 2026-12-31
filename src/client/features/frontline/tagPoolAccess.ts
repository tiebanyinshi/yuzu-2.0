/**
 * 柜况、发卡台、收银台说「没有这项权限」用的话（试营业前排查，2026-12-31）。
 * 报修 / 修好了、暂停 / 恢复、写卡清卡、绑芯片号、远程开与释放手机柜，服务端只认 frontdesk.tags。原来页面写「请值班经理用自己的账号来做」，
 * 出厂默认的前厅部负责人、总经办其实都没有这一项，照着找过去还是做不了。
 * 所以只写权限的名字（取自权限表，后台「岗位权限」里就是这个叫法）和在哪里给，不写死岗位：给谁由店主定。
 */
import { PERMISSION_LABELS } from '@shared/permissions';

/** 「维护手牌池」：权限表里括号前面那一截 */
export const TAG_POOL_NAME = PERMISSION_LABELS['frontdesk.tags'].split('（')[0]!;
/** 接在动作后面：「报修、修好了」+ 这句；也单独当按钮按不了的原因 */
export const NEED_TAGS = `要「${TAG_POOL_NAME}」权限`;
/** 说完要什么权限，接着说找谁 */
export const ASK_TAGS = '请有这项权限的人用自己的账号来做；给谁，店主在后台「岗位权限」里定';
