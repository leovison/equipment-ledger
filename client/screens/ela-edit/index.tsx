/**
 * 修改管理页
 * - 展示当前电压等级全部设备（按柜号排序）
 * - 新增设备：编码/名称/类型/电压等级/上游/柜号/位置
 * - 编辑设备：允许修改任何信息，保存前弹出确认框
 * - 删除设备：须从下游逐级往上删除，不能直接删除仍有下游的设备
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  TextInput,
  Alert,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { Screen } from '../../components/Screen';
import { useSafeRouter, useSafeSearchParams } from '../../hooks/useSafeRouter';
import { loadAppData, loadElaMeta, saveElaMeta } from '../../lib/electrical/storage';
import {
  createEquipment,
  updateEquipment,
  deleteEquipment,
  getEquipmentByCode,
  queryEquipment,
  type Equipment,
} from '../../utils/database';
import { sortByCabinet, canDeleteDevice, computeEnergized } from '../../lib/electrical/topology';
import { matchesKeyword } from '../../utils/search';
import {
  DEVICE_TYPE_NAMES,
  formatUpstreamRef,
  splitUpstreamRef,
  upstreamCodeOf,
  type AppData,
  type DeviceType,
  type ElectricalDevice,
  type VoltageLevel,
} from '../../lib/electrical/types';

const VOLTAGE_LEVELS: VoltageLevel[] = ['10kV', '400V', '220kV', '220V', '48V'];
const DEVICE_TYPES: DeviceType[] = ['busbar', 'switch', 'doubleSwitch', 'tieSwitch', 'doubleTransformer', 'transformer', 'load', 'generator', 'battery'];

interface FormState {
  code: string;
  name: string;
  type: DeviceType;
  voltageLevel: VoltageLevel;
  /** 上游供电设备编码列表（默认一个，可添加多个） */
  upstreamCodes: string[];
  cabinetNo: string;
  position: string;
  /** 失电处置措施（预案） */
  disposal: string;
  /** 备注 */
  remark: string;
  /** 开关方向：v 垂直 / h 水平（switch/doubleSwitch/tieSwitch 有效） */
  orientation: 'h' | 'v';
  /** 联络开关两侧连接设备（不分上下游，固定两行） */
  tieConnections: string[];
}

function emptyForm(level: VoltageLevel): FormState {
  return {
    code: '',
    name: '',
    type: 'busbar',
    voltageLevel: level,
    upstreamCodes: [''],
    cabinetNo: '',
    position: '',
    disposal: '',
    remark: '',
    orientation: 'v',
    tieConnections: ['', ''],
  };
}

function formFromDevice(d: ElectricalDevice): FormState {
  return {
    code: d.code,
    name: d.name,
    type: d.type,
    voltageLevel: d.voltageLevel,
    upstreamCodes: d.upstreamCodes.length > 0 ? d.upstreamCodes : [''],
    cabinetNo: d.cabinetNo ?? '',
    position: d.position ?? '',
    disposal: d.disposal ?? '',
    remark: d.remark ?? '',
    orientation: d.orientation ?? (d.type === 'tieSwitch' ? 'h' : 'v'),
    tieConnections: (() => {
      const ties = d.tieConnections && d.tieConnections.length > 0 ? [...d.tieConnections] : [];
      while (ties.length < 2) ties.push('');
      return ties.slice(0, 2);
    })(),
  };
}

export default function EditScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ level?: VoltageLevel; add?: string; deviceId?: string }>();
  const initialLevel: VoltageLevel =
    params.level && (VOLTAGE_LEVELS as VoltageLevel[]).includes(params.level) ? params.level : '10kV';

  const [data, setData] = useState<AppData | null>(null);
  const [level, setLevel] = useState<VoltageLevel>(initialLevel);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm(initialLevel));
  const [pickerVisible, setPickerVisible] = useState(false);
  const [pickerIndex, setPickerIndex] = useState(0);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerTarget, setPickerTarget] = useState<'upstream' | 'tie'>('upstream');
  /** 台账选择弹窗（新增时从 EQL 台账查找并选择编码） */
  const [eqlPickerVisible, setEqlPickerVisible] = useState(false);
  const [eqlPickerQuery, setEqlPickerQuery] = useState('');
  const [eqlCandidates, setEqlCandidates] = useState<Equipment[]>([]);
  /** 编码是否锁定（从台账带出后不可修改；编辑已有设备也锁定） */
  const [codeLocked, setCodeLocked] = useState(false);

  /**
   * 弹窗键盘避让：组件级单一键盘监听，动态给弹窗容器加 paddingBottom。
   * 不使用 KeyboardAwareScrollView / 多层 KeyboardAvoidingView——
   * 主弹窗与台账选择弹窗叠加时多个键盘监听者会互相干扰（滚动抖动、触摸命中错位、渲染残留白条）。
   */
  const [kbHeight, setKbHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      setKbHeight(e.endCoordinates?.height ?? 0);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setKbHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const load = useCallback(async () => {
    const d = await loadAppData();
    setData(d);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // 自动打开弹窗：add=1 新增（管理页「新增」按钮）；deviceId 编辑指定设备（详情页「修改」按钮，直接进入编辑界面）
  const autoOpenedRef = useRef(false);
  const addOpenedRef = useRef(false);
  useEffect(() => {
    if (params.add === '1') {
      // 防重复：弹窗打开后立即清除参数与标记，避免新增未确认时再次触发打开
      if (addOpenedRef.current) return;
      addOpenedRef.current = true;
      const t = setTimeout(() => {
        setEditingId(null);
        setForm(emptyForm(level));
        setCodeLocked(false);
        setModalVisible(true);
        router.setParams({ add: undefined });
      }, 350);
      return () => clearTimeout(t);
    }
    if (params.deviceId) {
      // 等 data 加载完成后直接打开该设备的编辑弹窗（不再停留在修改清单）
      if (autoOpenedRef.current) return;
      const target = data?.devices.find((d) => d.id === params.deviceId);
      if (!target) return; // data 未就绪，等 data 变化后再次检查
      autoOpenedRef.current = true;
      setEditingId(target.id);
      setForm(formFromDevice(target));
      setCodeLocked(true);
      setModalVisible(true);
      router.setParams({ deviceId: undefined });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.add, params.deviceId, data]);

  // Android 返回键：优先关闭当前打开的弹窗（弹窗改为页面内 overlay 后替代原 Modal onRequestClose）
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (eqlPickerVisible) {
        setEqlPickerVisible(false);
        return true;
      }
      if (pickerVisible) {
        setPickerVisible(false);
        return true;
      }
      if (modalVisible) {
        setModalVisible(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [modalVisible, pickerVisible, eqlPickerVisible]);

  const levelDevices = useMemo(() => {
    if (!data) return [];
    return sortByCabinet(data.devices.filter((d) => d.voltageLevel === level));
  }, [data, level]);

  const allCodes = useMemo(() => {
    if (!data) return [];
    return data.devices.map((d) => d.code);
  }, [data]);

  const energized = useMemo(() => {
    if (!data) return new Map<string, boolean>();
    return computeEnergized(data.devices);
  }, [data]);

  const openAdd = useCallback(() => {
    setEditingId(null);
    setForm(emptyForm(level));
    setCodeLocked(false);
    setModalVisible(true);
  }, [level]);

  const openEdit = useCallback(
    (device: ElectricalDevice) => {
      setEditingId(device.id);
      setForm(formFromDevice(device));
      setCodeLocked(true);
      setModalVisible(true);
    },
    [],
  );

  const validateForm = useCallback((): string | null => {
    if (!form.code.trim()) return '请填写设备编码';
    if (!form.name.trim()) return '请填写设备名称';
    // 上游编码校验：不能引用自身
    const ups = form.upstreamCodes
      .map((s) => s.trim())
      .filter(Boolean);
    if (ups.some((u) => upstreamCodeOf(u).toLowerCase() === form.code.trim().toLowerCase())) {
      return '上游编码不能包含设备自身';
    }
    return null;
  }, [form]);

  const handleSave = useCallback(async () => {
    Keyboard.dismiss();
    if (!data) return;
    const err = validateForm();
    if (err) {
      Alert.alert('信息不完整', err);
      return;
    }
    const ups = form.upstreamCodes
      .map((s: string) => s.trim())
      .filter(Boolean);
    const code = form.code.trim();
    const isEditing = editingId !== null;
    const name = form.name.trim();
    const bodyLocation = form.position.trim();
    const remark = form.remark.trim();
    // 上游供电设备信息写入编码对应设备的供电位置（多个电源逐行书写）
    const powerText = ups.join('\n');
    try {
      let eqlId: number;
      if (isEditing) {
        await updateEquipment(Number(editingId), {
          code,
          name,
          body_location: bodyLocation,
          remark,
          power_location: powerText,
        });
        eqlId = Number(editingId);
      } else {
        // 新增：编码已在 EQL 台账中则关联该设备（补充电气属性），否则创建新台账记录
        const existing = await getEquipmentByCode(code);
        if (existing) {
          await updateEquipment(existing.id, {
            code,
            name,
            body_location: bodyLocation,
            remark,
            power_location: powerText,
          });
          eqlId = existing.id;
        } else {
          const created = await createEquipment({
            code,
            name,
            body_location: bodyLocation,
            remark,
            power_location: powerText,
          });
          eqlId = created.id;
        }
      }
      // 保存电气扩展属性（meta）：编辑保留原有坐标/投运/手动布局，新增关联时保留已有扩展属性
      const meta = await loadElaMeta();
      const prevMeta = meta[String(eqlId)];
      const prevDevice = isEditing ? data.devices.find((d) => d.id === editingId) : undefined;
      meta[String(eqlId)] = {
        type: form.type,
        voltageLevel: form.voltageLevel,
        cabinetNo: form.cabinetNo.trim() || undefined,
        upstreamCodes: ups,
        switchedOn: prevDevice?.switchedOn ?? prevMeta?.switchedOn ?? true,
        x: prevDevice?.x ?? prevMeta?.x ?? defaultX(form.type, data.devices.filter((d) => d.voltageLevel === form.voltageLevel && d.type === form.type).length),
        y: prevDevice?.y ?? prevMeta?.y ?? (data.devices.reduce((m, d) => Math.max(m, d.y), 0) + 18),
        layoutManual: prevDevice?.layoutManual ?? prevMeta?.layoutManual ?? false,
        orientation: form.type === 'switch' || form.type === 'doubleSwitch' || form.type === 'tieSwitch' ? form.orientation : undefined,
        tieConnections: form.type === 'tieSwitch' ? form.tieConnections.map((s) => s.trim()) : undefined,
        disposal: form.disposal.trim() || undefined,
      };
      await saveElaMeta(meta);
      setModalVisible(false);
      await load();
      Alert.alert('已保存', isEditing ? `设备 "${code}" 修改已保存。` : `设备 "${code}" 已新增。`);
    } catch (e) {
      Alert.alert('保存失败', e instanceof Error ? e.message : '未知错误');
    }
  }, [data, form, editingId, validateForm, load]);

  const handleDelete = useCallback(
    (device: ElectricalDevice) => {
      if (!data) return;
      const { ok, downstream } = canDeleteDevice(device, data.devices);
      if (!ok) {
        Alert.alert(
          '无法删除',
          `设备 "${device.code}" 仍有 ${downstream.length} 个下游设备引用它：\n${downstream
            .map((d) => `${d.code}（${d.name}）`)
            .join('\n')}\n\n请先从下游逐级往上删除，不能直接删除上游设备。`,
        );
        return;
      }
      Alert.alert(
        '确认删除',
        `将删除设备 "${device.code}"（${device.name}）？\n删除后不可恢复。`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: async () => {
              try {
                await deleteEquipment(Number(device.id));
                const meta = await loadElaMeta();
                delete meta[String(device.id)];
                await saveElaMeta(meta);
                await load();
                Alert.alert('已删除', `设备 "${device.code}" 已删除。`);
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

  const setFormField = useCallback(<K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  }, []);

  /** 添加一个上游输入行（默认最多 6 个） */
  const addUpstream = useCallback(() => {
    setForm((prev) => {
      if (prev.upstreamCodes.length >= 6) return prev;
      return { ...prev, upstreamCodes: [...prev.upstreamCodes, ''] };
    });
  }, []);

  /** 更新指定上游输入行 */
  const updateUpstream = useCallback((index: number, value: string) => {
    setForm((prev) => {
      const next = [...prev.upstreamCodes];
      next[index] = value;
      return { ...prev, upstreamCodes: next };
    });
  }, []);

  /** 删除指定上游输入行（至少保留一行） */
  const removeUpstream = useCallback((index: number) => {
    setForm((prev) => {
      if (prev.upstreamCodes.length <= 1) return prev;
      return { ...prev, upstreamCodes: prev.upstreamCodes.filter((_, i) => i !== index) };
    });
  }, []);

  /** 打开设备选择弹窗（upstream=上游；tie=联络开关连接设备） */
  const openPicker = useCallback((index: number, target: 'upstream' | 'tie' = 'upstream') => {
    setPickerIndex(index);
    setPickerTarget(target);
    setPickerQuery('');
    setPickerVisible(true);
  }, []);

  /** 打开台账选择弹窗（新增时从 EQL 台账查找并选择编码） */
  const openEqlPicker = useCallback(() => {
    setEqlPickerQuery('');
    setEqlPickerVisible(true);
  }, []);

  /** 从台账选择设备：自动带出名称/柜号/位置（柜号与位置均取本体位置），编码锁定不可修改 */
  const selectFromEql = useCallback((row: Equipment) => {
    Keyboard.dismiss();
    setForm((prev) => ({
      ...prev,
      code: row.code,
      name: row.name || row.code,
      cabinetNo: row.body_location || '',
      position: row.body_location || '',
    }));
    setCodeLocked(true);
    setEqlPickerVisible(false);
  }, []);

  /**
   * 台账候选：打开时全量加载 EQL 设备台账（与 EQL 首页 queryEquipment() 完全一致），
   * 关键词改为内存过滤（matchesKeyword，匹配编码/名称/位置/备注，支持 * ? 通配符），
   * 避免 SQL LIKE + ESCAPE 在 Android 上偶发报错导致列表静默为空。
   */
  useEffect(() => {
    if (!eqlPickerVisible) return;
    let cancelled = false;
    (async () => {
      try {
        const rows = await queryEquipment();
        if (!cancelled) setEqlCandidates(rows);
      } catch {
        if (!cancelled) setEqlCandidates([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eqlPickerVisible]);

  const filteredEqlCandidates = useMemo(() => {
    const q = eqlPickerQuery.trim();
    if (!q) return eqlCandidates;
    return eqlCandidates.filter((r) =>
      matchesKeyword([r.code, r.name, r.body_location, r.operator_location, r.remark], q),
    );
  }, [eqlCandidates, eqlPickerQuery]);

  /** 更新联络开关指定连接设备输入行 */
  const updateTieConn = useCallback((index: number, value: string) => {
    setForm((prev) => {
      const next = [...prev.tieConnections];
      next[index] = value;
      return { ...prev, tieConnections: next };
    });
  }, []);

  /** 上游候选设备：EQL 台账设备（data 来自 EQL + 电气扩展合并），按编码/名称/柜号/位置模糊搜索 */
  const pickerCandidates = useMemo(() => {
    if (!data) return [];
    const q = pickerQuery.trim().toLowerCase();
    const self = form.code.trim().toLowerCase();
    return data.devices
      .filter((d) => {
        if (self && d.code.toLowerCase() === self) return false;
        if (!q) return true;
        return (
          d.code.toLowerCase().includes(q) ||
          d.name.toLowerCase().includes(q) ||
          (d.cabinetNo ?? '').toLowerCase().includes(q) ||
          (d.position ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.code.localeCompare(b.code, 'zh-Hans-CN'));
  }, [data, pickerQuery, form.code]);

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
            删除规则：须从下游逐级往上删除，有下游设备引用时不能直接删除上游设备；修改任何信息保存前都会弹出确认框。
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* 新增/编辑弹窗（页面内 overlay，绕开 RN 原生 Modal 在 Android 上的触摸响应问题） */}
      {modalVisible && (
        <View
          style={styles.modalOverlay}
          onStartShouldSetResponder={() => {
            Keyboard.dismiss();
            return false;
          }}
        >
          <Pressable
            style={styles.overlayBackdrop}
            onPress={() => {
              Keyboard.dismiss();
              setModalVisible(false);
            }}
          />
          <View style={[styles.modalRoot, kbHeight > 0 && { paddingBottom: kbHeight }]}>
          <View style={styles.modalCard}>
            <ScrollView
              style={styles.modalScroll}
              contentContainerStyle={styles.modalScrollContent}
              keyboardShouldPersistTaps="always"
            >
            <Text style={styles.modalTitle}>{editingId ? `修改设备 ${form.code}` : '新增设备'}</Text>

            <Text style={styles.label}>编码 *{codeLocked ? '（已锁定，来自台账）' : ''}</Text>
            <View style={styles.upstreamRow}>
              <TextInput
                style={[styles.input, styles.upstreamInput, codeLocked && styles.inputLocked]}
                value={form.code}
                onChangeText={(v) => setFormField('code', v)}
                editable={!codeLocked}
                placeholder="如 108BA / M3 / 编码3"
                placeholderTextColor="#9FB3C8"
              />
              {!editingId ? (
                <Pressable style={styles.upstreamPickBtn} onPress={openEqlPicker}>
                  <Text style={styles.upstreamPickText}>选择</Text>
                </Pressable>
              ) : null}
            </View>
            {!editingId ? (
              <Text style={styles.labelHint}>「选择」从 EQL 设备台账查找并选择编码，自动带出名称 / 柜号 / 位置（取本体位置），编码锁定、其余可改；也可直接输入新编码新建台账记录</Text>
            ) : null}

            <Text style={styles.label}>名称 *</Text>
            <TextInput
              style={styles.input}
              value={form.name}
              onChangeText={(v) => setFormField('name', v)}
              placeholder="如 10kV III段母线"
              placeholderTextColor="#9FB3C8"
            />

            <Text style={styles.label}>类型 *</Text>
            <View style={styles.typeRow}>
              {DEVICE_TYPES.map((t) => (
                <Pressable
                  key={t}
                  style={[styles.typeChip, form.type === t && styles.typeChipActive]}
                  onPress={() =>
                    setForm((prev) => ({
                      ...prev,
                      type: t,
                      orientation: t === 'tieSwitch' ? 'h' : prev.orientation ?? 'v',
                    }))
                  }
                >
                  <Text style={[styles.typeChipText, form.type === t && styles.typeChipTextActive]}>
                    {DEVICE_TYPE_NAMES[t]}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.label}>电压等级 *</Text>
            <View style={styles.typeRow}>
              {VOLTAGE_LEVELS.map((lv) => (
                <Pressable
                  key={lv}
                  style={[styles.typeChip, form.voltageLevel === lv && styles.typeChipActive]}
                  onPress={() => setFormField('voltageLevel', lv)}
                >
                  <Text style={[styles.typeChipText, form.voltageLevel === lv && styles.typeChipTextActive]}>
                    {lv}
                  </Text>
                </Pressable>
              ))}
            </View>

            {(form.type === 'switch' || form.type === 'doubleSwitch' || form.type === 'tieSwitch') && (
              <>
                <Text style={styles.label}>开关方向</Text>
                <View style={styles.typeRow}>
                  {(
                    [
                      { key: 'v', name: '垂直' },
                      { key: 'h', name: '水平' },
                    ] as const
                  ).map((o) => (
                    <Pressable
                      key={o.key}
                      style={[styles.typeChip, form.orientation === o.key && styles.typeChipActive]}
                      onPress={() => setFormField('orientation', o.key)}
                    >
                      <Text style={[styles.typeChipText, form.orientation === o.key && styles.typeChipTextActive]}>
                        {o.name}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </>
            )}

            {form.type === 'tieSwitch' ? (
              <>
                <Text style={styles.label}>触点连接设备（固定两个触点，不分上下游）</Text>
                <Text style={styles.labelHint}>触点1 / 触点2 各连接一台设备；对方为联络开关时需选择对方触点（如 108BB#C2），相同触点对之间只画一根连线</Text>
                {form.tieConnections.map((conn, idx) => (
                  <View key={idx} style={styles.upstreamRow}>
                    <TextInput
                      style={[styles.input, styles.upstreamInput]}
                      value={conn}
                      onChangeText={(v) => updateTieConn(idx, v)}
                      placeholder={`触点${idx + 1} 连接设备，如 108BB 或 108BB#C1`}
                      placeholderTextColor="#9FB3C8"
                    />
                    <Pressable style={styles.upstreamPickBtn} onPress={() => openPicker(idx, 'tie')}>
                      <Text style={styles.upstreamPickText}>选择</Text>
                    </Pressable>
                  </View>
                ))}
              </>
            ) : (
            <>
            <Text style={styles.label}>上游供电设备{allCodes.length > 0 ? `（共 ${allCodes.length} 台可选）` : ''}</Text>
            <Text style={styles.labelHint}>点击「选择」可从现有设备中搜索选取；也可直接输入编码；留空表示电源</Text>
            {form.upstreamCodes.map((up, idx) => (
              <View key={idx} style={styles.upstreamRow}>
                <TextInput
                  style={[styles.input, styles.upstreamInput]}
                  value={up}
                  onChangeText={(v) => updateUpstream(idx, v)}
                  placeholder={`上游 ${idx + 1}，如 108BB`}
                  placeholderTextColor="#9FB3C8"
                />
                <Pressable style={styles.upstreamPickBtn} onPress={() => openPicker(idx)}>
                  <Text style={styles.upstreamPickText}>选择</Text>
                </Pressable>
                {form.upstreamCodes.length > 1 && (
                  <Pressable
                    style={styles.upstreamRemoveBtn}
                    onPress={() => removeUpstream(idx)}
                  >
                    <Text style={styles.upstreamRemoveText}>✕</Text>
                  </Pressable>
                )}
              </View>
            ))}
            <Pressable style={styles.upstreamAddBtn} onPress={addUpstream}>
              <Text style={styles.upstreamAddText}>＋ 添加上游</Text>
            </Pressable>
            </>
            )}

            <Text style={styles.label}>柜号</Text>
            <TextInput
              style={styles.input}
              value={form.cabinetNo}
              onChangeText={(v) => setFormField('cabinetNo', v)}
              placeholder="如 G06"
              placeholderTextColor="#9FB3C8"
            />

            <Text style={styles.label}>位置</Text>
            <TextInput
              style={styles.input}
              value={form.position}
              onChangeText={(v) => setFormField('position', v)}
              placeholder="如 10kV 开关室"
              placeholderTextColor="#9FB3C8"
            />

            <Text style={styles.label}>处置措施（失电预案）</Text>
            <TextInput
              style={styles.input}
              value={form.disposal}
              onChangeText={(v) => setFormField('disposal', v)}
              placeholder="如 联系值班人员现场核查，恢复前禁止送电"
              placeholderTextColor="#9FB3C8"
              multiline
            />

            <Text style={styles.label}>备注</Text>
            <TextInput
              style={styles.input}
              value={form.remark}
              onChangeText={(v) => setFormField('remark', v)}
              placeholder="如 该开关为联络开关，双电源供电"
              placeholderTextColor="#9FB3C8"
              multiline
            />

            <View style={styles.modalActions}>
              <Pressable
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => {
                  Keyboard.dismiss();
                  setModalVisible(false);
                }}
              >
                <Text style={styles.modalBtnTextCancel}>取消</Text>
              </Pressable>
              <Pressable style={[styles.modalBtn, styles.modalBtnOk]} onPress={handleSave}>
                <Text style={styles.modalBtnTextOk}>{editingId ? '保存修改' : '确认新增'}</Text>
              </Pressable>
            </View>
            </ScrollView>
          </View>
          </View>
        </View>
      )}

      {/* 上游设备选择弹窗（页面内 overlay）：搜索现有设备，点击选择填入上游 */}
      {pickerVisible && (
        <View
          style={styles.pickerOverlay}
          onStartShouldSetResponder={() => {
            Keyboard.dismiss();
            return false;
          }}
        >
          <Pressable
            style={styles.overlayBackdrop}
            onPress={() => {
              Keyboard.dismiss();
              setPickerVisible(false);
            }}
          />
          <View style={[styles.pickerRoot, kbHeight > 0 && { paddingBottom: kbHeight }]}>
          <View style={styles.pickerCard}>
            <View style={styles.pickerHeader}>
              <Text style={styles.pickerTitle}>
                {pickerTarget === 'tie' ? '选择连接设备' : '选择上游设备'}（第 {pickerIndex + 1} 行）
              </Text>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setPickerVisible(false);
                }}
                hitSlop={8}
              >
                <Text style={styles.pickerClose}>✕</Text>
              </Pressable>
            </View>
            <TextInput
              style={[styles.input, styles.pickerSearch]}
              value={pickerQuery}
              onChangeText={setPickerQuery}
              placeholder="搜索编码 / 名称 / 位置"
              placeholderTextColor="#9FB3C8"
            />
            <ScrollView
              style={styles.pickerList}
              keyboardShouldPersistTaps="always"
            >
              {pickerCandidates.length === 0 ? (
                <Text style={styles.pickerEmpty}>无匹配设备{form.code ? '（或该设备是自身）' : ''}</Text>
              ) : (
                pickerCandidates.map((d) => (
                  <Pressable
                    key={d.id}
                    style={styles.pickerItem}
                    onPress={() => {
                      Keyboard.dismiss();
                      if (d.type === 'doubleTransformer') {
                        Alert.alert(
                          '选择出线',
                          `设备 "${d.code}" 是双出线变压器，请选择接入哪条出线：`,
                          [
                            { text: '取消', style: 'cancel' },
                            {
                              text: '出线1',
                              onPress: () => {
                                if (pickerTarget === 'tie') updateTieConn(pickerIndex, `${d.code}#1`);
                                else updateUpstream(pickerIndex, `${d.code}#1`);
                                setPickerVisible(false);
                              },
                            },
                            {
                              text: '出线2',
                              onPress: () => {
                                if (pickerTarget === 'tie') updateTieConn(pickerIndex, `${d.code}#2`);
                                else updateUpstream(pickerIndex, `${d.code}#2`);
                                setPickerVisible(false);
                              },
                            },
                          ],
                        );
                      } else if (pickerTarget === 'tie') {
                        if (d.type === 'tieSwitch') {
                          Alert.alert(
                            '选择对方触点',
                            `设备 "${d.code}" 是联络开关，请选择连接它的哪个触点：`,
                            [
                              { text: '取消', style: 'cancel' },
                              {
                                text: '触点1',
                                onPress: () => {
                                  updateTieConn(pickerIndex, `${d.code}#C1`);
                                  setPickerVisible(false);
                                },
                              },
                              {
                                text: '触点2',
                                onPress: () => {
                                  updateTieConn(pickerIndex, `${d.code}#C2`);
                                  setPickerVisible(false);
                                },
                              },
                            ],
                          );
                        } else {
                          updateTieConn(pickerIndex, d.code);
                          setPickerVisible(false);
                        }
                      } else {
                        updateUpstream(pickerIndex, d.code);
                        setPickerVisible(false);
                      }
                    }}
                  >
                    <View style={styles.pickerItemMain}>
                      <Text style={styles.pickerItemCode}>{d.code}</Text>
                      <Text style={styles.pickerItemName} numberOfLines={1}>{d.name}</Text>
                      <Text style={styles.pickerItemPos} numberOfLines={1}>
                        {d.position ? `位置：${d.position}` : d.cabinetNo ? `柜号：${d.cabinetNo}` : ''}
                      </Text>
                    </View>
                    <View style={styles.pickerItemMeta}>
                      <Text style={styles.pickerItemType}>{DEVICE_TYPE_NAMES[d.type]}</Text>
                      <Text style={styles.pickerItemLevel}>{d.voltageLevel}</Text>
                    </View>
                  </Pressable>
                ))
              )}
            </ScrollView>
          </View>
          </View>
        </View>
      )}

      {/* 台账选择弹窗（页面内 overlay）：新增时从 EQL 设备台账查找并选择编码 */}
      {eqlPickerVisible && (
        <View
          style={styles.pickerOverlay}
          onStartShouldSetResponder={() => {
            Keyboard.dismiss();
            return false;
          }}
        >
          <Pressable
            style={styles.overlayBackdrop}
            onPress={() => {
              Keyboard.dismiss();
              setEqlPickerVisible(false);
            }}
          />
          <View style={[styles.pickerRoot, kbHeight > 0 && { paddingBottom: kbHeight }]}>
          <View style={styles.pickerCard}>
            <View style={styles.pickerHeader}>
              <Text style={styles.pickerTitle}>从EQL设备台账选择</Text>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setEqlPickerVisible(false);
                }}
                hitSlop={8}
              >
                <Text style={styles.pickerClose}>✕</Text>
              </Pressable>
            </View>
            <TextInput
              style={[styles.input, styles.pickerSearch]}
              value={eqlPickerQuery}
              onChangeText={setEqlPickerQuery}
              placeholder="搜索编码 / 名称 / 位置"
              placeholderTextColor="#9FB3C8"
            />
            <ScrollView
              style={styles.pickerList}
              keyboardShouldPersistTaps="always"
            >
              {filteredEqlCandidates.length === 0 ? (
                <Text style={styles.pickerEmpty}>无匹配设备</Text>
              ) : (
                filteredEqlCandidates.map((r) => (
                  <Pressable key={r.id} style={styles.pickerItem} onPress={() => selectFromEql(r)}>
                    <View style={styles.pickerItemMain}>
                      <Text style={styles.pickerItemCode}>{r.code}</Text>
                      <Text style={styles.pickerItemName} numberOfLines={1}>{r.name || '未命名设备'}</Text>
                      <Text style={styles.pickerItemPos} numberOfLines={1}>
                        {r.body_location?.trim() ? `位置：${r.body_location.trim()}` : r.remark?.trim() ? `备注：${r.remark.trim()}` : '（无位置信息）'}
                      </Text>
                    </View>
                    <View style={styles.pickerItemMeta}>
                      <Text style={styles.pickerItemType}>{r.level?.trim() || '—'}</Text>
                    </View>
                  </Pressable>
                ))
              )}
            </ScrollView>
          </View>
          </View>
        </View>
      )}
    </Screen>
  );
}

/** 页面聚焦时重新加载数据（代替 useFocusEffect 避免额外依赖） */
function useFocusEffectShim(load: () => Promise<void>) {
  const ReactExpo = require('expo-router');
  const focus = ReactExpo.useFocusEffect;
  React.useEffect(() => {
    void load();
  }, [load, focus]);
}

function defaultX(type: DeviceType, siblingCount: number): number {
  // 新设备默认显示在图形下方：首个该类型设备居中（x=50），
  // 后续按同类型数量以 10.5 步长在 8~92 间均布（8 个位置循环），避免与已有设备重叠
  if (siblingCount === 0) return 50;
  return Math.round((8 + ((siblingCount - 1) % 8) * 10.5) * 100) / 100;
}

function defaultY(type: DeviceType): number {
  // 与拓扑布局 parser.autoLayout 的 LAYER_Y 保持一致
  switch (type) {
    case 'transformer':
      return 4;
    case 'generator':
      return 6;
    case 'battery':
      return 12;
    case 'busbar':
      return 20;
    case 'switch':
      return 38;
    case 'doubleSwitch':
      return 38;
    case 'doubleTransformer':
      return 38;
    case 'load':
      return 56;
    default:
      return 38;
  }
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
  modalOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'flex-end',
    zIndex: 100,
    elevation: 10,
  },
  overlayBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '92%',
    overflow: 'hidden',
  },
  modalScroll: {
    flexShrink: 1,
  },
  modalScrollContent: {
    padding: 20,
    paddingBottom: 32,
  },
  modalTitle: { fontSize: 17, fontWeight: '800', color: '#102A43', marginBottom: 14 },
  label: { fontSize: 12, fontWeight: '700', color: '#486581', marginTop: 10, marginBottom: 5 },
  labelHint: { fontSize: 11, color: '#829AB1', marginBottom: 6 },
  upstreamRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  upstreamInput: { flex: 1 },
  upstreamPickBtn: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#E3F2FD',
    borderWidth: 1,
    borderColor: '#90CAF9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  upstreamPickText: { fontSize: 13, color: '#1565C0', fontWeight: '700' },
  upstreamRemoveBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#FDECEA',
    borderWidth: 1,
    borderColor: '#F5B5AC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  upstreamRemoveText: { fontSize: 14, color: '#C0392B', fontWeight: '700' },
  upstreamAddBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#102A43',
    borderStyle: 'dashed',
  },
  upstreamAddText: { fontSize: 13, fontWeight: '700', color: '#102A43' },
  input: {
    backgroundColor: '#F7FAFC',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#D9E2EC',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#102A43',
  },
  typeRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  typeChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#BCCCDC',
    backgroundColor: '#F0F4F8',
  },
  typeChipActive: { backgroundColor: '#102A43', borderColor: '#102A43' },
  typeChipText: { fontSize: 13, fontWeight: '600', color: '#334E68' },
  typeChipTextActive: { color: '#FFFFFF' },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 20 },
  modalBtn: { flex: 1, alignItems: 'center', paddingVertical: 13, borderRadius: 12 },
  modalBtnCancel: { backgroundColor: '#F0F4F8', borderWidth: 1, borderColor: '#BCCCDC' },
  modalBtnOk: { backgroundColor: '#102A43' },
  modalBtnTextCancel: { fontSize: 15, fontWeight: '700', color: '#334E68' },
  modalBtnTextOk: { fontSize: 15, fontWeight: '800', color: '#FFFFFF' },
  pickerOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    padding: 20,
    zIndex: 110,
    elevation: 11,
  },
  pickerRoot: {
    flex: 1,
    justifyContent: 'center',
  },
  pickerCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    maxHeight: '78%',
    overflow: 'hidden',
  },
  pickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  pickerTitle: { fontSize: 16, fontWeight: '800', color: '#102A43' },
  pickerClose: { fontSize: 16, color: '#627D98', fontWeight: '700', padding: 2 },
  pickerSearch: { marginBottom: 10 },
  pickerList: { flexGrow: 0 },
  pickerEmpty: { textAlign: 'center', color: '#829AB1', fontSize: 13, paddingVertical: 24 },
  pickerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 11,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#EEF3F8',
  },
  pickerItemMain: { flex: 1, paddingRight: 10 },
  pickerItemCode: { fontSize: 14, fontWeight: '800', color: '#102A43' },
  pickerItemName: { fontSize: 12, color: '#486581', marginTop: 2 },
  pickerItemMeta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pickerItemType: {
    fontSize: 11,
    color: '#334E68',
    backgroundColor: '#E4EAF0',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  pickerItemLevel: { fontSize: 11, color: '#829AB1' },
  pickerItemPos: { fontSize: 11, color: '#829AB1', marginTop: 2 },
  inputLocked: { backgroundColor: '#EDF1F5', color: '#829AB1' },
});
