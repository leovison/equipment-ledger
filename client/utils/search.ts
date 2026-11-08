/**
 * 搜索关键字工具：支持通配符
 * - * 匹配任意字符序列（包括空串）
 * - ? 匹配任意单个字符
 *
 * - 关键字含通配符时：转换为正则表达式做模糊匹配（大小写不敏感）
 * - 关键字不含通配符时：保持普通包含匹配（等价于 *关键字*）
 */

/** 关键字是否包含通配符（* 或 ?） */
export function hasWildcard(keyword: string): boolean {
  return keyword.includes('*') || keyword.includes('?');
}

/** 将支持 * 与 ? 通配符的模式转换为正则表达式（大小写不敏感） */
export function wildcardToRegExp(pattern: string): RegExp {
  let source = '';
  for (const ch of pattern) {
    if (ch === '*') {
      source += '.*';
    } else if (ch === '?') {
      source += '.';
    } else if (/[\\^$+?.()|[\]{}]/.test(ch)) {
      // 正则特殊字符转义
      source += `\\${ch}`;
    } else {
      source += ch;
    }
  }
  return new RegExp(source, 'i');
}

/** 单个字段是否匹配关键字（含通配符用正则，否则普通包含） */
export function matchFieldWildcard(value: string | null | undefined, keyword: string): boolean {
  const text = String(value ?? '').toLowerCase();
  if (hasWildcard(keyword)) {
    return wildcardToRegExp(keyword.toLowerCase()).test(text);
  }
  return text.includes(keyword.toLowerCase());
}

/**
 * 多个字段拼成的搜索文本是否匹配关键字。
 * fields 中任一字段匹配即命中；keyword 为空时返回 true（不筛选）。
 */
export function matchesKeyword(fields: Array<string | null | undefined>, keyword: string): boolean {
  const kw = keyword.trim();
  if (!kw) return true;
  if (hasWildcard(kw)) {
    return fields.some((f) => matchFieldWildcard(f, kw));
  }
  const lowerKw = kw.toLowerCase();
  return fields.some((f) => String(f ?? '').toLowerCase().includes(lowerKw));
}

/**
 * 将关键字转为 SQL LIKE 模式：
 * - * 转换为 %
 * - ? 转换为 _（SQL 单字符通配符）
 * - 字面 % 与 _ 转义为 \% 与 \_（配合 ESCAPE '\'），避免用户输入被误当通配符
 * 不含通配符时保持 %关键字%（普通包含匹配）。
 */
export function toLikePattern(keyword: string): string {
  const trimmed = keyword.trim();
  if (!trimmed) return '%';
  if (hasWildcard(trimmed)) {
    let pattern = '';
    for (const ch of trimmed) {
      if (ch === '*') pattern += '%';
      else if (ch === '?') pattern += '_';
      else if (ch === '%') pattern += '\\%';
      else if (ch === '_') pattern += '\\_';
      else if (ch === '\\') pattern += '\\\\';
      else pattern += ch;
    }
    return `%${pattern}%`;
  }
  // 无通配符时按原样包含匹配，同时转义 %/_（保持与手写通配符行为一致）
  let pattern = '';
  for (const ch of trimmed) {
    if (ch === '%') pattern += '\\%';
    else if (ch === '_') pattern += '\\_';
    else if (ch === '\\') pattern += '\\\\';
    else pattern += ch;
  }
  return `%${pattern}%`;
}
