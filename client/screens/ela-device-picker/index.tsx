/**
 * 设备选择页（全屏路由页面）
 *
 * 从 ELA 表单页通过 router.push 进入，选择后 setPickerResult + router.back() 返回。
 * 三种模式：
 * - mode=code：新增设备编码，从 EQL 台账查询（SQL 侧关键词过滤 + 分页 + 轻量字段）
 * - mode=upstream：选择上游供电设备（从当前 ELA 数据中过滤，排除自身）
 * - mode=tie：选择联络开关触点连接设备（从当前 ELA 数据中过滤，排除自身）
 *
 * v24 修复：
 * - 关键词查询支持「按编码 / 按名称」切换，默认按编码（编码是唯一键，命中更准也更快）
 * - 查询串行执行 + 超时兜底：v23 里 query 与 count 并发跑在同一个 SQLite 连接上会互相等待，
 *   表现为页面一直停在「正在读取台账…」，这里彻底去掉并发与多余的统计查询
 * - 列表 FlatList 虚拟化、只取轻量文本字段（不读 images/videos），避免 OOM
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
import { queryEquipment, type Equipment } from '../../utils/database';
import { DEVICE_TYPE_NAMES, type ElectricalDevice } from '../../lib/electrical/types';
import { setPickerResult } from '../../lib/electrical/picker-store';

type PickerMode = 'code' | 'upstream' | 'tie';
type SearchField = 'code' | 'name';

const TITLES: Record<PickerMode, string> = {
  code: '从EQL选择',
  upstream: '选择上游设备',
  tie: '选择连接设备',
};

/** 每页条数：分页读取，避免一次读全表把堆打满 */
const PAGE_SIZE = 200;
/** 单次查询超时（毫秒）：超时后给出可重试的错误，不再无限转圈 */
const QUERY_TIMEOUT = 12000;

function withTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    task.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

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
  const [eqlRows, setEqlRows] = useState<Equipment[]>([]);
  const [eqlLoading, setEqlLoading] = useState(false);
  const [eqlHasMore, setEqlHasMore] = useState(false);
  const [elaDevices, setElaDevices] = useState<ElectricalDevice[]>([]);
  /** 加载失败的真实原因（不再静默吞掉，便于定位数据不连通） */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 只接受最新一次请求的结果，避免旧请求覆盖新结果 */
  const reqSeq = useRef(0);
  /** 首次挂载时由「模式」effect 负责加载，避免防抖 effect 再触发一次造成并发 */
  const skipDebounce = useRef(true);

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

  /**
   * 加载 EQL 台账（严格串行，一次只有一条 SQL 在跑）
   * reset=true 从第一页开始，否则追加下一页
   */
  const loadEql = useCallback(
    async (keyword: string, field: SearchField, reset: boolean) => {
      const seq = ++reqSeq.current;
      const offset = reset ? 0 : eqlRows.length;
      if (reset) {
        setEqlLoading(true);
        setLoadError(null);
      }
      try {
        const rows = await withTimeout(
          queryEquipment({
            lite: true,
            keyword: keyword.trim() || undefined,
            field,
            limit: PAGE_SIZE,
            offset,
          }),
          QUERY_TIMEOUT,
          '读取台账超时，请重试',
        );
        if (seq !== reqSeq.current) return;
        if (reset) {
          setEqlRows(rows);
        } else {
          setEqlRows((prev) => [...prev, ...rows]);
        }
        // 不满一页说明已经到底（省掉一次 COUNT 查询，避免同连接并发/额外开销）
        setEqlHasMore(rows.length >= PAGE_SIZE);
      } catch (e) {
        if (seq !== reqSeq.current) return;
        const msg = e instanceof Error ? e.message : String(e);
        setLoadError(msg);
        if (reset) {
          setEqlRows([]);
          setEqlHasMore(false);
        }
      } finally {
        if (seq === reqSeq.current) setEqlLoading(false);
      }
    },
    [eqlRows.length],
  );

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

  // 模式变化：加载首屏
  useEffect(() => {
    skipDebounce.current = true;
    if (mode === 'code') {
      void loadEql('', 'code', true);
    } else {
      void loadEla();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // 关键词 / 查询字段变化：防抖后从第一页重查（首次跳过，避免与上面重复并发）
  useEffect(() => {
    if (mode !== 'code') return;
    if (skipDebounce.current) {
      skipDebounce.current = false;
      return;
    }
    const t = setTimeout(() => {
      void loadEql(query, searchField, true);
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, searchField, mode]);

  /** 触底加载下一页 */
  const onEndReached = useCallback(() => {
    if (mode !== 'code') return;
    if (eqlLoading || !eqlHasMore) return;
    void loadEql(query, searchField, false);
  }, [mode, eqlLoading, eqlHasMore, loadEql, query, searchField]);

  /** upstream/tie 的候选（内存过滤，数据量小） */
  const elaCandidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return elaDevices
      .filter((d) => {
        if (selfCode && d.code.toLowerCase() === selfCode) return false;
        if (!q) return true;
        if (searchField === 'code') return d.code.toLowerCase().includes(q);
        return d.name.toLowerCase().includes(q);
      })
      .sort((a, b) => a.code.localeCompare(b.code, 'zh-Hans-CN'));
  }, [elaDevices, query, selfCode, searchField]);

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
            {type ? <Text style={styles.itemType}>{DEVICE_TYPE_NAMES[type] ?? type}</Text> : null}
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
        onStartShouldSetResponderCapture={() => {
          // Android 键盘弹出后触摸易被键盘层吞掉：任何触摸先收起键盘（不拦截事件，
          // 键盘收起会触发 keyboardDidHide，再由页面逻辑退出文本框编辑态）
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
                <Text
                  style={[styles.fieldChipText, searchField === f.key && styles.fieldChipTextActive]}
                >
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
            <Text style={styles.errorText}>数据加载失败：{loadError}</Text>
            <Pressable
              style={styles.retryBtn}
              onPress={() => {
                if (mode === 'code') void loadEql(query, searchField, true);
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
            eqlLoading && listData.length > 0 ? (
              <View style={styles.footer}>
                <ActivityIndicator size="small" color="#486581" />
                <Text style={styles.footerText}>加载中…</Text>
              </View>
            ) : mode === 'code' && listData.length > 0 ? (
              <Text style={styles.footerText}>
                已显示 {eqlRows.length} 条{eqlHasMore ? '（继续下滑加载更多）' : ''}
              </Text>
            ) : null
          }
          ListEmptyComponent={
            eqlLoading ? (
              <View style={styles.footer}>
                <ActivityIndicator size="small" color="#486581" />
                <Text style={styles.footerText}>正在读取台账…</Text>
              </View>
            ) : (
              <View>
                <Text style={styles.empty}>
                  {mode === 'code'
                    ? query.trim()
                      ? `没有${searchField === 'code' ? '编码' : '名称'}匹配「${query.trim()}」的设备`
                      : '本地 EQL 台账为空（请先在 EQL 页签导入设备清单）'
                    : `无匹配设备${selfCode ? '（已排除自身）' : ''}`}
                </Text>
                {mode === 'code' && query.trim() ? (
                  <Text style={styles.emptyHint}>
                    当前按「{searchField === 'code' ? '编码' : '名称'}」查询，可点上方切换查询字段。
                    {'\n'}若仍未找到，请确认该设备已通过 EQL 页签的「导入清单」写入本机台账。
                  </Text>
                ) : null}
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
