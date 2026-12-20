/**
 * 设备选择页（全屏路由页面）
 *
 * 从 ELA 表单页通过 router.push 进入，选择后 setPickerResult + router.back() 返回。
 * 三种模式：
 * - mode=code：新增设备编码，从 EQL 台账查询（SQL 侧关键词过滤 + 分页 + 轻量字段）
 * - mode=upstream：选择上游供电设备（从当前 ELA 数据中过滤，排除自身）
 * - mode=tie：选择联络开关触点连接设备（从当前 ELA 数据中过滤，排除自身）
 *
 * v23 关键修复（v22 报 java.lang.OutOfMemoryError）：
 * - 不再一次性 `SELECT *` 全量读整张 equipment 表（含 images/videos 大字段），改为只取文本字段
 * - 关键词过滤下推到 SQL，避免把全表拉进内存再过滤
 * - 列表改 FlatList 虚拟化，不再一次挂载上百个 View
 * 全屏页面没有弹窗层叠、没有弹窗+键盘叠加，交互与触摸在 Android 上稳定可靠。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { countEquipment, queryEquipment, type Equipment } from '../../utils/database';
import { DEVICE_TYPE_NAMES, type ElectricalDevice } from '../../lib/electrical/types';
import { setPickerResult } from '../../lib/electrical/picker-store';

type PickerMode = 'code' | 'upstream' | 'tie';

const TITLES: Record<PickerMode, string> = {
  code: '从EQL选择',
  upstream: '选择上游设备',
  tie: '选择连接设备',
};

/** 每页条数：分页读取，避免一次读全表把堆打满 */
const PAGE_SIZE = 200;

export default function DevicePickerScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ mode?: string; index?: string; selfCode?: string }>();
  const mode: PickerMode = params.mode === 'tie' ? 'tie' : params.mode === 'upstream' ? 'upstream' : 'code';
  const rowIndex = Number(params.index ?? '0') || 0;
  const selfCode = (params.selfCode ?? '').trim().toLowerCase();

  const [query, setQuery] = useState('');
  const [eqlRows, setEqlRows] = useState<Equipment[]>([]);
  const [eqlTotal, setEqlTotal] = useState(0);
  const [eqlLoading, setEqlLoading] = useState(false);
  const [eqlHasMore, setEqlHasMore] = useState(false);
  const [elaDevices, setElaDevices] = useState<ElectricalDevice[]>([]);
  /** 加载失败的真实原因（不再静默吞掉，便于定位数据不连通） */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 分页/并发保护：只接受最新一次请求的结果 */
  const reqSeq = useRef(0);

  /** 返回上一页（带兜底：无上一屏时回 ELA 列表）；先收起键盘避免 Android 触摸被键盘拦截 */
  const goBack = useCallback(() => {
    Keyboard.dismiss();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/ela-edit');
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

  /** 加载 EQL 台账（分页）：reset=true 从头加载，否则追加下一页 */
  const loadEql = useCallback(async (keyword: string, reset: boolean) => {
    const seq = ++reqSeq.current;
    setLoadError(null);
    if (reset) {
      setEqlLoading(true);
    }
    try {
      const kw = keyword.trim();
      const offset = reset ? 0 : eqlRows.length;
      const [rows, total] = await Promise.all([
        queryEquipment({ lite: true, keyword: kw || undefined, limit: PAGE_SIZE, offset }),
        reset ? countEquipment({ keyword: kw || undefined }) : Promise.resolve(-1),
      ]);
      if (seq !== reqSeq.current) return; // 已有更新的请求，丢弃本次结果
      setEqlRows((prev) => {
        const next = reset ? rows : [...prev, ...rows];
        setEqlHasMore(next.length < (total >= 0 ? total : eqlTotal));
        return next;
      });
      if (total >= 0) setEqlTotal(total);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      setLoadError(msg);
      if (reset) {
        setEqlRows([]);
        setEqlTotal(0);
        setEqlHasMore(false);
      }
    } finally {
      if (seq === reqSeq.current) setEqlLoading(false);
    }
  }, [eqlRows.length, eqlTotal]);

  /** upstream/tie 模式：从当前 ELA 数据加载 */
  const loadEla = useCallback(async () => {
    setLoadError(null);
    try {
      const d = await loadAppData();
      setElaDevices(d.devices);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setLoadError(msg);
      setElaDevices([]);
    }
  }, []);

  useEffect(() => {
    if (mode === 'code') {
      void loadEql('', true);
    } else {
      void loadEla();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // 关键词变化：防抖后从第一页重新查（SQL 侧过滤，结果始终完整）
  useEffect(() => {
    if (mode !== 'code') return;
    const t = setTimeout(() => {
      void loadEql(query, true);
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, mode]);

  /** 触底加载下一页 */
  const onEndReached = useCallback(() => {
    if (mode !== 'code') return;
    if (eqlLoading || !eqlHasMore) return;
    void loadEql(query, false);
  }, [mode, eqlLoading, eqlHasMore, loadEql, query]);

  /** upstream/tie 的候选（内存过滤，数据量小） */
  const elaCandidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return elaDevices
      .filter((d) => {
        if (selfCode && d.code.toLowerCase() === selfCode) return false;
        if (!q) return true;
        return (
          d.code.toLowerCase().includes(q) ||
          d.name.toLowerCase().includes(q) ||
          (d.cabinetNo ?? '').toLowerCase().includes(q) ||
          (d.position ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.code.localeCompare(b.code, 'zh-Hans-CN'));
  }, [elaDevices, query, selfCode]);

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
    (d: { code: string; name?: string; bodyLocation?: string; type?: string }) => {
      if (d.type === 'doubleTransformer') {
        Alert.alert(
          '选择出线',
          `设备 "${d.code}" 是双出线变压器，请选择接入哪条出线：`,
          [
            { text: '取消', style: 'cancel' },
            {
              text: '出线1',
              onPress: () => pickText(`${d.code}#1`),
            },
            {
              text: '出线2',
              onPress: () => pickText(`${d.code}#2`),
            },
          ],
        );
        return;
      }
      if (mode === 'tie' && d.type === 'tieSwitch') {
        Alert.alert(
          '选择对方触点',
          `设备 "${d.code}" 是联络开关，请选择连接它的哪个触点：`,
          [
            { text: '取消', style: 'cancel' },
            {
              text: '触点1',
              onPress: () => pickText(`${d.code}#C1`),
            },
            {
              text: '触点2',
              onPress: () => pickText(`${d.code}#C2`),
            },
          ],
        );
        return;
      }
      if (mode === 'code') {
        pickText(d.code, { code: d.code, name: d.name, bodyLocation: d.bodyLocation });
      } else {
        pickText(d.code);
      }
    },
    [mode, pickText],
  );

  const title = TITLES[mode];
  const listData: (Equipment | ElectricalDevice)[] = mode === 'code' ? eqlRows : elaCandidates;
  const isEmpty = listData.length === 0 && !eqlLoading;

  const renderItem = useCallback(
    ({ item: d }: { item: Equipment | ElectricalDevice }) => {
      const code = d.code;
      const name = 'name' in d ? (d.name ?? '') : '';
      const bodyLocation =
        'body_location' in d
          ? (d as Equipment).body_location ?? ''
          : (d as ElectricalDevice).position ?? (d as ElectricalDevice).cabinetNo ?? '';
      const type = 'type' in d ? (d as ElectricalDevice).type : undefined;
      const voltageLevel = 'voltageLevel' in d ? (d as ElectricalDevice).voltageLevel : undefined;
      const position =
        'body_location' in d
          ? (d as Equipment).body_location ?? ''
          : (d as ElectricalDevice).position
            ? `位置：${(d as ElectricalDevice).position}`
            : (d as ElectricalDevice).cabinetNo
              ? `柜号：${(d as ElectricalDevice).cabinetNo}`
              : '';
      return (
        <Pressable
          style={styles.item}
          onPress={() =>
            handlePick({
              code,
              name,
              bodyLocation,
              type,
            })
          }
        >
          <View style={styles.itemMain}>
            <Text style={styles.itemCode}>{code}</Text>
            {name ? (
              <Text style={styles.itemName} numberOfLines={1}>{name}</Text>
            ) : null}
            {position ? (
              <Text style={styles.itemPos} numberOfLines={1}>{position}</Text>
            ) : null}
          </View>
          <View style={styles.itemMeta}>
            {type ? <Text style={styles.itemType}>{DEVICE_TYPE_NAMES[type]}</Text> : null}
            {voltageLevel ? <Text style={styles.itemLevel}>{voltageLevel}</Text> : null}
          </View>
        </Pressable>
      );
    },
    [handlePick],
  );

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      <View
        style={[styles.page, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 16 }]}
        onStartShouldSetResponder={() => {
          // Android 键盘弹出后触摸易被键盘层吞掉：任何触摸先收起键盘，但不拦截事件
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
          <Text style={styles.headerTitle}>{title}</Text>
          <View style={styles.headerSpacer} />
        </View>
        <TextInput
          style={styles.search}
          value={query}
          onChangeText={setQuery}
          placeholder={mode === 'code' ? '搜索编码 / 名称 / 位置' : '搜索编码 / 名称 / 柜号'}
          placeholderTextColor="#9FB3C8"
          returnKeyType="search"
        />

        {loadError ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>数据加载失败：{loadError}</Text>
            <Pressable
              style={styles.retryBtn}
              onPress={() => {
                if (mode === 'code') void loadEql(query, true);
                else void loadEla();
              }}
            >
              <Text style={styles.retryBtnText}>重试</Text>
            </Pressable>
          </View>
        ) : null}

        <FlatList
          style={styles.list}
          data={listData}
          keyExtractor={(d, i) => `${d.id ?? d.code}-${i}`}
          renderItem={renderItem}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.listContent}
          // 虚拟化：只挂载可见区域附近的行，避免上百个 View 常驻内存
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={7}
          removeClippedSubviews
          onEndReachedThreshold={0.4}
          onEndReached={onEndReached}
          ListFooterComponent={
            mode === 'code' && eqlLoading && eqlRows.length > 0 ? (
              <View style={styles.footer}>
                <ActivityIndicator size="small" color="#486581" />
                <Text style={styles.footerText}>加载中…</Text>
              </View>
            ) : mode === 'code' && eqlRows.length > 0 ? (
              <Text style={styles.footerText}>
                已显示 {eqlRows.length} / {eqlTotal || eqlRows.length} 条
              </Text>
            ) : null
          }
          ListEmptyComponent={
            eqlLoading ? (
              <View style={styles.footer}>
                <ActivityIndicator size="small" color="#486581" />
                <Text style={styles.footerText}>正在读取台账…</Text>
              </View>
            ) : isEmpty ? (
              <View>
                <Text style={styles.empty}>
                  {mode === 'code'
                    ? query.trim()
                      ? '无匹配设备（已搜索编码/名称/位置/备注/供电/气源）'
                      : '本地 EQL 台账为空（请先在 EQL 页签导入设备清单）'
                    : `无匹配设备${selfCode ? '（已排除自身）' : ''}`}
                </Text>
                {mode === 'code' ? (
                  <Text style={styles.emptyHint}>
                    当前本地 EQL 台账共 {eqlTotal} 条
                    {query.trim() ? `，未找到包含「${query.trim()}」的设备` : ''}。
                    {'\n'}请确认该编号已通过 EQL 页签的「导入清单」写入本机台账。
                  </Text>
                ) : null}
              </View>
            ) : null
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
    marginBottom: 12,
    zIndex: 10,
    elevation: 10,
  },
  backButton: { paddingVertical: 6, paddingRight: 12, width: 60 },
  backButtonText: { fontSize: 16, color: '#102A43', fontWeight: '700' },
  headerTitle: { fontSize: 18, fontWeight: '800', color: '#102A43' },
  headerSpacer: { width: 60 },
  search: {
    backgroundColor: '#F7FAFC',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#D9E2EC',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#102A43',
    marginBottom: 10,
  },
  list: { flex: 1 },
  listContent: { paddingBottom: 16 },
  empty: { textAlign: 'center', color: '#829AB1', fontSize: 13, paddingVertical: 32 },
  emptyHint: { textAlign: 'center', color: '#9FB3C8', fontSize: 12, paddingHorizontal: 24, paddingBottom: 24, lineHeight: 18 },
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
