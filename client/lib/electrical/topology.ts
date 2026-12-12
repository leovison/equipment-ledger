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
  LossGroup,
  LossRecord,
  LossSummary,
  VoltageLevel,
} from './types';
import { upstreamCodeOf } from './types';

/** 计算单个设备是否带电（基于上游关系，按拓扑序传播） */
export function computeEnergized(devices: ElectricalDevice[]): Map<string, boolean> {
  // 建立 code -> id 映射，便于按编码查找
  const codeToId = new Map<string, string>();
  for (const d of devices) codeToId.set(d.code, d.id);

  // 迭代固定点：联络开关（tieSwitch）不分上下游、两侧连接设备带电互通，
  // 会形成双向依赖，无法用单向 DFS 处理，因此改为迭代计算直到稳定。
  const energized = new Map<string, boolean>();
  for (const d of devices) energized.set(d.id, false);

  const upstreamOf = (d: ElectricalDevice): string[] => {
    const ids: string[] = [];
    for (const code of d.upstreamCodes) {
      const upId = codeToId.get(upstreamCodeOf(code));
      if (upId) ids.push(upId);
    }
    return ids;
  };
  const connOf = (d: ElectricalDevice): string[] => {
    const ids: string[] = [];
    for (const code of d.tieConnections ?? []) {
      const id = codeToId.get(upstreamCodeOf(code));
      if (id) ids.push(id);
    }
    return ids;
  };

  const guard = Math.max(16, devices.length * 4 + 8);
  let changed = true;
  let round = 0;
  // 反向映射：连接了某设备的所有合闸联络开关（switchedOn 在迭代中不变，只需构建一次）
  const tieByConn = new Map<string, ElectricalDevice[]>();
  for (const d of devices) {
    if (d.type !== 'tieSwitch' || !d.switchedOn) continue;
    for (const code of d.tieConnections ?? []) {
      const id = codeToId.get(upstreamCodeOf(code));
      if (!id) continue;
      const arr = tieByConn.get(id) ?? [];
      arr.push(d);
      tieByConn.set(id, arr);
    }
  }
  while (changed && round < guard) {
    round += 1;
    changed = false;
    for (const d of devices) {
      let v: boolean;
      if (d.type === 'tieSwitch') {
        // 联络开关：合闸（投运）且任一侧连接设备带电则自身带电
        const conns = connOf(d);
        v = d.switchedOn && conns.some((id) => energized.get(id) === true);
      } else {
        const ups = upstreamOf(d);
        v = ups.length === 0 ? d.switchedOn : d.switchedOn && ups.some((id) => energized.get(id) === true);
      }
      // 联络传导增强（双向导通）：任一合闸联络开关连接本设备且任一侧带电 → 本设备带电；
      // 用 OR 增强而非单独传导轮覆盖，避免电源点被基础规则反复重置为失电
      const ties = tieByConn.get(d.id);
      if (ties) {
        for (const t of ties) {
          if (connOf(t).some((id) => energized.get(id) === true)) {
            v = true;
            break;
          }
        }
      }
      if (v !== energized.get(d.id)) {
        energized.set(d.id, v);
        changed = true;
      }
    }
  }

  return energized;
}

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

/** 计算某设备失电影响的下游失电设备（沿下游逐级传播，只收集当前失电设备） */
export function downstreamLostOf(
  device: ElectricalDevice,
  devices: ElectricalDevice[],
  energized: Map<string, boolean>,
): ElectricalDevice[] {
  const result: ElectricalDevice[] = [];
  const seen = new Set<string>([device.id]);
  const queue = [...findDownstream(device, devices)];
  while (queue.length > 0) {
    const cur = queue.shift() as ElectricalDevice;
    if (seen.has(cur.id)) continue;
    seen.add(cur.id);
    if (energized.get(cur.id) === false) {
      result.push(cur);
      queue.push(...findDownstream(cur, devices));
    }
  }
  return result;
}

/** 判断设备是否为"最上游失电开关"：失电且不存在失电的直接上游（失电链源头） */
function isLossRoot(
  device: ElectricalDevice,
  devices: ElectricalDevice[],
  energized: Map<string, boolean>,
): boolean {
  const codeToId = new Map<string, string>();
  for (const d of devices) codeToId.set(d.code, d.id);
  for (const u of device.upstreamCodes) {
    const upId = codeToId.get(upstreamCodeOf(u));
    if (upId && energized.get(upId) === false) return false;
  }
  return true;
}

function toRecord(
  d: ElectricalDevice,
  index: number,
  devices: ElectricalDevice[],
  energized: Map<string, boolean>,
): LossRecord {
  const reason = lossReasonOf(d, energized, devices);
  const lostDownstream = downstreamLostOf(d, devices, energized);
  const impact =
    lostDownstream.length > 0
      ? `影响下游：${lostDownstream.map((x) => x.code).join('、')}`
      : '仅自身失电';
  return {
    index,
    code: d.code,
    name: d.name,
    type: d.type,
    position: d.position,
    message: reason.message,
    impact,
    disposal: d.disposal ?? '',
    remark: d.remark ?? '',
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
      records.push(toRecord(d, records.length + 1, devices, energized));
    }
  }
  return records;
}

/**
 * 失电处置分组：每个最上游失电开关单独形成一组处置清单，
 * 组内设备按上游→下游逐级列出（含根设备），供页面展示与导出。
 */
export function buildLossGroups(
  devices: ElectricalDevice[],
  energized: Map<string, boolean>,
): LossGroup[] {
  const roots = devices.filter(
    (d) => energized.get(d.id) === false && isLossRoot(d, devices, energized),
  );
  const groups: LossGroup[] = [];
  const assigned = new Set<string>();
  for (const root of roots) {
    if (assigned.has(root.id)) continue;
    assigned.add(root.id);
    const members: ElectricalDevice[] = [root];
    const queue = [...findDownstream(root, devices)];
    while (queue.length > 0) {
      const cur = queue.shift() as ElectricalDevice;
      if (assigned.has(cur.id)) continue;
      assigned.add(cur.id);
      if (energized.get(cur.id) === false) {
        members.push(cur);
        queue.push(...findDownstream(cur, devices));
      }
    }
    groups.push({
      rootCode: root.code,
      rootName: root.name,
      records: members.map((d, i) => toRecord(d, i + 1, devices, energized)),
    });
  }
  return groups;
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
  const target = devices.find((d) => d.id === deviceId);
  const turningOff = !!target && target.switchedOn;
  let nextDevices = devices.map((d) =>
    d.id === deviceId ? { ...d, switchedOn: !d.switchedOn } : d,
  );
  // 停电方向：若目标设备仍带电（被合闸的联络开关从另一侧反送），
  // 自动分闸所有连接该设备的合闸联络开关，保证该设备可单独停电
  const autoOpenedTies: string[] = [];
  if (turningOff && target) {
    let guard = 0;
    while (guard < 8) {
      const cur = computeEnergized(nextDevices);
      if (cur.get(deviceId) !== true) break;
      const opened = nextDevices.filter(
        (d) =>
          d.type === 'tieSwitch' &&
          d.switchedOn &&
          (d.tieConnections ?? []).some((c) => upstreamCodeOf(c) === target.code),
      );
      if (opened.length === 0) break;
      const openedIds = new Set(opened.map((d) => d.id));
      nextDevices = nextDevices.map((d) =>
        openedIds.has(d.id) ? { ...d, switchedOn: false } : d,
      );
      for (const o of opened) {
        if (!autoOpenedTies.includes(o.code)) autoOpenedTies.push(o.code);
      }
      guard += 1;
    }
  }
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

  return { nextDevices, energized, summary: { records, affectedCodes, autoOpenedTies } };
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
