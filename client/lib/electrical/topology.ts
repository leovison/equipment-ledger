/**
 * 电气负载分析与显示系统 - 拓扑与失电传播逻辑
 *
 * 规则（来自需求手稿）：
 * 1. 母线与母线、母线与负荷、负荷与负荷有上下游关系，按连线从上到下；
 * 2. 上游失电、下游也失电；
 * 3. 有两个上游的，需上游全部断开才失电（即任一上游带电则本设备带电）。
 */
import type {
  ElectricalDevice,
  LossRecord,
  LossSummary,
  VoltageLevel,
} from './types';
import { upstreamCodeOf } from './types';

/** 计算单个设备是否带电（基于上游关系，按拓扑序传播） */
export function computeEnergized(devices: ElectricalDevice[]): Map<string, boolean> {
  const byId = new Map<string, ElectricalDevice>();
  for (const d of devices) byId.set(d.id, d);

  // 建立 id -> code 映射，便于按编码查找
  const codeToId = new Map<string, string>();
  for (const d of devices) codeToId.set(d.code, d.id);

  // 拓扑排序：上游先算。使用 Kahn 算法 + 递归回溯兜底
  const energized = new Map<string, boolean>();

  const visit = (device: ElectricalDevice, stack: Set<string>): boolean => {
    const cached = energized.get(device.id);
    if (cached !== undefined) return cached;
    if (stack.has(device.id)) {
      // 出现环：按自身投运状态兜底，避免死循环
      const val = device.switchedOn;
      energized.set(device.id, val);
      return val;
    }
    stack.add(device.id);

    const upstreamIds: string[] = [];
    for (const code of device.upstreamCodes) {
      const upId = codeToId.get(upstreamCodeOf(code));
      if (upId) upstreamIds.push(upId);
    }

    let result: boolean;
    if (upstreamIds.length === 0) {
      // 无上游：视为电源点，带电状态只取决于自身投运
      result = device.switchedOn;
    } else {
      // 有上游：任一上游带电则本设备带电；全部上游失电才失电
      const anyUpstreamEnergized = upstreamIds.some((upId) => {
        const up = byId.get(upId);
        return up ? visit(up, stack) : false;
      });
      result = device.switchedOn && anyUpstreamEnergized;
    }
    energized.set(device.id, result);
    stack.delete(device.id);
    return result;
  };

  for (const d of devices) visit(d, new Set<string>());
  return energized;
}

/** 计算单设备失电原因（供提示信息使用） */
export function lossReasonOf(
  device: ElectricalDevice,
  energized: Map<string, boolean>,
  devices: ElectricalDevice[],
): { type: 'manual' | 'upstream' | 'source'; message: string } {
  if (!device.switchedOn) {
    return {
      type: 'manual',
      message: '设备已手动停电',
    };
  }
  const codeToId = new Map<string, string>();
  for (const d of devices) codeToId.set(d.code, d.id);
  const lostUpstream = device.upstreamCodes
    .map((code) => {
      const id = codeToId.get(upstreamCodeOf(code));
      return id ? { code, id } : null;
    })
    .filter((u): u is { code: string; id: string } => u !== null)
    .filter((u) => energized.get(u.id) === false);
  if (lostUpstream.length > 0) {
    return {
      type: 'upstream',
      message: `上游${lostUpstream.map((u) => u.code).join('、')}停电导致`,
    };
  }
  return {
    type: 'source',
    message: '电源失电',
  };
}

/** 生成失电清单：所有当前不带电的设备 */
export function buildLossRecords(
  devices: ElectricalDevice[],
  energized: Map<string, boolean>,
): LossRecord[] {
  const records: LossRecord[] = [];
  for (const d of devices) {
    if (energized.get(d.id) === false) {
      const reason = lossReasonOf(d, energized, devices);
      records.push({
        index: records.length + 1,
        code: d.code,
        name: d.name,
        type: d.type,
        position: d.position,
        message: reason.message,
      });
    }
  }
  return records;
}

/** 按电压等级过滤设备 */
export function filterByVoltage(
  devices: ElectricalDevice[],
  level: VoltageLevel,
): ElectricalDevice[] {
  return devices.filter((d) => d.voltageLevel === level);
}

/** 按柜号自然排序（数值优先，其次字符串） */
export function sortByCabinet(devices: ElectricalDevice[]): ElectricalDevice[] {
  return [...devices].sort((a, b) => {
    const ca = a.cabinetNo ?? '';
    const cb = b.cabinetNo ?? '';
    const na = parseCabinetNumber(ca);
    const nb = parseCabinetNumber(cb);
    if (na !== null && nb !== null) {
      if (na !== nb) return na - nb;
      return ca.localeCompare(cb, 'zh-Hans-CN');
    }
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return ca.localeCompare(cb, 'zh-Hans-CN');
  });
}

function parseCabinetNumber(s: string): number | null {
  const m = s.match(/(\d+)/);
  return m ? Number(m[1]) : null;
}

/**
 * 切换设备停送电，返回新的设备列表与失电摘要。
 * @param deviceId 被操作的设备 ID
 * @param devices 当前设备列表
 * @returns 新设备列表、更新后的带电映射、失电清单摘要
 */
export function toggleDevicePower(
  deviceId: string,
  devices: ElectricalDevice[],
): {
  nextDevices: ElectricalDevice[];
  energized: Map<string, boolean>;
  summary: LossSummary;
} {
  const nextDevices = devices.map((d) =>
    d.id === deviceId ? { ...d, switchedOn: !d.switchedOn } : d,
  );
  const energized = computeEnergized(nextDevices);
  const records = buildLossRecords(nextDevices, energized);

  // 因本次操作直接失电的设备：设备本身及原先带电、现在失电的设备
  const prevEnergized = computeEnergized(devices);
  const affectedCodes: string[] = [];
  for (const d of nextDevices) {
    const was = prevEnergized.get(d.id) ?? false;
    const now = energized.get(d.id) ?? false;
    if (was && !now) affectedCodes.push(d.code);
  }
  if (!energized.get(deviceId)) {
    const target = nextDevices.find((d) => d.id === deviceId);
    if (target && !affectedCodes.includes(target.code)) affectedCodes.push(target.code);
  }

  return { nextDevices, energized, summary: { records, affectedCodes } };
}

/** 统计带电/失电数量 */
export function countStatus(devices: ElectricalDevice[], level?: VoltageLevel) {
  const list = level ? devices.filter((d) => d.voltageLevel === level) : devices;
  const energized = computeEnergized(list);
  let on = 0;
  let off = 0;
  for (const d of list) {
    if (energized.get(d.id)) on += 1;
    else off += 1;
  }
  return { on, off, total: list.length };
}

/** 查找某设备的直接下游设备（upstreamCodes 包含该设备编码的设备） */
export function findDownstream(
  device: ElectricalDevice,
  devices: ElectricalDevice[],
): ElectricalDevice[] {
  return devices.filter(
    (d) => d.id !== device.id && d.upstreamCodes.some((u) => upstreamCodeOf(u) === device.code),
  );
}

/** 删除校验：不允许直接删除仍有下游设备的设备（须从下游逐级往上删除） */
export function canDeleteDevice(
  device: ElectricalDevice,
  devices: ElectricalDevice[],
): { ok: boolean; downstream: ElectricalDevice[] } {
  const downstream = findDownstream(device, devices);
  return { ok: downstream.length === 0, downstream };
}
