/**
 * ELA 修改管理页（列表页）
 * - 展示当前电压等级全部设备（按柜号排序）
 * - 「＋ 新增」→ 导航到全屏表单页 ela-device-form（新增模式）
 * - 「修改」→ 导航到全屏表单页 ela-device-form（编辑模式，带 deviceId）
 * - 「删除」→ 列表页确认后删除（须从下游逐级往上删除）
 *
 * 新增/编辑/选择均使用独立全屏路由页面（ela-device-form / ela-device-picker），
 * 不再使用 overlay 弹窗，彻底规避 Android 上弹窗 + 键盘 + 多层监听的交互问题。
 */
import React, { useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  Alert,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { Screen } from '../../components/Screen';
import { useSafeRouter, useSafeSearchParams } from '../../hooks/useSafeRouter';
import { loadAppData, loadElaMeta, saveElaMeta } from '../../lib/electrical/storage';
import { deleteEquipment } from '../../utils/database';
import { sortByCabinet, canDeleteDevice, computeEnergized } from '../../lib/electrical/topology';
import {
  DEVICE_TYPE_NAMES,
  type AppData,
  type VoltageLevel,
} from '../../lib/electrical/types';

const VOLTAGE_LEVELS: VoltageLevel[] = ['10kV', '400V', '220kV', '220V', '48V'];

export default function EditScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ level?: VoltageLevel }>();
  const initialLevel: VoltageLevel =
    params.level && (VOLTAGE_LEVELS as VoltageLevel[]).includes(params.level) ? params.level : '10kV';

  const [data, setData] = useState<AppData | null>(null);
  const [level, setLevel] = useState<VoltageLevel>(initialLevel);

  const load = useCallback(async () => {
    const d = await loadAppData();
    setData(d);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const levelDevices = useMemo(() => {
    if (!data) return [];
    return sortByCabinet(data.devices.filter((d) => d.voltageLevel === level));
  }, [data, level]);

  const energized = useMemo(() => {
    if (!data) return new Map<string, boolean>();
    return computeEnergized(data.devices);
  }, [data]);

  const openAdd = useCallback(() => {
    router.push('/ela-device-form', { add: '1', level });
  }, [router, level]);

  const openEdit = useCallback(
    (device: { id: string }) => {
      router.push('/ela-device-form', { deviceId: device.id });
    },
    [router],
  );

  const handleDelete = useCallback(
    (device: { id: string; code: string; name: string }) => {
      if (!data) return;
      const full = data.devices.find((d) => d.id === device.id);
      if (!full) return;
      const { ok, downstream } = canDeleteDevice(full, data.devices);
      if (!ok) {
        Alert.alert(
          '无法删除',
          `设备 "${full.code}" 仍有 ${downstream.length} 个下游设备引用它：\n${downstream
            .map((d) => `${d.code}（${d.name}）`)
            .join('\n')}\n\n请先从下游逐级往上删除，不能直接删除上游设备。`,
        );
        return;
      }
      Alert.alert(
        '确认删除',
        `将删除设备 "${full.code}"（${full.name}）？\n删除后不可恢复。`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: async () => {
              try {
                await deleteEquipment(Number(full.id));
                const meta = await loadElaMeta();
                delete meta[String(full.id)];
                await saveElaMeta(meta);
                await load();
                Alert.alert('已删除', `设备 "${full.code}" 已删除。`);
              } catch (e) {
                Alert.alert('删除失败', e instanceof Error ? e.message : '未知错误');
              }
            },
          },
        ],
      );
    },
    [data, load],
  );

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
            <Text style={styles.headerTitle}>修改台账</Text>
            <Pressable style={styles.addBtn} onPress={openAdd}>
              <Text style={styles.addBtnText}>＋ 新增</Text>
            </Pressable>
          </View>

          {/* 电压等级切换 */}
          <View style={styles.tabs}>
            {VOLTAGE_LEVELS.map((lv) => (
              <Pressable
                key={lv}
                style={[styles.tab, level === lv && styles.tabActive]}
                onPress={() => setLevel(lv)}
              >
                <Text style={[styles.tabText, level === lv && styles.tabTextActive]}>{lv}</Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.listHeader}>
            <Text style={styles.listTitle}>{level} 设备（共 {levelDevices.length} 台）</Text>
          </View>

          {levelDevices.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>当前电压等级暂无设备，点击右上角「＋ 新增」添加</Text>
            </View>
          ) : (
            levelDevices.map((d) => {
              const on = energized.get(d.id) === true;
              return (
                <View key={d.id} style={styles.deviceCard}>
                  <View style={styles.deviceMain}>
                    <View style={[styles.deviceDot, { backgroundColor: on ? '#D32F2F' : '#43A047' }]} />
                    <View style={{ flex: 1 }}>
                      <View style={styles.deviceTitleRow}>
                        <Text style={styles.deviceCode}>{d.code}</Text>
                        <View style={styles.deviceTypeTag}>
                          <Text style={styles.deviceTypeText}>{DEVICE_TYPE_NAMES[d.type]}</Text>
                        </View>
                      </View>
                      <Text style={styles.deviceName}>{d.name}</Text>
                      <Text style={styles.deviceMeta}>
                        {d.voltageLevel} ｜ 柜号：{d.cabinetNo ?? '—'} ｜ 位置：{d.position ?? '—'} ｜ 上游：{d.upstreamCodes.length > 0 ? d.upstreamCodes.join('、') : '无（电源）'}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.deviceActions}>
                    <Pressable style={[styles.deviceBtn, styles.deviceBtnEdit]} onPress={() => openEdit(d)}>
                      <Text style={styles.deviceBtnText}>修改</Text>
                    </Pressable>
                    <Pressable style={[styles.deviceBtn, styles.deviceBtnDel]} onPress={() => handleDelete(d)}>
                      <Text style={[styles.deviceBtnText, styles.deviceBtnTextDel]}>删除</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })
          )}

          <Text style={styles.tip}>
            删除规则：须从下游逐级往上删除，有下游设备引用时不能直接删除上游设备。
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
  addBtn: {
    backgroundColor: '#102A43',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    width: 80,
    alignItems: 'center',
  },
  addBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  tabs: {
    flexDirection: 'row',
    backgroundColor: '#E4EAF0',
    borderRadius: 12,
    padding: 4,
    gap: 4,
    marginBottom: 12,
  },
  tab: { flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: 'center' },
  tabActive: { backgroundColor: '#FFFFFF', shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 4, elevation: 2 },
  tabText: { fontSize: 14, fontWeight: '600', color: '#627D98' },
  tabTextActive: { color: '#102A43', fontWeight: '700' },
  listHeader: { marginBottom: 8 },
  listTitle: { fontSize: 15, fontWeight: '700', color: '#102A43' },
  emptyCard: {
    backgroundColor: '#F7FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 24,
    alignItems: 'center',
  },
  emptyText: { fontSize: 13, color: '#829AB1' },
  deviceCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 12,
    marginBottom: 10,
  },
  deviceMain: { flexDirection: 'row', alignItems: 'flex-start' },
  deviceDot: { width: 10, height: 10, borderRadius: 5, marginTop: 5, marginRight: 8 },
  deviceTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  deviceCode: { fontSize: 15, fontWeight: '800', color: '#102A43' },
  deviceTypeTag: {
    backgroundColor: '#E4EAF0',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  deviceTypeText: { fontSize: 11, color: '#486581' },
  deviceName: { fontSize: 12, color: '#486581', marginTop: 3 },
  deviceMeta: { fontSize: 11, color: '#829AB1', marginTop: 4, lineHeight: 15 },
  deviceActions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  deviceBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: 9,
    borderWidth: 1,
  },
  deviceBtnEdit: { backgroundColor: '#F0F4F8', borderColor: '#BCCCDC' },
  deviceBtnDel: { backgroundColor: '#FDECEA', borderColor: '#F5B5AC' },
  deviceBtnText: { fontSize: 13, fontWeight: '700', color: '#334E68' },
  deviceBtnTextDel: { color: '#C0392B' },
  tip: { fontSize: 11, color: '#829AB1', lineHeight: 16, marginTop: 14 },
});
