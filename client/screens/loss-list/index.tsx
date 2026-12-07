/**
 * 失电清单页
 * - 列出所有失电设备：序号、编码和名称、位置、提示信息
 * - 母线停电后自动生成，可切换 10kV / 400V 过滤
 */
import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { Screen } from '../../components/Screen';
import { useSafeRouter } from '../../hooks/useSafeRouter';
import { loadAppData } from '../../lib/electrical/storage';
import { computeEnergized, buildLossRecords } from '../../lib/electrical/topology';
import { DEVICE_TYPE_NAMES, type AppData, type VoltageLevel } from '../../lib/electrical/types';

export default function LossListScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<AppData | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'全部' | VoltageLevel>('全部');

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

  const records = useMemo(() => {
    if (!data) return [];
    const energized = computeEnergized(data.devices);
    const all = buildLossRecords(data.devices, energized);
    if (filter === '全部') return all;
    return all.filter((r) => {
      const d = data.devices.find((x) => x.code === r.code);
      return d?.voltageLevel === filter;
    });
  }, [data, filter]);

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
          <Text style={styles.headerTitle}>失电清单</Text>
          <View style={{ width: 60 }} />
        </View>

        {/* 筛选 */}
        <View style={styles.filters}>
          {(['全部', '10kV', '400V'] as const).map((f) => (
            <Pressable
              key={f}
              style={[styles.filterBtn, filter === f && styles.filterBtnActive]}
              onPress={() => setFilter(f)}
            >
              <Text style={[styles.filterText, filter === f && styles.filterTextActive]}>{f}</Text>
            </Pressable>
          ))}
        </View>

        {records.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>当前无失电设备</Text>
            <Text style={styles.emptyText}>所有母线、负荷均正常运行</Text>
          </View>
        ) : (
          <>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryText}>共 {records.length} 项失电设备</Text>
            </View>
            {records.map((r) => (
              <View key={r.code} style={styles.recordCard}>
                <View style={styles.recordIndex}>
                  <Text style={styles.recordIndexText}>{r.index}</Text>
                </View>
                <View style={styles.recordBody}>
                  <View style={styles.recordTitleRow}>
                    <Text style={styles.recordCode}>{r.code}</Text>
                    <Text style={styles.recordType}>{DEVICE_TYPE_NAMES[r.type]}</Text>
                  </View>
                  <Text style={styles.recordName}>{r.name}</Text>
                  <Text style={styles.recordPosition}>位置：{r.position ?? '—'}</Text>
                  <View style={styles.messageRow}>
                    <Text style={styles.messageLabel}>提示</Text>
                    <Text style={styles.messageText}>{r.message}</Text>
                  </View>
                </View>
              </View>
            ))}
          </>
        )}
        <Text style={styles.tip}>失电清单由母线/设备停电自动生成，恢复送电后自动更新。</Text>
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
  filters: {
    flexDirection: 'row',
    backgroundColor: '#E4EAF0',
    borderRadius: 12,
    padding: 4,
    gap: 4,
    marginBottom: 12,
  },
  filterBtn: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 9 },
  filterBtnActive: { backgroundColor: '#FFFFFF' },
  filterText: { fontSize: 13, fontWeight: '600', color: '#627D98' },
  filterTextActive: { color: '#102A43', fontWeight: '700' },
  summaryRow: { marginBottom: 8 },
  summaryText: { fontSize: 12, color: '#829AB1' },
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
  recordCard: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 12,
    marginBottom: 10,
    gap: 12,
  },
  recordIndex: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#FDECEA',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordIndexText: { fontSize: 13, fontWeight: '800', color: '#D32F2F' },
  recordBody: { flex: 1 },
  recordTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recordCode: { fontSize: 15, fontWeight: '800', color: '#102A43' },
  recordType: { fontSize: 11, color: '#627D98', backgroundColor: '#E4EAF0', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  recordName: { fontSize: 13, color: '#486581', marginTop: 3 },
  recordPosition: { fontSize: 12, color: '#829AB1', marginTop: 3 },
  messageRow: { flexDirection: 'row', alignItems: 'flex-start', marginTop: 8, gap: 6 },
  messageLabel: { fontSize: 11, color: '#FFFFFF', backgroundColor: '#D32F2F', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, fontWeight: '700' },
  messageText: { fontSize: 12, color: '#334E68', flex: 1, lineHeight: 16 },
  tip: { fontSize: 11, color: '#829AB1', lineHeight: 16, marginTop: 6 },
});
