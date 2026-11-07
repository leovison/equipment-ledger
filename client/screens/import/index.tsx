import { useCallback, useState } from 'react';
import { View, Text, ScrollView, Pressable, ActivityIndicator } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/Screen';
import { NuclearHeader } from '@/components/NuclearHeader';
import { Button, Chip } from '@/heroui';
import { parseImportFile, ParsedImportResult, parseMprImportFile, ParsedMprImportResult } from '@/utils/import';
import { ParseProgress } from '@/utils/spreadsheet';
import { importEquipmentBatch } from '@/utils/database';
import { importMprBatch } from '@/utils/mpr-database';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';

type RecordType = 'equipment' | 'mpr';

/** 进度：解析阶段（识别数据量）或导入阶段（写入数据库） */
type ImportPhaseProgress =
  | { phase: 'parsing'; parsed: number; total: number }
  | { phase: 'importing'; processed: number; total: number };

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

  const pickFile = useCallback(async () => {
    setPicking(true);
    setProgress(null);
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
        setParsed(res);
        setProgress(null);
        if (res.items.length === 0) {
          Toast.show({
            type: 'error',
            text1: '未能识别数据',
            text2: isMpr
              ? '请确认表头包含必填的“编码”字段，且第 2 行起有数据内容'
              : '请确认表头包含必填的“编码”字段，且第 2 行起有数据内容',
            position: 'bottom',
          });
        } else {
          Toast.show({
            type: 'success',
            text1: `解析完成：识别 ${res.items.length} 条记录`,
            text2: res.totalRows > 0 ? `共 ${res.totalRows} 行数据` : undefined,
            position: 'bottom',
          });
        }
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

  const doImport = useCallback(async () => {
    if (!parsed || parsed.items.length === 0) return;
    setImporting(true);
    setProgress({ phase: 'importing', processed: 0, total: parsed.items.length });
    try {
      const onProgress = (p: { processed: number; total: number }) =>
        setProgress({ phase: 'importing', processed: p.processed, total: p.total });
      const result = isMpr
        ? await importMprBatch(parsed.items, onProgress)
        : await importEquipmentBatch(parsed.items, onProgress);
      Toast.show({
        type: 'success',
        text1: `导入完成：新增 ${result.added}，更新 ${result.updated}，跳过 ${result.skipped}`,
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
  }, [parsed, isMpr, router]);

  const previewRows = (parsed?.items.slice(0, 8) ?? []) as unknown as Record<string, unknown>[];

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
            相同编码的记录会更新为清单内容；新编码自动新增。
          </Text>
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

        {parsed ? (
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

      {parsed ? (
        <View
          className="absolute bottom-0 left-0 right-0 bg-surface/95 border-t border-separator px-4 py-3 flex-row gap-3"
          style={{ paddingBottom: insets.bottom + 8 }}
        >
          <Button variant="outline" size="md" className="flex-1" onPress={() => setParsed(null)} isDisabled={importing}>
            <Button.Label>取消</Button.Label>
          </Button>
          <Button size="md" className="flex-1" onPress={doImport} isDisabled={importing || parsed.items.length === 0}>
            {importing ? <ActivityIndicator color="#FFFFFF" size="small" /> : null}
            <Button.Label>
              {importing
                ? (progress?.phase === 'importing' && progress.total > 0
                    ? `导入中 ${Math.round((progress.processed / progress.total) * 100)}%（${progress.processed}/${progress.total}）`
                    : '导入中…')
                : `导入 ${parsed.items.length} 条`}
            </Button.Label>
          </Button>
        </View>
      ) : null}
    </Screen>
  );
}
