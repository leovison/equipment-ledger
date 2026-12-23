/**
 * 管理页：设备台账管理
 * - 操作入口固定顶部一行：新增设备 / 修改台账 / 导入清单 / 导出台账 / 失电处置
 * - 按柜号排序的全部设备网格清单（编码、名称、类型、柜号、带电状态）
 * - 点击设备弹出详情（停电/送电/详情页）
 */
import React, { useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Alert,
  Pressable,
  ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { Screen } from '../../components/Screen';
import { useSafeRouter } from '../../hooks/useSafeRouter';
import {
  loadAppData,
  saveAppData,
  resetElaLayout,
} from '../../lib/electrical/storage';
import { diagRead, diagClear } from '../../utils/diag';
import {
  computeEnergized,
  toggleDevicePower,
  sortByCabinet,
} from '../../lib/electrical/topology';
import { devicesToCsv, devicesFileName, shareCsv } from '../../lib/electrical/export';
import { DEVICE_TYPE_NAMES, formatUpstreamRef, type AppData, type ElectricalDevice } from '../../lib/electrical/types';

export default function ManageScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<AppData | null>(null);
  const [exporting, setExporting] = useState(false);
  const [logs, setLogs] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    const d = await loadAppData();
    setData(d);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  /** 设备清单按柜号排序展示（全部设备） */
  const sortedDevices = useMemo(() => {
    if (!data) return [];
    return sortByCabinet(data.devices);
  }, [data]);

  const energized = useMemo(() => {
    if (!data) return new Map<string, boolean>();
    return computeEnergized(data.devices);
  }, [data]);

  const togglePower = useCallback(
    (device: ElectricalDevice) => {
      if (!data) return;
      const wasOn = energized.get(device.id) === true;
      const action = wasOn ? '停电' : '送电';
      const { nextDevices, summary } = toggleDevicePower(device.id, data.devices);
      const nextData: AppData = { devices: nextDevices, updatedAt: new Date().toISOString() };
      setData(nextData);
      void saveAppData(nextData);

      const tieNote =
        summary.autoOpenedTies && summary.autoOpenedTies.length > 0
          ? `\n已自动分闸联络开关（解除反送）：${summary.autoOpenedTies.join('、')}。`
          : '';
      if (summary.affectedCodes.length > 0) {
        Alert.alert(
          `${device.code} 已${action}`,
          `已对 ${device.code} 执行${action}操作，受影响的设备共 ${summary.affectedCodes.length} 项，已生成失电处置清单。${tieNote}`,
          [
            { text: '关闭', style: 'cancel' },
            { text: '查看失电处置', onPress: () => router.push('/ela-loss-list', {}) },
          ],
        );
      } else {
        Alert.alert(`${device.code} 已${action}`, `操作完成，当前无失电设备。`);
      }
    },
    [data, energized, router],
  );

  const handleDevicePress = useCallback(
    (device: ElectricalDevice) => {
      const isOn = energized.get(device.id) === true;
      Alert.alert(
        `${device.code} · ${device.name}`,
        [
          `类型：${DEVICE_TYPE_NAMES[device.type]}`,
          `电压等级：${device.voltageLevel}`,
          `位置：${device.position ?? '—'}`,
          `柜号：${device.cabinetNo ?? '—'}`,
          `上游：${device.upstreamCodes.length > 0 ? device.upstreamCodes.map((u) => formatUpstreamRef(u)).join('、') : '无（电源）'}`,
          `当前状态：${isOn ? '带电' : '失电'}`,
        ].join('\n'),
        [
          { text: '取消', style: 'cancel' },
          { text: '查看详情', onPress: () => router.push('/ela-detail', { deviceId: device.id }) },
          {
            text: isOn ? '停电' : '送电',
            onPress: () => togglePower(device),
          },
        ],
        { cancelable: true },
      );
    },
    [energized, router, togglePower],
  );

  /** 导出设备台账：全部设备按字段导出 CSV 并通过系统分享保存 */
  const handleExport = useCallback(async () => {
    if (!data || data.devices.length === 0) {
      Alert.alert('暂无设备', '当前台账没有设备可导出。');
      return;
    }
    setExporting(true);
    try {
      const fileName = devicesFileName();
      const res = await shareCsv(fileName, devicesToCsv(sortByCabinet(data.devices)));
      if (!res.ok) Alert.alert('导出失败', res.message);
    } finally {
      setExporting(false);
    }
  }, [data]);

  /** 查看诊断日志（崩溃排查用）：最近 40 条，最新的在最上面 */
  const handleShowLogs = useCallback(async () => {
    const list = await diagRead();
    setLogs(list.length === 0 ? ['（暂无日志）'] : list.slice(-40).reverse());
  }, []);

  /** 重置电气图布局：清掉手动坐标与连线微调，保留类型/电压/柜号/上游关系 */
  const handleResetLayout = useCallback(() => {
    Alert.alert(
      '重置电气图布局',
      '将清除所有设备的手动坐标与连线微调，下次进入电气图会按上游关系自动重排。设备类型、电压等级、柜号、上游关系等业务数据不受影响。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '重置',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              const n = await resetElaLayout();
              await load();
              Alert.alert('已重置', `已清除 ${n} 台设备的布局数据`);
            })();
          },
        },
      ],
    );
  }, [load]);

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      {/* 操作按钮：固定顶部一行，不随设备列表滚动 */}
      <View style={[styles.actionBar, { paddingTop: insets.top + 10 }]}>
        <Pressable
          style={[styles.actionBtn, styles.actionBtnPrimary]}
          onPress={() => router.push('/ela-device-form', { add: '1' })}
        >
          <Text style={[styles.actionBtnText, styles.actionBtnTextPrimary]}>新增</Text>
        </Pressable>
        <Pressable style={styles.actionBtn} onPress={() => router.push('/ela-edit', {})}>
          <Text style={styles.actionBtnText}>修改</Text>
        </Pressable>
        <Pressable style={styles.actionBtn} onPress={() => router.push('/ela-import-data', {})}>
          <Text style={styles.actionBtnText}>导入</Text>
        </Pressable>
        <Pressable style={styles.actionBtn} onPress={handleExport} disabled={exporting}>
          <Text style={styles.actionBtnText}>{exporting ? '…' : '导出'}</Text>
        </Pressable>
        <Pressable style={[styles.actionBtn, styles.actionBtnWarn]} onPress={() => router.push('/ela-loss-list', {})}>
          <Text style={styles.actionBtnText}>失电处置</Text>
        </Pressable>
      </View>

      {/* 设备网格清单（按柜号排序，全部设备） */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 24 },
        ]}
      >
        <View style={styles.listHeader}>
          <Text style={styles.listTitle}>设备清单（按柜号排序）</Text>
          <Text style={styles.listCount}>共 {sortedDevices.length} 台</Text>
        </View>
        {sortedDevices.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>暂无设备，请点击上方「导入」加载台账清单</Text>
          </View>
        ) : (
          <View style={styles.grid}>
            {sortedDevices.map((d) => {
              const on = energized.get(d.id) === true;
              return (
                <Pressable
                  key={d.id}
                  style={styles.gridItem}
                  onPress={() => handleDevicePress(d)}
                >
                  <View style={[styles.gridStatusDot, { backgroundColor: on ? '#D32F2F' : '#43A047' }]} />
                  <Text style={styles.gridCode} numberOfLines={1}>
                    {d.code}
                  </Text>
                  <Text style={styles.gridName} numberOfLines={1}>
                    {d.name}
                  </Text>
                  <View style={styles.gridMetaRow}>
                    <Text style={styles.gridType}>{DEVICE_TYPE_NAMES[d.type]}</Text>
                    <Text style={styles.gridCabinet} numberOfLines={1}>
                      柜号 {d.cabinetNo ?? '—'}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}

        {/* 数据备份与恢复：电气图数据（含图形位置、连线走线微调）可单独或与台账一起备份 */}
        <View style={styles.diagCard}>
          <Text style={styles.diagTitle}>数据备份与恢复</Text>
          <Text style={styles.diagHint}>
            备份包含数据清单、图片视频和电气图位置信息；恢复时用备份覆盖当前数据。
          </Text>
          <View style={styles.diagRow}>
            <Pressable style={styles.diagBtn} onPress={() => router.push('/backup', { scope: 'ela' })}>
              <Text style={styles.diagBtnText}>打开备份与恢复</Text>
            </Pressable>
          </View>
        </View>

        {/* 维护与诊断：布局重置（电气图排版异常/闪退自愈）+ 诊断日志查看 */}
        <View style={styles.diagCard}>
          <Text style={styles.diagTitle}>维护与诊断</Text>
          <Text style={styles.diagHint}>
            电气图排版错乱或反复闪退时，可重置布局（保留设备类型、电压、柜号、上游关系，仅清掉手动坐标与连线微调）。
          </Text>
          <View style={styles.diagRow}>
            <Pressable style={styles.diagBtn} onPress={handleResetLayout}>
              <Text style={styles.diagBtnText}>重置电气图布局</Text>
            </Pressable>
            <Pressable style={styles.diagBtn} onPress={handleShowLogs}>
              <Text style={styles.diagBtnText}>{logs ? '刷新诊断日志' : '查看诊断日志'}</Text>
            </Pressable>
          </View>
          {logs ? (
            <View style={styles.diagLogBox}>
              <ScrollView nestedScrollEnabled style={{ maxHeight: 220 }}>
                {logs.map((l, i) => (
                  <Text key={`${i}`} style={styles.diagLogLine}>
                    {l}
                  </Text>
                ))}
              </ScrollView>
              <Pressable
                style={styles.diagClear}
                onPress={() => {
                  void diagClear();
                  setLogs(null);
                }}
              >
                <Text style={styles.diagClearText}>清空日志</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16 },
  diagCard: {
    marginTop: 16,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    backgroundColor: '#FFFFFF',
  },
  diagTitle: { fontSize: 13, fontWeight: '800', color: '#102A43', marginBottom: 6 },
  diagHint: { fontSize: 11, color: '#627D98', lineHeight: 16, marginBottom: 10 },
  diagRow: { flexDirection: 'row', gap: 8 },
  diagBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: '#E4EAF0',
  },
  diagBtnText: { fontSize: 12, fontWeight: '700', color: '#334E68' },
  diagLogBox: { marginTop: 10, borderRadius: 8, backgroundColor: '#0F172A', padding: 8 },
  diagLogLine: { color: '#CBD5E1', fontSize: 10, lineHeight: 15, fontFamily: 'monospace' },
  diagClear: { alignSelf: 'flex-end', marginTop: 6, paddingVertical: 4, paddingHorizontal: 8 },
  diagClearText: { color: '#94A3B8', fontSize: 10, fontWeight: '700' },
  actionBar: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 8,
    backgroundColor: '#FFFFFF',
  },
  actionBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#BCCCDC',
    backgroundColor: '#F0F4F8',
  },
  actionBtnPrimary: {
    backgroundColor: '#102A43',
    borderColor: '#102A43',
  },
  actionBtnWarn: {
    backgroundColor: '#FDECEA',
    borderColor: '#F3B8B0',
  },
  actionBtnText: { fontSize: 12, fontWeight: '700', color: '#334E68' },
  actionBtnTextPrimary: { color: '#FFFFFF' },
  listHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 12,
    marginBottom: 8,
  },
  listTitle: { fontSize: 15, fontWeight: '700', color: '#102A43' },
  listCount: { fontSize: 12, color: '#829AB1' },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  gridItem: {
    width: '48%',
    backgroundColor: '#F7FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 12,
    position: 'relative',
  },
  gridStatusDot: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  gridCode: { fontSize: 15, fontWeight: '800', color: '#102A43', paddingRight: 18 },
  gridName: { fontSize: 12, color: '#486581', marginTop: 3 },
  gridMetaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, gap: 6 },
  gridType: { fontSize: 11, color: '#829AB1', backgroundColor: '#E4EAF0', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  gridCabinet: { fontSize: 11, color: '#627D98', fontWeight: '600', flexShrink: 1 },
  emptyCard: {
    backgroundColor: '#F7FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 24,
    alignItems: 'center',
  },
  emptyText: { fontSize: 13, color: '#829AB1' },
});
