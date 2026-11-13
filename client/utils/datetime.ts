/**
 * 修改时间：以实际导入/修改时间作为数值（精度到分钟），显示格式 YYYY-MM-DD HH:mm
 */

/** 当前时间（分钟精度），ISO 风格 'YYYY-MM-DDTHH:mm'（字典序即时间序，可用于排序） */
export function nowMinute(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 展示用：'YYYY-MM-DDTHH:mm' -> 'YYYY-MM-DD HH:mm' */
export function formatModTime(iso: string): string {
  const t = (iso ?? '').trim();
  if (!t) return '';
  return t.replace('T', ' ');
}
