import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import { EquipmentInput } from './database';
import { readSpreadsheetRows, ParseProgress } from './spreadsheet';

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

type ImportField = Exclude<keyof EquipmentInput, 'images' | 'videos'>;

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
export async function readFileBase64(uri: string, fileName: string): Promise<string> {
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
/**
 * 解析文件内容（xlsx/xls/csv）
 * 大文件（≥20 万行）走手写解析器（spreadsheet.ts），绕开 Hermes 对象属性上限。
 */
export async function parseImportFile(
  uri: string,
  fileName: string,
  onProgress?: (p: ParseProgress) => void,
): Promise<ParsedImportResult> {
  if (Platform.OS === 'web') {
    // Web 端通过 File 读取
    throw new Error('Web 端导入暂不支持，请在手机端使用');
  }

  const base64 = await readFileBase64(uri, fileName);
  const { rawHeaders, dataRows } = await readSpreadsheetRows(base64, fileName, onProgress);

  const items = mapRows(dataRows, rawHeaders);
  const hasCodeHeader = rawHeaders.some((h) => matchField(h) === 'code');
  if (!hasCodeHeader) {
    const shown = rawHeaders.filter(Boolean).slice(0, 8).join('、');
    throw new Error(
      `未能识别数据：表头缺少必填的“编码”字段。当前表头：${shown || '（空）'}；编码列支持写法：编码 / 编号 / 设备编码 / code / id。其他字段（名称、位置、分级、备注）有则自动导入，缺少不影响，多余列将被忽略（文件：${fileName}）`,
    );
  }
  if (items.length === 0) {
    throw new Error(
      `文件中没有可导入的数据行：已识别编码字段，但第 2 行起没有包含有效内容的记录。请检查数据是否为空或仅有表头（文件：${fileName}）`,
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
 * ============ 清单内重复编码处理 ============
 * 需求：导入清单中出现重复编码时，不中断导入，而是把重复数据对比列表展示给用户，
 * 由用户选择保留哪一条，其余丢弃后继续导入。
 */

/** 一组重复编码：code 为重复的编码，rows 为该组全部候选行（按清单出现顺序） */
export interface DuplicateGroup<T> {
  code: string;
  rows: {
    /** 该行在原始 items 数组中的下标（Excel 数据行号 = index + 2，第 1 行为表头） */
    index: number;
    /** 该行完整数据（用于对比展示与保留） */
    item: T;
  }[];
}

/**
 * 找出清单内编码重复的分组（只统计清单内部重复，忽略空编码；与库中是否已存在无关）
 */
export function findDuplicateGroups<T extends { code?: string }>(items: T[]): DuplicateGroup<T>[] {
  const map = new Map<string, number[]>();
  items.forEach((it, idx) => {
    const c = (it.code ?? '').trim();
    if (!c) return;
    const list = map.get(c) ?? [];
    list.push(idx);
    map.set(c, list);
  });
  const groups: DuplicateGroup<T>[] = [];
  for (const [code, indexes] of map) {
    if (indexes.length > 1) {
      groups.push({
        code,
        rows: indexes.map((index) => ({ index, item: items[index] })),
      });
    }
  }
  // 按首次出现顺序排序，界面展示稳定
  groups.sort((a, b) => a.rows[0].index - b.rows[0].index);
  return groups;
}

/**
 * 按用户选择生成去重后的清单：
 * @param items 原始清单（可能含重复编码）
 * @param kept  重复编码 → 保留行的下标（findDuplicateGroups 的 rows[].index）。未出现在 kept 中的编码视为无重复，原样保留。
 */
export function dedupeByChoice<T extends { code?: string }>(items: T[], kept: Map<string, number>): T[] {
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const c = (it.code ?? '').trim();
    if (!c) {
      out.push(it); // 空编码不参与去重
      continue;
    }
    const keepIdx = kept.get(c);
    if (keepIdx === undefined) {
      out.push(it); // 非重复编码：原样保留
    } else if (keepIdx === i) {
      out.push(it); // 该编码的保留行：只保留这一条
    }
    // 重复编码中未被选中的行：丢弃
  }
  return out;
}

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
  onProgress?: (p: ParseProgress) => void,
): Promise<ParsedMprImportResult> {
  if (Platform.OS === 'web') {
    throw new Error('Web 端导入暂不支持，请在手机端使用');
  }

  const base64 = await readFileBase64(uri, fileName);
  const { rawHeaders, dataRows } = await readSpreadsheetRows(base64, fileName, onProgress);

  const items = mapRowsMpr(dataRows, rawHeaders);
  const hasCodeHeader = rawHeaders.some((h) => matchFieldMpr(h) === 'code');
  if (!hasCodeHeader) {
    const shown = rawHeaders.filter(Boolean).slice(0, 8).join('、');
    throw new Error(
      `未能识别数据：表头缺少必填的“编码”字段。当前表头：${shown || '（空）'}；编码列支持写法：编码 / 编号 / MPR编码 / code / id。其他字段（名称、范围、定值、报警、备注）有则自动导入，缺少不影响，多余列将被忽略（文件：${fileName}）`,
    );
  }
  if (items.length === 0) {
    throw new Error(
      `文件中没有可导入的数据行：已识别编码字段，但第 2 行起没有包含有效内容的记录。请检查数据是否为空或仅有表头（文件：${fileName}）`,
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
