import * as FileSystem from 'expo-file-system/legacy';
import * as XLSX from 'xlsx';
import { Platform } from 'react-native';
import { EquipmentInput } from './database';

/**
 * 清单导入解析：
 * 支持 .xlsx / .xls / .csv，将表头自动映射到设备字段。
 *
 * 支持的中文表头别名（大小写不敏感）：
 * - 序号：序号 / 序列号 / seq
 * - 编码：编码 / 编号 / 设备编码 / code / id
 * - 名称：名称 / 设备名称 / 名字 / name
 * - 本体位置：本体位置 / 设备本体位置 / body_location / body
 * - 操作机构位置：操作机构位置 / 机构位置 / operator_location / operator
 * - 供电位置：供电位置 / 电源位置 / power_location / power
 * - 气源位置：气源位置 / 气源 / gas_location / gas
 * - 分级：分级 / 等级 / 级别 / level
 * - 备注：备注 / 说明 / 备注信息 / remark / note
 */
export interface ParsedImportResult {
  items: EquipmentInput[];
  headers: string[];
  totalRows: number;
  fileName: string;
}

type ImportField = Exclude<keyof EquipmentInput, 'images'>;

const HEADER_ALIASES: Record<ImportField, string[]> = {
  seq: ['序号', '序列号', 'seq'],
  code: ['编码', '编号', '设备编码', '设备编号', 'code', 'id', '设备代码'],
  name: ['名称', '设备名称', '名字', 'name', '设备名'],
  body_location: ['本体位置', '设备本体位置', 'body_location', 'body'],
  operator_location: ['操作机构位置', '机构位置', '操作机构', 'operator_location', 'operator'],
  power_location: ['供电位置', '电源位置', 'power_location', 'power'],
  gas_location: ['气源位置', '气源', 'gas_location', 'gas'],
  level: ['分级', '等级', '级别', 'level'],
  remark: ['备注', '备注信息', '说明', 'remark', 'note'],
};

function normalizeHeader(h: string): string {
  return String(h || '')
    .trim()
    .toLowerCase()
    .replace(/[\s（）()]/g, '');
}

function matchField(header: string): ImportField | null {
  const normalized = normalizeHeader(header);
  if (!normalized) return null;
  const entries = Object.entries(HEADER_ALIASES) as [ImportField, string[]][];
  for (const [field, aliases] of entries) {
    if (aliases.some((a) => normalizeHeader(a) === normalized)) {
      return field;
    }
  }
  // 宽松匹配：包含关键词
  for (const [field, aliases] of entries) {
    if (aliases.some((a) => normalized.includes(normalizeHeader(a)) && normalizeHeader(a).length >= 2)) {
      return field;
    }
  }
  return null;
}

function toText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    // 数字保留原样字符串（序号、编码可能为纯数字）
    return String(value);
  }
  return String(value).trim();
}

/**
 * 将 XLSX 工作表的行数据映射为设备输入
 */
function mapRows(rows: Record<string, unknown>[], rawHeaders: string[]): EquipmentInput[] {
  // 建立 列索引 -> 字段 映射
  const fieldByIndex = new Map<number, ImportField>();
  rawHeaders.forEach((header, idx) => {
    const field = matchField(header);
    if (field) {
      fieldByIndex.set(idx, field);
    }
  });

  const items: EquipmentInput[] = [];
  for (const row of rows) {
    const item: EquipmentInput = {
      code: '',
      name: '',
    };
    let hasAny = false;
    for (const [idx, field] of fieldByIndex.entries()) {
      const raw = (row as Record<string, unknown>)[idx];
      const text = toText(raw);
      if (!text) continue;
      hasAny = true;
      if (field === 'seq') {
        const num = Number(text);
        if (!Number.isNaN(num)) item.seq = num;
      } else {
        (item as unknown as Record<string, unknown>)[field] = text;
      }
    }
    // 兼容字符串键行（部分解析器返回带表头 key 的对象）
    if (!hasAny) {
      let namedHasAny = false;
      for (const key of Object.keys(row)) {
        const field = matchField(key);
        const text = toText(row[key]);
        if (field && text) {
          namedHasAny = true;
          if (field === 'seq') {
            const num = Number(text);
            if (!Number.isNaN(num)) item.seq = num;
          } else {
            (item as unknown as Record<string, unknown>)[field] = text;
          }
        }
      }
      if (!namedHasAny) continue;
    }
    // 空行跳过
    if (!item.code && !item.name && !item.body_location && !item.operator_location && !item.power_location && !item.gas_location && !item.level && !item.remark) {
      continue;
    }
    items.push(item);
  }
  return items;
}

/**
 * 读取所选文件内容为 base64：
 * - content:// 等非 file:// URI 先复制到应用缓存再读取（部分 Android 文件提供器返回 content URI）
 * - 读取结果为空时抛出可操作的错误
 */
async function readFileBase64(uri: string, fileName: string): Promise<string> {
  let targetUri = uri;
  if (!targetUri.startsWith('file://')) {
    const cacheDir = `${FileSystem.cacheDirectory}import/`;
    await FileSystem.makeDirectoryAsync(cacheDir, { intermediates: true }).catch(() => {
      // 目录已存在时忽略
    });
    const extMatch = /\.([a-z0-9]+)$/i.exec(fileName);
    const ext = extMatch ? extMatch[1].toLowerCase() : 'xlsx';
    targetUri = `${cacheDir}${Date.now()}.${ext}`;
    try {
      await FileSystem.copyAsync({ from: uri, to: targetUri });
    } catch {
      throw new Error('无法读取所选文件（文件提供器未授权），请换一个文件管理器或重新选择');
    }
    const check = await FileSystem.getInfoAsync(targetUri);
    if (!check.exists) {
      throw new Error('无法读取所选文件，请重新选择');
    }
  }
  const base64 = await FileSystem.readAsStringAsync(targetUri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  if (!base64 || base64.length < 16) {
    throw new Error('文件内容为空或读取失败，请确认文件可以正常打开');
  }
  return base64;
}

/**
 * 解析 Excel/CSV 内容；将 SheetJS 原始异常转换为用户可理解的提示
 */
function readWorkbook(base64: string): XLSX.WorkBook {
  try {
    return XLSX.read(base64, { type: 'base64' });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '未知错误';
    if (/Unsupported ZIP|Invalid HTML/i.test(msg)) {
      throw new Error('文件不是有效的 Excel/CSV 文件，请确认选择的是 .xlsx / .xls / .csv 文件');
    }
    throw new Error(`文件解析失败：${msg}`);
  }
}

/** 取工作簿的第一个工作表（兼容 SheetNames 为空但 Sheets 有内容的异常文件） */
function firstSheetOf(workbook: XLSX.WorkBook): XLSX.WorkSheet | null {
  const sheetNames = (workbook.SheetNames ?? []) as string[];
  const firstKey = sheetNames[0] ?? Object.keys(workbook.Sheets ?? {})[0];
  if (!firstKey) return null;
  return workbook.Sheets[firstKey] ?? null;
}

/**
 * 分块解析工作表（大文件内存友好）：
 * - 表头取第 0 行
 * - 数据行按 2 万行/块读取，避免一次性生成全量二维数组
 * - 返回表头数组与数据行（{列索引: 值}）
 */
function parseSheetChunked(
  firstSheet: XLSX.WorkSheet,
): { rawHeaders: string[]; dataRows: Record<string, unknown>[] } {
  const ref = firstSheet['!ref'];
  if (!ref) {
    throw new Error('工作表缺少单元格范围信息（!ref），无法确定数据行数');
  }
  const range = XLSX.utils.decode_range(ref);
  const totalRows = range.e.r + 1;
  if (totalRows < 2) {
    throw new Error('文件中没有数据行（至少需要表头 + 1 行数据）');
  }
  const maxCol = range.e.c;
  const CHUNK = 20000;

  // 表头行
  const headerBlock = XLSX.utils.sheet_to_json<unknown[]>(firstSheet, {
    header: 1,
    defval: '',
    raw: false,
    range: { s: { r: 0, c: 0 }, e: { r: 0, c: maxCol } },
  }) as unknown[][];
  const rawHeaders = (headerBlock[0] ?? []).map((h) => toText(h));

  const dataRows: Record<string, unknown>[] = [];
  for (let r0 = 1; r0 < totalRows; r0 += CHUNK) {
    const end = Math.min(r0 + CHUNK - 1, totalRows - 1);
    const block = XLSX.utils.sheet_to_json<unknown[]>(firstSheet, {
      header: 1,
      defval: '',
      raw: false,
      range: { s: { r: r0, c: 0 }, e: { r: end, c: maxCol } },
    }) as unknown[][];
    for (const arr of block) {
      const obj: Record<string, unknown> = {};
      arr.forEach((v, i) => { obj[i] = v; });
      dataRows.push(obj);
    }
  }
  return { rawHeaders, dataRows };
}

/**
 * 解析文件内容（xlsx/xls/csv）
 */
export async function parseImportFile(
  uri: string,
  fileName: string,
): Promise<ParsedImportResult> {
  if (Platform.OS === 'web') {
    // Web 端通过 File 读取
    throw new Error('Web 端导入暂不支持，请在手机端使用');
  }

  const base64 = await readFileBase64(uri, fileName);
  const workbook = readWorkbook(base64);
  const firstSheet = firstSheetOf(workbook);
  if (!firstSheet) {
    throw new Error('未能识别文件中的工作表：请确认文件为 Excel（.xlsx/.xls）或 CSV 格式，且包含至少一个工作表');
  }

  const { rawHeaders, dataRows } = parseSheetChunked(firstSheet);

  const items = mapRows(dataRows, rawHeaders);
  const recognizedFields = rawHeaders.map((h) => matchField(h)).filter(Boolean) as string[];
  if (recognizedFields.length === 0) {
    const shown = rawHeaders.filter(Boolean).slice(0, 8).join('、');
    throw new Error(
      `未能识别数据：表头与预期字段不匹配。当前表头：${shown || '（空）'}；支持字段：编码、名称、本体位置、操作机构位置、供电位置、气源位置、分级、备注（可含序号列）。请检查第 1 行表头（文件：${fileName}）`,
    );
  }
  if (items.length === 0) {
    throw new Error(
      `文件中没有可导入的数据行：已识别表头（${recognizedFields.join('、')}），但第 2 行起没有包含有效内容的记录。请检查数据是否为空或仅有表头（文件：${fileName}）`,
    );
  }
  return {
    items,
    headers: rawHeaders.filter(Boolean),
    totalRows: dataRows.length,
    fileName,
  };
}

export { mapRows, matchField };

/**
 * ============ MPR 台账导入 ============
 * 支持的中文表头别名：
 * - 序号：序号 / 序列号 / seq
 * - 编码：编码 / 编号 / MPR编码 / code / id
 * - 名称：名称 / 参数名称 / 名字 / name
 * - 范围：范围 / 量程 / range
 * - 定值：定值 / 定值设定 / 设定值 / set_value / set
 * - 报警：报警 / 报警值 / 报警设定 / alarm
 * - 备注：备注 / 说明 / 备注信息 / remark / note
 */
export interface ParsedMprImportResult {
  items: MprImportRow[];
  headers: string[];
  totalRows: number;
  fileName: string;
}

export interface MprImportRow {
  seq?: number;
  code: string;
  name: string;
  range?: string;
  set_value?: string;
  alarm?: string;
  remark?: string;
}

const MPR_HEADER_ALIASES: Record<keyof MprImportRow, string[]> = {
  seq: ['序号', '序列号', 'seq'],
  code: ['编码', '编号', 'mpr编码', 'mpr编号', 'code', 'id'],
  name: ['名称', '参数名称', '名字', 'name', '参数名'],
  range: ['范围', '量程', 'range'],
  set_value: ['定值', '定值设定', '设定值', 'set_value', 'setvalue', 'set'],
  alarm: ['报警', '报警值', '报警设定', 'alarm'],
  remark: ['备注', '备注信息', '说明', 'remark', 'note'],
};

function mapRowsMpr(rows: Record<string, unknown>[], rawHeaders: string[]): MprImportRow[] {
  const fieldByIndex = new Map<number, keyof MprImportRow>();
  rawHeaders.forEach((header, idx) => {
    const field = matchFieldMpr(header);
    if (field) {
      fieldByIndex.set(idx, field);
    }
  });

  const items: MprImportRow[] = [];
  for (const row of rows) {
    const item: MprImportRow = {
      code: '',
      name: '',
    };
    let hasAny = false;
    for (const [idx, field] of fieldByIndex.entries()) {
      const raw = (row as Record<string, unknown>)[idx];
      const text = toText(raw);
      if (!text) continue;
      hasAny = true;
      if (field === 'seq') {
        const num = Number(text);
        if (!Number.isNaN(num)) item.seq = num;
      } else {
        (item as unknown as Record<string, unknown>)[field] = text;
      }
    }
    if (!hasAny) {
      let namedHasAny = false;
      for (const key of Object.keys(row)) {
        const field = matchFieldMpr(key);
        const text = toText(row[key]);
        if (field && text) {
          namedHasAny = true;
          if (field === 'seq') {
            const num = Number(text);
            if (!Number.isNaN(num)) item.seq = num;
          } else {
            (item as unknown as Record<string, unknown>)[field] = text;
          }
        }
      }
      if (!namedHasAny) continue;
    }
    if (!item.code && !item.name && !item.range && !item.set_value && !item.alarm && !item.remark) {
      continue;
    }
    items.push(item);
  }
  return items;
}

function matchFieldMpr(header: string): keyof MprImportRow | null {
  const normalized = normalizeHeader(header);
  if (!normalized) return null;
  const entries = Object.entries(MPR_HEADER_ALIASES) as [keyof MprImportRow, string[]][];
  for (const [field, aliases] of entries) {
    if (aliases.some((a) => normalizeHeader(a) === normalized)) {
      return field;
    }
  }
  for (const [field, aliases] of entries) {
    if (aliases.some((a) => normalized.includes(normalizeHeader(a)) && normalizeHeader(a).length >= 2)) {
      return field;
    }
  }
  return null;
}

/**
 * 解析 MPR 台账文件内容（xlsx/xls/csv）
 */
export async function parseMprImportFile(
  uri: string,
  fileName: string,
): Promise<ParsedMprImportResult> {
  if (Platform.OS === 'web') {
    throw new Error('Web 端导入暂不支持，请在手机端使用');
  }

  const base64 = await readFileBase64(uri, fileName);
  const workbook = readWorkbook(base64);
  const firstSheet = firstSheetOf(workbook);
  if (!firstSheet) {
    throw new Error('未能识别文件中的工作表：请确认文件为 Excel（.xlsx/.xls）或 CSV 格式，且包含至少一个工作表');
  }

  const { rawHeaders, dataRows } = parseSheetChunked(firstSheet);

  const items = mapRowsMpr(dataRows, rawHeaders);
  const recognizedFields = rawHeaders.map((h) => matchFieldMpr(h)).filter(Boolean) as string[];
  if (recognizedFields.length === 0) {
    const shown = rawHeaders.filter(Boolean).slice(0, 8).join('、');
    throw new Error(
      `未能识别数据：表头与预期字段不匹配。当前表头：${shown || '（空）'}；支持字段：编码、名称、范围、定值、报警、备注（可含序号列）。请检查第 1 行表头（文件：${fileName}）`,
    );
  }
  if (items.length === 0) {
    throw new Error(
      `文件中没有可导入的数据行：已识别表头（${recognizedFields.join('、')}），但第 2 行起没有包含有效内容的记录。请检查数据是否为空或仅有表头（文件：${fileName}）`,
    );
  }
  return {
    items,
    headers: rawHeaders.filter(Boolean),
    totalRows: dataRows.length,
    fileName,
  };
}

export { mapRowsMpr, matchFieldMpr };
