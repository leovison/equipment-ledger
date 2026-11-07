/**
 * 大文件表格解析器（Hermes 安全版）
 *
 * 背景：Hermes 引擎的普通对象属性数存在硬上限（196607）。
 * SheetJS(XLSX.read) 把每个单元格作为 worksheet 对象的属性键（"A1"、"B1"…），
 * 24 万行 × 多列会远超该上限，抛出 "Property storage exceeds 196607 properties"。
 * dense 模式也只是把上限从「单元格数」降为「行数」，24 万行仍然超限。
 *
 * 本模块绕过 worksheet 对象，直接产出行数组（数组不受该上限约束）：
 * - xlsx：JSZip 解压 + 直接解析 sheet XML / sharedStrings XML
 * - csv ：纯文本逐行解析
 * - xls ：老式 CFB 格式走 SheetJS dense（行数少时安全，超限时报错提示转格式）
 */

import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { decode as base64Decode } from 'js-base64';

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 解析进度回调（大文件解析时按行数回报，供界面展示识别进度） */
export interface ParseProgress {
  parsed: number;
  total: number;
}

/** 解码 base64 头部若干原始字节，用于文件类型嗅探 */
function base64HeadBytes(b64: string, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 3 < b64.length && out.length < n; i += 4) {
    const a = BASE64_CHARS.indexOf(b64[i]);
    const b = BASE64_CHARS.indexOf(b64[i + 1]);
    const c = BASE64_CHARS.indexOf(b64[i + 2]);
    const d = BASE64_CHARS.indexOf(b64[i + 3]);
    if (a < 0 || b < 0) break;
    out.push((a << 2) | (b >> 4));
    if (out.length < n && c >= 0) out.push(((b & 15) << 4) | (c >> 2));
    if (out.length < n && d >= 0) out.push(((c & 3) << 6) | d);
  }
  return out;
}

/** XML 实体反转义 */
function unescapeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Excel 列字母 → 列索引（A=0, B=1, AA=26 …） */
function colLettersToIndex(s: string): number {
  let n = 0;
  for (const ch of s) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n - 1;
}

/** 拼接 <t> 文本片段（支持 rich text run 与普通文本） */
function extractTexts(inner: string): string {
  let out = '';
  const tRegex = /<t[^>]*>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = tRegex.exec(inner)) !== null) {
    out += unescapeXml(m[1]);
  }
  return out;
}

/**
 * 手写 CSV 解析（支持引号包裹、"" 转义、\r\n 换行）
 * 直接返回行数组，不构造大对象。
 * onProgress 可选：大文件解析时按行数回报进度。
 */
export function parseCsvRows(text: string, onProgress?: (p: ParseProgress) => void): string[][] {
  // 预估总行数（统计换行符），用于进度显示
  let total = 1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') total += 1;
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let parsedCount = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      parsedCount += 1;
      if (onProgress && parsedCount % 5000 === 0) {
        onProgress({ parsed: parsedCount, total });
      }
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  onProgress?.({ parsed: rows.length, total: Math.max(rows.length, total) });
  return rows;
}

/**
 * 手写 xlsx 解析：JSZip 解压 + 解析第一个工作表的 XML
 * 直接产出行数组，彻底绕开 Hermes 对象属性上限。
 */
export async function parseXlsxRows(
  base64: string,
  fileName: string,
  onProgress?: (p: ParseProgress) => void,
): Promise<{ headers: string[]; rows: unknown[][] }> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(base64, { base64: true });
  } catch (e) {
    throw new Error(`文件不是有效的 xlsx（压缩包解析失败）：${e instanceof Error ? e.message : '未知错误'}（文件：${fileName}）`);
  }

  const workbookXml = await zip.file('xl/workbook.xml')?.async('string');
  if (!workbookXml) {
    throw new Error(`文件缺少 xl/workbook.xml，可能不是标准 xlsx（文件：${fileName}）`);
  }
  // 第一个 sheet 的 r:id（兼容属性顺序）
  const sheetMatch =
    /<sheet[^>]*name="([^"]*)"[^>]*r:id="([^"]+)"/.exec(workbookXml) ||
    /<sheet[^>]*r:id="([^"]+)"[^>]*name="([^"]*)"/.exec(workbookXml);
  const rid = sheetMatch ? (sheetMatch[2] ?? sheetMatch[1]) : '';
  if (!rid) {
    throw new Error(`文件未找到工作表定义（workbook.xml 无 sheet 节点）（文件：${fileName}）`);
  }

  // rId → 目标路径
  const relsXml = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '';
  const relMatch = new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*\\bTarget="([^"]+)"`).exec(relsXml);
  const relTarget = relMatch?.[1] ?? 'worksheets/sheet1.xml';
  const sheetPath = relTarget.startsWith('xl/') ? relTarget : `xl/${relTarget.replace(/^\/+/, '')}`;

  const sheetXml = await zip.file(sheetPath)?.async('string');
  if (!sheetXml) {
    throw new Error(`文件缺少工作表内容（${sheetPath}）（文件：${fileName}）`);
  }

  // 共享字符串表（不存在则为空）
  const sst: string[] = [];
  const sstXml = await zip.file('xl/sharedStrings.xml')?.async('string');
  if (sstXml) {
    const siRegex = /<si>([\s\S]*?)<\/si>/g;
    let sm: RegExpExecArray | null;
    while ((sm = siRegex.exec(sstXml)) !== null) {
      sst.push(extractTexts(sm[1]));
    }
  }

  // 逐行解析 sheet XML
  const rows: unknown[][] = [];
  // 预估总行数（统计 <row 标签数量），用于进度显示
  let totalRows = 0;
  {
    const countRegex = /<row\b/g;
    while (countRegex.exec(sheetXml) !== null) totalRows += 1;
  }
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  let parsedCount = 0;
  const cellRegex = /<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g;
  while ((rm = rowRegex.exec(sheetXml)) !== null) {
    parsedCount += 1;
    if (onProgress && parsedCount % 5000 === 0) {
      onProgress({ parsed: parsedCount, total: totalRows });
    }
    const rowXml = rm[1];
    const rowArr: unknown[] = [];
    let cm: RegExpExecArray | null;
    while ((cm = cellRegex.exec(rowXml)) !== null) {
      const block = cm[0];
      const head = /^<c\b([^>]*)/.exec(block)?.[1] ?? '';
      const rMatch = /\br="([A-Z]+)\d+"/.exec(head);
      if (!rMatch) continue;
      const colIdx = colLettersToIndex(rMatch[1]);
      const t = (/\bt="([^"]+)"/.exec(head)?.[1] ?? '') as string;
      let value: unknown = '';
      if (t === 's') {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(block);
        if (vMatch) value = sst[Number(vMatch[1])] ?? '';
      } else if (t === 'inlineStr') {
        const isMatch = /<is>([\s\S]*?)<\/is>/.exec(block);
        if (isMatch) value = extractTexts(isMatch[1]);
      } else if (t === 'b') {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(block);
        value = vMatch ? vMatch[1] === '1' : '';
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(block);
        if (vMatch) value = unescapeXml(vMatch[1]);
      }
      if (value !== '' || block.includes('>')) {
        rowArr[colIdx] = value;
      }
    }
    // 补全空列
    for (let i = 0; i < rowArr.length; i++) {
      if (rowArr[i] === undefined) rowArr[i] = '';
    }
    rows.push(rowArr);
  }

  if (rows.length === 0) {
    throw new Error(`文件中没有可读取的数据行（文件：${fileName}）`);
  }
  onProgress?.({ parsed: rows.length, total: Math.max(rows.length, totalRows) });
  const headers = (rows[0] ?? []).map((h) => String(h ?? '').trim());
  return { headers, rows };
}

/**
 * 统一入口：读取 base64 表格内容，返回表头与数据行
 * 支持 xlsx / csv / xls（老格式走 SheetJS dense，超限时明确报错）
 */
export async function readSpreadsheetRows(
  base64: string,
  fileName: string,
  onProgress?: (p: ParseProgress) => void,
): Promise<{ rawHeaders: string[]; dataRows: Record<string, unknown>[]; totalRows: number }> {
  const ext = (fileName.split('.').pop() ?? '').toLowerCase();
  const head = base64HeadBytes(base64, 8);
  const isZip = head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  const isCfb = head.length >= 4 && head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;

  let rawHeaders: string[] = [];
  let rows: unknown[][];

  if (ext === 'xlsx' || (isZip && ext !== 'csv' && ext !== 'txt' && ext !== 'xls')) {
    const parsed = await parseXlsxRows(base64, fileName, onProgress);
    rawHeaders = parsed.headers;
    rows = parsed.rows;
  } else if (ext === 'xls' || isCfb) {
    // 老式 CFB 格式：SheetJS dense 模式（属性数 = 行数）
    const workbook = XLSX.read(base64, { type: 'base64', dense: true });
    const sheetNames = (workbook.SheetNames ?? []) as string[];
    const firstKey = sheetNames[0] ?? Object.keys(workbook.Sheets ?? {})[0];
    if (!firstKey || !workbook.Sheets[firstKey]) {
      throw new Error(`未能识别文件中的工作表（文件：${fileName}）`);
    }
    const ws = workbook.Sheets[firstKey];
    const propCount = Object.keys(ws).length;
    if (propCount > 180000) {
      throw new Error(
        `文件数据量过大（约 ${propCount} 行），当前 .xls 老格式无法安全解析。请将文件另存为 .xlsx 或 .csv 后重新导入（文件：${fileName}）`,
      );
    }
    const ref = ws['!ref'] ?? '';
    if (!ref) {
      throw new Error(`未能识别文件中的工作表范围（文件：${fileName}）`);
    }
    const range = XLSX.utils.decode_range(ref);
    const totalRows = range.e.r + 1;
    const maxCol = range.e.c;
    const CHUNK = 20000;
    const headerBlock = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: '',
      raw: false,
      range: { s: { r: 0, c: 0 }, e: { r: 0, c: maxCol } },
    }) as unknown[][];
    rawHeaders = (headerBlock[0] ?? []).map((h) => String(h ?? '').trim());
    rows = [];
    for (let r0 = 1; r0 < totalRows; r0 += CHUNK) {
      const end = Math.min(r0 + CHUNK - 1, totalRows - 1);
      const block = XLSX.utils.sheet_to_json<unknown[]>(ws, {
        header: 1,
        defval: '',
        raw: false,
        range: { s: { r: r0, c: 0 }, e: { r: end, c: maxCol } },
      }) as unknown[][];
      rows.push(...block);
      onProgress?.({ parsed: Math.min(r0 + CHUNK, totalRows), total: totalRows });
      // 让出事件循环，刷新进度 UI
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } else {
    // CSV / TXT / 文本内容
    const text = base64Decode(base64);
    rows = parseCsvRows(text, onProgress);
    if (rows.length === 0) {
      throw new Error(`文件中没有可读取的数据行（文件：${fileName}）`);
    }
    rawHeaders = rows[0].map((h) => String(h ?? '').trim());
  }

  if (rows.length < 2) {
    throw new Error('文件中没有数据行（至少需要表头 + 1 行数据）');
  }

  const dataRows: Record<string, unknown>[] = [];
  for (let i = 1; i < rows.length; i++) {
    const arr = rows[i];
    const obj: Record<string, unknown> = {};
    arr.forEach((v, idx) => {
      obj[idx] = v;
    });
    dataRows.push(obj);
  }
  return { rawHeaders, dataRows, totalRows: dataRows.length };
}
