/**
 * 首页：电气负载分析与显示系统 - 电气图
 * - 10kV / 400V 标签置顶固定，不随拓扑图滚动
 * - 缩放/手形按钮悬浮在图上方，不随拓扑图滚动；默认模式单指左右滑动可水平平移画布
 * - 搜索按钮（放大镜）：按编码/名称查找当前电压等级设备，定位居中并黄色底色高亮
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
  Modal,
  TextInput,
} from 'react-native';
import { ScrollView, Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useWindowDimensions } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Screen } from '../../components/Screen';
import { TopologyView, type TopologyViewHandle, type ScrollState } from '../../components/TopologyView';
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
  const { height: windowHeight } = useWindowDimensions();
  // 拓扑图可视高度：屏幕高度减去顶部状态栏/标题与底部留白，用于初始 fit 全部图形
  const viewH = Math.max(200, windowHeight - insets.top - 150);
  const topoRef = useRef<TopologyViewHandle>(null);
  const [data, setData] = useState<AppData | null>(null);
  const [level, setLevel] = useState<VoltageLevel>('10kV');
  const [panMode, setPanMode] = useState(false);
  const [searchVisible, setSearchVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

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

  /** 搜索当前电压等级（电气图可见）设备：按编码/名称模糊匹配 */
  const searchResults = useMemo(() => {
    if (!data || !searchQuery.trim()) return [] as ElectricalDevice[];
    const q = searchQuery.trim().toLowerCase();
    return filterByVoltage(data.devices, level).filter(
      (d) => d.code.toLowerCase().includes(q) || d.name.toLowerCase().includes(q),
    );
  }, [data, searchQuery, level]);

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

  // ---------- 水平滚动条 ----------
  const [scrollState, setScrollState] = useState<ScrollState>({ tx: 0, minTx: 0, viewW: 0, contentW: 0 });
  const scrollStateRef = useRef(scrollState);
  scrollStateRef.current = scrollState;
  const scrollStartThumbX = useRef(0);
  const handleScrollState = useCallback((s: ScrollState) => setScrollState(s), []);

  // 轨道/滑块几何：滑块宽度=可视宽度占比；滑块位置=当前平移量映射
  const trackW = Math.max(1, scrollState.viewW - 8);
  const hasScroll = scrollState.contentW > scrollState.viewW + 1 && trackW > 1;
  const thumbW = hasScroll ? Math.max(36, (trackW * scrollState.viewW) / scrollState.contentW) : trackW;
  const usable = Math.max(1, trackW - thumbW);
  const thumbX = hasScroll
    ? Math.min(usable, Math.max(0, (-scrollState.tx / Math.max(1, scrollState.contentW - scrollState.viewW)) * usable))
    : 0;

  /** 拖动滑块 → 换算目标平移量 → 调用 TopologyView.scrollTo（实时反馈闭环） */
  const hScrollPan = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .onBegin(() => {
          const s = scrollStateRef.current;
          if (s.contentW <= s.viewW + 1) return;
          scrollStartThumbX.current = (-s.tx / Math.max(1, s.contentW - s.viewW)) * Math.max(1, trackW - thumbW);
        })
        .onUpdate((e) => {
          const s = scrollStateRef.current;
          if (s.contentW <= s.viewW + 1) return;
          const usableNow = Math.max(1, trackW - thumbW);
          const nx = Math.min(usableNow, Math.max(0, scrollStartThumbX.current + e.translationX));
          const targetTx = s.minTx * (nx / usableNow);
          topoRef.current?.scrollTo(targetTx);
        }),
    [trackW, thumbW],
  );

  const togglePower = useCallback(
    (device: ElectricalDevice) => {
      if (!data) return;
      const isSwitch = device.type === 'switch' || device.type === 'doubleSwitch' || device.type === 'tieSwitch';
      const wasOn = energized.get(device.id) === true;
      // 开关类设备操作语义为断开/合闸（按实际分合闸状态），其余为停电/送电
      const action = isSwitch ? (device.switchedOn ? '断开' : '合闸') : wasOn ? '停电' : '送电';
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
      const isSwitch = device.type === 'switch' || device.type === 'doubleSwitch' || device.type === 'tieSwitch';
      // 开关类设备单击即可操作：状态显示分/合闸，按钮为断开/合闸
      const stateText = isSwitch ? (device.switchedOn ? '合闸' : '断开') : isOn ? '带电' : '失电';
      Alert.alert(
        `${device.code} · ${device.name}`,
        [
          `类型：${DEVICE_TYPE_NAMES[device.type]}`,
          `电压等级：${device.voltageLevel}`,
          `位置：${device.position ?? '—'}`,
          `柜号：${device.cabinetNo ?? '—'}`,
          `上游：${device.upstreamCodes.length > 0 ? device.upstreamCodes.map((u) => formatUpstreamRef(u)).join('、') : '无（电源）'}`,
          `当前状态：${stateText}`,
        ].join('\n'),
        [
          { text: '取消', style: 'cancel' },
          { text: '查看详情', onPress: () => router.push('/ela-detail', { deviceId: device.id }) },
          {
            text: isSwitch ? (device.switchedOn ? '断开' : '合闸') : isOn ? '停电' : '送电',
            onPress: () => togglePower(device),
          },
        ],
        { cancelable: true },
      );
    },
    [energized, router, togglePower],
  );

  /** 选中搜索结果：关闭弹窗，定位并高亮设备 */
  const handleSearchSelect = useCallback(
    (device: ElectricalDevice) => {
      setSearchVisible(false);
      setSearchQuery('');
      // 等待弹窗关闭后执行定位（避免 Modal 遮挡首帧动画）
      setTimeout(() => {
        topoRef.current?.focusDevice(device.id);
      }, 250);
    },
    [],
  );

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      {/* 10kV/400V 标签：置顶固定，不随拓扑图滚动 */}
      <View style={[styles.tabs, { paddingTop: insets.top + 12 }]}>
        {(['10kV', '400V', '220kV', '220V', '48V'] as VoltageLevel[]).map((lv) => (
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
            onScrollStateChange={handleScrollState}
            viewportHeight={viewH}
          />
        </View>
      </ScrollView>

      {/* 水平滚动条：电气图水平位置指示与滚动控制，固定在页面底部 */}
      <View pointerEvents="box-none" style={[styles.hScrollWrap, { bottom: insets.bottom + 10 }]}>
        <View style={styles.hScrollTrack}>
          {hasScroll ? (
            <GestureDetector gesture={hScrollPan}>
              <View style={[styles.hScrollThumb, { width: thumbW, transform: [{ translateX: thumbX }] }]} />
            </GestureDetector>
          ) : null}
        </View>
      </View>

      {/* 悬浮控制按钮：管理 / 搜索 / 缩放 / 复位 / 手形，不随拓扑图滚动 */}
      <View style={[styles.floatControls, { top: insets.top + 62 }]}>
        <Pressable style={styles.floatBtn} onPress={() => router.push('/ela-manage', {})}>
          <Text style={styles.floatBtnText}>管理</Text>
        </Pressable>
        <Pressable style={styles.floatBtn} onPress={() => setSearchVisible(true)}>
          <Ionicons name="search" size={18} color="#FFFFFF" />
        </Pressable>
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
          <Ionicons name="hand-left" size={18} color={panMode ? '#102A43' : '#FFFFFF'} />
        </Pressable>
      </View>

      {/* 设备搜索弹窗 */}
      <Modal
        visible={searchVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setSearchVisible(false)}
      >
        <View style={styles.searchRoot}>
          <View style={styles.searchCard}>
            <View style={styles.searchHeader}>
              <TextInput
                style={styles.searchInput}
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={`搜索${level}设备编码或名称`}
                placeholderTextColor="#9FB3C8"
                autoFocus
                returnKeyType="search"
              />
              <Pressable style={styles.searchCloseBtn} onPress={() => setSearchVisible(false)}>
                <Text style={styles.searchCloseText}>取消</Text>
              </Pressable>
            </View>
            {searchQuery.trim() === '' ? (
              <Text style={styles.searchEmpty}>输入设备编码或名称开始搜索</Text>
            ) : searchResults.length === 0 ? (
              <Text style={styles.searchEmpty}>未找到匹配设备</Text>
            ) : (
              <ScrollView style={styles.searchList} keyboardShouldPersistTaps="handled">
                {searchResults.map((d) => (
                  <Pressable
                    key={d.id}
                    style={styles.searchItem}
                    onPress={() => handleSearchSelect(d)}
                  >
                    <View style={styles.searchItemMain}>
                      <Text style={styles.searchItemCode}>{d.code}</Text>
                      <Text style={styles.searchItemName} numberOfLines={1}>{d.name}</Text>
                    </View>
                    <Text style={styles.searchItemType}>{DEVICE_TYPE_NAMES[d.type]}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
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
  hScrollWrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    height: 24,
    justifyContent: 'center',
    zIndex: 30,
  },
  hScrollTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(38, 50, 56, 0.14)',
    overflow: 'hidden',
  },
  hScrollThumb: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(38, 50, 56, 0.5)',
  },
  searchRoot: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'flex-start',
    paddingTop: 60,
    paddingHorizontal: 20,
  },
  searchCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    maxHeight: '70%',
  },
  searchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchInput: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#F0F4F8',
    borderWidth: 1,
    borderColor: '#D9E2EC',
    paddingHorizontal: 12,
    fontSize: 14,
    color: '#102A43',
  },
  searchCloseBtn: {
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  searchCloseText: { fontSize: 14, color: '#1565C0', fontWeight: '700' },
  searchEmpty: {
    fontSize: 13,
    color: '#829AB1',
    textAlign: 'center',
    paddingVertical: 28,
  },
  searchList: {
    marginTop: 10,
    maxHeight: 320,
  },
  searchItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F7FAFC',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 6,
  },
  searchItemMain: { flex: 1, paddingRight: 8 },
  searchItemCode: { fontSize: 14, fontWeight: '800', color: '#102A43' },
  searchItemName: { fontSize: 12, color: '#486581', marginTop: 2 },
  searchItemType: {
    fontSize: 11,
    color: '#829AB1',
    backgroundColor: '#E4EAF0',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
});
