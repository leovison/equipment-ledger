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
    const ids = Object.keys(meta)
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (ids.length === 0) {
      return { devices: [], updatedAt: new Date().toISOString() };
    }
    const rows = await queryEquipmentByIds(ids, true);
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const devices: ElectricalDevice[] = [];
    for (const key of Object.keys(meta)) {
      const r = byId.get(key);
      // EQL 里已删除的设备：meta 残留直接跳过
      if (!r) continue;
      const m = meta[key] ?? {};
      devices.push({
        id: String(r.id),
        code: r.code,
        name: r.name,
        position: r.body_location || undefined,
        remark: r.remark || undefined,
        type: m.type ?? 'load',
        voltageLevel: m.voltageLevel ?? '400V',
        cabinetNo: m.cabinetNo,
        upstreamCodes: m.upstreamCodes ?? [],
        switchedOn: m.switchedOn ?? true,
        x: m.x ?? 50,
        y: m.y ?? 50,
        layoutManual: m.layoutManual ?? false,
        orientation: m.orientation,
        tieConnections: m.tieConnections,
        disposal: m.disposal,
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
