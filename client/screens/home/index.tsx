/**
 * 首页：电气负载分析与显示系统
 * - 10kV / 400V 拓扑单线图（母线红/蓝线、负荷红/绿指示灯）
 * - 点击母线/设备进行停送电，点击母线停电后给出失电清单
 * - 按柜号排序的设备网格清单（编码、名称）
 * - 入口：导入清单、失电清单、详情页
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
import { TopologyView } from '../../components/TopologyView';
import { useSafeRouter } from '../../hooks/useSafeRouter';
import {
  loadAppData,
  saveAppData,
} from '../../lib/electrical/storage';
import {
  computeEnergized,
  toggleDevicePower,
  filterByVoltage,
  sortByCabinet,
  countStatus,
} from '../../lib/electrical/topology';
import { autoLayout } from '../../lib/electrical/parser';
import { DEVICE_TYPE_NAMES, formatUpstreamRef, type AppData, type ElectricalDevice, type VoltageLevel } from '../../lib/electrical/types';

export default function HomeScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<AppData | null>(null);
  const [level, setLevel] = useState<VoltageLevel>('10kV');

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

  /** 设备清单仍按柜号排序展示 */
  const sortedDevices = useMemo(() => {
    if (!data) return [];
    return sortByCabinet(filterByVoltage(data.devices, level));
  }, [data, level]);

  const energized = useMemo(() => {
    if (!data) return new Map<string, boolean>();
    return computeEnergized(data.devices);
  }, [data]);

  const status = useMemo(() => {
    if (!data) return { on: 0, off: 0, total: 0 };
    return countStatus(data.devices, level);
  }, [data, level]);

  /** 长按拖动设备结束：持久化手动坐标（layoutManual 标记后 autoLayout 不再重排） */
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
          `已对 ${device.code} 执行${action}操作，受影响的设备共 ${summary.affectedCodes.length} 项，已生成失电清单。`,
          [
            { text: '关闭', style: 'cancel' },
            { text: '查看失电清单', onPress: () => router.push('/loss-list', {}) },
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
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 24 },
        ]}
      >
        {/* Header：标题独占一行，字号调小一号 */}
        <View style={styles.header}>
          <Text style={styles.title}>电气负载分析与显示系统</Text>
          <Text style={styles.subtitle}>母线带电红色 · 停电蓝色 ｜ 负荷带电红色指示灯 · 失电绿色指示灯</Text>
        </View>

        {/* 电压等级切换 */}
        <View style={styles.tabs}>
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

        {/* 拓扑单线图 */}
        <View style={styles.topologyCard}>
          <TopologyView
            devices={levelDevices}
            onMoveDevice={moveDevice}
            energized={energized}
            level={level}
            onDevicePress={handleDevicePress}
          />
        </View>

        {/* 图形下方操作按钮：修改 / 导入 / 失电清单 */}
        <View style={styles.actionRow}>
          <Pressable
            style={[styles.actionBtn, styles.actionBtnEdit]}
            onPress={() => router.push('/edit', { level })}
          >
            <Text style={[styles.actionBtnText, styles.actionBtnTextEdit]}>修改</Text>
          </Pressable>
          <Pressable style={styles.actionBtn} onPress={() => router.push('/import-data', {})}>
            <Text style={styles.actionBtnText}>导入</Text>
          </Pressable>
          <Pressable style={styles.actionBtn} onPress={() => router.push('/loss-list', {})}>
            <Text style={styles.actionBtnText}>失电清单</Text>
          </Pressable>
        </View>

        {/* 设备网格清单（按柜号排序） */}
        <View style={styles.listHeader}>
          <Text style={styles.listTitle}>{level} 间隔设备清单（按柜号排序）</Text>
          <Text style={styles.listCount}>共 {sortedDevices.length} 台</Text>
        </View>
        {sortedDevices.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>暂无设备，请点击右上角「导入」加载台账清单</Text>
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
          提示：点击拓扑图中的母线/开关/变压器/负荷可进行停送电操作或查看详情；母线停电后下游设备将自动失电，并可查看失电清单。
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
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
  actionBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#BCCCDC',
    backgroundColor: '#F0F4F8',
  },
  actionBtnEdit: {
    backgroundColor: '#102A43',
    borderColor: '#102A43',
  },
  actionBtnText: { fontSize: 14, fontWeight: '700', color: '#334E68' },
  actionBtnTextEdit: { color: '#FFFFFF' },
  tabs: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 16,
    backgroundColor: '#E4EAF0',
    borderRadius: 12,
    padding: 4,
    gap: 4,
  },
  tab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    alignItems: 'center',
  },
  tabActive: { backgroundColor: '#FFFFFF', shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 4, elevation: 2 },
  tabText: { fontSize: 14, fontWeight: '600', color: '#627D98' },
  tabTextActive: { color: '#102A43', fontWeight: '700' },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 8,
    paddingLeft: 4,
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
