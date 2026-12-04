// 通知里的「点开去哪一页」是 WCP 网页的地址（/oa/approvals/12、/oa/payslips/3……）：换成小程序里对应的页面；没有的返回 null（只看文字）。
// 学堂派必修课、学习地图的通知（academy/admin.ts 的 notifyAssigned）给的是 /oa/academy/courses/:id、/oa/academy/paths/:id。
// 回的地址可能是 Tab 页（学习）：用 nav.ts 的 openPage 打开（Tab 页要 switchTab）。

export function pageOfLink(link: string | null): string | null {
  if (!link) return null;
  const path = link.split('?')[0]!.replace(/\/+$/, '');
  // 业财法审批（1.5.0）：一张单去详情；列表带上页签（知会日报给 ?box=cc；特批、报销那几页在电脑上，去「我发起的」）
  let g = /^\/oa\/gov\/(\d+)$/.exec(path);
  if (g) return `/pages/gov-doc/index?id=${g[1]}`;
  if (/^\/oa\/gov$/.test(path)) {
    g = /[?&]box=(todo|mine|cc)\b/.exec(link);
    return `/pages/gov/index${g ? `?box=${g[1]}` : ''}`;
  }
  let m = /^\/oa\/approvals\/(\d+)$/.exec(path);
  if (m) return `/pages/approval/index?id=${m[1]}`;
  if (/^\/oa\/approvals$/.test(path)) return '/pages/approvals/index';
  m = /^\/oa\/(?:my\/)?payslips\/(\d+)$/.exec(path);
  if (m) return `/pages/payslip/index?id=${m[1]}`;
  if (/^\/oa\/(?:my\/)?payslips$/.test(path)) return '/pages/payslips/index';
  m = /^\/oa\/announcements\/(\d+)$/.exec(path);
  if (m) return `/pages/announcement/index?id=${m[1]}`;
  if (/^\/oa\/announcements$/.test(path)) return '/pages/announcements/index';
  // 排班授权的通知（收到排班授权）点开去排班管理（1.4.0）
  if (/^\/oa\/schedule\/manage$/.test(path)) return '/pages/schedule-manage/index';
  if (/^\/oa\/schedule\/grants$/.test(path)) return '/pages/schedule-grants/index';
  // 消息（1.7.0）：新消息、@ 我的通知点开去那个会话
  const im = /^\/oa\/im\/(\d+)$/.exec(path);
  if (im) return `/pages/chat/index?id=${im[1]}`;
  if (/^\/oa\/im$/.test(path)) return '/pages/messages/index';
  // 人脸录入审核的结果（通过、退回、停用）点开去人脸录入（1.6.0）
  if (/^\/oa\/face$/.test(path)) return '/pages/face/index';
  // 柚子信箱有新留言（8.2.44 起发给管柚子信箱的同事，网页地址是后台的柚子饭堂信箱页）点开去柚子信箱（1.8.0）
  if (/^\/admin\/canteen$/.test(path) && /[?&]tab=mailbox\b/.test(link)) return '/pages/mailbox/index';
  if (/^\/oa\/(?:me\/)?schedule$/.test(path)) return '/pages/schedule/index';
  if (/^\/oa\/(?:me\/)?attendance$/.test(path)) return '/pages/attendance/index';
  if (/^\/oa\/(?:punch|attendance\/punch)$/.test(path)) return '/pages/punch/index';
  if (/^\/oa\/(?:me\/)?leave$/.test(path)) return '/pages/leave/index';
  m = /^\/oa\/academy\/courses\/(\d+)$/.exec(path);
  if (m) return `/pages/academy-course/index?id=${m[1]}`;
  m = /^\/oa\/academy\/paths\/(\d+)$/.exec(path);
  if (m) return `/pages/academy-path/index?id=${m[1]}`;
  if (/^\/oa\/(?:training|academy)(?:\/|$)/.test(path)) return '/pages/learn/index';
  // 敏感操作日报（1.11.0）：日报通知给的是日结页 /settlement/2026-12-03，小程序里去日报页的那一天
  m = /^\/settlement\/(\d{4}-\d{2}-\d{2})$/.exec(path);
  if (m) return `/pages/daily-sensitive/index?date=${m[1]}`;
  return null;
}
