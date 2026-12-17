/**
 * 设备详情页
 * - 展示母线/开关/变压器/负荷完整信息（编码、名称、类型、电压等级、柜号、位置、上游/下游）
 * - 停送电操作，停电后提示查看失电清单
 */
import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Alert, Pressable, ScrollView, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { Screen } from '../../components/Screen';
import { useSafeRouter, useSafeSearchParams } from '../../hooks/useSafeRouter';
import { loadAppData, saveAppData } from '../../lib/electrical/storage';
import { computeEnergized, toggleDevicePower } from '../../lib/electrical/topology';
import { upstreamCodeOf } from '../../lib/electrical/types';
import { DEVICE_TYPE_NAMES, type AppData, type ElectricalDevice } from '../../lib/electrical/types';

interface DetailParams {
  deviceId?: string;
}

export default function DetailScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const { deviceId } = useSafeSearchParams<DetailParams>();
  const [data, setData] = useState<AppData | null>(null);
  const [loading, setLoading] = useState(true);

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

  const device = useMemo(() => {
    if (!data || !deviceId) return null;
    return data.devices.find((d) => d.id === deviceId) ?? null;
  }, [data, deviceId]);

  const energized = useMemo(() => {
    if (!data) return new Map<string, boolean>();
    return computeEnergized(data.devices);
  }, [data]);

  const isOn = device ? energized.get(device.id) === true : false;

  const upstreamDevices = useMemo(() => {
    if (!data || !device) return [] as ElectricalDevice[];
    const byCode = new Map(data.devices.map((d) => [d.code, d]));
    if (device.type === 'tieSwitch') {
      // 联络开关不分上下游，两侧连接设备
      return (device.tieConnections ?? [])
        .map((c) => byCode.get(upstreamCodeOf(c)))
        .filter((d): d is ElectricalDevice => Boolean(d));
    }
    return device.upstreamCodes
      .map((c) => byCode.get(upstreamCodeOf(c)))
      .filter((d): d is ElectricalDevice => Boolean(d));
  }, [data, device]);

  const downstreamDevices = useMemo(() => {
    if (!data || !device) return [] as ElectricalDevice[];
    if (device.type === 'tieSwitch') {
      // 连接了该联络开关的其他设备（不分上下游，两侧关联）
      return data.devices.filter((d) => (d.tieConnections ?? []).some((c) => upstreamCodeOf(c) === device.code));
    }
    return data.devices.filter((d) => d.upstreamCodes.some((u) => upstreamCodeOf(u) === device.code));
  }, [data, device]);

  const togglePower = useCallback(() => {
    if (!data || !device) return;
    const wasOn = energized.get(device.id) === true;
    const isSwitch = device.type === 'switch' || device.type === 'doubleSwitch' || device.type === 'tieSwitch';
    // 开关类设备操作语义为断开/合闸（按实际分合闸状态），发电机为启动/停机，其余为停电/送电
    const action = device.type === 'generator' ? (wasOn ? '停机' : '启动') : isSwitch ? (device.switchedOn ? '断开' : '合闸') : wasOn ? '停电' : '送电';
    const { nextDevices, summary } = toggleDevicePower(device.id, data.devices);
    const nextData: AppData = { devices: nextDevices, updatedAt: new Date().toISOString() };
    setData(nextData);
    void saveAppData(nextData);

      const tieNote =
        summary.autoOpenedTies && summary.autoOpenedTies.length > 0
          ? `\n已自动分闸联络开关（解除反送）：${summary.autoOpenedTies.join('、')}。`
          : '';
    if (summary.affectedCodes.length > 0) {
      Alert.alert(
        `${device.code} 已${action}`,
        `受影响设备共 ${summary.affectedCodes.length} 项，已生成失电清单。${tieNote}`,
        [
          { text: '关闭', style: 'cancel' },
          { text: '查看失电清单', onPress: () => router.push('/ela-loss-list', {}) },
        ],
      );
    } else {
      Alert.alert(`${device.code} 已${action}`, '操作完成，当前无失电设备。');
    }
  }, [data, device, energized, router]);

  if (loading) {
    return (
      <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
        <View style={styles.center}>
          <ActivityIndicator color="#102A43" />
        </View>
      </Screen>
    );
  }

  if (!device) {
    return (
      <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
        <View style={[styles.center, { paddingTop: insets.top + 40 }]}>
          <Text style={styles.missingText}>未找到设备，可能已从清单中移除。</Text>
          <Pressable style={styles.backBtn} onPress={() => router.back()}>
            <Text style={styles.backBtnText}>返回首页</Text>
          </Pressable>
        </View>
      </Screen>
    );
  }

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 24 }]}
      >
        {/* Header */}
        <View style={styles.header}>
          <Pressable style={styles.backButton} onPress={() => router.back()}>
            <Text style={styles.backButtonText}>‹ 返回</Text>
          </Pressable>
          <Text style={styles.headerTitle}>设备详情</Text>
          <Pressable style={styles.editButton} onPress={() => router.push('/ela-device-form', { deviceId: device.id })}>
            <Text style={styles.editButtonText}>修改</Text>
          </Pressable>
        </View>

        {/* 状态卡片 */}
        <View style={[styles.statusCard, { backgroundColor: isOn ? '#FDECEA' : '#E8F0FE' }]}>
          <View style={[styles.statusDot, { backgroundColor: isOn ? '#D32F2F' : '#1565C0' }]} />
          <View style={{ flex: 1 }}>
            <Text style={styles.statusTitle}>{device.code}</Text>
            <Text style={styles.statusName}>{device.name}</Text>
          </View>
          <Text style={[styles.statusText, { color: isOn ? '#D32F2F' : '#1565C0' }]}>
            {device.type === 'switch' || device.type === 'doubleSwitch' || device.type === 'tieSwitch'
              ? device.switchedOn
                ? '合闸'
                : '断开'
              : isOn
                ? '带电'
                : '失电'}
          </Text>
        </View>

        {/* 基本信息 */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>基本信息</Text>
          <InfoRow label="设备编码" value={device.code} />
          <InfoRow label="设备名称" value={device.name} />
          <InfoRow label="设备类型" value={DEVICE_TYPE_NAMES[device.type]} />
          <InfoRow label="电压等级" value={device.voltageLevel} />
          <InfoRow label="柜号" value={device.cabinetNo ?? '—'} />
          <InfoRow label="位置" value={device.position ?? '—'} />
          <InfoRow label="投运状态" value={device.switchedOn ? '投运' : '停运'} />
          {device.disposal ? <InfoRow label="处置措施" value={device.disposal} /> : null}
          {device.remark ? <InfoRow label="备注" value={device.remark} /> : null}
        </View>

        {/* 上下游关系 */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>上下游关系</Text>
          {device.type === 'tieSwitch' ? (
            <Text style={styles.sectionHint}>联络开关不分上下游，两侧连接设备；合闸时任一侧带电即两侧均带电。</Text>
          ) : (
            <Text style={styles.sectionHint}>按连线从上到下，上游失电、下游也失电；有两个上游时需上游全部停电才失电。</Text>
          )}
          <Text style={styles.subLabel}>{device.type === 'tieSwitch' ? `连接设备（${upstreamDevices.length}）` : `上游设备（${upstreamDevices.length}）`}</Text>
          {upstreamDevices.length === 0 ? (
            <Text style={styles.emptyLine}>{device.type === 'tieSwitch' ? '无' : '无（电源点）'}</Text>
          ) : (
            upstreamDevices.map((u) => {
              const uOn = energized.get(u.id) === true;
              return (
                <Pressable key={u.id} style={styles.relationRow} onPress={() => router.replace('/ela-detail', { deviceId: u.id })}>
                  <Text style={styles.relationCode}>{u.code}</Text>
                  <Text style={styles.relationName}>{u.name}</Text>
                  <Text style={[styles.relationState, { color: uOn ? '#D32F2F' : '#1565C0' }]}>
                    {uOn ? '带电' : '失电'}
                  </Text>
                </Pressable>
              );
            })
          )}
          <Text style={[styles.subLabel, { marginTop: 12 }]}>{device.type === 'tieSwitch' ? '关联设备' : '下游设备'}（{downstreamDevices.length}）</Text>
          {downstreamDevices.length === 0 ? (
            <Text style={styles.emptyLine}>无</Text>
          ) : (
            downstreamDevices.map((u) => {
              const uOn = energized.get(u.id) === true;
              return (
                <Pressable key={u.id} style={styles.relationRow} onPress={() => router.replace('/ela-detail', { deviceId: u.id })}>
                  <Text style={styles.relationCode}>{u.code}</Text>
                  <Text style={styles.relationName}>{u.name}</Text>
                  <Text style={[styles.relationState, { color: uOn ? '#D32F2F' : '#1565C0' }]}>
                    {uOn ? '带电' : '失电'}
                  </Text>
                </Pressable>
              );
            })
          )}
        </View>

        {/* 停送电操作 */}
        <Pressable
          style={[styles.actionBtn, { backgroundColor: isOn ? '#D32F2F' : '#1565C0' }]}
          onPress={togglePower}
        >
          <Text style={styles.actionBtnText}>
            {device.type === 'generator' ? (isOn ? '停止发电机' : '启动发电机') : isOn ? '执行停电' : '执行送电'}
          </Text>
        </Pressable>
        <Text style={styles.tip}>
          {device.type === 'generator'
            ? '发电机启动后为下游负荷供电（带电）；停机后其下游按上游关系自动失电。'
            : '停电后，本设备及其下游设备将自动失电并计入失电清单；送电后按上游关系自动恢复。'}
        </Text>
      </ScrollView>
    </Screen>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  missingText: { fontSize: 15, color: '#627D98', marginBottom: 16 },
  backBtn: { backgroundColor: '#102A43', paddingHorizontal: 20, paddingVertical: 10, borderRadius: 10 },
  backBtnText: { color: '#FFFFFF', fontWeight: '600' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  backButton: { paddingVertical: 6, paddingRight: 12, width: 60 },
  backButtonText: { fontSize: 16, color: '#102A43', fontWeight: '700' },
  editButton: { paddingVertical: 6, paddingLeft: 12, width: 60, alignItems: 'flex-end' },
  editButtonText: { fontSize: 15, color: '#1565C0', fontWeight: '700' },
  headerTitle: { fontSize: 18, fontWeight: '800', color: '#102A43' },
  statusCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.04)',
  },
  statusDot: { width: 16, height: 16, borderRadius: 8 },
  statusTitle: { fontSize: 20, fontWeight: '800', color: '#102A43' },
  statusName: { fontSize: 13, color: '#486581', marginTop: 2 },
  statusText: { fontSize: 18, fontWeight: '800' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 16,
    marginTop: 14,
  },
  cardTitle: { fontSize: 15, fontWeight: '800', color: '#102A43', marginBottom: 10 },
  sectionHint: { fontSize: 12, color: '#829AB1', lineHeight: 17, marginBottom: 10 },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#EEF3F8' },
  infoLabel: { fontSize: 13, color: '#627D98' },
  infoValue: { fontSize: 13, color: '#102A43', fontWeight: '600', maxWidth: '60%', textAlign: 'right' },
  subLabel: { fontSize: 13, fontWeight: '700', color: '#334E68', marginBottom: 6 },
  emptyLine: { fontSize: 12, color: '#829AB1', marginBottom: 4 },
  relationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F7FAFC',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 6,
  },
  relationCode: { fontSize: 13, fontWeight: '700', color: '#102A43', width: 90 },
  relationName: { fontSize: 12, color: '#486581', flex: 1 },
  relationState: { fontSize: 12, fontWeight: '700' },
  actionBtn: {
    marginTop: 18,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  actionBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  tip: { fontSize: 11, color: '#829AB1', lineHeight: 16, marginTop: 10 },
});
