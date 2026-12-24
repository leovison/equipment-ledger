/**
 * 设备选择页（全屏路由页面）
 *
 * 从 ELA 表单页通过 router.push 进入，选择后 setPickerResult + router.back() 返回。
 *
 * 数据源：只从 ELA 已创建 / 已导入的设备清单里选（loadAppData），
 * 不再查询 EQS 全量台账 —— 台账可能有 20 万条以上，全表查询会长时间卡在「正在读取」。
 *
 * 三种模式：
 * - mode=code：选择已有 ELA 设备的编码（带出名称/位置）
 * - mode=upstream：选择上游供电设备（排除自身）
 * - mode=tie：选择联络开关触点连接设备（排除自身）
 *
 * 支持「按编码 / 按名称」切换，默认按编码；内存过滤，几百条设备瞬间出结果。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  FlatList,
  TextInput,
  Alert,
  BackHandler,
  Keyboard,
  ActivityIndicator,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Screen } from '../../components/Screen';
import { useSafeRouter, useSafeSearchParams } from '../../hooks/useSafeRouter';
import { loadAppData } from '../../lib/electrical/storage';
import { DEVICE_TYPE_NAMES, type ElectricalDevice } from '../../lib/electrical/types';
import { setPickerResult } from '../../lib/electrical/picker-store';

type PickerMode = 'code' | 'upstream' | 'tie';
type SearchField = 'code' | 'name';

const TITLES: Record<PickerMode, string> = {
  code: '从ELA选择',
  upstream: '选择上游设备',
  tie: '选择连接设备',
};

export default function DevicePickerScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ mode?: string; index?: string; selfCode?: string }>();
  const mode: PickerMode = params.mode === 'tie' ? 'tie' : params.mode === 'upstream' ? 'upstream' : 'code';
  const rowIndex = Number(params.index ?? '0') || 0;
  const selfCode = (params.selfCode ?? '').trim().toLowerCase();

  const [query, setQuery] = useState('');
  /** 查询字段：默认按编码 */
  const [searchField, setSearchField] = useState<SearchField>('code');
  const [devices, setDevices] = useState<ElectricalDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  /** 返回上一页（带兜底：无上一屏时回 ELA 列表）；先收起键盘避免 Android 触摸被键盘拦截 */
  const goBack = useCallback(() => {
    Keyboard.dismiss();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/ela');
    }
  }, [router]);

  // Android 物理返回键兜底（gesture/按钮失效时的最后保障）
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => sub.remove();
  }, [goBack]);

  /** 读取 ELA 设备清单（只读 ELA 自己管理的设备，条数很少） */
  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const d = await loadAppData();
      setDevices(d.devices);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
      setDevices([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 候选设备：按模式排除自身，按关键词（编码/名称）过滤，按编码排序 */
  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices
      .filter((d) => {
        if (selfCode && d.code.toLowerCase() === selfCode) return false;
        if (!q) return true;
        if (searchField === 'code') return d.code.toLowerCase().includes(q);
        return (d.name ?? '').toLowerCase().includes(q);
      })
      .sort((a, b) => a.code.localeCompare(b.code, 'zh-Hans-CN'));
  }, [devices, query, selfCode, searchField]);

  /** 直接返回（填入普通编码） */
  const pickText = useCallback(
    (text: string, extra?: Partial<Parameters<typeof setPickerResult>[0]>) => {
      setPickerResult({
        mode,
        index: rowIndex,
        text,
        ...extra,
      });
      goBack();
    },
    [mode, rowIndex, goBack],
  );

  /** 处理点击候选（含双出线变压器/联络开关的特殊选择） */
  const handlePick = useCallback(
    (d: ElectricalDevice) => {
      if (d.type === 'doubleTransformer') {
        Alert.alert('选择出线', `设备 "${d.code}" 是双出线变压器，请选择接入哪条出线：`, [
          { text: '取消', style: 'cancel' },
          { text: '出线1', onPress: () => pickText(`${d.code}#1`) },
          { text: '出线2', onPress: () => pickText(`${d.code}#2`) },
        ]);
        return;
      }
      if (mode === 'tie' && d.type === 'tieSwitch') {
        Alert.alert('选择对方触点', `设备 "${d.code}" 是联络开关，请选择连接它的哪个触点：`, [
          { text: '取消', style: 'cancel' },
          { text: '触点1', onPress: () => pickText(`${d.code}#C1`) },
          { text: '触点2', onPress: () => pickText(`${d.code}#C2`) },
        ]);
        return;
      }
      if (mode === 'code') {
        pickText(d.code, { code: d.code, name: d.name, bodyLocation: d.position });
      } else {
        pickText(d.code);
      }
    },
    [mode, pickText],
  );

  const renderItem = useCallback(
    ({ item: d }: { item: ElectricalDevice }) => (
      <Pressable style={styles.item} onPress={() => handlePick(d)}>
        <View style={styles.itemMain}>
          <Text style={styles.itemCode}>{d.code}</Text>
          {d.name ? (
            <Text style={styles.itemName} numberOfLines={1}>
              {d.name}
            </Text>
          ) : null}
          {d.position || d.cabinetNo ? (
            <Text style={styles.itemPos} numberOfLines={1}>
              {d.position ? `位置：${d.position}` : ''}
              {d.position && d.cabinetNo ? ' · ' : ''}
              {d.cabinetNo ? `柜号：${d.cabinetNo}` : ''}
            </Text>
          ) : null}
        </View>
        <View style={styles.itemMeta}>
          <Text style={styles.itemType}>{DEVICE_TYPE_NAMES[d.type] ?? d.type}</Text>
          <Text style={styles.itemLevel}>{d.voltageLevel}</Text>
        </View>
      </Pressable>
    ),
    [handlePick],
  );

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      <View
        style={[styles.page, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 16 }]}
        onStartShouldSetResponderCapture={() => {
          // Android 键盘弹出后触摸易被键盘层吞掉：任何触摸先收起键盘（不拦截事件）
          Keyboard.dismiss();
          return false;
        }}
      >
        <View style={styles.header}>
          <Pressable
            style={styles.backButton}
            onPress={goBack}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Text style={styles.backButtonText}>‹ 返回</Text>
          </Pressable>
          <Text style={styles.headerTitle}>{TITLES[mode]}</Text>
          <View style={styles.headerSpacer} />
        </View>

        <View style={styles.searchRow}>
          <View style={styles.fieldSwitch}>
            {(
              [
                { key: 'code', label: '编码' },
                { key: 'name', label: '名称' },
              ] as const
            ).map((f) => (
              <Pressable
                key={f.key}
                style={[styles.fieldChip, searchField === f.key && styles.fieldChipActive]}
                onPress={() => {
                  Keyboard.dismiss();
                  setSearchField(f.key);
                }}
              >
                <Text style={[styles.fieldChipText, searchField === f.key && styles.fieldChipTextActive]}>
                  {f.label}
                </Text>
              </Pressable>
            ))}
          </View>
          <TextInput
            style={styles.search}
            value={query}
            onChangeText={setQuery}
            placeholder={searchField === 'code' ? '按编码搜索，如 10BBT01' : '按名称搜索'}
            placeholderTextColor="#9FB3C8"
            returnKeyType="search"
          />
        </View>

        {loadError ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>读取 ELA 设备清单失败：{loadError}</Text>
            <Pressable style={styles.retryBtn} onPress={() => void load()}>
              <Text style={styles.retryBtnText}>重试</Text>
            </Pressable>
          </View>
        ) : null}

        <FlatList
          style={styles.list}
          data={candidates}
          keyExtractor={(d) => d.id}
          renderItem={renderItem}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.listContent}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={7}
          // 同样不用 removeClippedSubviews：Android 上摘挂行视图会先画出空白/残影，出现重影与跳动
          removeClippedSubviews={false}
          ListFooterComponent={
            !loading && candidates.length > 0 ? (
              <Text style={styles.footerText}>共 {candidates.length} 台设备</Text>
            ) : null
          }
          ListEmptyComponent={
            loading ? (
              <View style={styles.footer}>
                <ActivityIndicator size="small" color="#486581" />
                <Text style={styles.footerText}>正在读取 ELA 设备清单…</Text>
              </View>
            ) : (
              <View>
                <Text style={styles.empty}>
                  {query.trim()
                    ? `没有${searchField === 'code' ? '编码' : '名称'}匹配「${query.trim()}」的设备`
                    : `ELA 还没有可选的设备${selfCode ? '（已排除自身）' : ''}`}
                </Text>
                <Text style={styles.emptyHint}>
                  {query.trim()
                    ? '可点上方切换「编码 / 名称」查询，或返回后先把该设备加入 ELA 清单。'
                    : '请先在 ELA 页签新增设备，或用「导入」把设备清单导入 ELA。'}
                </Text>
              </View>
            )
          }
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 16 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    zIndex: 10,
    elevation: 10,
  },
  backButton: { paddingVertical: 6, paddingRight: 12, width: 60 },
  backButtonText: { fontSize: 16, color: '#102A43', fontWeight: '700' },
  headerTitle: { fontSize: 18, fontWeight: '800', color: '#102A43' },
  headerSpacer: { width: 60 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  fieldSwitch: {
    flexDirection: 'row',
    backgroundColor: '#EDF2F7',
    borderRadius: 8,
    padding: 2,
  },
  fieldChip: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 6 },
  fieldChipActive: { backgroundColor: '#102A43' },
  fieldChipText: { fontSize: 12, fontWeight: '700', color: '#486581' },
  fieldChipTextActive: { color: '#FFFFFF' },
  search: {
    flex: 1,
    backgroundColor: '#F7FAFC',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#D9E2EC',
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: '#102A43',
  },
  list: { flex: 1 },
  listContent: { paddingBottom: 16 },
  empty: { textAlign: 'center', color: '#829AB1', fontSize: 13, paddingVertical: 32 },
  emptyHint: {
    textAlign: 'center',
    color: '#9FB3C8',
    fontSize: 12,
    paddingHorizontal: 24,
    paddingBottom: 24,
    lineHeight: 18,
  },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14 },
  footerText: { textAlign: 'center', color: '#9FB3C8', fontSize: 12, paddingVertical: 12 },
  errorBox: {
    marginBottom: 10,
    backgroundColor: '#FDECEA',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#F5B5AC',
    padding: 12,
    alignItems: 'center',
  },
  errorText: { color: '#C0392B', fontSize: 12, lineHeight: 17, textAlign: 'center' },
  retryBtn: {
    marginTop: 10,
    backgroundColor: '#C0392B',
    borderRadius: 8,
    paddingHorizontal: 18,
    paddingVertical: 8,
  },
  retryBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#EEF3F8',
  },
  itemMain: { flex: 1, paddingRight: 10 },
  itemCode: { fontSize: 15, fontWeight: '800', color: '#102A43' },
  itemName: { fontSize: 12, color: '#486581', marginTop: 2 },
  itemPos: { fontSize: 11, color: '#829AB1', marginTop: 2 },
  itemMeta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  itemType: {
    fontSize: 11,
    color: '#334E68',
    backgroundColor: '#E4EAF0',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  itemLevel: { fontSize: 11, color: '#829AB1' },
});
