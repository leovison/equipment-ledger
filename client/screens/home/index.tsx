/**
 * 首页：电气负载分析与显示系统 - 电气图
 * - 10kV / 400V 标签置顶固定，不随拓扑图滚动
 * - 缩放/手形按钮悬浮在图上方，不随拓扑图滚动
 * - 双击设备弹出设备详情（停电/送电/详情页）；按下设备直接拖动（Visio 式）
 * - 管理功能（新增/修改/导入/导出/失电处置/设备列表）在「管理」标签
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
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
import { TopologyView, type TopologyViewHandle } from '../../components/TopologyView';
import { useSafeRouter } from '../../hooks/useSafeRouter';
import {
  loadAppData,
  saveAppData,
} from '../../lib/electrical/storage';
import {
  computeEnergized,
  toggleDevicePower,
  filterByVoltage,
  countStatus,
} from '../../lib/electrical/topology';
import { autoLayout } from '../../lib/electrical/parser';
import { DEVICE_TYPE_NAMES, formatUpstreamRef, type AppData, type ElectricalDevice, type VoltageLevel } from '../../lib/electrical/types';

export default function HomeScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const topoRef = useRef<TopologyViewHandle>(null);
  const [data, setData] = useState<AppData | null>(null);
  const [level, setLevel] = useState<VoltageLevel>('10kV');
  const [panMode, setPanMode] = useState(false);

  const load = useCallback(async () => {
    const d = await loadAppData();
    setData(d);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const levelDevices = useMemo(() => {
    if (!data) return [];
    // 拓扑图使用上游感知布局（避免同层设备重叠、多下游展开）
    const devices = filterByVoltage(data.devices, level);
    return autoLayout(devices);
  }, [data, level]);

  const energized = useMemo(() => {
    if (!data) return new Map<string, boolean>();
    return computeEnergized(data.devices);
  }, [data]);

  const status = useMemo(() => {
    if (!data) return { on: 0, off: 0, total: 0 };
    return countStatus(data.devices, level);
  }, [data, level]);

  /** 拖动设备结束：持久化手动坐标（layoutManual 标记后 autoLayout 不再重排） */
  const moveDevice = useCallback(
    (device: ElectricalDevice, x: number, y: number) => {
      if (!data) return;
      const nextDevices = data.devices.map((d) =>
        d.id === device.id ? { ...d, x, y, layoutManual: true } : d,
      );
      const nextData: AppData = { devices: nextDevices, updatedAt: new Date().toISOString() };
      setData(nextData);
      void saveAppData(nextData);
    },
    [data],
  );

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

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      {/* 10kV/400V 标签：置顶固定，不随拓扑图滚动 */}
      <View style={[styles.tabs, { paddingTop: insets.top + 12 }]}>
        {(['10kV', '400V'] as VoltageLevel[]).map((lv) => (
          <Pressable
            key={lv}
            style={[styles.tab, level === lv && styles.tabActive]}
            onPress={() => setLevel(lv)}
          >
            <Text style={[styles.tabText, level === lv && styles.tabTextActive]}>{lv}</Text>
          </Pressable>
        ))}
        <View style={styles.statusBadge}>
          <View style={[styles.dot, { backgroundColor: '#D32F2F' }]} />
          <Text style={styles.statusText}>带电 {status.on}</Text>
          <View style={[styles.dot, { backgroundColor: '#1565C0' }]} />
          <Text style={styles.statusText}>失电 {status.off}</Text>
        </View>
      </View>

      {/* 拓扑图（电气图）：内容超出屏幕时可上下滚动查看 */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 24 },
        ]}
      >
        <View style={styles.topologyCard}>
          <TopologyView
            ref={topoRef}
            devices={levelDevices}
            onMoveDevice={moveDevice}
            energized={energized}
            level={level}
            onDevicePress={handleDevicePress}
            onPanModeChange={setPanMode}
          />
        </View>
      </ScrollView>

      {/* 缩放/手形按钮：悬浮在图上方，不随拓扑图滚动 */}
      <View style={[styles.floatControls, { top: insets.top + 62 }]}>
        <Pressable style={styles.floatBtn} onPress={() => topoRef.current?.zoomIn()}>
          <Text style={styles.floatBtnText}>＋</Text>
        </Pressable>
        <Pressable style={styles.floatBtn} onPress={() => topoRef.current?.zoomOut()}>
          <Text style={styles.floatBtnText}>－</Text>
        </Pressable>
        <Pressable style={styles.floatBtn} onPress={() => topoRef.current?.zoomReset()}>
          <Text style={styles.floatBtnText}>复位</Text>
        </Pressable>
        <Pressable
          style={[styles.floatBtn, panMode && styles.floatBtnActive]}
          onPress={() => topoRef.current?.togglePanMode()}
          hitSlop={6}
        >
          <Text style={styles.floatBtnText}>✋</Text>
        </Pressable>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16 },
  tabs: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 6,
    backgroundColor: '#FFFFFF',
  },
  tab: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 9,
    alignItems: 'center',
    backgroundColor: '#E4EAF0',
  },
  tabActive: { backgroundColor: '#102A43' },
  tabText: { fontSize: 13, fontWeight: '600', color: '#627D98' },
  tabTextActive: { color: '#FFFFFF', fontWeight: '700' },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 8,
    paddingLeft: 10,
    gap: 4,
  },
  dot: { width: 8, height: 8, borderRadius: 4, marginLeft: 6 },
  statusText: { fontSize: 11, color: '#486581' },
  topologyCard: {
    marginTop: 14,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    paddingVertical: 10,
    overflow: 'hidden',
  },
  floatControls: {
    position: 'absolute',
    right: 10,
    gap: 6,
  },
  floatBtn: {
    width: 40,
    height: 34,
    borderRadius: 8,
    backgroundColor: 'rgba(16, 42, 67, 0.85)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatBtnActive: {
    backgroundColor: '#1565C0',
  },
  floatBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
});
