// 模糊搜索（ILIKE / LIKE）的匹配串：前后加 %，把用户输入里的 \ % _ 转义成普通字符（默认转义符是反斜杠）
export const likeContains = (s: string) => `%${s.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
