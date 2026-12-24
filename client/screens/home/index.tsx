import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, FlatList, Pressable, ScrollView, RefreshControl } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import Toast from 'react-native-toast-message';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Constants from 'expo-constants';

import { Screen } from '@/components/Screen';
import { NUCLEAR_BLUE } from '@/components/NuclearHeader';
import { MediaThumb } from '@/components/MediaThumb';
import { Button, Chip, SearchField } from '@/heroui';
import { countEquipment, Equipment, queryEquipment } from '@/utils/database';
import { formatModTime } from '@/utils/datetime';
import { exportTableToCsv, shareFile, makeExportFileName } from '@/utils/export';
import { buildAttachments, attachmentIndex } from '@/utils/attachment';
import { useSafeRouter } from '@/hooks/useSafeRouter';
const LEVEL_COLORS: Record<string, string> = {
  'Ⅰ': '#C0392B',
  'Ⅱ': '#E67E22',
  'Ⅲ': '#0E5FAF',
};

function levelColor(level: string): string {
  return LEVEL_COLORS[level] ?? '#0E5FAF';
}

interface PositionSummary {
  label: string;
  value: string;
}

function collectPositions(item: Equipment): PositionSummary[] {
  const positions: PositionSummary[] = [];
  if (item.body_location?.trim()) positions.push({ label: '本体位置', value: item.body_location.trim() });
  if (item.operator_location?.trim()) positions.push({ label: '操作机构位置', value: item.operator_location.trim() });
  if (item.power_location?.trim()) positions.push({ label: '供电位置', value: item.power_location.trim() });
  if (item.gas_location?.trim()) positions.push({ label: '气源位置', value: item.gas_location.trim() });
  return positions;
}

function EquipmentCard({
  item,
  index,
  onPress,
  onEdit,
}: {
  item: Equipment;
  index: number;
  onPress: () => void;
  onEdit: () => void;
}) {
  const router = useSafeRouter();
  const positions = collectPositions(item);

  /** 打开附件查看器：图片下标或视频下标 */
  const openAttachment = (imgIndex?: number, vidIndex?: number) => {
    const attachments = buildAttachments(item.images, item.videos);
    if (attachments.length === 0) return;
    const initialIndex =
      vidIndex !== undefined
        ? attachmentIndex(item.images, vidIndex)
        : Math.min(imgIndex ?? 0, Math.max(0, attachments.length - 1));
    router.push('/attachment', { attachments, initialIndex });
  };
  return (
    <Pressable
      onPress={onPress}
      className="bg-surface rounded-xl border border-separator mb-3 overflow-hidden active:opacity-90"
    >
      <View className="px-4 pt-3 pb-2">
        <View className="flex-row items-center justify-between">
          <View className="flex-1 flex-row items-center gap-2 mr-2">
            <View className="bg-accent-soft rounded-md px-2 py-0.5 min-w-[42px] items-center">
              <Text className="text-accent font-bold text-sm">{item.seq}</Text>
            </View>
            <Text className="text-foreground font-semibold text-base flex-shrink" numberOfLines={1}>
              {item.name || '未命名设备'}
            </Text>
          </View>
          {item.level?.trim() ? (
            <Chip size="sm" variant="soft" style={{ backgroundColor: `${levelColor(item.level)}22`, borderColor: levelColor(item.level), borderWidth: 1 }}>
              <Chip.Label style={{ color: levelColor(item.level), fontWeight: '600' }}>{item.level}</Chip.Label>
            </Chip>
          ) : null}
        </View>

        {item.code?.trim() ? (
          <Text className="text-muted text-xs mt-1.5">
            编码：{item.code.trim()}
          </Text>
        ) : null}

        {positions.length > 0 ? (
          <View className="mt-2 gap-1">
            {positions.slice(0, 2).map((p) => (
              <View key={p.label} className="flex-row items-start gap-2">
                <Text className="text-muted text-xs w-[92px] flex-shrink-0">{p.label}</Text>
                <Text className="text-foreground text-xs flex-1" numberOfLines={1}>{p.value}</Text>
              </View>
            ))}
            {positions.length > 2 ? (
              <Text className="text-muted text-xs mt-0.5">等 {positions.length} 项位置信息</Text>
            ) : null}
          </View>
        ) : null}

        {item.remark?.trim() ? (
          <Text className="text-muted text-xs mt-2" numberOfLines={2}>
            备注：{item.remark.trim()}
          </Text>
        ) : null}

        <View className="mt-2">
          <Text className="text-muted text-xs">
            修改时间：{formatModTime(item.updated_at)}
          </Text>
        </View>

        {item.images.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mt-2.5 -mx-1">
            <View className="flex-row gap-1.5 px-1">
              {item.images.slice(0, 4).map((img, i) => (
                <Pressable key={`${item.id}-${i}`} onPress={() => openAttachment(i)} className="active:opacity-70">
                  <MediaThumb uri={img} className="w-14 h-14 rounded-lg bg-background-tertiary" />
                </Pressable>
              ))}
              {item.videos.length > 0 ? (
                <Pressable onPress={() => openAttachment(undefined, 0)} className="active:opacity-70">
                  <View className="w-14 h-14 rounded-lg bg-background-tertiary items-center justify-center">
                    <Ionicons name="videocam" size={22} color={NUCLEAR_BLUE} />
                  </View>
                </Pressable>
              ) : null}
            </View>
          </ScrollView>
        ) : item.videos.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mt-2.5 -mx-1">
            <View className="flex-row gap-1.5 px-1">
              <Pressable onPress={() => openAttachment(undefined, 0)} className="active:opacity-70">
                <View className="w-14 h-14 rounded-lg bg-background-tertiary items-center justify-center">
                  <Ionicons name="videocam" size={22} color={NUCLEAR_BLUE} />
                </View>
              </Pressable>
            </View>
          </ScrollView>
        ) : null}
      </View>

      <View className="flex-row border-t border-separator divide-x divide-separator">
        <Pressable
          onPress={onEdit}
          className="flex-1 flex-row items-center justify-center py-2.5 active:bg-accent-soft"
        >
          <Ionicons name="create-outline" size={16} color={NUCLEAR_BLUE} />
          <Text className="text-accent text-xs font-medium ml-1">快速修改</Text>
        </Pressable>
        <Pressable
          onPress={onPress}
          className="flex-1 flex-row items-center justify-center py-2.5 active:bg-accent-soft"
        >
          <Text className="text-foreground text-xs font-medium">查看详情</Text>
          <Ionicons name="chevron-forward" size={15} color="#8A94A6" style={{ marginLeft: 4 }} />
        </Pressable>
      </View>
    </Pressable>
  );
}

export default function HomePage() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<Equipment[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [codeFilter, setCodeFilter] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ processed: number; total: number } | null>(null);

  // 编码首位数字标签（固定 0/1/2/9，对应核电设备编码体系）
  const CODE_TABS = ['0', '1', '2', '9'] as const;

  // 默认视图只显示最近一个月内修改过的设备（其余仅在搜索/筛选后显示）
  const RECENT_DAYS = 30;
  const recentCutoffStr = useMemo(() => {
    const d = new Date(Date.now() - RECENT_DAYS * 24 * 3600 * 1000);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }, []);

  // 搜索词防抖：台账可能有 20 万条以上，每次按键都跑一次模糊查询会把 UI 拖死
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedKeyword(keyword.trim()), 300);
    return () => clearTimeout(t);
  }, [keyword]);

  const isSearching = Boolean(debouncedKeyword) || Boolean(codeFilter);
  const totalRef = useRef(0);
  const [totalCount, setTotalCount] = useState(0);

  const load = useCallback(async () => {
    try {
      // 过滤和排序都放在 SQL 侧，并且限制返回条数：
      // 旧实现 queryEquipment() 无上限，会把整张台账（含图片/视频 JSON）读进内存，数据量大时首页长时间卡住。
      const list = await queryEquipment({
        keyword: debouncedKeyword || undefined,
        codeFirstChar: codeFilter || undefined,
        updatedAfter: isSearching ? undefined : recentCutoffStr,
        limit: 500,
      });
      setItems(list);
      // 台账总条数只需统计一次（顺序执行，避免同一连接上并发查询互相阻塞）
      if (totalRef.current === 0) {
        const c = await countEquipment();
        totalRef.current = c;
        setTotalCount(c);
      }
    } catch (e) {
      console.warn('[home] load failed', e);
      Toast.show({ type: 'error', text1: '加载失败，请下拉重试', position: 'bottom' });
    } finally {
      setLoading(false);
    }
  }, [debouncedKeyword, codeFilter, isSearching, recentCutoffStr]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // 过滤已在 SQL 侧完成，这里不再做全量 JS 过滤
  const filtered = items;

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const handleExport = useCallback(async () => {
    if (exporting) return;
    if (filtered.length === 0) {
      Toast.show({ type: 'error', text1: '没有可导出的数据', position: 'bottom' });
      return;
    }
    setExporting(true);
    setExportProgress({ processed: 0, total: filtered.length });
    try {
      const headers = ['序号', '编码', '名称', '本体位置', '操作机构位置', '供电位置', '气源位置', '分级', '备注'];
      const rows = filtered.map((item) => [
        item.seq ?? '',
        item.code,
        item.name ?? '',
        item.body_location ?? '',
        item.operator_location ?? '',
        item.power_location ?? '',
        item.gas_location ?? '',
        item.level ?? '',
        item.remark ?? '',
      ]);
      const uri = await exportTableToCsv({
        headers,
        rows,
        fileName: makeExportFileName('EQS设备台账', 'csv'),
        onProgress: (p) => setExportProgress(p),
      });
      await shareFile(uri, 'text/csv', '导出 CSV');
      Toast.show({
        type: 'success',
        text1: `导出成功：共 ${filtered.length} 条数据`,
        text2: '已通过系统分享保存为 CSV 文件',
        position: 'bottom',
      });
    } catch (e) {
      Toast.show({ type: 'error', text1: '导出失败', text2: e instanceof Error ? e.message : '未知错误', position: 'bottom' });
    } finally {
      setExporting(false);
      setExportProgress(null);
    }
  }, [filtered, exporting]);

  return (
    <Screen
      statusBarStyle="light"
      safeAreaEdges={['left', 'right', 'bottom']}
      // 列表上方是固定 Header、搜索框不在列表里，不需要 KeyboardAware 包装：
      // 关掉后 FlatList 保持原生组件，避免 Animated 包装 + 额外布局监听放大虚拟化抖动。
      keyboardAware={false}
    >
      {/* 顶部核电蓝 Header（沉浸式，背景延伸到状态栏） */}
      <View
        className="bg-[#0E5FAF] px-4 pb-4 rounded-b-2xl"
        style={{ paddingTop: insets.top + 12 }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center gap-2">
            <Ionicons name="nuclear" size={22} color="#FFFFFF" />
            <Text className="text-white text-xl font-bold">EQS</Text>
            <Text className="text-white/70 text-[11px] mt-1">v{Constants.expoConfig?.version ?? ''}</Text>
          </View>
          <View className="flex-row items-center gap-3">
            <Pressable onPress={() => router.push('/backup', { scope: 'eql' })} className="p-1.5 active:opacity-70">
              <Ionicons name="folder-open-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable onPress={handleExport} className="p-1.5 active:opacity-70">
              <Ionicons name="cloud-download-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable onPress={() => router.push('/import')} className="p-1.5 active:opacity-70">
              <Ionicons name="cloud-upload-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable onPress={() => router.push('/scan')} className="p-1.5 active:opacity-70">
              <Ionicons name="scan-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable onPress={() => router.push('/edit')} className="p-1.5 active:opacity-70">
              <Ionicons name="add-circle" size={24} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>
        <View className="mt-3">
          <SearchField value={keyword} onChange={setKeyword}>
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input placeholder="搜索编码 / 名称 / 位置 / 备注（支持 * ? 通配符）" />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
        </View>
      </View>

      {/* 编码首位数字筛选：0 / 1 / 2 / 9 */}
      <View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="mt-3 px-4"
          contentContainerStyle={{ gap: 8 }}
        >
          <Chip
            variant={codeFilter === '' ? 'primary' : 'soft'}
            onPress={() => setCodeFilter('')}
          >
            <Chip.Label>全部</Chip.Label>
          </Chip>
          {CODE_TABS.map((d) => (
            <Chip
              key={d}
              variant={codeFilter === d ? 'primary' : 'soft'}
              onPress={() => setCodeFilter(codeFilter === d ? '' : d)}
            >
              <Chip.Label>{d}</Chip.Label>
            </Chip>
          ))}
        </ScrollView>
      </View>

      {/* 统计 */}
      <View className="px-4 pt-3 pb-1">
        {exporting && exportProgress ? (
          <View className="mb-1.5">
            <View className="h-1.5 rounded-full bg-background-tertiary overflow-hidden">
              <View
                className="h-full rounded-full bg-accent"
                style={{ width: `${exportProgress.total > 0 ? Math.min(100, (exportProgress.processed / exportProgress.total) * 100) : 0}%` }}
              />
            </View>
            <Text className="text-muted text-xs mt-1.5">
              正在导出…（{Math.min(exportProgress.processed, exportProgress.total)} / {exportProgress.total} 条）
            </Text>
          </View>
        ) : null}
        <Text className="text-muted text-xs">
          {loading
            ? '加载中…'
            : keyword || codeFilter
              ? `共 ${filtered.length} 条记录${filtered.length >= 500 ? '（仅显示前 500 条，请细化关键词）' : ''}`
              : `最近${RECENT_DAYS}天修改 ${filtered.length} 条 · 台账共 ${totalCount} 条`}
        </Text>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => String(item.id)}
        renderItem={({ item, index }) => (
          <EquipmentCard
            item={item}
            index={index}
            onPress={() => router.push('/detail', { id: item.id })}
            onEdit={() => router.push('/edit', { id: item.id })}
          />
        )}
        contentContainerStyle={{ padding: 16, paddingTop: 8 }}
        // 虚拟化参数：只控制渲染批次与缓存窗口，不再使用 removeClippedSubviews。
        // v23 为压 Bitmap 堆加上的 removeClippedSubviews 正是「上下滑动重影 + 列表不停跳动」的根因：
        // Android 会把滚出屏幕的行整棵从原生视图树里摘掉（行内还嵌着横向 ScrollView 和图片），
        // 回滚时再挂回去，重挂瞬间会先画空白或上一行残影，看起来就是顶部条目内容反复闪烁重影；
        // 摘挂同时扰动列表测量，内容跟着上下跳。改由窗口大小与批次控制内存。
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        updateCellsBatchingPeriod={50}
        windowSize={7}
        removeClippedSubviews={false}
        // Screen 已按 keyboardAware={false} 关闭键盘避让包装，这里自行声明键盘行为
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={NUCLEAR_BLUE} />}
        ListEmptyComponent={
          <View className="items-center py-20 px-8">
            <Ionicons name="albums-outline" size={56} color="#C3CBD9" />
            <Text className="text-foreground font-medium mt-4 text-base">
              {keyword || codeFilter ? '没有匹配的记录' : '最近30天暂无修改记录'}
            </Text>
            <Text className="text-muted text-sm mt-1 text-center">
              {keyword || codeFilter
                ? '请调整搜索关键词或筛选条件'
                : '搜索编码 / 名称 / 位置，或选择编码筛选，可查看全部台账设备'}
            </Text>
            {!keyword && !codeFilter ? (
              <View className="flex-row gap-3 mt-5">
                <Button size="md" onPress={() => router.push('/edit')}>
                  <Button.Label>新增设备</Button.Label>
                </Button>
                <Button size="md" variant="outline" onPress={() => router.push('/import')}>
                  <Button.Label>导入清单</Button.Label>
                </Button>
              </View>
            ) : null}
          </View>
        }
      />
    </Screen>
  );
}
