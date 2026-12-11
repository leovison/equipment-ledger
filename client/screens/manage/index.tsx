/**
 * 管理页：设备台账管理
 * - 操作入口：新增设备 / 修改台账 / 导入清单 / 导出台账 / 失电处置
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
} from '../../lib/electrical/storage';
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

      if (summary.affectedCodes.length > 0) {
        Alert.alert(
          `${device.code} 已${action}`,
          `已对 ${device.code} 执行${action}操作，受影响的设备共 ${summary.affectedCodes.length} 项，已生成失电处置清单。`,
          [
            { text: '关闭', style: 'cancel' },
            { text: '查看失电处置', onPress: () => router.push('/loss-list', {}) },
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
          { text: '查看详情', onPress: () => router.push('/detail', { deviceId: device.id }) },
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

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 24 },
        ]}
      >
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.title}>设备管理</Text>
          <Text style={styles.subtitle}>新增设备 · 修改台账 · 导入清单 · 导出台账 · 失电处置</Text>
        </View>

        {/* 操作按钮：新增 / 修改 / 导入 / 导出 / 失电处置 */}
        <View style={styles.actionRow}>
          <Pressable
            style={[styles.actionBtn, styles.actionBtnPrimary]}
            onPress={() => router.push('/edit', { add: '1' })}
          >
            <Text style={[styles.actionBtnText, styles.actionBtnTextPrimary]}>新增</Text>
          </Pressable>
          <Pressable style={styles.actionBtn} onPress={() => router.push('/edit', {})}>
            <Text style={styles.actionBtnText}>修改</Text>
          </Pressable>
          <Pressable style={styles.actionBtn} onPress={() => router.push('/import-data', {})}>
            <Text style={styles.actionBtnText}>导入</Text>
          </Pressable>
          <Pressable style={styles.actionBtn} onPress={handleExport} disabled={exporting}>
            <Text style={styles.actionBtnText}>{exporting ? '导出中…' : '导出'}</Text>
          </Pressable>
          <Pressable style={[styles.actionBtn, styles.actionBtnWarn]} onPress={() => router.push('/loss-list', {})}>
            <Text style={styles.actionBtnText}>失电处置</Text>
          </Pressable>
        </View>

        {/* 设备网格清单（按柜号排序，全部设备） */}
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

        <Text style={styles.tip}>
          提示：点击设备可查看详情（停电/送电/详情页）；导出为 CSV 文件，可通过系统分享面板保存；拓扑图调整与停送电模拟请在「拓扑图」标签操作。
        </Text>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16 },
  header: {
    marginTop: 2,
  },
  title: { fontSize: 18, fontWeight: '800', color: '#102A43' },
  subtitle: { fontSize: 12, color: '#627D98', marginTop: 4, lineHeight: 16 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16 },
  actionBtn: {
    width: '31%',
    alignItems: 'center',
    paddingVertical: 11,
    borderRadius: 12,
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
  actionBtnText: { fontSize: 14, fontWeight: '700', color: '#334E68' },
  actionBtnTextPrimary: { color: '#FFFFFF' },
  listHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 20,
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
  tip: { marginTop: 20, fontSize: 11, color: '#829AB1', lineHeight: 16 },
});
