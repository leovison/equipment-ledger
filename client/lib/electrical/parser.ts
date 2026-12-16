/**
 * 电气负载分析与显示系统 - 设备清单导入解析器
 *
 * 支持 CSV / TSV / 分号分隔文本，自动识别表头；无表头时按固定列序解析。
 * 解析后按柜号排序、自动生成拓扑坐标。
 */
import type { DeviceType, ElectricalDevice, VoltageLevel } from './types';
import { upstreamCodeOf } from './types';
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
  disposal: ['处置', '处置措施', '措施', '失电处置', 'disposal', 'measure'],
  remark: ['备注', '说明', '备注信息', 'remark', 'note'],
};

type ColumnKey = 'code' | 'name' | 'type' | 'voltage' | 'cabinet' | 'position' | 'upstream' | 'switched' | 'disposal' | 'remark';

const DEFAULT_COLUMNS: ColumnKey[] = [
  'code',
  'name',
  'type',
  'voltage',
  'cabinet',
  'position',
  'upstream',
  'switched',
  'disposal',
  'remark',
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
  if (/^doubleswitch$|^double$|^ds$|双切|双投|双掷|转换开关/.test(v)) return 'doubleSwitch';
  if (/^doubletransformer$|^dt$|双出线|双绕组/.test(v)) return 'doubleTransformer';
  if (/^tieswitch$|^tie$|^ts$|联络开关|联络|母联/.test(v)) return 'tieSwitch';
  if (/^switch$|开关|断路器|刀闸|隔离开关/.test(v)) return 'switch';
  if (/^transformer$|^trans$|变压器|变电/.test(v)) return 'transformer';
  if (/^generator$|^gen$|发电机|柴油机|柴发/.test(v)) return 'generator';
  if (/^battery$|^bat$|蓄电池|电池|储能|ups/.test(v)) return 'battery';
  if (/^load$|负荷|负载|电机|电动机|用电设备/.test(v)) return 'load';
  return null;
}

export function parseVoltage(raw: string): VoltageLevel | null {
  const v = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (/^220kv$|^220$|^220千伏/.test(v)) return '220kV';
  if (/^220v$|^220伏/.test(v)) return '220V';
  if (/^48v$|^48$|^48伏/.test(v)) return '48V';
  if (/^10kv$|^10$|^10\.5$|^10千伏/.test(v)) return '10kV';
  if (/^400v$|^380v$|^0\.4kv$|^0\.38kv$|^400$|^380$|^0\.4$|^0\.38$/.test(v)) return '400V';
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
      disposal: fieldOf(fields, 'disposal').trim() || undefined,
      remark: fieldOf(fields, 'remark').trim() || undefined,
      x: 50,
      y: 50,
    });
  }

  const devices = autoLayout(sortByCabinet(parsedDevices));
  return { devices, skipped };
}

const LAYER_Y: Record<DeviceType, number> = {
  transformer: 4,
  generator: 6,
  battery: 12,
  busbar: 20,
  switch: 38,
  doubleSwitch: 38,
  tieSwitch: 38,
  doubleTransformer: 38,
  load: 56,
};

/** 布局横坐标边界（百分比） */
const X_MIN = 8;
const X_MAX = 92;
/** 拓扑深度分层：首行 y 与每层行间距（百分比）；层数多时 autoLayout 会自适应压缩。
 *  26 约为设备图形高度的 1.5 倍，保证上下层负荷之间有充足间距 */
const DEPTH_Y_START = 6;
const DEPTH_Y_STEP = 26;

function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * 计算每个设备在电压等级内的拓扑深度（无上游 = 0，否则 = 上游最大深度 + 1）。
 * 使用逐轮迭代直至收敛；遇到环时兜底分配。
 */
function computeDepths(devices: ElectricalDevice[]): Map<string, number> {
  const byCode = new Map<string, ElectricalDevice>();
  for (const d of devices) byCode.set(d.code, d);
  const depth = new Map<string, number>();
  for (const d of devices) {
    if (d.upstreamCodes.length === 0) depth.set(d.id, 0);
  }
  let changed = true;
  let guard = 0;
  while (changed && guard < devices.length + 5) {
    changed = false;
    guard += 1;
    for (const d of devices) {
      if (depth.has(d.id)) continue;
      const upIds = d.upstreamCodes
        .map((c) => byCode.get(upstreamCodeOf(c))?.id)
        .filter((v): v is string => Boolean(v));
      if (upIds.length === 0) {
        depth.set(d.id, 0);
        changed = true;
        continue;
      }
      const upDepths = upIds
        .map((id) => depth.get(id))
        .filter((v): v is number => v !== undefined);
      if (upDepths.length === upIds.length) {
        depth.set(d.id, Math.max(...upDepths) + 1);
        changed = true;
      }
    }
  }
  // 环兜底：仍未分配的设备从 0 起依次排布
  let fallback = 0;
  for (const d of devices) {
    if (!depth.has(d.id)) depth.set(d.id, fallback++);
  }
  return depth;
}

/**
 * 按电压等级与上下游关系自动生成拓扑坐标（逐级向下分层布局）。
 *
 * 布局原则：
 * - 纵向按拓扑深度逐级向下：无上游的电源设备在第 0 行，
 *   其直接下游在第 1 行，以此类推，同一深度的设备排在同一行；
 * - 横向同一行内设备按上游相对顺序严格等距均匀分布（水平等距）；
 * - 纵向各深度行之间保持统一行距（DEPTH_Y_STEP，上下负荷间距充足），
 *   层数多时自动压缩保证最后一行仍在画布内；
 * - 连线只发生在相邻两行之间，配合纵向分层不再互相重叠。
 */
export function autoLayout(devices: ElectricalDevice[]): ElectricalDevice[] {
  const result: ElectricalDevice[] = [];
  const placedIds = new Set<string>();
  // 手动布局设备：用户长按拖动后保留坐标，不参与自动布局（避免每次重排覆盖手动位置）
  const manual = devices.filter((d) => d.layoutManual);
  const auto = devices.filter((d) => !d.layoutManual);
  for (const d of manual) {
    result.push(d);
    placedIds.add(d.id);
  }
  const levels: VoltageLevel[] = ['10kV', '400V', '220kV', '220V', '48V'];
  for (const level of levels) {
    const levelDevices = auto.filter((d) => d.voltageLevel === level);
    if (levelDevices.length === 0) continue;
    const depth = computeDepths(levelDevices);
    const maxDepth = Math.max(...depth.values());
    // 行距自适应：层数多时自动压缩，保证最后一行仍在画布内
    const depthStep = Math.min(DEPTH_Y_STEP, (92 - DEPTH_Y_START) / Math.max(1, maxDepth));

    // 记录已放置设备的 x（code -> x），供下游设备参考
    const placedX = new Map<string, number>();

    for (let dep = 0; dep <= maxDepth; dep += 1) {
      const group = levelDevices.filter((d) => depth.get(d.id) === dep);
      if (group.length === 0) continue;

      // 无上游（电源类）均匀分布；有上游的贴近上游 x 中位数
      const sources = group.filter(
        (d) => d.upstreamCodes.length === 0 || !d.upstreamCodes.some((c) => placedX.has(upstreamCodeOf(c))),
      );
      let srcIdx = 0;
      const items = group.map((d) => {
        const upXs = d.upstreamCodes
          .map((c) => placedX.get(upstreamCodeOf(c)))
          .filter((v): v is number => v !== undefined);
        if (upXs.length === 0) {
          const ref =
            sources.length === 1
              ? 50
              : X_MIN + (srcIdx * (X_MAX - X_MIN)) / (sources.length - 1);
          srcIdx += 1;
          return { d, ref };
        }
        return { d, ref: median(upXs) };
      });

      items.sort((a, b) => a.ref - b.ref);
      const n = items.length;
      // 水平方向等距显示：同一深度行的设备在 [X_MIN, X_MAX] 内严格均匀分布
      // （保留上游相对顺序，位置均匀；画布宽度随行内设备数自动扩展，间距始终充足）
      const stepX = (X_MAX - X_MIN) / Math.max(1, n - 1);
      items.forEach((it, i) => {
        const x = X_MIN + i * stepX;
        placedX.set(it.d.code, round2(x));
        placedIds.add(it.d.id);
        result.push({
          ...it.d,
          x: round2(x),
          y: round2(DEPTH_Y_START + dep * depthStep),
        });
      });
    }
  }
  // 保留未匹配分组的设备（兜底，Set 判重避免大台账下 O(N²) 卡顿）
  for (const d of devices) {
    if (!placedIds.has(d.id)) result.push(d);
  }
  return result;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
