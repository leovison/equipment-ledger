/**
 * 导入清单页
 * - 粘贴 CSV / TSV / 分号分隔文本，自动识别表头并解析
 * - 支持"按柜号排序"保存，覆盖当前台账
 * - 可一键载入示例数据
 */
import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView, TextInput, Alert, KeyboardAvoidingView, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Screen } from '../../components/Screen';
import { useSafeRouter } from '../../hooks/useSafeRouter';
import { loadElaMeta, saveElaMeta } from '../../lib/electrical/storage';
import { parseImportText, type ParseResult } from '../../lib/electrical/parser';
import { importEquipmentBatch, getEquipmentByCode } from '../../utils/database';

const EXAMPLE_TEXT = `编码,名称,类型,电压等级,柜号,位置,上游编码,是否投运,处置措施,备注
108BA,10kV I段母线,busbar,10kV,G01,10kV 开关室,,是,联系调度确认停电范围,10kV I段电源
108EA,10kV II段母线,busbar,10kV,G02,10kV 开关室,,是,联系调度确认停电范围,10kV II段电源
108BB,I段馈线开关,switch,10kV,G03,10kV 开关室,108BA,是,现场核查后送电,馈线开关
108EB,II段馈线开关,switch,10kV,G04,10kV 开关室,108EA,是,现场核查后送电,馈线开关
108JA,10kV 负荷母线,busbar,10kV,G05,10kV 母线室,108BB;108EB,是,检查母联备自投,双电源负荷母线
编码1,1号负荷,load,10kV,C01,配电室 A 区,108JA,是,恢复前通知用户,重要负荷
编码2,2号负荷,load,10kV,C02,配电室 B 区,108JA,是,恢复前通知用户,一般负荷
T1,1号变压器,transformer,400V,B01,变压器室,108JA,是,检查变压器本体,主变
400V-1,400V I段母线,busbar,400V,B02,低压配电室,T1,是,联系调度确认停电范围,400V I段
400V-Q1,I段馈线开关,switch,400V,B04,低压配电室,400V-1,是,现场核查后送电,低压馈线
M1,1号电动机,load,400V,C11,水泵房,400V-Q1,是,恢复前通知用户,消防水泵`;

export default function ImportScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [result, setResult] = useState<ParseResult | null>(null);
  const [busy, setBusy] = useState(false);

  const handleParse = useCallback(async () => {
    if (!text.trim()) {
      Alert.alert('提示', '请先粘贴设备清单文本（CSV/TSV）。');
      return;
    }
    const parsed = parseImportText(text);
    setResult(parsed);
    if (parsed.devices.length === 0) {
      Alert.alert('解析失败', '未解析到有效设备，请检查列格式。');
      return;
    }
    Alert.alert(
      '确认导入',
      `解析成功 ${parsed.devices.length} 台设备${parsed.skipped.length > 0 ? `，跳过 ${parsed.skipped.length} 行` : ''}。\n导入将按编码写入设备台账数据库（EQL），并在 ELA 页签展示。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '导入',
          onPress: async () => {
            setBusy(true);
            try {
              // 1) 设备主体写入 EQL equipment 表（按编码覆盖更新）
              const items = parsed.devices.map((d) => ({
                code: d.code,
                name: d.name,
                body_location: d.position || undefined,
                remark: d.remark || undefined,
              }));
              await importEquipmentBatch(items, undefined, 'overwrite');
              // 2) 电气属性按 EQL 记录 id 写入 ELA meta
              const meta = await loadElaMeta();
              for (const d of parsed.devices) {
                const row = await getEquipmentByCode(d.code);
                if (!row) continue;
                meta[String(row.id)] = {
                  type: d.type,
                  voltageLevel: d.voltageLevel,
                  cabinetNo: d.cabinetNo,
                  upstreamCodes: d.upstreamCodes,
                  switchedOn: d.switchedOn,
                  x: d.x,
                  y: d.y,
                  layoutManual: d.layoutManual,
                  orientation: d.orientation,
                  tieConnections: d.tieConnections,
                  disposal: d.disposal,
                };
              }
              await saveElaMeta(meta);
              Alert.alert('导入成功', `已导入 ${parsed.devices.length} 台设备到设备台账（EQL），按编码更新。`, [
                { text: '返回首页', onPress: () => router.replace('/ela') },
              ]);
            } catch (e) {
              Alert.alert('导入失败', '写入设备数据库时发生错误，请重试。');
            } finally {
              setBusy(false);
            }
          },
        },
      ],
    );
  }, [text, router]);

  const handleLoadExample = useCallback(() => {
    setText(EXAMPLE_TEXT);
    setResult(null);
  }, []);

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={[styles.content, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 24 }]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.header}>
            <Pressable style={styles.backButton} onPress={() => router.back()}>
              <Text style={styles.backButtonText}>‹ 返回</Text>
            </Pressable>
            <Text style={styles.headerTitle}>导入设备清单</Text>
            <View style={{ width: 60 }} />
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>格式说明</Text>
            <Text style={styles.cardText}>
              支持 CSV / TSV / 分号分隔文本，自动识别表头；无表头时按固定列序：
            </Text>
            <Text style={styles.monoText}>编码,名称,类型,电压等级,柜号,位置,上游编码,是否投运</Text>
            <Text style={styles.cardText}>
              类型：busbar/母线、switch/开关、transformer/变压器、load/负荷
            </Text>
            <Text style={styles.cardText}>
              电压等级：10kV、400V（也支持 10、0.4kV）
            </Text>
            <Text style={styles.cardText}>
              上游编码：多个用分号隔开（如 108BB;108EB），有两个上游时需全部停电才失电。
            </Text>
          </View>

          <TextInput
            style={styles.input}
            multiline
            value={text}
            onChangeText={setText}
            placeholder="在此粘贴设备清单文本…"
            placeholderTextColor="#9FB3C8"
            textAlignVertical="top"
          />

          <View style={styles.buttonRow}>
            <Pressable style={[styles.btn, styles.btnExample]} onPress={handleLoadExample}>
              <Text style={styles.btnText}>载入示例文本</Text>
            </Pressable>
            <Pressable style={[styles.btn, styles.btnParse]} onPress={handleParse} disabled={busy}>
              <Text style={styles.btnText}>{busy ? '处理中…' : '解析并导入'}</Text>
            </Pressable>
          </View>

          {result && (
            <View style={styles.resultCard}>
              <Text style={styles.resultTitle}>
                解析结果：成功 {result.devices.length} 台，跳过 {result.skipped.length} 行
              </Text>
              {result.skipped.slice(0, 8).map((s) => (
                <Text key={s.line} style={styles.skipLine}>
                  第 {s.line} 行：{s.reason}
                </Text>
              ))}
            </View>
          )}

          <Text style={styles.tip}>
            导入将写入设备台账数据库（EQL equipment 表），按编码覆盖更新；电气属性（类型/电压等级/上游等）保存到 ELA 扩展数据。设备台账可在 EQL 页签查看。
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  backButton: { paddingVertical: 6, paddingRight: 12, width: 60 },
  backButtonText: { fontSize: 16, color: '#102A43', fontWeight: '700' },
  headerTitle: { fontSize: 18, fontWeight: '800', color: '#102A43' },
  card: {
    backgroundColor: '#F0F6FF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#D9E8FB',
    padding: 14,
    marginBottom: 12,
  },
  cardTitle: { fontSize: 14, fontWeight: '800', color: '#102A43', marginBottom: 6 },
  cardText: { fontSize: 12, color: '#486581', lineHeight: 18, marginTop: 2 },
  monoText: {
    fontSize: 12,
    color: '#0B3B5C',
    backgroundColor: '#E1EDFB',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    marginVertical: 6,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  input: {
    minHeight: 220,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#D9E2EC',
    padding: 12,
    fontSize: 13,
    color: '#102A43',
    lineHeight: 20,
  },
  buttonRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
  btn: { flex: 1, alignItems: 'center', paddingVertical: 13, borderRadius: 12 },
  btnExample: { backgroundColor: '#486581' },
  btnParse: { backgroundColor: '#102A43' },
  btnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  resetBtn: { alignItems: 'center', marginTop: 12, paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: '#BCCCDC' },
  resetBtnText: { color: '#334E68', fontSize: 13, fontWeight: '600' },
  resultCard: {
    backgroundColor: '#F7FAFC',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 14,
    marginTop: 14,
  },
  resultTitle: { fontSize: 13, fontWeight: '700', color: '#102A43', marginBottom: 6 },
  skipLine: { fontSize: 12, color: '#B7791F', marginTop: 2 },
  tip: { fontSize: 11, color: '#829AB1', lineHeight: 16, marginTop: 14 },
});
