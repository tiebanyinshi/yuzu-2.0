// 技师名册批量导入纯规则单测（不要数据库）：模板 11 列（取消星级）、旧表残留星级列静默忽略、选填列留空或删列不报错。

import { expect } from 'vitest';
import { test } from './steps';
import { legacyDate, parseGradeMap, parseHeight, parsePhone, parseTechnicianTable, parseTechnicianTableLoose, parseWeight, TECHNICIAN_IMPORT_HEADERS } from '../src/shared/technician-import';

test('技师批量导入规则（取消星级与漏填容忍）', async ({ step }) => {
  await step('模板表头共 11 列且不再包含星级', () => {
    expect([...TECHNICIAN_IMPORT_HEADERS]).toEqual(['工号', '姓名', '花名', '性别', '电话', '组别', '身高（厘米）', '体重（公斤）', '技师等级', '入职日期', '可做项目分类']);
    expect(TECHNICIAN_IMPORT_HEADERS).not.toContain('星级');
  });

  await step('旧表格残留星级列时静默忽略，不报错也不写入星级', () => {
    const parsed = parseTechnicianTableLoose([
      ['工号', '姓名', '性别', '星级'],
      ['101', '张敏', '女', '3星'],
      ['102', '李明', '男', '任意文字'],
    ]);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows.map((r) => ({ techNo: r.techNo, name: r.name, gender: r.gender, star: r.star }))).toEqual([
      { techNo: '101', name: '张敏', gender: 'female', star: null },
      { techNo: '102', name: '李明', gender: 'male', star: null },
    ]);
  });

  await step('网页导入仅工号与姓名必有列，其余选填列留空或整列删去不报错', () => {
    const minimal = parseTechnicianTableLoose([
      ['工号', '姓名'],
      ['201', '王芳'],
    ]);
    expect(minimal.errors).toEqual([]);
    expect(minimal.rows[0]).toEqual({
      line: 2,
      techNo: '201',
      name: '王芳',
      gender: null,
      grade: 'professional',
      group: null,
      nickname: '',
      hiredOn: null,
      phone: null,
      heightCm: null,
      weightKg: null,
      star: null,
    });
  });

  await step('字段解析：电话、身高、体重、日期、等级对照与错误占位符拦截', () => {
    expect([parsePhone('138-0013-8000'), parsePhone('无'), parseHeight('1.65'), parseHeight('165cm'), parseWeight('100斤'), legacyDate('2025/3/1')]).toEqual([
      '13800138000',
      undefined,
      165,
      165,
      50,
      '2025-03-01',
    ]);
    expect(parseGradeMap('一星=专业,五星=资深')).toEqual({ 一星: 'professional', 五星: 'premium' });
    const bad = parseTechnicianTable([
      ['工号', '姓名', '性别', '电话'],
      ['301', '赵六', '女', '无'],
    ]);
    expect(bad.errors).toHaveLength(1);
    expect(bad.errors[0]!.message).toContain('11 位手机号');
  });
});
