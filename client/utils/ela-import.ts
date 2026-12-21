import { Platform } from 'react-native';
import { readSpreadsheetRows, ParseProgress } from './spreadsheet';
import { readFileBase64 } from './import';
import { parseType, parseVoltage } from '../lib/electrical/parser';
import type { DeviceType, VoltageLevel } from '../lib/electrical/types';
import type { EquipmentInput } from './database';

/**
 * ELA（电气图）设备清单解析：
 * 支持 .xlsx / .xls / .csv，表头自动映射，列顺序无关、多余列忽略。
 *
 * 识别字段（大小写/空格/括号不敏感）：
 * - 编码：编码 / 编号 / 设备编码 / code（必填）
 * - 名称：名称 / 设备名称 / name
 * - 类型：类型 / 设备类型 / type
 * - 电压等级：电压等级 / 电压 / 电压级别 / voltage / 额定电压
 * - 柜号：柜号 / 开关柜号 / 屏号 / cabinet
 * - 位置：位置 / 本体位置 / 安装位置 / position / location
 * - 上游编码：上游编码 / 上游 / 上级编码 / 电源编码 / upstream（多个用 ; ， , | / 分隔）
 * - 是否投运：是否投运 / 投运 / 运行状态 / 状态 / switched
 * - 处置措施：处置措施 / 处置 / 预案 / disposal
 * - 备注：备注 / 说明 / remark / note
 */
export interface ElaImportRow {
  code: string;
  name: string;
  type: DeviceType;
  voltageLevel: VoltageLevel;
  cabinetNo?: string;
  position?: string;
  upstreamCodes: string[];
  switchedOn: boolean;
  disposal?: string;
  remark?: string;
  /** 原始类型文本（预览时提示用户） */
  typeRaw: string;
  /** 原始电压文本 */
  voltageRaw: string;
  /** 该行的提示信息（如类型无法识别时按默认值处理） */
  warn?: string;
}

export interface ParsedElaImport {
  rows: ElaImportRow[];
  /** 同步写入 EQL 主体（编码/名称/位置/备注）的输入 */
  items: EquipmentInput[];
  headers: string[];
  totalRows: number;
  fileName: string;
}

type ElaField =
  | 'code'
  | 'name'
  | 'type'
  | 'voltage'
  | 'cabinet'
  | 'position'
  | 'upstream'
  | 'switched'
  | 'disposal'
  | 'remark';

const HEADER_ALIASES: Record<ElaField, string[]> = {
  code: ['编码', '编号', '设备编码', '设备编号', '设备代码', 'code', 'id'],
  name: ['名称', '设备名称', '设备名', '名字', 'name'],
  type: ['类型', '设备类型', 'type'],
  voltage: ['电压等级', '电压级别', '额定电压', '电压', 'voltage', 'voltagelevel'],
  cabinet: ['柜号', '开关柜号', '屏号', '屏柜号', 'cabinet', 'cabinetno'],
  position: ['位置', '本体位置', '安装位置', 'position', 'location'],
  upstream: ['上游编码', '上游设备', '上游', '上级编码', '电源编码', 'upstream', 'upstreamcodes'],
  switched: ['是否投运', '投运', '运行状态', '状态', 'switched', 'switchedon'],
  disposal: ['处置措施', '处置', '预案', 'disposal'],
  remark: ['备注', '说明', '备注信息', 'remark', 'note'],
};

function normalizeHeader(h: string): string {
  return String(h || '')
    .trim()
    .toLowerCase()
    .replace(/[\s（）()：:]/g, '');
}

function matchElaField(header: string): ElaField | null {
  const normalized = normalizeHeader(header);
  if (!normalized) return null;
  const entries = Object.entries(HEADER_ALIASES) as [ElaField, string[]][];
  for (const [field, aliases] of entries) {
    if (aliases.some((a) => normalizeHeader(a) === normalized)) return field;
  }
  // 宽松匹配：包含关键词（至少 2 个字，避免「id」之类误命中）
  for (const [field, aliases] of entries) {
    if (aliases.some((a) => {
      const na = normalizeHeader(a);
      return na.length >= 2 && normalized.includes(na);
    })) {
      return field;
    }
  }
  return null;
}

function toText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  return String(value).trim();
}

function parseBool(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (!v) return true;
  if (['0', 'false', '否', '停运', '停', '停电', '分', '分闸', '断开'].includes(v)) return false;
  return true;
}

function splitUpstream(raw: string): string[] {
  if (!raw.trim()) return [];
  return raw
    .split(/[;；,，|/、\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 表头 → 列索引映射 */
function buildColumnMap(rawHeaders: string[]): Partial<Record<ElaField, number>> {
  const map: Partial<Record<ElaField, number>> = {};
  rawHeaders.forEach((h, idx) => {
    const field = matchElaField(h);
    if (field && map[field] === undefined) map[field] = idx;
  });
  return map;
}

/**
 * 解析 ELA 设备清单文件（xlsx/xls/csv）。
 * 只要求「编码」列存在；类型/电压等级缺省时按设备类型给默认值，不阻断导入。
 */
export async function parseElaImportFile(
  uri: string,
  fileName: string,
  onProgress?: (p: ParseProgress) => void,
): Promise<ParsedElaImport> {
  if (Platform.OS === 'web') {
    throw new Error('Web 端导入暂不支持，请在手机端使用');
  }

  const base64 = await readFileBase64(uri, fileName);
  const { rawHeaders, dataRows } = await readSpreadsheetRows(base64, fileName, onProgress);

  const columns = buildColumnMap(rawHeaders);
  if (columns.code === undefined) {
    const shown = rawHeaders.filter(Boolean).slice(0, 8).join('、');
    throw new Error(
      `表头缺少必填的「编码」列。当前表头：${shown || '（空）'}；编码列支持：编码 / 编号 / 设备编码 / code（文件：${fileName}）`,
    );
  }

  // readSpreadsheetRows 返回的行对象以列索引为键（"0"、"1"…），这里按列索引取值
  const at = (row: Record<string, unknown>, field: ElaField): string => {
    const idx = columns[field];
    if (idx === undefined) return '';
    return toText(row[String(idx)]);
  };

  const rows: ElaImportRow[] = [];
  const seen = new Set<string>();

  for (const row of dataRows) {
    const code = at(row, 'code').trim();
    if (!code) continue;
    if (seen.has(code)) continue;
    seen.add(code);

    const typeRaw = at(row, 'type').trim();
    const voltageRaw = at(row, 'voltage').trim();
    const parsedType = parseType(typeRaw);
    const type: DeviceType = parsedType ?? 'switch';
    const parsedVoltage = voltageRaw ? parseVoltage(voltageRaw) : null;
    const voltageLevel: VoltageLevel =
      parsedVoltage ?? (type === 'transformer' || type === 'doubleTransformer' ? '400V' : '10kV');

    let warn: string | undefined;
    if (typeRaw && !parsedType) warn = `类型「${typeRaw}」无法识别，按「开关」处理`;
    else if (voltageRaw && !parsedVoltage) warn = `电压等级「${voltageRaw}」无法识别，按 ${voltageLevel} 处理`;

    const name = at(row, 'name').trim() || code;
    const position = at(row, 'position').trim();
    const remark = at(row, 'remark').trim();

    rows.push({
      code,
      name,
      type,
      voltageLevel,
      cabinetNo: at(row, 'cabinet').trim() || undefined,
      position: position || undefined,
      upstreamCodes: splitUpstream(at(row, 'upstream')),
      switchedOn: parseBool(at(row, 'switched')),
      disposal: at(row, 'disposal').trim() || undefined,
      remark: remark || undefined,
      typeRaw,
      voltageRaw,
      warn,
    });
  }

  if (rows.length === 0) {
    throw new Error(`文件中没有可导入的数据行：已识别编码列，但第 2 行起没有有效记录（文件：${fileName}）`);
  }

  // 同步写入 EQL 主体字段
  const items: EquipmentInput[] = rows.map((r) => ({
    code: r.code,
    name: r.name,
    body_location: r.position ?? '',
    remark: r.remark ?? '',
  }));

  return {
    rows,
    items,
    headers: rawHeaders.filter(Boolean),
    totalRows: dataRows.length,
    fileName,
  };
}

export { matchElaField };
