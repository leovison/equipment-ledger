/**
 * 电气负载分析与显示系统 - 数据源（EQL 数据库 + ELA 电气扩展 meta）
 *
 * 数据源策略：ELA 直接引用/调用 EQL 的数据。
 * - 设备主体（编码/名称/位置/备注）读 EQL equipment 表（queryEquipmentByIds，按 meta 登记的 id 批量取），
 *   新增/编辑/删除通过 createEquipment/updateEquipment/deleteEquipment 写回 EQL。
 * - EQL 表没有电气属性（类型/电压等级/柜号/上游/坐标/投运/处置/联络），
 *   这些扩展属性按 EQL 记录 id 存 AsyncStorage meta（ela_elec_meta_v1），
 *   由 loadAppData 合并、saveAppData 持久化。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { queryEquipmentByIds } from '../../utils/database';
import type { AppData, DeviceType, ElectricalDevice, VoltageLevel } from './types';

const META_KEY = 'ela_elec_meta_v1';
/** ELA 最多管理的设备数量：超过这个量级，电气图本身已无法有效绘制，且回读会拖垮内存（Android 原生崩溃） */
const MAX_ELA_DEVICES = 2000;

/** ELA 电气扩展属性（按 EQL 记录 id 索引） */
export interface ElecMeta {
  type?: DeviceType;
  voltageLevel?: VoltageLevel;
  cabinetNo?: string;
  upstreamCodes?: string[];
  switchedOn?: boolean;
  x?: number;
  y?: number;
  layoutManual?: boolean;
  orientation?: 'h' | 'v';
  tieConnections?: string[];
  disposal?: string;
  /** 连线走线微调：key=上游设备编码，value=中段垂直偏移（像素，Visio 式手工调整） */
  edgeShifts?: Record<string, number>;
}

/** 读取 ELA 电气扩展属性 */
export async function loadElaMeta(): Promise<Record<string, ElecMeta>> {
  try {
    const raw = await AsyncStorage.getItem(META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ElecMeta>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    console.warn('[storage] meta load failed', e);
    return {};
  }
}

/** 保存 ELA 电气扩展属性 */
export async function saveElaMeta(meta: Record<string, ElecMeta>): Promise<void> {
  try {
    await AsyncStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch (e) {
    console.warn('[storage] meta save failed', e);
    throw e;
  }
}

/** 坐标兜底：非有限数值或明显越界一律回到画布中心 */
function safePct(v: unknown): number {
  const n = typeof v === 'number' ? v : Number.NaN;
  if (!Number.isFinite(n)) return 50;
  return Math.min(200, Math.max(-50, n));
}

/** 连线微调兜底：丢掉非有限数值的偏移 */
function sanitizeShifts(v: unknown): Record<string, number> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'number' && Number.isFinite(val)) out[k] = Math.min(400, Math.max(-400, val));
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function metaFromDevice(d: ElectricalDevice): ElecMeta {
  return {
    type: d.type,
    voltageLevel: d.voltageLevel,
    cabinetNo: d.cabinetNo,
    upstreamCodes: d.upstreamCodes,
    switchedOn: d.switchedOn,
    x: d.x,
    y: d.y,
    layoutManual: d.layoutManual,
    orientation: d.orientation,
    tieConnections: d.tieConnections,
    disposal: d.disposal,
    edgeShifts: d.edgeShifts,
  };
}

/**
 * 读取应用数据：EQL equipment 表主体 + ELA meta 电气属性合并。
 *
 * 只加载 ELA 自己管理的设备（meta 里登记过的 id），按 id 批量取主体字段。
 * 不能读整张 EQL 表：台账可能有 20 万条以上，全表读取会让页面长时间卡在加载中。
 */
export async function loadAppData(): Promise<AppData> {
  try {
    const meta = await loadElaMeta();
    // 旧版本（v24 及以前）保存 ELA 时会把整张台账镜像进 meta（可达 20 万条），
    // 按 id 全量回读会直接把内存打爆、App 崩溃。这里做一次性治理：
    // 只保留"确实被 ELA 管理"的设备（填过柜号/上游/联络/处置，或手动排过版），镜像残留丢弃。
    let active = meta;
    const allKeys = Object.keys(meta);
    if (allKeys.length > MAX_ELA_DEVICES) {
      // 先保留"确实被 ELA 管理"的设备（填过柜号/上游/联络/处置，或手动排过版），
      // 剩余名额再按原顺序补齐，尽量不丢用户真正在用的数据，同时把总量压到安全范围。
      const kept: Record<string, ElecMeta> = {};
      const rest: string[] = [];
      for (const k of allKeys) {
        const m = meta[k];
        if (!m) continue;
        const owned =
          Boolean(m.cabinetNo) ||
          (m.upstreamCodes?.length ?? 0) > 0 ||
          (m.tieConnections?.length ?? 0) > 0 ||
          Boolean(m.disposal) ||
          m.layoutManual === true ||
          Boolean(m.edgeShifts);
        if (owned) {
          if (Object.keys(kept).length < MAX_ELA_DEVICES) kept[k] = m;
        } else {
          rest.push(k);
        }
      }
      for (const k of rest) {
        if (Object.keys(kept).length >= MAX_ELA_DEVICES) break;
        kept[k] = meta[k];
      }
      active = kept;
      await saveElaMeta(kept);
      console.warn('[storage] legacy meta trimmed', allKeys.length, '->', Object.keys(kept).length);
    }
    const activeKeys = Object.keys(active);
    const ids = activeKeys
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n) && n > 0)
      .slice(0, MAX_ELA_DEVICES);
    if (ids.length === 0) {
      return { devices: [], updatedAt: new Date().toISOString() };
    }
    const rows = await queryEquipmentByIds(ids, true);
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const devices: ElectricalDevice[] = [];
    for (const key of activeKeys) {
      const r = byId.get(key);
      // EQL 里已删除的设备：meta 残留直接跳过
      if (!r) continue;
      const m = active[key] ?? {};
      devices.push({
        id: String(r.id),
        code: r.code,
        name: r.name,
        position: r.body_location || undefined,
        remark: r.remark || undefined,
        type: m.type ?? 'load',
        voltageLevel: m.voltageLevel ?? '400V',
        cabinetNo: m.cabinetNo,
        upstreamCodes: Array.isArray(m.upstreamCodes) ? m.upstreamCodes.filter((c) => typeof c === 'string') : [],
        switchedOn: m.switchedOn ?? true,
        // 坐标必须是有限数值：NaN/Infinity/超范围会让 SVG 绘制崩溃，这里统一兜底
        x: safePct(m.x),
        y: safePct(m.y),
        layoutManual: m.layoutManual ?? false,
        orientation: m.orientation,
        tieConnections: Array.isArray(m.tieConnections)
          ? m.tieConnections.filter((c) => typeof c === 'string')
          : undefined,
        disposal: m.disposal,
        edgeShifts: sanitizeShifts(m.edgeShifts),
      });
    }
    return { devices, updatedAt: new Date().toISOString() };
  } catch (e) {
    console.warn('[storage] load failed, empty devices', e);
    return { devices: [], updatedAt: new Date().toISOString() };
  }
}

/**
 * 保存应用数据：只持久化 ELA 电气扩展属性（meta）。
 * 设备主体由 EQL 数据库管理，不在此写入。
 */
export async function saveAppData(data: AppData): Promise<void> {
  const meta: Record<string, ElecMeta> = {};
  for (const d of data.devices) {
    meta[String(d.id)] = metaFromDevice(d);
  }
  await saveElaMeta(meta);
}

/** 清空 ELA 电气扩展属性（EQL 模式下不再提供示例数据） */
export async function resetAppData(): Promise<AppData> {
  await saveElaMeta({});
  return { devices: [], updatedAt: new Date().toISOString() };
}

// ==================== 闪退自愈 ====================

/** 进入 ELA 会话标记：记录"进入次数"，正常渲染完成后清零；连续未清零说明上次崩溃 */
const GUARD_KEY = 'ela_render_guard_v1';

/**
 * 进入 ELA 页时调用。返回 true 表示连续多次进入 ELA 都没能正常渲染完成（判定为闪退循环），
 * 调用方应清理布局数据后重试，避免 App 一直闪退打不开。
 */
export async function markElaSessionStart(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(GUARD_KEY);
    const prev = raw ? Number(raw) : 0;
    const n = Number.isFinite(prev) ? prev + 1 : 1;
    await AsyncStorage.setItem(GUARD_KEY, String(n));
    return n > 2;
  } catch {
    return false;
  }
}

/** ELA 页正常渲染完成后调用：清零闪退计数 */
export async function markElaSessionOk(): Promise<void> {
  try {
    await AsyncStorage.setItem(GUARD_KEY, '0');
  } catch {
    // 忽略
  }
}

/**
 * 重置电气图布局：清掉坐标、手动布局标记、连线微调，
 * 保留类型/电压等级/柜号/上游关系等业务属性（下次进入按上游关系自动重排）。
 */
export async function resetElaLayout(): Promise<number> {
  const meta = await loadElaMeta();
  let n = 0;
  for (const k of Object.keys(meta)) {
    const m = meta[k];
    if (!m) continue;
    if (m.x !== undefined || m.y !== undefined || m.layoutManual || m.edgeShifts) n += 1;
    delete m.x;
    delete m.y;
    delete m.layoutManual;
    delete m.edgeShifts;
  }
  await saveElaMeta(meta);
  return n;
}

