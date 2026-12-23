import { useCallback, useMemo, useState } from 'react';
import { View, Text, FlatList, Pressable, ScrollView, RefreshControl } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import Toast from 'react-native-toast-message';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/Screen';
import { NUCLEAR_BLUE } from '@/components/NuclearHeader';
import { MediaThumb } from '@/components/MediaThumb';
import { Button, Chip, SearchField } from '@/heroui';
import { MprRecord, queryMpr } from '@/utils/mpr-database';
import { formatModTime } from '@/utils/datetime';
import { matchesKeyword } from '@/utils/search';
import { exportTableToCsv, shareFile, makeExportFileName } from '@/utils/export';
import { buildAttachments, attachmentIndex } from '@/utils/attachment';
import { useSafeRouter } from '@/hooks/useSafeRouter';

const ALARM_COLOR = '#D64541';

function MprCard({
  item,
  index,
  onPress,
  onEdit,
}: {
  item: MprRecord;
  index: number;
  onPress: () => void;
  onEdit: () => void;
}) {
  const router = useSafeRouter();
  const hasAlarm = Boolean(item.alarm?.trim());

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
              {item.name || '未命名记录'}
            </Text>
          </View>
          {hasAlarm ? (
            <Chip size="sm" variant="soft" style={{ backgroundColor: `${ALARM_COLOR}22`, borderColor: ALARM_COLOR, borderWidth: 1 }}>
              <Chip.Label style={{ color: ALARM_COLOR, fontWeight: '600' }}>报警</Chip.Label>
            </Chip>
          ) : null}
        </View>

        {item.code?.trim() ? (
          <Text className="text-muted text-xs mt-1.5">
            编码：{item.code.trim()}
          </Text>
        ) : null}

        <View className="mt-2 gap-1">
          {item.range?.trim() ? (
            <View className="flex-row items-start gap-2">
              <Text className="text-muted text-xs w-[64px] flex-shrink-0">范围</Text>
              <Text className="text-foreground text-xs flex-1" numberOfLines={1}>{item.range.trim()}</Text>
            </View>
          ) : null}
          {item.set_value?.trim() ? (
            <View className="flex-row items-start gap-2">
              <Text className="text-muted text-xs w-[64px] flex-shrink-0">定值</Text>
              <Text className="text-foreground text-xs flex-1" numberOfLines={1}>{item.set_value.trim()}</Text>
            </View>
          ) : null}
          {hasAlarm ? (
            <View className="flex-row items-start gap-2">
              <Text className="text-muted text-xs w-[64px] flex-shrink-0">报警</Text>
              <Text className="text-foreground text-xs flex-1" numberOfLines={1}>{item.alarm.trim()}</Text>
            </View>
          ) : null}
        </View>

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

export default function MprPage() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<MprRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [alarmFilter, setAlarmFilter] = useState<'all' | 'has' | 'none'>('all');
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ processed: number; total: number } | null>(null);

  const load = useCallback(async () => {
    const list = await queryMpr();
    setItems(list);
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const filtered = useMemo(() => {
    const kw = keyword.trim();
    return items.filter((item) => {
      if (alarmFilter === 'has' && !item.alarm?.trim()) return false;
      if (alarmFilter === 'none' && item.alarm?.trim()) return false;
      if (!kw) return true;
      return matchesKeyword(
        [item.code, item.name, item.range, item.set_value, item.alarm, item.remark],
        kw,
      );
    });
  }, [items, keyword, alarmFilter]);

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
      const headers = ['序号', '编码', '名称', '范围', '定值', '报警', '备注'];
      const rows = filtered.map((item) => [
        item.seq ?? '',
        item.code,
        item.name ?? '',
        item.range ?? '',
        item.set_value ?? '',
        item.alarm ?? '',
        item.remark ?? '',
      ]);
      const uri = await exportTableToCsv({
        headers,
        rows,
        fileName: makeExportFileName('PMS台账', 'csv'),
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
    <Screen statusBarStyle="light" safeAreaEdges={['left', 'right', 'bottom']}>
      {/* 顶部核电蓝 Header（沉浸式，背景延伸到状态栏） */}
      <View
        className="bg-[#0E5FAF] px-4 pb-4 rounded-b-2xl"
        style={{ paddingTop: insets.top + 12 }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center gap-2">
            <Ionicons name="pulse" size={22} color="#FFFFFF" />
            <Text className="text-white text-xl font-bold">PMS</Text>
          </View>
          <View className="flex-row items-center gap-3">
            <Pressable onPress={() => router.push('/backup', { scope: 'mpr' })} className="p-1.5 active:opacity-70">
              <Ionicons name="folder-open-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable onPress={handleExport} className="p-1.5 active:opacity-70">
              <Ionicons name="cloud-download-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable onPress={() => router.push('/import', { type: 'mpr' })} className="p-1.5 active:opacity-70">
              <Ionicons name="cloud-upload-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable onPress={() => router.push('/scan', { type: 'mpr' })} className="p-1.5 active:opacity-70">
              <Ionicons name="scan-outline" size={22} color="#FFFFFF" />
            </Pressable>
            <Pressable onPress={() => router.push('/edit', { type: 'mpr' })} className="p-1.5 active:opacity-70">
              <Ionicons name="add-circle" size={24} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>
        <View className="mt-3">
          <SearchField value={keyword} onChange={setKeyword}>
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input placeholder="搜索编码 / 名称 / 范围 / 定值 / 报警 / 备注（支持 * ? 通配符）" />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
        </View>
      </View>

      {/* 报警筛选 */}
      <View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="mt-3 px-4"
          contentContainerStyle={{ gap: 8 }}
        >
        <Chip variant={alarmFilter === 'all' ? 'primary' : 'soft'} onPress={() => setAlarmFilter('all')}>
          <Chip.Label>全部</Chip.Label>
        </Chip>
        <Chip variant={alarmFilter === 'has' ? 'primary' : 'soft'} onPress={() => setAlarmFilter(alarmFilter === 'has' ? 'all' : 'has')}>
          <Chip.Label>有报警</Chip.Label>
        </Chip>
        <Chip variant={alarmFilter === 'none' ? 'primary' : 'soft'} onPress={() => setAlarmFilter(alarmFilter === 'none' ? 'all' : 'none')}>
          <Chip.Label>无报警</Chip.Label>
        </Chip>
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
          {loading ? '加载中…' : `共 ${filtered.length} 条记录`}
        </Text>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => String(item.id)}
        renderItem={({ item, index }) => (
          <MprCard
            item={item}
            index={index}
            onPress={() => router.push('/detail', { id: item.id, type: 'mpr' })}
            onEdit={() => router.push('/edit', { id: item.id, type: 'mpr' })}
          />
        )}
        contentContainerStyle={{ padding: 16, paddingTop: 8 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={NUCLEAR_BLUE} />}
        ListEmptyComponent={
          <View className="items-center py-20 px-8">
            <Ionicons name="pulse-outline" size={56} color="#C3CBD9" />
            <Text className="text-foreground font-medium mt-4 text-base">
              {keyword || alarmFilter !== 'all' ? '没有匹配的记录' : '暂无 PMS 数据'}
            </Text>
            <Text className="text-muted text-sm mt-1 text-center">
              {keyword || alarmFilter !== 'all'
                ? '请调整搜索关键词或筛选条件'
                : '点击右上角 + 新增，或导入 PMS 清单'}
            </Text>
            {!keyword && alarmFilter === 'all' ? (
              <View className="flex-row gap-3 mt-5">
                <Button size="md" onPress={() => router.push('/edit', { type: 'mpr' })}>
                  <Button.Label>新增记录</Button.Label>
                </Button>
                <Button size="md" variant="outline" onPress={() => router.push('/import', { type: 'mpr' })}>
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
