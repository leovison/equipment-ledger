import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import JSZip from 'jszip';

/** XML 转义（inlineStr 文本内容） */
function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 0 -> A, 25 -> Z, 26 -> AA */
function colName(index: number): string {
  let s = '';
  let n = index + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** 单行 XML（inlineStr 单元格，避免 SheetJS 对象属性上限；纯数字写成数值单元格） */
function rowXml(rowIndex: number, cells: (string | number)[]): string {
  const parts: string[] = [`<row r="${rowIndex}">`];
  for (let c = 0; c < cells.length; c++) {
    const v = cells[c];
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      parts.push(`<c r="${colName(c)}${rowIndex}"><v>${v}</v></c>`);
    } else {
      parts.push(
        `<c r="${colName(c)}${rowIndex}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(v))}</t></is></c>`,
      );
    }
  }
  parts.push('</row>');
  return parts.join('');
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '</Types>';

const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '</Relationships>';

const WORKBOOK_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets><sheet name="台账" sheetId="1" r:id="rId1"/></sheets>' +
  '</workbook>';

const WORKBOOK_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '</Relationships>';

function worksheetXml(rows: (string | number)[][]): string {
  const body: string[] = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'];
  for (let i = 0; i < rows.length; i++) {
    body.push(rowXml(i + 1, rows[i]));
  }
  body.push('</sheetData></worksheet>');
  return body.join('');
}

export interface ExportTableOptions {
  sheetName: string;
  headers: string[];
  rows: (string | number)[][];
  fileName: string;
}

/**
 * 导出表格为 .xlsx（手写 OOXML + jszip 打包，线性生成，不受 Hermes 196607 属性上限约束）。
 * 返回保存后的文件 uri。
 */
export async function exportTableToExcel(options: ExportTableOptions): Promise<string> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', ROOT_RELS);
  zip.file('xl/workbook.xml', WORKBOOK_XML);
  zip.file('xl/_rels/workbook.xml.rels', WORKBOOK_RELS);
  zip.file('xl/worksheets/sheet1.xml', worksheetXml([options.headers, ...options.rows]));

  const base64 = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });

  const dir = `${FileSystem.cacheDirectory}export/`;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {
    // 目录已存在时忽略
  });
  const uri = `${dir}${options.fileName}`;
  await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
  return uri;
}

/** 调起系统分享（微信/邮件/保存到文件等） */
export async function shareFile(
  uri: string,
  mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  dialogTitle = '导出文件',
): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('当前设备不支持系统分享');
  }
  await Sharing.shareAsync(uri, { mimeType, dialogTitle });
}

/** 生成文件名：EQS设备台账_20261107_1930.xlsx（ext 默认 xlsx） */
export function makeExportFileName(prefix: string, ext = 'xlsx'): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  return `${prefix}_${stamp}.${ext}`;
}

export interface CsvExportOptions {
  headers: string[];
  rows: (string | number)[][];
  fileName: string;
  /** 每处理一批行回调一次（用于界面展示导出进度） */
  onProgress?: (p: { processed: number; total: number }) => void;
}

/** CSV 单元格转义：含逗号/引号/换行时用双引号包裹，内部引号翻倍 */
function csvCell(value: string | number): string {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * 导出表格为 .csv（UTF-8 带 BOM，Excel/WPS 直接打开中文不乱码）。
 * 线性拼接并按行回调进度，返回保存后的文件 uri。
 */
export async function exportTableToCsv(options: CsvExportOptions): Promise<string> {
  const { headers, rows, fileName, onProgress } = options;
  const total = rows.length;
  const lines: string[] = [];
  lines.push(headers.map(csvCell).join(','));
  for (let i = 0; i < total; i++) {
    lines.push(rows[i].map(csvCell).join(','));
    if ((i + 1) % 5000 === 0) {
      onProgress?.({ processed: i + 1, total });
      // 让出事件循环，避免大数据量导出阻塞 UI
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  onProgress?.({ processed: total, total });

  const content = `\uFEFF${lines.join('\r\n')}`;
  const dir = `${FileSystem.cacheDirectory}export/`;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {
    // 目录已存在时忽略
  });
  const uri = `${dir}${fileName}`;
  await FileSystem.writeAsStringAsync(uri, content, { encoding: FileSystem.EncodingType.UTF8 });
  return uri;
}
