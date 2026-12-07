/**
 * 电气负载分析与显示系统 - 默认示例数据
 *
 * 按需求手稿中的拓扑示意构造：10kV 母线（108BA/108EA）、开关（108BB/108EB）、
 * 负荷母线（108JA）、编码负荷（编码1/编码2）、400V 母线/开关/负荷、变压器 T1。
 * 用户可通过"导入清单"覆盖为真实台账。
 */
import type { AppData, ElectricalDevice } from './types';

function dev(
  code: string,
  name: string,
  type: ElectricalDevice['type'],
  voltageLevel: ElectricalDevice['voltageLevel'],
  opts: Partial<ElectricalDevice> = {},
): ElectricalDevice {
  return {
    id: `dev_${code}`,
    code,
    name,
    type,
    voltageLevel,
    upstreamCodes: [],
    switchedOn: true,
    x: 50,
    y: 50,
    ...opts,
  };
}

/** 默认 10kV + 400V 示例拓扑 */
export function createDefaultDevices(): ElectricalDevice[] {
  return [
    // ============ 10kV 系统 ============
    dev('P10', '10kV进线电源', 'busbar', '10kV', {
      name: '10kV 进线电源',
      position: '进线间隔',
      cabinetNo: 'G00',
      x: 50,
      y: 4,
    }),
    dev('108BA', '10kV I段母线', 'busbar', '10kV', {
      name: '10kV I段母线',
      position: '10kV 开关室',
      cabinetNo: 'G01',
      upstreamCodes: ['P10'],
      x: 25,
      y: 16,
    }),
    dev('108EA', '10kV II段母线', 'busbar', '10kV', {
      name: '10kV II段母线',
      position: '10kV 开关室',
      cabinetNo: 'G02',
      upstreamCodes: ['P10'],
      x: 75,
      y: 16,
    }),
    dev('108BB', 'I段馈线开关', 'switch', '10kV', {
      name: '108BB 馈线开关',
      position: '10kV 开关室',
      cabinetNo: 'G03',
      upstreamCodes: ['108BA'],
      x: 25,
      y: 32,
    }),
    dev('108EB', 'II段馈线开关', 'switch', '10kV', {
      name: '108EB 馈线开关',
      position: '10kV 开关室',
      cabinetNo: 'G04',
      upstreamCodes: ['108EA'],
      x: 75,
      y: 32,
    }),
    // 108JA：双上游（108BB、108EB），需两个上游全部停电才失电
    dev('108JA', '10kV负荷母线', 'busbar', '10kV', {
      name: '10kV 负荷母线',
      position: '10kV 母线室',
      cabinetNo: 'G05',
      upstreamCodes: ['108BB', '108EB'],
      x: 50,
      y: 48,
    }),
    dev('编码1', '1号负荷', 'load', '10kV', {
      name: '编码1 负荷',
      position: '配电室 A 区',
      cabinetNo: 'C01',
      upstreamCodes: ['108JA'],
      x: 30,
      y: 66,
    }),
    dev('编码2', '2号负荷', 'load', '10kV', {
      name: '编码2 负荷',
      position: '配电室 B 区',
      cabinetNo: 'C02',
      upstreamCodes: ['108JA'],
      x: 70,
      y: 66,
    }),

    // ============ 400V 系统 ============
    dev('T1', '1号变压器', 'transformer', '400V', {
      name: '1号变压器（10kV/400V）',
      position: '变压器室',
      cabinetNo: 'B01',
      upstreamCodes: ['108JA'],
      x: 50,
      y: 4,
    }),
    dev('400V-1', '400V I段母线', 'busbar', '400V', {
      name: '400V I段母线',
      position: '低压配电室',
      cabinetNo: 'B02',
      upstreamCodes: ['T1'],
      x: 25,
      y: 18,
    }),
    dev('400V-2', '400V II段母线', 'busbar', '400V', {
      name: '400V II段母线',
      position: '低压配电室',
      cabinetNo: 'B03',
      upstreamCodes: ['T1'],
      x: 75,
      y: 18,
    }),
    dev('400V-Q1', 'I段馈线开关', 'switch', '400V', {
      name: '400V I段馈线开关',
      position: '低压配电室',
      cabinetNo: 'B04',
      upstreamCodes: ['400V-1'],
      x: 25,
      y: 36,
    }),
    dev('400V-Q2', 'II段馈线开关', 'switch', '400V', {
      name: '400V II段馈线开关',
      position: '低压配电室',
      cabinetNo: 'B05',
      upstreamCodes: ['400V-2'],
      x: 75,
      y: 36,
    }),
    dev('M1', '1号电动机', 'load', '400V', {
      name: 'M1 电动机负荷',
      position: '水泵房',
      cabinetNo: 'C11',
      upstreamCodes: ['400V-Q1'],
      x: 30,
      y: 54,
    }),
    dev('M2', '2号电动机', 'load', '400V', {
      name: 'M2 电动机负荷',
      position: '空压机房',
      cabinetNo: 'C12',
      upstreamCodes: ['400V-Q2'],
      x: 70,
      y: 54,
    }),
  ];
}

/** 默认应用数据 */
export function createDefaultAppData(): AppData {
  return {
    devices: createDefaultDevices(),
    updatedAt: new Date().toISOString(),
  };
}
