/** 字段名换成列名（dateText → date_text）：读的时候 db.ts 把列名转成驼峰，写的时候照这个转回去 */
export const columnOf = (field: string): string => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** 一行要写进库的东西：键都换成列名，值不动 */
export const toColumns = (row: object): Record<string, unknown> => Object.fromEntries(Object.entries(row).map(([k, v]) => [columnOf(k), v]));
