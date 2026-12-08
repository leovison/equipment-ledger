/**
 * 电气负载分析与显示系统 - 核心数据类型
 */

/** 电压等级 */
export type VoltageLevel = '10kV' | '400V';

/** 设备类型 */
export type DeviceType = 'busbar' | 'switch' | 'doubleSwitch' | 'transformer' | 'load';

/** 设备类型中文名 */
export const DEVICE_TYPE_NAMES: Record<DeviceType, string> = {
  busbar: '母线',
  switch: '开关',
  doubleSwitch: '双切开关',
  transformer: '变压器',
  load: '负荷',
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
  /** 上游设备编码列表（连线从上到下；有两个上游时需上游全部停电才失电） */
  upstreamCodes: string[];
  /** 人为投运状态（可点击停/送电切换） */
  switchedOn: boolean;
  /** 拓扑图横坐标（0-100，百分比） */
  x: number;
  /** 拓扑图纵坐标（0-100，百分比） */
  y: number;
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
  /** 提示信息 */
  message: string;
}

/** 失电原因类型 */
export type LossReason = 'manual' | 'upstream' | 'source';

/** 失电清单分组结果（供页面展示） */
export interface LossSummary {
  records: LossRecord[];
  /** 直接因本次操作失电的设备编码集合 */
  affectedCodes: string[];
}

/** 应用持久化数据 */
export interface AppData {
  devices: ElectricalDevice[];
  /** 更新时间 */
  updatedAt: string;
}
