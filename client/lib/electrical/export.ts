/**
 * 电气负载分析与显示系统 - 导出工具（CSV）
 * - 设备台账导出：全部设备按字段导出（序号/编码/名称/类型/电压等级/上游编码/柜号/位置/是否投运/横坐标/纵坐标/处置措施/备注）
 * - 失电处置清单导出：按最上游失电开关分组的处置清单
 * - 文件写入缓存目录，通过系统分享面板发送/保存（expo-sharing）
 */
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { ElectricalDevice, LossGroup } from './types';
import { DEVICE_TYPE_NAMES } from './types';

/** CSV 字段转义（逗号/引号/换行） */
export function csvEscape(v: string | number | boolean | undefined | null): string {
  const s = v === undefined || v === null ? '' : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** 设备台账 CSV（含 UTF-8 BOM，Excel 可直接打开） */
export function devicesToCsv(devices: ElectricalDevice[]): string {
  const header = [
    '序号',
    '编码',
    '名称',
    '类型',
    '电压等级',
    '上游编码',
    '柜号',
    '位置',
    '是否投运',
    '横坐标',
    '纵坐标',
    '处置措施',
    '备注',
  ];
  const lines: string[] = [header.join(',')];
  devices.forEach((d, i) => {
    lines.push(
      [
        csvEscape(i + 1),
        csvEscape(d.code),
        csvEscape(d.name),
        csvEscape(DEVICE_TYPE_NAMES[d.type]),
        csvEscape(d.voltageLevel),
        csvEscape(d.upstreamCodes.join(';')),
        csvEscape(d.cabinetNo),
        csvEscape(d.position),
        csvEscape(d.switchedOn ? '是' : '否'),
        csvEscape(d.x),
        csvEscape(d.y),
        csvEscape(d.disposal),
        csvEscape(d.remark),
      ].join(','),
    );
  });
  return `\uFEFF${lines.join('\r\n')}`;
}

/** 失电处置清单 CSV：每组一个根开关，组内按上游→下游逐级 */
export function lossGroupsToCsv(groups: LossGroup[]): string {
  const header = [
    '所属失电开关',
    '序号',
    '编码',
    '名称',
    '类型',
    '位置',
    '失电原因',
    '影响',
    '处置措施',
    '备注',
  ];
  const lines: string[] = [header.join(',')];
  for (const g of groups) {
    for (const r of g.records) {
      lines.push(
        [
          csvEscape(`${g.rootCode}（${g.rootName}）`),
          csvEscape(r.index),
          csvEscape(r.code),
          csvEscape(r.name),
          csvEscape(DEVICE_TYPE_NAMES[r.type]),
          csvEscape(r.position),
          csvEscape(r.message),
          csvEscape(r.impact),
          csvEscape(r.disposal),
          csvEscape(r.remark),
        ].join(','),
      );
    }
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

export function devicesFileName(): string {
  return `设备台账导出_${stamp()}.csv`;
}

export function lossGroupsFileName(): string {
  return `失电处置清单_${stamp()}.csv`;
}

/** 写入缓存目录并唤起系统分享面板 */
export async function shareCsv(
  fileName: string,
  csv: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    const available = await Sharing.isAvailableAsync();
    if (!available) {
      return { ok: false, message: '当前设备不支持文件分享导出' };
    }
    const file = new File(Paths.cache, fileName);
    file.create({ overwrite: true, intermediates: true });
    file.write(csv, { encoding: 'utf8' });
    const uri = file.uri;
    await Sharing.shareAsync(uri, {
      mimeType: 'text/csv',
      dialogTitle: fileName,
      UTI: 'public.comma-separated-values-text',
    });
    return { ok: true, message: fileName };
  } catch (e) {
    console.warn('[export] share failed', e);
    return { ok: false, message: '导出失败，请重试' };
  }
}
