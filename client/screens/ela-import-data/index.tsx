/**
 * ELA 导入设备清单（文件导入）
 *
 * 参照 EQL「导入设备清单」的交互：说明卡 + 更新模式单选 + 选择清单文件，
 * 不再使用文本框粘贴。
 *
 * 流程：
 * 1) 选择 .xlsx / .xls / .csv 文件，自动识别表头（只需「编码」列）
 * 2) 解析为 ELA 设备（类型/电压等级/柜号/位置/上游编码/是否投运/处置/备注）
 * 3) 写入 EQL 主体（编码/名称/位置/备注）+ ELA 扩展属性
 * 4) 清除手动布局标记，回到 ELA 页按上游关系自动生成拓扑图
 */
import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  ActivityIndicator,
  Platform,
  Alert,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Screen } from '../../components/Screen';
import { useSafeRouter } from '../../hooks/useSafeRouter';
import { loadElaMeta, saveElaMeta } from '../../lib/electrical/storage';
import { importEquipmentBatch, getEquipmentIdsByCodes, type ImportUpdateMode } from '../../utils/database';
import { parseElaImportFile, type ParsedElaImport } from '../../utils/ela-import';
import type { ParseProgress } from '../../utils/spreadsheet';
import { DEVICE_TYPE_NAMES } from '../../lib/electrical/types';

type Phase =
  | { kind: 'parsing'; parsed: number; total: number }
  | { kind: 'importing'; processed: number; total: number }
  | null;

export default function ElaImportScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [importMode, setImportMode] = useState<ImportUpdateMode>('overwrite');
  const [parsed, setParsed] = useState<ParsedElaImport | null>(null);
  const [phase, setPhase] = useState<Phase>(null);
  const [picking, setPicking] = useState(false);
  const [importing, setImporting] = useState(false);

  const busy = picking || importing || phase !== null;

  /** 选择文件并解析 */
  const pickFile = useCallback(async () => {
    setPicking(true);
    setParsed(null);
    setPhase(null);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: [
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/vnd.ms-excel',
          'text/csv',
          'text/comma-separated-values',
          'text/plain',
          // 部分 Android 文件管理器/网盘下载的文件 MIME 为 octet-stream，兜底允许选择
          'application/octet-stream',
        ],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled || result.assets.length === 0) return;
      const asset = result.assets[0];
      const onProgress = (p: ParseProgress) => setPhase({ kind: 'parsing', parsed: p.parsed, total: p.total });
      try {
        const res = await parseElaImportFile(asset.uri, asset.name ?? '设备清单.xlsx', onProgress);
        setPhase(null);
        setParsed(res);
        const warnCount = res.rows.filter((r) => r.warn).length;
        Toast.show({
          type: 'success',
          text1: `解析完成：识别 ${res.rows.length} 台设备`,
          text2: warnCount > 0 ? `其中 ${warnCount} 条类型/电压无法识别，已按默认值处理` : `共 ${res.totalRows} 行数据`,
          position: 'bottom',
        });
      } catch (e) {
        setPhase(null);
        Toast.show({
          type: 'error',
          text1: '文件解析失败',
          text2: e instanceof Error ? e.message : '未知错误',
          position: 'bottom',
        });
      }
    } catch (e) {
      setPhase(null);
      Toast.show({
        type: 'error',
        text1: '选择文件失败',
        text2: e instanceof Error ? e.message : '未知错误',
        position: 'bottom',
      });
    } finally {
      setPicking(false);
    }
  }, []);

  const runImport = useCallback(async () => {
    const snapshot = parsed;
    if (!snapshot) return;
    setImporting(true);
    setPhase({ kind: 'importing', processed: 0, total: snapshot.items.length });
    try {
      // 1) 写入 EQL 主体（编码唯一，按更新模式处理同编码记录）
      await importEquipmentBatch(
        snapshot.items,
        (p) => setPhase({ kind: 'importing', processed: p.processed, total: p.total }),
        importMode,
      );

      // 2) 建立 编码 → EQL id 映射
      const idMap = await getEquipmentIdsByCodes(snapshot.rows.map((r) => r.code));

      // 3) 写入 ELA 扩展属性（类型/电压等级/柜号/上游/投运/处置/坐标）
      const meta = await loadElaMeta();
      let matched = 0;
      for (const r of snapshot.rows) {
        const id = idMap.get(r.code);
        if (!id) continue;
        matched += 1;
        const key = String(id);
        const prev = meta[key];
        const keepPrev = importMode === 'append' && prev;
        meta[key] = {
          type: keepPrev && prev?.type ? prev.type : r.type,
          voltageLevel: keepPrev && prev?.voltageLevel ? prev.voltageLevel : r.voltageLevel,
          cabinetNo: r.cabinetNo ?? prev?.cabinetNo,
          upstreamCodes:
            keepPrev && prev?.upstreamCodes && prev.upstreamCodes.length > 0
              ? Array.from(new Set([...prev.upstreamCodes, ...r.upstreamCodes]))
              : r.upstreamCodes,
          switchedOn: keepPrev && prev?.switchedOn !== undefined ? prev.switchedOn : r.switchedOn,
          disposal: keepPrev && prev?.disposal
            ? `${prev.disposal}${r.disposal ? `\n${r.disposal}` : ''}`
            : r.disposal ?? prev?.disposal,
          orientation: prev?.orientation,
          tieConnections: prev?.tieConnections,
          // 坐标重置 + 清除手动布局标记：回到 ELA 页会按上游关系自动重排生成拓扑图
          x: 50,
          y: 50,
          layoutManual: false,
        };
      }
      await saveElaMeta(meta);
      setPhase(null);
      setParsed(null);

      Toast.show({
        type: 'success',
        text1: `导入完成：${matched} 台设备已加入 ELA`,
        text2: '已按清单的上游关系自动生成拓扑图',
        position: 'bottom',
      });
      router.replace('/ela');
    } catch (e) {
      setPhase(null);
      Toast.show({
        type: 'error',
        text1: '导入失败',
        text2: e instanceof Error ? e.message : '未知错误',
        position: 'bottom',
      });
    } finally {
      setImporting(false);
    }
  }, [parsed, importing, importMode, router]);

  /** 执行导入：EQL 主体 + ELA 扩展属性 */
  const doImport = useCallback(async () => {
    if (!parsed || parsed.rows.length === 0 || importing) return;
    // ELA 电气图只展示需要分析的设备；一次导入过多会让拓扑图与页面加载明显变慢
    if (parsed.rows.length > 2000) {
      Alert.alert(
        '设备数量较多',
        `本次清单共 ${parsed.rows.length} 台设备，电气图建议只导入需要分析展示的设备（建议 2000 台以内），否则拓扑图绘制和操作会明显变慢。是否继续导入？`,
        [
          { text: '取消', style: 'cancel' },
          { text: '继续导入', onPress: () => void runImport() },
        ],
      );
      return;
    }
    await runImport();
  }, [parsed, importing, runImport]);

  const warnCount = parsed ? parsed.rows.filter((r) => r.warn).length : 0;

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      <View style={[styles.page, { paddingTop: insets.top + 10 }]}>
        <View style={styles.header}>
          <Pressable
            style={styles.backButton}
            onPress={() => {
              if (router.canGoBack()) router.back();
              else router.replace('/ela');
            }}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Text style={styles.backButtonText}>‹ 返回</Text>
          </Pressable>
          <Text style={styles.headerTitle}>导入设备清单</Text>
          <View style={styles.headerSpacer} />
        </View>

        <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}>
          {/* 格式说明 */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>清单导入</Text>
            <Text style={styles.cardText}>
              支持 Excel（.xlsx / .xls）或 CSV 文件。表头只需包含「编码」列（必填），其他字段（名称、类型、
              电压等级、柜号、位置、上游编码、是否投运、处置措施、备注）有则导入，缺少不影响，多余列自动忽略。
            </Text>
            <Text style={styles.cardText}>
              相同编码的记录按下方选择的更新模式处理；新编码自动新增。导入后会按清单里的「上游编码」关系自动生成拓扑图（电路图）。
            </Text>

            <View style={styles.exampleBox}>
              <Text style={styles.exampleText}>
                编码,名称,类型,电压等级,柜号,位置,上游编码,是否投运{'\n'}
                108BB,I段馈线开关,switch,10kV,G03,10kV开关室,108BA,是
              </Text>
            </View>
            <Text style={styles.cardHint}>
              类型：busbar/母线、switch/开关、transformer/变压器、load/负荷、tieSwitch/联络开关；电压等级：10kV、400V、220kV、220V、48V。
              上游编码有多个时用分号隔开（如 108BB;108EB），双出线变压器用 CODE#1 / CODE#2。
            </Text>
          </View>

          {/* 更新模式 */}
          <Text style={styles.sectionTitle}>更新模式</Text>
          {(
            [
              {
                key: 'append' as ImportUpdateMode,
                label: '增量更新',
                desc: '原字段有数据时保留原数据，新增信息换行添加在原数据之后；原字段无数据时直接添加。',
              },
              {
                key: 'overwrite' as ImportUpdateMode,
                label: '覆盖更新',
                desc: '清单中存在的字段直接用新数据覆盖；清单中缺失的字段保留原数据。',
              },
            ] as const
          ).map((opt) => (
            <Pressable
              key={opt.key}
              style={[styles.modeCard, importMode === opt.key && styles.modeCardActive]}
              onPress={() => setImportMode(opt.key)}
            >
              <View style={[styles.radio, importMode === opt.key && styles.radioActive]}>
                {importMode === opt.key ? <View style={styles.radioDot} /> : null}
              </View>
              <View style={styles.modeMain}>
                <Text style={[styles.modeLabel, importMode === opt.key && styles.modeLabelActive]}>
                  {opt.label}
                </Text>
                <Text style={styles.modeDesc}>{opt.desc}</Text>
              </View>
            </Pressable>
          ))}

          {/* 选择文件 */}
          <Pressable
            style={[styles.pickBtn, busy && styles.pickBtnDisabled]}
            onPress={() => void pickFile()}
            disabled={busy}
          >
            {picking ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Ionicons name="cloud-upload-outline" size={20} color="#FFFFFF" />
            )}
            <Text style={styles.pickBtnText}>{picking ? '正在读取文件…' : '选择清单文件'}</Text>
          </Pressable>

          {/* 进度 */}
          {phase ? (
            <View style={styles.progressBox}>
              <Text style={styles.progressText}>
                {phase.kind === 'parsing'
                  ? `正在解析文件… ${phase.total > 0 ? `${Math.min(phase.parsed, phase.total)} / ${phase.total}` : ''}`
                  : `正在导入… ${Math.min(phase.processed, phase.total)} / ${phase.total}`}
              </Text>
              <View style={styles.progressTrack}>
                <View
                  style={[
                    styles.progressBar,
                    {
                      width: `${Math.min(
                        100,
                        phase.kind === 'parsing'
                          ? phase.total > 0
                            ? (phase.parsed / phase.total) * 100
                            : 30
                          : phase.total > 0
                            ? (phase.processed / phase.total) * 100
                            : 0,
                      )}%`,
                    },
                  ]}
                />
              </View>
            </View>
          ) : null}

          {/* 解析预览 */}
          {parsed ? (
            <View style={styles.card}>
              <View style={styles.previewHeader}>
                <Text style={styles.cardTitle}>解析结果</Text>
                <Text style={styles.previewCount}>{parsed.rows.length} 台</Text>
              </View>
              <Text style={styles.cardHint}>文件：{parsed.fileName}</Text>
              {warnCount > 0 ? (
                <Text style={styles.warnText}>有 {warnCount} 条记录的类型/电压等级无法识别，已按默认值处理。</Text>
              ) : null}
              <View style={styles.previewList}>
                {parsed.rows.slice(0, 6).map((r) => (
                  <View key={r.code} style={styles.previewRow}>
                    <Text style={styles.previewCode}>{r.code}</Text>
                    <Text style={styles.previewName} numberOfLines={1}>
                      {r.name}
                    </Text>
                    <Text style={styles.previewMeta}>
                      {DEVICE_TYPE_NAMES[r.type] ?? r.type} · {r.voltageLevel}
                    </Text>
                  </View>
                ))}
                {parsed.rows.length > 6 ? (
                  <Text style={styles.previewMore}>… 还有 {parsed.rows.length - 6} 台设备</Text>
                ) : null}
              </View>
              <Pressable
                style={[styles.importBtn, importing && styles.pickBtnDisabled]}
                onPress={() => void doImport()}
                disabled={importing}
              >
                {importing ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Ionicons name="checkmark-circle-outline" size={20} color="#FFFFFF" />
                )}
                <Text style={styles.pickBtnText}>
                  {importing ? '正在导入…' : `导入 ${parsed.rows.length} 台设备`}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollView>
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
  scroll: { gap: 12 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 14,
    gap: 8,
  },
  cardTitle: { fontSize: 15, fontWeight: '800', color: '#102A43' },
  cardText: { fontSize: 13, color: '#486581', lineHeight: 20 },
  cardHint: { fontSize: 12, color: '#829AB1', lineHeight: 18 },
  exampleBox: {
    backgroundColor: '#F0F4F8',
    borderRadius: 8,
    padding: 10,
  },
  exampleText: { fontSize: 11, color: '#334E68', fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  sectionTitle: { fontSize: 14, fontWeight: '800', color: '#102A43', marginTop: 2 },
  modeCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#D9E2EC',
    padding: 12,
  },
  modeCardActive: { borderColor: '#1565C0', backgroundColor: '#F2F7FD' },
  radio: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: '#BCCCDC',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  radioActive: { borderColor: '#1565C0' },
  radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#1565C0' },
  modeMain: { flex: 1 },
  modeLabel: { fontSize: 14, fontWeight: '700', color: '#102A43' },
  modeLabelActive: { color: '#1565C0' },
  modeDesc: { fontSize: 12, color: '#627D98', lineHeight: 18, marginTop: 2 },
  pickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#1565C0',
    borderRadius: 26,
    paddingVertical: 15,
    marginTop: 4,
  },
  importBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#0E7C66',
    borderRadius: 12,
    paddingVertical: 13,
    marginTop: 8,
  },
  pickBtnDisabled: { opacity: 0.6 },
  pickBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  progressBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 12,
    gap: 8,
  },
  progressText: { fontSize: 12, color: '#486581' },
  progressTrack: { height: 6, borderRadius: 3, backgroundColor: '#E4EAF0', overflow: 'hidden' },
  progressBar: { height: 6, backgroundColor: '#1565C0' },
  previewHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  previewCount: { fontSize: 13, fontWeight: '800', color: '#1565C0' },
  warnText: { fontSize: 12, color: '#B7791F', lineHeight: 18 },
  previewList: { gap: 6, marginTop: 4 },
  previewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F7FAFC',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  previewCode: { fontSize: 13, fontWeight: '800', color: '#102A43' },
  previewName: { flex: 1, fontSize: 12, color: '#486581' },
  previewMeta: { fontSize: 11, color: '#829AB1' },
  previewMore: { fontSize: 12, color: '#829AB1', textAlign: 'center', paddingVertical: 4 },
});
