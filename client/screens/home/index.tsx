import { useCallback, useMemo, useState } from 'react';
import { View, Text, FlatList, Pressable, ScrollView, RefreshControl } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import Toast from 'react-native-toast-message';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/Screen';
import { NUCLEAR_BLUE } from '@/components/NuclearHeader';
import { Button, Chip, SearchField } from '@/heroui';
import { Equipment, queryEquipment, getAllLevels } from '@/utils/database';
import { matchesKeyword } from '@/utils/search';
import { exportTableToExcel, shareFile, makeExportFileName } from '@/utils/export';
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
  const positions = collectPositions(item);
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

        {item.images.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mt-2.5 -mx-1">
            <View className="flex-row gap-1.5 px-1">
              {item.images.slice(0, 4).map((img, i) => (
                <Image
                  key={`${item.id}-${i}`}
                  source={img}
                  className="w-14 h-14 rounded-lg bg-background-tertiary"
                  contentFit="cover"
                />
              ))}
              {item.videos.length > 0 ? (
                <View className="w-14 h-14 rounded-lg bg-background-tertiary items-center justify-center">
                  <Ionicons name="videocam" size={22} color={NUCLEAR_BLUE} />
                </View>
              ) : null}
            </View>
          </ScrollView>
        ) : item.videos.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mt-2.5 -mx-1">
            <View className="flex-row gap-1.5 px-1">
              <View className="w-14 h-14 rounded-lg bg-background-tertiary items-center justify-center">
                <Ionicons name="videocam" size={22} color={NUCLEAR_BLUE} />
              </View>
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
  const [levelFilter, setLevelFilter] = useState('');
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    const list = await queryEquipment();
    setItems(list);
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const levels = useMemo(() => getAllLevels(items), [items]);

  const filtered = useMemo(() => {
    const kw = keyword.trim();
    return items.filter((item) => {
      if (levelFilter && item.level?.trim() !== levelFilter) return false;
      if (!kw) return true;
      return matchesKeyword(
        [item.code, item.name, item.remark, item.body_location, item.operator_location, item.power_location, item.gas_location],
        kw,
      );
    });
  }, [items, keyword, levelFilter]);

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
    Toast.show({ type: 'info', text1: `正在生成 Excel（${filtered.length} 条）…`, position: 'bottom' });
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
      const uri = await exportTableToExcel({
        sheetName: 'EQS设备台账',
        headers,
        rows,
        fileName: makeExportFileName('EQS设备台账'),
      });
      await shareFile(uri);
    } catch (e) {
      Toast.show({ type: 'error', text1: '导出失败', text2: e instanceof Error ? e.message : '未知错误', position: 'bottom' });
    } finally {
      setExporting(false);
    }
  }, [filtered, exporting]);

  return (
    <Screen statusBarStyle="light" safeAreaEdges={['left', 'right', 'bottom']}>
      {/* 顶部核电蓝 Header（沉浸式，背景延伸到状态栏） */}
      <View
        className="bg-[#0E5FAF] px-4 pb-4 rounded-b-2xl"
        style={{ paddingTop: insets.top + 12 }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center gap-2">
            <Ionicons name="nuclear" size={22} color="#FFFFFF" />
            <Text className="text-white text-xl font-bold">EQS</Text>
          </View>
          <View className="flex-row items-center gap-3">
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
              <SearchField.Input placeholder="搜索编码 / 名称 / 位置 / 备注（支持 * 通配符）" />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
        </View>
      </View>

      {/* 分级筛选 */}
      {levels.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="mt-3 px-4"
          contentContainerStyle={{ gap: 8 }}
        >
          <Chip
            variant={levelFilter === '' ? 'primary' : 'soft'}
            onPress={() => setLevelFilter('')}
          >
            <Chip.Label>全部</Chip.Label>
          </Chip>
          {levels.map((lv) => (
            <Chip
              key={lv}
              variant={levelFilter === lv ? 'primary' : 'soft'}
              onPress={() => setLevelFilter(levelFilter === lv ? '' : lv)}
            >
              <Chip.Label>{lv}</Chip.Label>
            </Chip>
          ))}
        </ScrollView>
      ) : null}

      {/* 统计 */}
      <View className="px-4 pt-3 pb-1">
        <Text className="text-muted text-xs">
          {loading ? '加载中…' : `共 ${filtered.length} 条记录`}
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
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={NUCLEAR_BLUE} />}
        ListEmptyComponent={
          <View className="items-center py-20 px-8">
            <Ionicons name="albums-outline" size={56} color="#C3CBD9" />
            <Text className="text-foreground font-medium mt-4 text-base">
              {keyword || levelFilter ? '没有匹配的记录' : '暂无设备数据'}
            </Text>
            <Text className="text-muted text-sm mt-1 text-center">
              {keyword || levelFilter
                ? '请调整搜索关键词或筛选条件'
                : '点击右上角 + 新增，或导入设备清单'}
            </Text>
            {!keyword && !levelFilter ? (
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
