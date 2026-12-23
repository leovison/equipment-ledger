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
import { splitUpstreamRef, upstreamCodeOf } from './types';

/** 计算单个设备是否带电（基于上游关系，按拓扑序传播） */
export function computeEnergized(devices: ElectricalDevice[]): Map<string, boolean> {
  // 建立 code -> 设备映射，便于按编码查找
  const byCode = new Map<string, ElectricalDevice>();
  for (const d of devices) byCode.set(d.code, d);

  /**
   * 节点值表。节点有两类：
   * - 设备节点：key = device.id
   * - 联络开关触点节点：key = `${device.id}#C1` / `${device.id}#C2`
   *
   * 联络开关按两个触点建模（需求：两端设备互为上游，靠母线侧触点带电即显示带电；
   * 任一开关合闸则两开关中间段带电）：
   * - 触点 C1 连接 tieConnections[0]，触点 C2 连接 tieConnections[1]；
   * - 对方是联络开关时可指定对方触点（CODE#C1 / CODE#C2），否则按设备节点直连；
   * - 同一开关的 C1、C2 之间只有在合闸（switchedOn）时才导通；
   * - 开关本体带电 = 任一触点带电（不再要求自身合闸）。
   */
  const nodeVal = new Map<string, boolean>();

  /** 把上游/联络引用解析成节点 key；解析不到返回 null */
  const resolveNode = (raw: string): string | null => {
    const { code, port } = splitUpstreamRef(raw);
    const target = byCode.get(code);
    if (!target) return null;
    if ((port === 'C1' || port === 'C2') && target.type === 'tieSwitch') {
      return `${target.id}#${port}`;
    }
    // 联络开关作为别的设备的上游时，只有合闸才向下游送电（触点带电不等于开关导通）
    if (target.type === 'tieSwitch') return `${target.id}#THRU`;
    return target.id;
  };
  const val = (node: string | null): boolean => (node ? nodeVal.get(node) === true : false);

  // 预解析，避免每轮迭代重复解析字符串
  const upstreamNodes = new Map<string, (string | null)[]>();
  const tieContacts = new Map<string, { c1: string | null; c2: string | null }>();
  for (const d of devices) {
    upstreamNodes.set(d.id, d.upstreamCodes.map(resolveNode));
    if (d.type === 'tieSwitch') {
      const refs = d.tieConnections ?? [];
      tieContacts.set(d.id, {
        c1: refs[0] ? resolveNode(refs[0]) : null,
        c2: refs[1] ? resolveNode(refs[1]) : null,
      });
    }
  }

  const guard = Math.max(16, devices.length * 6 + 16);
  for (let round = 0; round < guard; round += 1) {
    let changed = false;
    for (const d of devices) {
      let v: boolean;
      if (d.type === 'tieSwitch') {
        const c = tieContacts.get(d.id) ?? { c1: null, c2: null };
        // 触点从所连对象取电
        const rawC1 = val(c.c1);
        const rawC2 = val(c.c2);
        // 合闸时两触点导通：任一触点带电，另一触点也带电（中间段带电）
        const c1 = rawC1 || (d.switchedOn && rawC2);
        const c2 = rawC2 || (d.switchedOn && rawC1);
        const k1 = `${d.id}#C1`;
        const k2 = `${d.id}#C2`;
        if (c1 !== (nodeVal.get(k1) === true)) {
          nodeVal.set(k1, c1);
          changed = true;
        }
        if (c2 !== (nodeVal.get(k2) === true)) {
          nodeVal.set(k2, c2);
          changed = true;
        }
        // 导通值：合闸且任一侧带电，才向把它当作上游的下游设备送电
        const thru = d.switchedOn && (c1 || c2);
        if (thru !== (nodeVal.get(`${d.id}#THRU`) === true)) {
          nodeVal.set(`${d.id}#THRU`, thru);
          changed = true;
        }
        // 开关本体：任一侧触点带电即带电（靠母线侧带电，开关即显示带电）
        v = c1 || c2;
      } else {
        const ups = upstreamNodes.get(d.id) ?? [];
        v = ups.length === 0 ? d.switchedOn : d.switchedOn && ups.some((n) => val(n));
      }
      if (v !== (nodeVal.get(d.id) === true)) {
        nodeVal.set(d.id, v);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const energized = new Map<string, boolean>();
  for (const d of devices) energized.set(d.id, nodeVal.get(d.id) === true);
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
