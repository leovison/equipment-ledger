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
  TextInput,
} from 'react-native';
import { ScrollView, Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useWindowDimensions } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Constants from 'expo-constants';
import { Screen } from '../../components/Screen';
import { TopologyView, type TopologyViewHandle, type ScrollState } from '../../components/TopologyView';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { useSafeRouter } from '../../hooks/useSafeRouter';
import {
  loadAppData,
  saveAppData,
  markElaSessionStart,
  markElaSessionOk,
  resetElaLayout,
} from '../../lib/electrical/storage';
import { diagLog } from '../../utils/diag';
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
  // 拓扑图可视高度：屏幕高度减去顶部 header/搜索框/电压标签与底部留白，用于初始 fit 全部图形
  const viewH = Math.max(200, windowHeight - insets.top - 210);
  const topoRef = useRef<TopologyViewHandle>(null);
  const [data, setData] = useState<AppData | null>(null);
  const [level, setLevel] = useState<VoltageLevel>('10kV');
  const [panMode, setPanMode] = useState(false);
  /** 全选整体移动模式：开启后拖动任一设备，整张图一起平移 */
  const [groupMove, setGroupMove] = useState(false);
  /** 安全模式：上次进入 ELA 反复闪退时，本次先不渲染电气图，保证能进页面做处置 */
  const [safeMode, setSafeMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const load = useCallback(async () => {
    void diagLog('ela.load.start');
    // 闪退自愈：连续多次进入 ELA 都没能正常渲染完成，说明布局数据把渲染搞崩了，
    // 自动清理坐标/手动布局/连线微调（保留类型、电压、上游关系）后再加载，避免一直闪退打不开
    const crashLoop = await markElaSessionStart();
    if (crashLoop) {
      const n = await resetElaLayout();
      setSafeMode(true);
      void diagLog('ela.load.autoResetLayout', { devices: n });
    }
    const d = await loadAppData();
    setData(d);
    void diagLog('ela.load.done', { devices: d.devices.length, autoReset: crashLoop });
    // 渲染稳定 3 秒视为本次进入正常，清零闪退计数
    setTimeout(() => {
      void markElaSessionOk();
    }, 3000);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  /** 单个电压等级最多渲染的设备数：视图/手势数量过多会把 Android 内存打爆导致原生崩溃，
   *  超出上限的设备只统计不渲染（可用搜索定位，命中设备会被强制保留在图上） */
  const RENDER_CAP = 600;
  const [pinnedId, setPinnedId] = useState<string | null>(null);

  const levelAll = useMemo(() => {
    if (!data) return [] as ElectricalDevice[];
    return filterByVoltage(data.devices, level);
  }, [data, level]);

  const levelDevices = useMemo(() => {
    if (levelAll.length === 0) return [];
    let shown = levelAll;
    if (levelAll.length > RENDER_CAP) {
      const head = levelAll.slice(0, RENDER_CAP);
      const has = pinnedId ? head.some((d) => d.id === pinnedId) : true;
      if (!has && pinnedId) {
        const pin = levelAll.find((d) => d.id === pinnedId);
        shown = pin ? [...head, pin] : head;
      } else {
        shown = head;
      }
    }
    // 拓扑图使用上游感知布局（避免同层设备重叠、多下游展开）
    return autoLayout(shown);
  }, [levelAll, pinnedId]);

  const hiddenCount = Math.max(0, levelAll.length - levelDevices.length);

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
      void diagLog('ela.drag.commit', { id: device.id, code: device.code, x, y });
      void saveAppData(nextData);
    },
    [data],
  );

  /** 全选整体移动结束：一次性提交所有设备的新坐标（Visio 式整图平移） */
  const moveDevices = useCallback(
    (updates: { device: ElectricalDevice; x: number; y: number }[]) => {
      if (!data || updates.length === 0) return;
      const byId = new Map(updates.map((u) => [u.device.id, u]));
      const nextDevices = data.devices.map((d) => {
        const u = byId.get(d.id);
        return u ? { ...d, x: u.x, y: u.y, layoutManual: true } : d;
      });
      const nextData: AppData = { devices: nextDevices, updatedAt: new Date().toISOString() };
      setData(nextData);
      void saveAppData(nextData);
    },
    [data],
  );

  /** 连线走线微调：中段偏移记录在下游设备的 edgeShifts[上游编码] 上 */
  const shiftEdge = useCallback(
    (fromCode: string, toCode: string, shift: number) => {
      if (!data) return;
      const nextDevices = data.devices.map((d) =>
        d.code === toCode
          ? { ...d, edgeShifts: { ...(d.edgeShifts ?? {}), [fromCode]: shift } }
          : d,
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

  /** 选中搜索结果：清空搜索框，定位并高亮设备（超出渲染上限时先把它固定进图再定位） */
  const handleSearchSelect = useCallback((device: ElectricalDevice) => {
    setPinnedId(device.id);
    setSearchQuery('');
    setTimeout(() => topoRef.current?.focusDevice(device.id), 150);
  }, []);

  /** 手动重置布局（ErrorBoundary 兜底按钮）：清坐标后重新加载 */
  const handleResetLayout = useCallback(async () => {
    await resetElaLayout();
    void diagLog('ela.layout.manualReset');
    await load();
  }, [load]);

  return (
    <ErrorBoundary onReset={() => void handleResetLayout()}>
      <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      {/* 顶部工具栏：与 EQL 首页一致的蓝色 header（标题+版本号+操作图标）+ 内联搜索框 */}
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
        <View style={styles.headerTop}>
          <View style={styles.headerBrand}>
            <Ionicons name="flash" size={20} color="#FFFFFF" />
            <Text style={styles.headerTitle}>ELA</Text>
            <Text style={styles.headerVersion}>v{Constants.expoConfig?.version ?? ''}</Text>
          </View>
          <View style={styles.headerActions}>
            <Pressable style={styles.headerIcon} onPress={() => router.push('/ela-manage', {})} hitSlop={8}>
              <Ionicons name="cloud-download-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable style={styles.headerIcon} onPress={() => router.push('/ela-import-data', {})} hitSlop={8}>
              <Ionicons name="cloud-upload-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable style={styles.headerIcon} onPress={() => router.push('/ela-edit', {})} hitSlop={8}>
              <Ionicons name="list-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable
              style={styles.headerIcon}
              onPress={() => router.push('/ela-device-form', { add: '1' })}
              hitSlop={8}
            >
              <Ionicons name="add-circle-outline" size={24} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>

        {/* 内联搜索：输入即匹配当前电压等级设备，点结果定位并高亮 */}
        <View style={styles.searchBox}>
          <Ionicons name="search" size={16} color="#9FB3C8" />
          <TextInput
            style={styles.searchInput}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={`搜索${level}设备编码或名称`}
            placeholderTextColor="#9FB3C8"
            returnKeyType="search"
          />
          {searchQuery ? (
            <Pressable onPress={() => setSearchQuery('')} hitSlop={8}>
              <Ionicons name="close-circle" size={16} color="#9FB3C8" />
            </Pressable>
          ) : null}
        </View>

        {searchQuery.trim() ? (
          <View style={styles.searchDrop}>
            {searchResults.length === 0 ? (
              <Text style={styles.searchDropEmpty}>当前 {level} 未找到匹配设备</Text>
            ) : (
              searchResults.slice(0, 6).map((d) => (
                <Pressable key={d.id} style={styles.searchDropItem} onPress={() => handleSearchSelect(d)}>
                  <Text style={styles.searchDropCode}>{d.code}</Text>
                  <Text style={styles.searchDropName} numberOfLines={1}>
                    {d.name}
                  </Text>
                  <Text style={styles.searchDropType}>{DEVICE_TYPE_NAMES[d.type]}</Text>
                </Pressable>
              ))
            )}
          </View>
        ) : null}
      </View>

      {/* 电压等级标签 + 带电/失电统计：置顶固定，不随拓扑图滚动 */}
      <View style={styles.tabs}>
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
          {hiddenCount > 0 ? (
            <Text style={styles.capHint}>
              当前电压等级共 {levelAll.length} 台，为保证流畅仅显示前 {RENDER_CAP} 台；可用上方搜索定位任意设备
            </Text>
          ) : null}
          {safeMode ? (
            <View style={styles.safeCard}>
              <Text style={styles.safeTitle}>安全模式</Text>
              <Text style={styles.safeText}>
                检测到上次进入电气图时异常退出，已自动清理布局数据（设备类型、电压、柜号、上游关系都保留）。
                为避免再次闪退，本次先不渲染电气图。
              </Text>
              <Pressable
                style={styles.safeBtn}
                onPress={() => {
                  setSafeMode(false);
                  void load();
                }}
              >
                <Text style={styles.safeBtnText}>重新渲染电气图</Text>
              </Pressable>
            </View>
          ) : (
            <TopologyView
              ref={topoRef}
              devices={levelDevices}
              onMoveDevice={moveDevice}
              onMoveDevices={moveDevices}
              onEdgeShift={shiftEdge}
              groupMove={groupMove}
              energized={energized}
              level={level}
              onDevicePress={handleDevicePress}
              onPanModeChange={setPanMode}
              onScrollStateChange={handleScrollState}
              viewportHeight={viewH}
            />
          )}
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

      {/* 整体移动提示条：仅在开启时显示，避免用户不知道当前处于全选拖动状态 */}
      {groupMove ? (
        <View pointerEvents="none" style={[styles.groupHint, { top: insets.top + 152 }]}>
          <Text style={styles.groupHintText}>整体移动：拖动任一设备，整张图一起移动</Text>
        </View>
      ) : null}

      {/* 悬浮控制按钮：缩放 / 复位 / 手形 / 整体移动，不随拓扑图滚动 */}
      <View style={[styles.floatControls, { top: insets.top + 152 }]}>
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
        {/* 全选整体移动：开启后拖动任一设备，整张电气图一起平移（Visio 式全选拖动） */}
        <Pressable
          style={[styles.floatBtn, groupMove && styles.floatBtnActive]}
          onPress={() => setGroupMove((v) => !v)}
          hitSlop={6}
        >
          <Ionicons name="move" size={18} color="#FFFFFF" />
        </Pressable>
      </View>
      </Screen>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  safeCard: {
    marginTop: 14,
    backgroundColor: '#FFF7E6',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#F0B429',
    padding: 16,
  },
  safeTitle: { fontSize: 15, fontWeight: '700', color: '#8D2B0B', marginBottom: 8 },
  safeText: { fontSize: 12.5, lineHeight: 19, color: '#8D2B0B' },
  safeBtn: {
    marginTop: 12,
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: '#B44D12',
  },
  safeBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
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
  capHint: {
    marginHorizontal: 10,
    marginBottom: 8,
    fontSize: 10.5,
    color: '#8A6D3B',
    backgroundColor: '#FFF8E1',
    borderRadius: 6,
    paddingVertical: 5,
    paddingHorizontal: 8,
  },
  floatControls: {
    position: 'absolute',
    right: 10,
    gap: 6,
  },
  groupHint: {
    position: 'absolute',
    left: 16,
    right: 62,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: 'rgba(251, 140, 0, 0.92)',
  },
  groupHintText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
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
  header: {
    backgroundColor: '#1565C0',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
  },
  headerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerBrand: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  headerTitle: { fontSize: 22, fontWeight: '800', color: '#FFFFFF', letterSpacing: 1 },
  headerVersion: { fontSize: 11, color: 'rgba(255,255,255,0.75)', marginTop: 4 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  headerIcon: { padding: 2 },
  searchBox: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 40,
  },
  searchInput: { flex: 1, fontSize: 14, color: '#102A43', padding: 0 },
  searchDrop: {
    marginTop: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: '#D9E2EC',
  },
  searchDropEmpty: { fontSize: 13, color: '#829AB1', textAlign: 'center', paddingVertical: 14 },
  searchDropItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  searchDropCode: { fontSize: 14, fontWeight: '800', color: '#102A43' },
  searchDropName: { flex: 1, fontSize: 12, color: '#486581' },
  searchDropType: {
    fontSize: 11,
    color: '#829AB1',
    backgroundColor: '#E4EAF0',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: 'hidden',
  },
});
