import { afterAll } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { oldSchema, schemaBefore, TEST_DB } from './helpers';

/** 同文件只复用未写场景数据的旧版本。每次恢复后必须用返回的新连接，最后关闭当前连接。 */
export function restoreBefore(file: string, max = 4, build = (s: Sql) => schemaBefore(s, file)) {
  let sql = createSql(TEST_DB, { max });
  afterAll(async () => sql.end({ timeout: 5 }));
  return async () => {
    sql = await oldSchema(sql, file, build, max);
    return sql;
  };
}
