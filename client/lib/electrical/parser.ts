/**
 * 电气负载分析与显示系统 - 设备清单导入解析器
 *
 * 支持 CSV / TSV / 分号分隔文本，自动识别表头；无表头时按固定列序解析。
 * 解析后按柜号排序、自动生成拓扑坐标。
 */
import type { DeviceType, ElectricalDevice, VoltageLevel } from './types';
import { sortByCabinet } from './topology';

/** 解析结果 */
export interface ParseResult {
  devices: ElectricalDevice[];
  /** 跳过的无效行（行号从 1 开始） */
  skipped: { line: number; reason: string }[];
}

/** 表头候选别名 */
const HEADER_ALIASES: Record<string, string[]> = {
  code: ['编码', '代码', '设备编码', '编号', 'code', 'id'],
  name: ['名称', '设备名称', '名字', 'name'],
  type: ['类型', '设备类型', '类别', 'type', '种类'],
  voltage: ['电压', '电压等级', '电压级别', '电压级', 'voltage', 'level', 'kv'],
  cabinet: ['柜号', '柜位', '开关柜号', '屏柜号', 'cabinet', 'cab'],
  position: ['位置', '地点', '所在位置', '安装位置', 'position', 'location'],
  upstream: ['上游', '上游编码', '上级', '上级编码', '上游设备', 'upstream', 'parent'],
  switched: ['投运', '状态', '是否投运', '运行状态', 'switched', 'enabled', 'on'],
};

type ColumnKey = 'code' | 'name' | 'type' | 'voltage' | 'cabinet' | 'position' | 'upstream' | 'switched';

const DEFAULT_COLUMNS: ColumnKey[] = [
  'code',
  'name',
  'type',
  'voltage',
  'cabinet',
  'position',
  'upstream',
  'switched',
];

function splitLine(line: string): string[] {
  const sep = line.includes('\t') ? '\t' : line.includes(';') ? ';' : ',';
  const fields: string[] = [];
  let current = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuote = !inQuote;
      }
    } else if (ch === sep && !inQuote) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function normHeader(s: string): string {
  return s.trim().toLowerCase().replace(/[\s（）()]/g, '');
}

function detectColumns(header: string[]): ColumnKey[] | null {
  const normalized = header.map(normHeader);
  const mapping = new Map<ColumnKey, number>();
  for (let i = 0; i < normalized.length; i += 1) {
    const h = normalized[i];
    for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.some((a) => normHeader(a) === h)) {
        if (!mapping.has(key as ColumnKey)) mapping.set(key as ColumnKey, i);
        break;
      }
    }
  }
  // 至少要有"编码"和"类型"两个关键列才认为是表头行
  if (mapping.has('code') && mapping.has('type')) {
    return [...mapping.entries()]
      .sort((a, b) => a[1] - b[1])
      .map(([key]) => key);
  }
  return null;
}

export function parseType(raw: string): DeviceType | null {
  const v = raw.trim().toLowerCase();
  if (/^busbar$|母线|母排/.test(v)) return 'busbar';
  if (/^switch$|开关|断路器|刀闸|隔离开关/.test(v)) return 'switch';
  if (/^transformer$|^trans$|变压器|变电/.test(v)) return 'transformer';
  if (/^load$|负荷|负载|电机|电动机|用电设备/.test(v)) return 'load';
  return null;
}

export function parseVoltage(raw: string): VoltageLevel | null {
  const v = raw.trim().toLowerCase().replace(/[kv\s]/g, '');
  if (/^10$|^10\.5$/.test(v)) return '10kV';
  if (/^400$|^380$|^0\.4$|^0\.38$/.test(v)) return '400V';
  return null;
}

function parseBool(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (v === '' || v === '1' || v === 'true' || v === '是' || v === '投运' || v === '运行' || v === '合') {
    return true;
  }
  return false;
}

/**
 * 解析导入文本（CSV/TSV/分号分隔）。
 * 表头可省略；无表头时按固定列序：
 * 编码,名称,类型,电压等级,柜号,位置,上游编码,是否投运
 */
export function parseImportText(text: string): ParseResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const skipped: ParseResult['skipped'] = [];
  let columns: ColumnKey[] = DEFAULT_COLUMNS;
  let startLine = 0;

  if (lines.length > 0) {
    const headerFields = splitLine(lines[0]);
    const detected = detectColumns(headerFields);
    if (detected) {
      columns = detected;
      startLine = 1;
    }
  }

  const rows: { fields: string[]; line: number }[] = [];
  for (let i = startLine; i < lines.length; i += 1) {
    rows.push({ fields: splitLine(lines[i]), line: i + 1 });
  }

  const fieldOf = (fields: string[], key: ColumnKey): string => {
    const idx = columns.indexOf(key);
    if (idx < 0) return '';
    return fields[idx] ?? '';
  };

  const parsedDevices: ElectricalDevice[] = [];
  for (const { fields, line } of rows) {
    const code = fieldOf(fields, 'code').trim();
    const name = fieldOf(fields, 'name').trim();
    const typeRaw = fieldOf(fields, 'type').trim();
    const voltageRaw = fieldOf(fields, 'voltage').trim();

    if (!code) {
      skipped.push({ line, reason: '缺少设备编码' });
      continue;
    }
    const type = parseType(typeRaw);
    if (!type) {
      skipped.push({ line, reason: `无法识别类型"${typeRaw}"` });
      continue;
    }
    let voltage: VoltageLevel;
    if (voltageRaw) {
      const v = parseVoltage(voltageRaw);
      if (!v) {
        skipped.push({ line, reason: `无法识别电压等级"${voltageRaw}"` });
        continue;
      }
      voltage = v;
    } else {
      // 类型为变压器时按 400V 显示，其余默认 10kV
      voltage = type === 'transformer' ? '400V' : '10kV';
    }

    const upstreamRaw = fieldOf(fields, 'upstream').trim();
    const upstreamCodes = upstreamRaw
      ? upstreamRaw.split(/[;；,，|/]/).map((s) => s.trim()).filter(Boolean)
      : [];
    const switchedRaw = fieldOf(fields, 'switched').trim();

    parsedDevices.push({
      id: `dev_${code}`,
      code,
      name: name || code,
      type,
      voltageLevel: voltage,
      cabinetNo: fieldOf(fields, 'cabinet').trim() || undefined,
      position: fieldOf(fields, 'position').trim() || undefined,
      upstreamCodes,
      switchedOn: switchedRaw ? parseBool(switchedRaw) : true,
      x: 50,
      y: 50,
    });
  }

  const devices = autoLayout(sortByCabinet(parsedDevices));
  return { devices, skipped };
}

/** 按电压等级与设备类型自动生成拓扑坐标 */
export function autoLayout(devices: ElectricalDevice[]): ElectricalDevice[] {
  const result: ElectricalDevice[] = [];
  const levels: VoltageLevel[] = ['10kV', '400V'];
  for (const level of levels) {
    const levelDevices = devices.filter((d) => d.voltageLevel === level);
    // 分层：变压器 / 母线 / 开关 / 负荷
    const groups: { type: DeviceType; y: number }[] = [
      { type: 'transformer', y: 4 },
      { type: 'busbar', y: 16 },
      { type: 'switch', y: 30 },
      { type: 'load', y: 46 },
    ];
    for (const group of groups) {
      const groupDevices = levelDevices.filter((d) => d.type === group.type);
      const n = groupDevices.length;
      groupDevices.forEach((d, i) => {
        const x = n === 1 ? 50 : 8 + (i * 84) / (n - 1);
        result.push({ ...d, x: round2(x), y: group.y });
      });
    }
  }
  // 保留未匹配分组的设备（兜底）
  for (const d of devices) {
    if (!result.some((r) => r.id === d.id)) result.push(d);
  }
  return result;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
