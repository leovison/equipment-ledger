/**
 * 电气负载分析与显示系统 - 核心数据类型
 */

/** 电压等级 */
export type VoltageLevel = '10kV' | '400V' | '220kV' | '220V' | '48V';

/** 设备类型 */
export type DeviceType = 'busbar' | 'switch' | 'doubleSwitch' | 'doubleTransformer' | 'transformer' | 'load' | 'generator' | 'battery' | 'tieSwitch';

/** 设备类型中文名 */
export const DEVICE_TYPE_NAMES: Record<DeviceType, string> = {
  busbar: '母线',
  switch: '开关',
  doubleSwitch: '双切开关',
  doubleTransformer: '双出线变压器',
  transformer: '变压器',
  load: '负荷',
  generator: '发电机',
  battery: '蓄电池',
  tieSwitch: '联络开关',
};

/** 电气设备节点 */
export interface ElectricalDevice {
  /** 唯一 ID（由编码生成，导入时保证稳定） */
  id: string;
  /** 设备编码，如 108BA、108BB、108JA、T1、编码1 */
  code: string;
  /** 设备名称 */
  name: string;
  /** 设备类型 */
  type: DeviceType;
  /** 电压等级 */
  voltageLevel: VoltageLevel;
  /** 柜号（用于清单排序） */
  cabinetNo?: string;
  /** 位置（如 开关室、配电室） */
  position?: string;
  /** 失电处置措施（预案，编辑台账时维护；失电处置清单展示） */
  disposal?: string;
  /** 备注（编辑台账时维护；失电处置清单展示） */
  remark?: string;
  /** 上游设备编码列表（连线从上到下；有两个上游时需上游全部停电才失电）。
   * 双出线变压器作上游时格式为 CODE#1 / CODE#2（出线1 / 出线2）。 */
  upstreamCodes: string[];
  /** 人为投运状态（可点击停/送电切换） */
  switchedOn: boolean;
  /** 拓扑图横坐标（0-100，百分比） */
  x: number;
  /** 拓扑图纵坐标（0-100，百分比） */
  y: number;
  /** 手动布局标记：用户长按拖动设备后置 true，autoLayout 保留其坐标不再重排 */
  layoutManual?: boolean;
  /** 开关/双切开关方向：v 垂直（上下接线，默认）、h 水平（左右接线） */
  orientation?: 'h' | 'v';
  /** 联络开关两侧连接设备编码（不分上下游，两个连接端） */
  tieConnections?: string[];
  /** 连线走线微调：key=上游设备编码，value=中段垂直偏移（像素，Visio 式手工调整） */
  edgeShifts?: Record<string, number>;
}

/** 失电清单条目 */
export interface LossRecord {
  /** 序号（前端渲染时按序生成） */
  index: number;
  /** 设备编码 */
  code: string;
  /** 设备名称 */
  name: string;
  /** 设备类型 */
  type: DeviceType;
  /** 位置 */
  position?: string;
  /** 提示信息（失电原因） */
  message: string;
  /** 影响（该设备失电影响的下游设备编码，自动推导） */
  impact: string;
  /** 处置措施（台账预案字段） */
  disposal: string;
  /** 备注（台账字段） */
  remark: string;
}

/** 失电处置分组：一个最上游失电开关 + 其下游逐级失电设备清单 */
export interface LossGroup {
  /** 组标题（最上游失电开关编码） */
  rootCode: string;
  /** 组标题（最上游失电开关名称） */
  rootName: string;
  /** 组内失电设备（上游→下游逐级，含根设备） */
  records: LossRecord[];
}

/** 失电原因类型 */
export type LossReason = 'manual' | 'upstream' | 'source';

/** 失电清单分组结果（供页面展示） */
export interface LossSummary {
  records: LossRecord[];
  /** 直接因本次操作失电的设备编码集合 */
  affectedCodes: string[];
  /** 本次操作自动分闸的联络开关编码（停电被反送时自动断开联络，保证可单独停电） */
  autoOpenedTies?: string[];
}

/** 应用持久化数据 */
export interface AppData {
  devices: ElectricalDevice[];
  /** 更新时间 */
  updatedAt: string;
}

/** 解析上游引用：支持 "CODE" 与 "CODE#1"/"CODE#2"（双出线变压器出线端口）、"CODE#C1"/"CODE#C2"（联络开关对方触点） */
export type UpstreamPort = '1' | '2' | 'C1' | 'C2' | null;
export function splitUpstreamRef(raw: string): { code: string; port: UpstreamPort } {
  const idx = raw.indexOf('#');
  if (idx > 0) {
    const code = raw.slice(0, idx);
    const port = raw.slice(idx + 1);
    if (port === '1' || port === '2' || port === 'C1' || port === 'C2') {
      return { code, port };
    }
    return { code, port: null };
  }
  return { code: raw, port: null };
}

/** 上游引用的设备编码（去掉出线端口后缀） */
export function upstreamCodeOf(raw: string): string {
  return splitUpstreamRef(raw).code;
}

/** 上游引用的人类可读展示：T2（出线1）、GS002（触点1） */
export function formatUpstreamRef(raw: string): string {
  const { code, port } = splitUpstreamRef(raw);
  if (port === 'C1') return `${code}（触点1）`;
  if (port === 'C2') return `${code}（触点2）`;
  return port ? `${code}（出线${port}）` : code;
}
