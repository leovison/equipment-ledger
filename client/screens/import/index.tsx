import { useCallback, useState } from 'react';
import { View, Text, ScrollView, Pressable, ActivityIndicator } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/Screen';
import { NuclearHeader } from '@/components/NuclearHeader';
import { Button, Chip } from '@/heroui';
import {
  parseImportFile,
  ParsedImportResult,
  parseMprImportFile,
  ParsedMprImportResult,
  findDuplicateGroups,
  dedupeByChoice,
  DuplicateGroup,
} from '@/utils/import';
import { ParseProgress } from '@/utils/spreadsheet';
import { importEquipmentBatch, EquipmentInput, ImportUpdateMode } from '@/utils/database';
import { importMprBatch, MprInput } from '@/utils/mpr-database';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';

type RecordType = 'equipment' | 'mpr';

/** 进度：解析阶段（识别数据量）或导入阶段（写入数据库） */
type ImportPhaseProgress =
  | { phase: 'parsing'; parsed: number; total: number }
  | { phase: 'importing'; processed: number; total: number };

/** 清单行（EQS/MPR 通用展示形状） */
type ImportItem = EquipmentInput | MprInput;

/** 汇总一行用于重复对比展示：返回主标题与明细 */
function itemDisplay(item: unknown, isMpr: boolean): { title: string; detail: string } {
  const it = item as Record<string, unknown>;
  const safe = (v: unknown) => String(v ?? '').trim();
  const title = safe(it.name) || '（无名称）';
  const parts: string[] = [];
  if (isMpr) {
    if (safe(it.range)) parts.push(`范围 ${safe(it.range)}`);
    if (safe(it.set_value)) parts.push(`定值 ${safe(it.set_value)}`);
    if (safe(it.alarm)) parts.push(`报警 ${safe(it.alarm)}`);
    if (safe(it.remark)) parts.push(`备注 ${safe(it.remark)}`);
  } else {
    const locs = [it.body_location, it.operator_location, it.power_location, it.gas_location]
      .map((v) => safe(v))
      .filter(Boolean);
    if (locs.length) parts.push(`位置 ${locs.join(' / ')}`);
    if (safe(it.level)) parts.push(`分级 ${safe(it.level)}`);
    if (safe(it.remark)) parts.push(`备注 ${safe(it.remark)}`);
  }
  return { title, detail: parts.join('；') || '（无其他字段）' };
}

/** 去重后实际导入条数 = 总条数 - Σ(每组重复条数 - 1) */
function importCountAfterDedupe(groups: DuplicateGroup<ImportItem>[], total: number): number {
  return total - groups.reduce((acc, g) => acc + g.rows.length - 1, 0);
}

export default function ImportPage() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ type?: string }>();
  const type: RecordType = params.type === 'mpr' ? 'mpr' : 'equipment';
  const isMpr = type === 'mpr';

  const [picking, setPicking] = useState(false);
  const [importing, setImporting] = useState(false);
  const [parsed, setParsed] = useState<ParsedImportResult | ParsedMprImportResult | null>(null);
  const [progress, setProgress] = useState<ImportPhaseProgress | null>(null);
  // 重复编码分组与每组保留的行下标（code → 保留行在 items 中的下标）
  const [dupeGroups, setDupeGroups] = useState<DuplicateGroup<ImportItem>[] | null>(null);
  const [keptIdx, setKeptIdx] = useState<Record<string, number>>({});
  // 更新模式：overwrite=覆盖更新（默认，保持原有行为）；append=增量更新（原值基础上换行合并）
  const [importMode, setImportMode] = useState<ImportUpdateMode>('overwrite');

  /** 执行导入（items 为最终写入数据库的清单） */
  const runImport = useCallback(
    async (items: ImportItem[]) => {
      setImporting(true);
      setProgress({ phase: 'importing', processed: 0, total: items.length });
      try {
        const onProgress = (p: { processed: number; total: number }) =>
          setProgress({ phase: 'importing', processed: p.processed, total: p.total });
        const result = isMpr
          ? await importMprBatch(items as MprInput[], onProgress, importMode)
          : await importEquipmentBatch(items as EquipmentInput[], onProgress, importMode);
        Toast.show({
          type: 'success',
          text1: `导入完成：新增 ${result.added}，更新 ${result.updated}，跳过 ${result.skipped}`,
          text2: importMode === 'append' ? '已按增量更新合并' : '已按覆盖更新写入',
          position: 'bottom',
        });
        setParsed(null);
        setProgress(null);
        router.back();
      } catch (e) {
        Toast.show({
          type: 'error',
          text1: '导入失败',
          text2: e instanceof Error ? e.message : '未知错误',
          position: 'bottom',
        });
      } finally {
        setImporting(false);
      }
    },
    [isMpr, router, importMode],
  );

  /** 选择文件并解析 */
  const pickFile = useCallback(async () => {
    setPicking(true);
    setProgress(null);
    setDupeGroups(null);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: [
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/vnd.ms-excel',
          'text/csv',
          'text/comma-separated-values',
          'text/plain',
          // 部分 Android 文件管理器/网盘下载的文件 MIME 为 octet-stream，需兜底允许选择
          'application/octet-stream',
        ],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled || result.assets.length === 0) return;
      const asset = result.assets[0];
      const onParseProgress = (p: ParseProgress) => {
        setProgress({ phase: 'parsing', parsed: p.parsed, total: p.total });
      };
      try {
        const res = isMpr
          ? await parseMprImportFile(asset.uri, asset.name ?? '清单.xlsx', onParseProgress)
          : await parseImportFile(asset.uri, asset.name ?? '清单.xlsx', onParseProgress);
        setProgress(null);
        if (res.items.length === 0) {
          Toast.show({
            type: 'error',
            text1: '未能识别数据',
            text2: '请确认表头包含必填的“编码”字段，且第 2 行起有数据内容',
            position: 'bottom',
          });
          return;
        }
        // 检查清单内重复编码：有重复则进入"选择保留哪一条"界面，不中断导入
        const groups = findDuplicateGroups(res.items as ImportItem[]);
        if (groups.length > 0) {
          const initial: Record<string, number> = {};
          groups.forEach((g) => {
            initial[g.code] = g.rows[0].index; // 默认保留每组第一条
          });
          setKeptIdx(initial);
          setDupeGroups(groups);
        }
        setParsed(res);
        Toast.show({
          type: groups.length > 0 ? 'info' : 'success',
          text1: groups.length > 0 ? `发现 ${groups.length} 组重复编码` : `解析完成：识别 ${res.items.length} 条记录`,
          text2:
            groups.length > 0
              ? '请为每组选择要保留的一条，其余将不导入'
              : res.totalRows > 0
                ? `共 ${res.totalRows} 行数据`
                : undefined,
          position: 'bottom',
        });
      } catch (e) {
        setProgress(null);
        Toast.show({
          type: 'error',
          text1: '文件解析失败',
          text2: e instanceof Error ? e.message : '未知错误',
          position: 'bottom',
        });
      }
    } catch (e) {
      setProgress(null);
      Toast.show({
        type: 'error',
        text1: '选择文件失败',
        text2: e instanceof Error ? e.message : '未知错误',
        position: 'bottom',
      });
    } finally {
      setPicking(false);
    }
  }, [isMpr]);

  /** 直接导入（无重复或用户已处理） */
  const doImport = useCallback(async () => {
    if (!parsed || parsed.items.length === 0) return;
    await runImport(parsed.items as ImportItem[]);
  }, [parsed, runImport]);

  /** 用户在重复对比列表中选择完成后：去重并导入 */
  const confirmDupe = useCallback(async () => {
    if (!parsed) return;
    const deduped = dedupeByChoice(parsed.items as ImportItem[], new Map(Object.entries(keptIdx)));
    setDupeGroups(null);
    setParsed({ ...parsed, items: deduped });
    await runImport(deduped);
  }, [parsed, keptIdx, runImport]);

  /** 选择某组保留的行 */
  const selectKept = useCallback((code: string, index: number) => {
    setKeptIdx((prev) => ({ ...prev, [code]: index }));
  }, []);

  const previewRows = (parsed?.items.slice(0, 8) ?? []) as unknown as Record<string, unknown>[];
  const dupeTotal = dupeGroups ? importCountAfterDedupe(dupeGroups, parsed?.items.length ?? 0) : 0;

  return (
    <Screen statusBarStyle="light" safeAreaEdges={['left', 'right']}>
      <NuclearHeader title={isMpr ? '导入 PMS 清单' : '导入设备清单'} onBack={() => router.back()} />

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 120 }}>
        <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
          <Text className="text-foreground font-semibold mb-1">清单导入</Text>
          <Text className="text-muted text-sm leading-5">
            {isMpr
              ? '支持 Excel（.xlsx / .xls）或 CSV 文件。表头只需包含“编码”列（必填），其他字段（名称、范围、定值、报警、备注）有则导入，缺少不影响，多余列自动忽略。'
              : '支持 Excel（.xlsx / .xls）或 CSV 文件。表头只需包含“编码”列（必填），其他字段（名称、位置、分级、备注）有则导入，缺少不影响，多余列自动忽略。'}
          </Text>
          <Text className="text-muted text-xs leading-5 mt-2">
            相同编码的记录按下方选择的更新模式处理；新编码自动新增；清单内重复编码可选择保留哪一条。
          </Text>

          {/* 更新模式选择 */}
          <View className="mt-4">
            <Text className="text-foreground font-semibold text-sm mb-2">更新模式</Text>
            <Pressable
              className={`flex-row items-start rounded-lg border px-3 py-2.5 mb-2 ${importMode === 'append' ? 'border-accent bg-accent/10' : 'border-separator bg-background'}`}
              onPress={() => setImportMode('append')}
            >
              <Ionicons
                name={importMode === 'append' ? 'radio-button-on' : 'radio-button-off'}
                size={18}
                color={importMode === 'append' ? '#2F6FED' : '#94A3B8'}
                style={{ marginTop: 2, marginRight: 8 }}
              />
              <View className="flex-1">
                <Text className={`text-foreground text-sm ${importMode === 'append' ? 'font-semibold' : ''}`}>增量更新</Text>
                <Text className="text-muted text-xs mt-0.5 leading-4">
                  原字段有数据时保留原数据，新增信息换行添加在原数据之后；原字段无数据时直接添加。
                </Text>
              </View>
            </Pressable>
            <Pressable
              className={`flex-row items-start rounded-lg border px-3 py-2.5 ${importMode === 'overwrite' ? 'border-accent bg-accent/10' : 'border-separator bg-background'}`}
              onPress={() => setImportMode('overwrite')}
            >
              <Ionicons
                name={importMode === 'overwrite' ? 'radio-button-on' : 'radio-button-off'}
                size={18}
                color={importMode === 'overwrite' ? '#2F6FED' : '#94A3B8'}
                style={{ marginTop: 2, marginRight: 8 }}
              />
              <View className="flex-1">
                <Text className={`text-foreground text-sm ${importMode === 'overwrite' ? 'font-semibold' : ''}`}>覆盖更新</Text>
                <Text className="text-muted text-xs mt-0.5 leading-4">
                  清单中存在的字段直接用新数据覆盖；清单中缺失的字段保留原数据。
                </Text>
              </View>
            </Pressable>
          </View>

          <Button
            size="md"
            className="mt-4"
            onPress={pickFile}
            isDisabled={picking || importing}
          >
            <Ionicons name="document-attach-outline" size={18} color="#FFFFFF" />
            <Button.Label>
              {picking
                ? (progress?.phase === 'parsing'
                    ? `识别中… ${progress.total > 0 ? `${Math.min(progress.parsed, progress.total)}/${progress.total} 行` : ''}`
                    : '请选择文件…')
                : parsed ? '重新选择文件' : '选择清单文件'}
            </Button.Label>
          </Button>
          {progress?.phase === 'parsing' ? (
            <View className="mt-3">
              <View className="h-1.5 rounded-full bg-background-tertiary overflow-hidden">
                <View
                  className="h-full rounded-full bg-accent"
                  style={{ width: `${progress.total > 0 ? Math.min(100, (progress.parsed / progress.total) * 100) : 0}%` }}
                />
              </View>
              <Text className="text-muted text-xs mt-1.5">
                正在识别清单数据，请稍候…（已解析 {Math.min(progress.parsed, progress.total)} / {progress.total} 行）
              </Text>
            </View>
          ) : null}
        </View>

        {/* 重复编码对比选择界面 */}
        {dupeGroups && parsed ? (
          <View className="mb-4">
            <View className="bg-surface rounded-xl border border-separator p-4 mb-3">
              <Text className="text-foreground font-semibold mb-1">发现 {dupeGroups.length} 组重复编码</Text>
              <Text className="text-muted text-sm leading-5">
                共 {parsed.items.length} 条记录，其中 {dupeGroups.reduce((acc, g) => acc + g.rows.length, 0)} 条编码重复。
                请为每组选择要保留的一条数据，其余将不导入；选择后点击底部“保留所选并导入”。
              </Text>
            </View>
            {dupeGroups.map((g) => {
              const kept = keptIdx[g.code] ?? g.rows[0].index;
              return (
                <View key={g.code} className="bg-surface rounded-xl border border-separator p-3 mb-3">
                  <View className="flex-row items-center justify-between mb-2">
                    <Text className="text-foreground font-semibold text-sm">{g.code}</Text>
                    <Chip size="sm" variant="soft" color="warning">
                      <Chip.Label>重复 {g.rows.length} 条</Chip.Label>
                    </Chip>
                  </View>
                  {g.rows.map((row) => {
                    const selected = kept === row.index;
                    const display = itemDisplay(row.item, isMpr);
                    return (
                      <Pressable
                        key={row.index}
                        className={`rounded-lg border px-3 py-2 mb-2 ${selected ? 'border-accent bg-accent/10' : 'border-separator bg-background'}`}
                        onPress={() => selectKept(g.code, row.index)}
                      >
                        <View className="flex-row items-start">
                          <Ionicons
                            name={selected ? 'radio-button-on' : 'radio-button-off'}
                            size={18}
                            color={selected ? '#2F6FED' : '#94A3B8'}
                            style={{ marginTop: 2, marginRight: 8 }}
                          />
                          <View className="flex-1">
                            <Text className={`text-foreground text-sm ${selected ? 'font-semibold' : ''}`} numberOfLines={1}>
                              第 {row.index + 2} 行 · {display.title}
                            </Text>
                            <Text className="text-muted text-xs mt-0.5" numberOfLines={2}>
                              {display.detail}
                            </Text>
                          </View>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              );
            })}
          </View>
        ) : null}

        {/* 普通解析预览（无重复时显示） */}
        {parsed && !dupeGroups ? (
          <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
            <View className="flex-row items-center justify-between mb-2">
              <Text className="text-foreground font-semibold">解析预览</Text>
              <Chip size="sm" variant="soft" color="accent">
                <Chip.Label>{parsed.items.length} 条有效</Chip.Label>
              </Chip>
            </View>
            <Text className="text-muted text-xs mb-3">
              文件：{parsed.fileName}（共 {parsed.totalRows} 行数据）
            </Text>
            <View className="rounded-lg overflow-hidden border border-separator">
              <View className="bg-accent px-3 py-2">
                <Text className="text-white text-xs font-semibold">
                  {isMpr ? '编码 / 名称 / 范围 / 定值 / 报警' : '编码 / 名称 / 分级 / 备注'}
                </Text>
              </View>
              {previewRows.map((row, i) => {
                const r = row as Record<string, unknown>;
                const safe = (v: unknown) => String(v ?? '').trim();
                return (
                  <View key={i} className={`px-3 py-2 ${i % 2 === 0 ? 'bg-background' : 'bg-background-tertiary'}`}>
                    <Text className="text-foreground text-xs" numberOfLines={1}>
                      {safe(r.code) || '（无编码）'} · {safe(r.name) || '（无名称）'}
                      {isMpr
                        ? (safe(r.set_value) ? ` · 定值 ${safe(r.set_value)}` : '')
                        : (safe(r.level) ? ` · ${safe(r.level)}` : '')}
                    </Text>
                    {isMpr && safe(r.alarm) ? (
                      <Text className="text-muted text-[11px] mt-0.5" numberOfLines={1}>报警：{safe(r.alarm)}</Text>
                    ) : null}
                    {!isMpr && safe(r.remark) ? (
                      <Text className="text-muted text-[11px] mt-0.5" numberOfLines={1}>{safe(r.remark)}</Text>
                    ) : null}
                  </View>
                );
              })}
              {parsed.items.length > previewRows.length ? (
                <View className="px-3 py-2 bg-background">
                  <Text className="text-muted text-xs">… 还有 {parsed.items.length - previewRows.length} 条</Text>
                </View>
              ) : null}
            </View>
          </View>
        ) : null}
      </ScrollView>

      {/* 底部操作栏：重复选择时展示"保留所选并导入"，否则展示普通导入 */}
      {parsed ? (
        <View
          className="absolute bottom-0 left-0 right-0 bg-surface/95 border-t border-separator px-4 py-3 flex-row gap-3"
          style={{ paddingBottom: insets.bottom + 8 }}
        >
          <Button
            variant="outline"
            size="md"
            className="flex-1"
            onPress={() => {
              setDupeGroups(null);
              setParsed(null);
            }}
            isDisabled={importing}
          >
            <Button.Label>取消</Button.Label>
          </Button>
          {dupeGroups ? (
            <Button
              size="md"
              className="flex-1"
              onPress={confirmDupe}
              isDisabled={importing || dupeTotal === 0}
            >
              {importing ? <ActivityIndicator color="#FFFFFF" size="small" /> : null}
              <Button.Label>
                {importing
                  ? (progress?.phase === 'importing' && progress.total > 0
                      ? `导入中 ${Math.round((progress.processed / progress.total) * 100)}%（${progress.processed}/${progress.total}）`
                      : '导入中…')
                  : `保留所选并导入 ${dupeTotal} 条`}
              </Button.Label>
            </Button>
          ) : (
            <Button
              size="md"
              className="flex-1"
              onPress={doImport}
              isDisabled={importing || parsed.items.length === 0}
            >
              {importing ? <ActivityIndicator color="#FFFFFF" size="small" /> : null}
              <Button.Label>
                {importing
                  ? (progress?.phase === 'importing' && progress.total > 0
                      ? `导入中 ${Math.round((progress.processed / progress.total) * 100)}%（${progress.processed}/${progress.total}）`
                      : '导入中…')
                  : `导入 ${parsed.items.length} 条`}
              </Button.Label>
            </Button>
          )}
        </View>
      ) : null}
    </Screen>
  );
}
