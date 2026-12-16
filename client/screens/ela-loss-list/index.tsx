/**
 * 失电处置页
 * - 按"最上游失电开关"分组：每个失电源头单独形成一份处置清单
 * - 组内设备按上游→下游逐级列出：编码、名称、影响、处置措施、备注
 * - 支持导出（CSV，通过系统分享面板保存）
 */
import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView, ActivityIndicator, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { Screen } from '../../components/Screen';
import { useSafeRouter } from '../../hooks/useSafeRouter';
import { loadAppData } from '../../lib/electrical/storage';
import { computeEnergized, buildLossGroups } from '../../lib/electrical/topology';
import { lossGroupsToCsv, lossGroupsFileName, shareCsv } from '../../lib/electrical/export';
import { DEVICE_TYPE_NAMES, type AppData } from '../../lib/electrical/types';

export default function LossListScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<AppData | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    const d = await loadAppData();
    setData(d);
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const groups = useMemo(() => {
    if (!data) return [];
    const energized = computeEnergized(data.devices);
    return buildLossGroups(data.devices, energized);
  }, [data]);

  const totalLost = useMemo(() => groups.reduce((n, g) => n + g.records.length, 0), [groups]);

  /** 导出失电处置清单（所有分组，CSV） */
  const handleExport = useCallback(async () => {
    if (groups.length === 0) {
      Alert.alert('暂无失电设备', '当前没有可导出的失电处置清单。');
      return;
    }
    setExporting(true);
    try {
      const fileName = lossGroupsFileName();
      const res = await shareCsv(fileName, lossGroupsToCsv(groups));
      if (!res.ok) Alert.alert('导出失败', res.message);
    } finally {
      setExporting(false);
    }
  }, [groups]);

  if (loading) {
    return (
      <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
        <View style={styles.center}>
          <ActivityIndicator color="#102A43" />
        </View>
      </Screen>
    );
  }

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 24 }]}
      >
        <View style={styles.header}>
          <Pressable style={styles.backButton} onPress={() => router.back()}>
            <Text style={styles.backButtonText}>‹ 返回</Text>
          </Pressable>
          <Text style={styles.headerTitle}>失电处置</Text>
          <Pressable style={styles.exportBtn} onPress={handleExport} disabled={exporting}>
            <Text style={styles.exportBtnText}>{exporting ? '导出中…' : '导出'}</Text>
          </Pressable>
        </View>

        {groups.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>当前无失电设备</Text>
            <Text style={styles.emptyText}>所有母线、负荷均正常运行</Text>
          </View>
        ) : (
          <>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryText}>
                共 {groups.length} 份处置清单 · {totalLost} 项失电设备（按最上游失电开关分组，组内从上游到下游逐级列出）
              </Text>
            </View>
            {groups.map((g, gi) => (
              <View key={`${g.rootCode}_${gi}`} style={styles.groupCard}>
                <View style={styles.groupHeader}>
                  <View style={styles.groupBadge}>
                    <Text style={styles.groupBadgeText}>{gi + 1}</Text>
                  </View>
                  <View style={styles.groupHeaderBody}>
                    <Text style={styles.groupTitle}>
                      {g.rootCode} · {g.rootName}
                    </Text>
                    <Text style={styles.groupMeta}>最上游失电开关 · 本清单 {g.records.length} 项</Text>
                  </View>
                </View>
                {g.records.map((r) => (
                  <View key={r.code} style={styles.recordCard}>
                    <View style={styles.recordIndex}>
                      <Text style={styles.recordIndexText}>{r.index}</Text>
                    </View>
                    <View style={styles.recordBody}>
                      <View style={styles.recordTitleRow}>
                        <Text style={styles.recordCode}>{r.code}</Text>
                        <Text style={styles.recordType}>{DEVICE_TYPE_NAMES[r.type]}</Text>
                        <Text style={styles.recordMessage} numberOfLines={1}>
                          {r.message}
                        </Text>
                      </View>
                      <Text style={styles.recordName}>{r.name}</Text>
                      <View style={styles.fieldRow}>
                        <Text style={styles.fieldLabel}>影响</Text>
                        <Text style={styles.fieldText}>{r.impact}</Text>
                      </View>
                      <View style={styles.fieldRow}>
                        <Text style={styles.fieldLabel}>处置措施</Text>
                        <Text style={styles.fieldText}>{r.disposal || '—'}</Text>
                      </View>
                      <View style={styles.fieldRow}>
                        <Text style={styles.fieldLabel}>备注</Text>
                        <Text style={styles.fieldText}>{r.remark || '—'}</Text>
                      </View>
                    </View>
                  </View>
                ))}
              </View>
            ))}
          </>
        )}
        <Text style={styles.tip}>
          失电处置由母线/设备停电自动生成：每个最上游失电开关单独形成一份清单，按上游到下游负荷逐级列出；恢复送电后自动更新。
        </Text>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  backButton: { paddingVertical: 6, paddingRight: 12, width: 60 },
  backButtonText: { fontSize: 16, color: '#102A43', fontWeight: '700' },
  headerTitle: { fontSize: 18, fontWeight: '800', color: '#102A43' },
  exportBtn: {
    backgroundColor: '#102A43',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    width: 64,
    alignItems: 'center',
  },
  exportBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  summaryRow: { marginBottom: 8 },
  summaryText: { fontSize: 12, color: '#829AB1', lineHeight: 16 },
  emptyCard: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    paddingVertical: 40,
    marginTop: 8,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: '#334E68' },
  emptyText: { fontSize: 13, color: '#829AB1', marginTop: 6 },
  groupCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 12,
    marginBottom: 14,
  },
  groupHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 10, gap: 10 },
  groupBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#102A43',
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupBadgeText: { fontSize: 14, fontWeight: '800', color: '#FFFFFF' },
  groupHeaderBody: { flex: 1 },
  groupTitle: { fontSize: 15, fontWeight: '800', color: '#102A43' },
  groupMeta: { fontSize: 11, color: '#829AB1', marginTop: 2 },
  recordCard: {
    flexDirection: 'row',
    backgroundColor: '#F7FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 10,
    marginBottom: 8,
    gap: 10,
  },
  recordIndex: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#FDECEA',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordIndexText: { fontSize: 12, fontWeight: '800', color: '#D32F2F' },
  recordBody: { flex: 1 },
  recordTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recordCode: { fontSize: 14, fontWeight: '800', color: '#102A43' },
  recordType: { fontSize: 11, color: '#627D98', backgroundColor: '#E4EAF0', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  recordMessage: { fontSize: 10, color: '#829AB1', flexShrink: 1 },
  recordName: { fontSize: 13, color: '#486581', marginTop: 3 },
  fieldRow: { flexDirection: 'row', alignItems: 'flex-start', marginTop: 6, gap: 6 },
  fieldLabel: { fontSize: 11, color: '#FFFFFF', backgroundColor: '#5C6B7A', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, fontWeight: '700' },
  fieldText: { fontSize: 12, color: '#334E68', flex: 1, lineHeight: 16 },
  tip: { fontSize: 11, color: '#829AB1', lineHeight: 16, marginTop: 6 },
});
