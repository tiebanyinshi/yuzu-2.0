import { businessDateOf, zonedText } from '@shared/business-date';
import { checkPasswordStrength, generateTempPassword, hashPassword } from '../auth/password';
import { destroyStaffSessions } from '../auth/session';
import { writeAudit } from '../lib/audit';
import { runMembershipDaily } from '../modules/membership';
import { runBenefitsDaily, runVisitChallenges } from '../modules/benefits';
import { createStaff } from '../modules/staff';
import { parseLocalTime } from '../ops/balance-changes';
import { retireApply, retirePlan } from '../ops/staff-retire';
import { flag } from './arguments';
import type { DatabaseCommand } from './database';
import { prepareDb } from './prepare';

export async function handleMigrate({ sql, config }: DatabaseCommand): Promise<void> {
  const applied = await prepareDb(sql, config, console.log);
  console.log(applied.length ? `完成，共应用 ${applied.length} 个迁移。` : '数据库已是最新结构。');
}

export async function handleCreateOwner({ sql, config, args }: DatabaseCommand): Promise<void> {
  const username = args[0]?.toLowerCase();
  if (!username) throw new Error('用法：create-owner <账号> [--name 姓名] [--password 密码]');
  await prepareDb(sql, config);
  const password = flag(args, 'password') ?? generateTempPassword();
  const weak = checkPasswordStrength(password);
  if (weak) throw new Error(weak);
  const id = await createStaff(sql, {
    username,
    displayName: flag(args, 'name') ?? '店主',
    role: 'owner',
    password,
    mustChangePassword: true,
  });
  await writeAudit(sql, { staffId: null, action: 'staff_created', targetType: 'staff', targetId: id, detail: { username, via: 'cli' } });
  console.log(`已创建店主「${username}」，临时密码：${password}\n首次登录后需要修改密码。`);
}

export async function handleResetPassword({ sql, args }: DatabaseCommand): Promise<void> {
  const username = args[0]?.toLowerCase();
  if (!username) throw new Error('用法：reset-password <账号>');
  const password = generateTempPassword();
  const rows = await sql<{ id: number }[]>`
    UPDATE staff SET password_hash = ${await hashPassword(password)}, must_change_password = true, active = true, updated_at = now()
    WHERE username = ${username} RETURNING id`;
  if (!rows[0]) throw new Error(`账号「${username}」不存在`);
  await destroyStaffSessions(sql, rows[0].id);
  await writeAudit(sql, { staffId: null, action: 'staff_password_reset', targetType: 'staff', targetId: rows[0].id, detail: { via: 'cli' } });
  console.log(`已重置「${username}」的密码，临时密码：${password}\n首次登录后需要修改密码。`);
}

export async function handleStaffRetire({ sql, config, args }: DatabaseCommand): Promise<void> {
  const operatorName = flag(args, 'operator')?.toLowerCase();
  const usage = '用法：staff-retire --operator <总裁账号> [--keep 账号,账号] [--include-special] [--before "YYYY-MM-DD HH:MM"] [--apply]';
  if (!operatorName) throw new Error(usage);
  await prepareDb(sql, config);
  const [operator] = await sql<{ id: number; role: string; position: string | null; active: boolean }[]>`
    SELECT id, role, position, active FROM staff WHERE username = ${operatorName}`;
  if (!operator?.active || !(operator.position === 'president' || (!operator.position && operator.role === 'owner'))) {
    throw new Error(`「${operatorName}」不是在职的总裁账号：停用账号要记在总裁名下`);
  }
  const beforeText = flag(args, 'before');
  const before = beforeText ? parseLocalTime(beforeText, config.timezone) : new Date();
  if (!before) throw new Error(usage);
  const opts = { keep: (flag(args, 'keep') ?? '').split(','), includeSpecial: args.includes('--include-special'), before };
  const plan = await retirePlan(sql, opts);
  const kept = plan.filter((r) => r.keep);
  const gone = plan.filter((r) => !r.keep);
  console.log(`在职账号 ${plan.length} 个：留下 ${kept.length} 个，停用 ${gone.length} 个`);
  for (const r of kept) console.log(`  留下  ${r.username}  ${r.displayName}  （${r.keep}）`);
  for (const r of gone) console.log(`  停用  ${r.username}  ${r.displayName}  ${r.position ?? r.role}  建于 ${zonedText(r.createdAt, config.timezone, 'YYYY/M/D HH:mm:ss')}`);
  if (!args.includes('--apply')) {
    console.log('以上为预览，没有写入。核对留下的有总裁与微信审核用的账号（没有的用 --keep 加上）后，加 --apply 执行（正式服须店主同意）。');
    return;
  }
  // 离职日按门店自然日，零点切换，与前台营业日分开。
  const today = businessDateOf(new Date(), config.timezone, 0);
  const r = await retireApply(sql, opts, Number(operator.id), today);
  console.log(`✓ 已停用 ${r.retired} 个账号（登录会话作废，建过档案的记离职 ${today}），解开饭卡 ${r.unlinked} 张。要用回来的在「组织架构」里办理复职。`);
}

export async function handleMembershipDaily({ sql, config }: DatabaseCommand): Promise<void> {
  // 会员到期处理与会员权益自动发放（应用每分钟自己会跑；应用停着、要马上补跑时用）
  await prepareDb(sql, config);
  const run = await runMembershipDaily({ sql, config });
  console.log(
    run
      ? `会员到期处理（营业日 ${run.businessDate}）：处理 ${run.processed} 位，保级 ${run.retained}、进补充期 ${run.grace}、降档 ${run.downgraded}${run.trialsExpired ? `；体验到期 ${run.trialsExpired} 位` : ''}${run.error ? `；出错：${run.error}` : ''}`
      : '今天已经处理过，没有到期的会员',
  );
  // 只写这一次新发的；运行记录一个营业日一条、同一天累加，累计的写在括号里（原来只写累计的，清单改过以后再跑、一张没发也像又发了一轮）
  const benefits = await runBenefitsDaily({ sql, config });
  console.log(
    benefits
      ? `会员权益自动发放（营业日 ${benefits.businessDate}）：${benefits.thisRun.coupons ? `这一次 ${benefits.thisRun.processed} 位会员、${benefits.thisRun.coupons} 张券` : '这一次没有要发的'}（当天累计 ${benefits.processed} 位、${benefits.coupons} 张）${benefits.error ? `；出错：${benefits.error}` : ''}`
      : '会员权益今天已经发过，权益清单之后没有改过',
  );
  // 会员挑战（v0.7.28）：这个月到店天数满了、还没送过的会员送一次
  const challenge = await runVisitChallenges({ sql, config });
  console.log(challenge.members ? `会员挑战：${challenge.members} 位会员满了，发券 ${challenge.coupons} 张` : '会员挑战：没有新满的会员');
  if (run?.error || benefits?.error) process.exitCode = 1;
}
