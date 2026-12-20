/**
 * ELA 设备表单页（全屏路由页面，替代原 overlay 弹窗）
 *
 * 从 ELA 管理列表页（ela-edit）通过 router.push 进入：
 * - 新增：/ela-device-form?add=1&level=10kV
 * - 编辑：/ela-device-form?deviceId=<id>
 *
 * 编码「选择」/ 上游「选择」/ 触点「选择」都导航到独立的设备选择页
 * （ela-device-picker），选择后返回本页并通过 picker-store 取回结果。
 *
 * 全屏页面方案消除了 Android 上 overlay 弹窗 + 键盘 + 多层监听互相干扰的
 * 全部历史问题（v15-v18 反复出现的触摸无响应/布局抖动/白条/闪退）。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  TextInput,
  Alert,
  Keyboard,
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
} from '../../utils/database';
import { canDeleteDevice } from '../../lib/electrical/topology';
import {
  DEVICE_TYPE_NAMES,
  upstreamCodeOf,
  type AppData,
  type DeviceType,
  type ElectricalDevice,
  type VoltageLevel,
} from '../../lib/electrical/types';
import { takePickerResult } from '../../lib/electrical/picker-store';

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

export default function DeviceFormScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ add?: string; deviceId?: string; level?: VoltageLevel }>();
  const initialLevel: VoltageLevel =
    params.level && (VOLTAGE_LEVELS as VoltageLevel[]).includes(params.level) ? params.level : '10kV';

  const [data, setData] = useState<AppData | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm(initialLevel));
  /** 编码是否锁定（从台账带出后不可修改；编辑已有设备也锁定） */
  const [codeLocked, setCodeLocked] = useState(false);
  /** 表单是否已就绪（编辑时等待 data 加载完成后填充） */
  const [ready, setReady] = useState(false);
  /** 可选类型/电压等级：内置选项 + 用户自定义新增的选项 */
  const [typeOptions, setTypeOptions] = useState<DeviceType[]>(DEVICE_TYPES);
  const [levelOptions, setLevelOptions] = useState<VoltageLevel[]>(VOLTAGE_LEVELS);
  const [customTypeOpen, setCustomTypeOpen] = useState(false);
  const [customTypeText, setCustomTypeText] = useState('');
  const [customLevelOpen, setCustomLevelOpen] = useState(false);
  const [customLevelText, setCustomLevelText] = useState('');

  const isEditing = editingId !== null;

  const load = useCallback(async () => {
    const d = await loadAppData();
    setData(d);
  }, []);

  // 数据只在进入页面时加载一次（loadAppData 已改为 lite 查询，不读图片/视频大字段）。
  // 编辑模式从选择页返回时再刷新一次，新增模式返回不重复加载，减少无谓等待。
  useEffect(() => {
    void load();
  }, [load]);

  useFocusEffect(
    useCallback(() => {
      if (params.deviceId) void load();
    }, [load, params.deviceId]),
  );

  // 初始化表单（仅首次，避免聚焦重新加载 data 时覆盖用户未保存的输入）：
  // add=1 新增；deviceId 编辑（等 data 就绪后填充）
  const initRef = React.useRef(false);
  useEffect(() => {
    if (initRef.current) return;
    if (params.add === '1') {
      initRef.current = true;
      setEditingId(null);
      setForm(emptyForm(initialLevel));
      setCodeLocked(false);
      setReady(true);
      return;
    }
    if (params.deviceId && data) {
      const target = data.devices.find((d) => d.id === params.deviceId);
      if (target) {
        initRef.current = true;
        setEditingId(target.id);
        setForm(formFromDevice(target));
        setCodeLocked(true);
        setReady(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.add, params.deviceId, data, initialLevel]);

  // 从设备选择页返回：取走选择结果并应用
  useFocusEffect(
    useCallback(() => {
      const r = takePickerResult();
      if (!r) return;
      if (r.mode === 'code') {
        setForm((prev) => ({
          ...prev,
          code: r.code ?? r.text,
          name: r.name || prev.name,
          cabinetNo: r.bodyLocation || prev.cabinetNo,
          position: r.bodyLocation || prev.position,
        }));
        setCodeLocked(true);
      } else if (r.mode === 'upstream') {
        setForm((prev) => {
          const next = [...prev.upstreamCodes];
          next[r.index] = r.text;
          return { ...prev, upstreamCodes: next };
        });
      } else if (r.mode === 'tie') {
        setForm((prev) => {
          const next = [...prev.tieConnections];
          next[r.index] = r.text;
          return { ...prev, tieConnections: next };
        });
      }
    }, []),
  );

  const allCodes = useMemo(() => (data ? data.devices.map((d) => d.code) : []), [data]);

  /** 返回上一页（带兜底：无上一屏时回 ELA 列表） */
  const goBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/ela-edit');
    }
  }, [router]);

  const setFormField = useCallback(<K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  }, []);

  /**
   * 退出文本框编辑态：Keyboard.dismiss() 会同时收起键盘并清除输入框焦点。
   * 用户要求的两条规则都收敛到这里：
   * 1) 用户收起键盘（返回键/下滑/点空白）→ keyboardDidHide 里再 dismiss 一次，确保焦点不残留；
   * 2) 用户点击非文本框区域 → 根视图 capture 阶段先 dismiss，再让被点的按钮正常响应。
   */
  const exitEditing = useCallback(() => {
    Keyboard.dismiss();
  }, []);

  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidHide', () => {
      // 焦点残留会让 Android 上的按钮首次点击被当作「收键盘」而失效，这里强制清除
      Keyboard.dismiss();
    });
    return () => sub.remove();
  }, []);

  /** 编辑已有设备时，把设备上的自定义类型/电压补进可选列表，避免选中态丢失 */
  useEffect(() => {
    if (!ready) return;
    setTypeOptions((prev) => (prev.includes(form.type) ? prev : [...prev, form.type]));
    setLevelOptions((prev) => (prev.includes(form.voltageLevel) ? prev : [...prev, form.voltageLevel]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const pickType = useCallback(
    (t: DeviceType) => {
      exitEditing();
      setForm((prev) => ({
        ...prev,
        type: t,
        orientation: t === 'tieSwitch' ? 'h' : prev.orientation ?? 'v',
      }));
    },
    [exitEditing],
  );

  const pickLevel = useCallback(
    (lv: VoltageLevel) => {
      exitEditing();
      setFormField('voltageLevel', lv);
    },
    [exitEditing, setFormField],
  );

  /** 确认新增自定义类型 */
  const confirmCustomType = useCallback(() => {
    const v = customTypeText.trim();
    if (!v) {
      setCustomTypeOpen(false);
      return;
    }
    const val = v as unknown as DeviceType;
    setTypeOptions((prev) => (prev.includes(val) ? prev : [...prev, val]));
    setForm((prev) => ({
      ...prev,
      type: val,
      orientation: prev.orientation ?? 'v',
    }));
    setCustomTypeOpen(false);
    setCustomTypeText('');
    exitEditing();
  }, [customTypeText, exitEditing]);

  /** 确认新增自定义电压等级 */
  const confirmCustomLevel = useCallback(() => {
    const v = customLevelText.trim();
    if (!v) {
      setCustomLevelOpen(false);
      return;
    }
    const val = v as unknown as VoltageLevel;
    setLevelOptions((prev) => (prev.includes(val) ? prev : [...prev, val]));
    setFormField('voltageLevel', val);
    setCustomLevelOpen(false);
    setCustomLevelText('');
    exitEditing();
  }, [customLevelText, exitEditing, setFormField]);

  /** 类型 chips：依赖稳定，输入其他字段时不会重渲染整排按钮 */
  const typeChips = useMemo(
    () => (
      <View style={styles.typeRow}>
        {typeOptions.map((t) => (
          <Pressable
            key={t}
            style={[styles.typeChip, form.type === t && styles.typeChipActive]}
            onPress={() => pickType(t)}
          >
            <Text style={[styles.typeChipText, form.type === t && styles.typeChipTextActive]}>
              {DEVICE_TYPE_NAMES[t] ?? t}
            </Text>
          </Pressable>
        ))}
        <Pressable
          style={[styles.typeChip, styles.typeChipAdd]}
          onPress={() => {
            exitEditing();
            setCustomTypeOpen(true);
          }}
        >
          <Text style={styles.typeChipAddText}>＋ 自定义</Text>
        </Pressable>
      </View>
    ),
    [typeOptions, form.type, pickType, exitEditing],
  );

  /** 电压等级 chips */
  const levelChips = useMemo(
    () => (
      <View style={styles.typeRow}>
        {levelOptions.map((lv) => (
          <Pressable
            key={lv}
            style={[styles.typeChip, form.voltageLevel === lv && styles.typeChipActive]}
            onPress={() => pickLevel(lv)}
          >
            <Text style={[styles.typeChipText, form.voltageLevel === lv && styles.typeChipTextActive]}>
              {lv}
            </Text>
          </Pressable>
        ))}
        <Pressable
          style={[styles.typeChip, styles.typeChipAdd]}
          onPress={() => {
            exitEditing();
            setCustomLevelOpen(true);
          }}
        >
          <Text style={styles.typeChipAddText}>＋ 自定义</Text>
        </Pressable>
      </View>
    ),
    [levelOptions, form.voltageLevel, pickLevel, exitEditing],
  );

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

  /** 更新联络开关指定连接设备输入行 */
  const updateTieConn = useCallback((index: number, value: string) => {
    setForm((prev) => {
      const next = [...prev.tieConnections];
      next[index] = value;
      return { ...prev, tieConnections: next };
    });
  }, []);

  /** 导航到设备选择页 */
  const goPickCode = useCallback(() => {
    Keyboard.dismiss();
    router.push('/ela-device-picker', { mode: 'code' });
  }, [router]);

  const goPickUpstream = useCallback(
    (index: number) => {
      Keyboard.dismiss();
      router.push('/ela-device-picker', { mode: 'upstream', index, selfCode: form.code.trim() });
    },
    [router, form.code],
  );

  const goPickTie = useCallback(
    (index: number) => {
      Keyboard.dismiss();
      router.push('/ela-device-picker', { mode: 'tie', index, selfCode: form.code.trim() });
    },
    [router, form.code],
  );

  const validateForm = useCallback((): string | null => {
    if (!form.code.trim()) return '请填写设备编码';
    if (!form.name.trim()) return '请填写设备名称';
    const ups = form.upstreamCodes.map((s) => s.trim()).filter(Boolean);
    if (ups.some((u) => upstreamCodeOf(u).toLowerCase() === form.code.trim().toLowerCase())) {
      return '上游编码不能包含设备自身';
    }
    return null;
  }, [form]);

  const handleSave = useCallback(async () => {
    Keyboard.dismiss();
    if (!data) {
      // 数据还没就绪（进入页面后极短时间内点保存）：提示并补一次加载，避免「点了没反应」
      Alert.alert('数据准备中', '正在读取本地台账，请稍候再点一次。');
      void load();
      return;
    }
    const err = validateForm();
    if (err) {
      Alert.alert('信息不完整', err);
      return;
    }
    const ups = form.upstreamCodes.map((s: string) => s.trim()).filter(Boolean);
    const code = form.code.trim();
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
      goBack();
      Alert.alert('已保存', isEditing ? `设备 "${code}" 修改已保存。` : `设备 "${code}" 已新增。`);
    } catch (e) {
      Alert.alert('保存失败', e instanceof Error ? e.message : '未知错误');
    }
  }, [data, form, editingId, isEditing, validateForm, goBack, load]);

  const handleDelete = useCallback(() => {
    if (!data || !isEditing) return;
    const device = data.devices.find((d) => d.id === editingId);
    if (!device) return;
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
              goBack();
              Alert.alert('已删除', `设备 "${device.code}" 已删除。`);
            } catch (e) {
              Alert.alert('删除失败', e instanceof Error ? e.message : '未知错误');
            }
          },
        },
      ],
    );
  }, [data, editingId, isEditing, goBack]);

  const title = isEditing ? `修改设备 ${form.code}` : '新增设备';

  return (
    <Screen statusBarStyle="dark" safeAreaEdges={['left', 'right', 'bottom']}>
        <View
          style={[styles.page, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 16 }]}
          onStartShouldSetResponderCapture={() => {
            // 点击任何非文本框区域：先收起键盘并清除输入框焦点（退出文本框选择态），
            // 但不拦截触摸（return false），让被点的按钮照常响应
            Keyboard.dismiss();
            return false;
          }}
        >
          <View style={styles.header}>
            <Pressable
              style={styles.backButton}
              onPress={goBack}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Text style={styles.backButtonText}>‹ 返回</Text>
            </Pressable>
            <Text style={styles.headerTitle} numberOfLines={1}>{title}</Text>
            <Pressable style={styles.saveBtn} onPress={handleSave} disabled={!ready}>
              <Text style={styles.saveBtnText}>{isEditing ? '保存' : '新增'}</Text>
            </Pressable>
          </View>

          {!ready ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>加载中…</Text>
            </View>
          ) : (
            <ScrollView
              contentContainerStyle={styles.form}
              keyboardShouldPersistTaps="always"
            >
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
                {!isEditing ? (
                  <Pressable style={styles.upstreamPickBtn} onPress={goPickCode}>
                    <Text style={styles.upstreamPickText}>选择</Text>
                  </Pressable>
                ) : null}
              </View>
              {!isEditing ? (
                <Text style={styles.labelHint}>「选择」从 EQL 查找并选择编码，自动带出名称 / 柜号 / 位置（取本体位置），编码锁定、其余可改；也可直接输入新编码新建台账记录</Text>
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
              {typeChips}
              {customTypeOpen ? (
                <View style={styles.customRow}>
                  <TextInput
                    style={[styles.input, styles.customInput]}
                    value={customTypeText}
                    onChangeText={setCustomTypeText}
                    placeholder="输入新类型名称，如 变频器"
                    placeholderTextColor="#9FB3C8"
                    autoFocus
                    returnKeyType="done"
                    onSubmitEditing={confirmCustomType}
                  />
                  <Pressable style={styles.customOkBtn} onPress={confirmCustomType}>
                    <Text style={styles.customOkText}>确定</Text>
                  </Pressable>
                  <Pressable
                    style={styles.customCancelBtn}
                    onPress={() => {
                      setCustomTypeOpen(false);
                      setCustomTypeText('');
                      exitEditing();
                    }}
                  >
                    <Text style={styles.customCancelText}>取消</Text>
                  </Pressable>
                </View>
              ) : null}

              <Text style={styles.label}>电压等级 *</Text>
              {levelChips}
              {customLevelOpen ? (
                <View style={styles.customRow}>
                  <TextInput
                    style={[styles.input, styles.customInput]}
                    value={customLevelText}
                    onChangeText={setCustomLevelText}
                    placeholder="输入新电压等级，如 6kV"
                    placeholderTextColor="#9FB3C8"
                    autoFocus
                    returnKeyType="done"
                    onSubmitEditing={confirmCustomLevel}
                  />
                  <Pressable style={styles.customOkBtn} onPress={confirmCustomLevel}>
                    <Text style={styles.customOkText}>确定</Text>
                  </Pressable>
                  <Pressable
                    style={styles.customCancelBtn}
                    onPress={() => {
                      setCustomLevelOpen(false);
                      setCustomLevelText('');
                      exitEditing();
                    }}
                  >
                    <Text style={styles.customCancelText}>取消</Text>
                  </Pressable>
                </View>
              ) : null}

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
                      <Pressable style={styles.upstreamPickBtn} onPress={() => goPickTie(idx)}>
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
                      <Pressable style={styles.upstreamPickBtn} onPress={() => goPickUpstream(idx)}>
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

              {isEditing ? (
                <Pressable style={styles.deleteBtn} onPress={handleDelete}>
                  <Text style={styles.deleteBtnText}>删除该设备</Text>
                </Pressable>
              ) : null}

              <Text style={styles.tip}>
                删除规则：须从下游逐级往上删除，有下游设备引用时不能直接删除上游设备。
              </Text>
            </ScrollView>
          )}
        </View>
    </Screen>
  );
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
  page: { flex: 1, paddingHorizontal: 16 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  backButton: { paddingVertical: 6, paddingRight: 12, width: 64 },
  backButtonText: { fontSize: 16, color: '#102A43', fontWeight: '700' },
  headerTitle: { flex: 1, fontSize: 17, fontWeight: '800', color: '#102A43', textAlign: 'center' },
  saveBtn: {
    backgroundColor: '#102A43',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    width: 64,
    alignItems: 'center',
  },
  saveBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  emptyCard: {
    backgroundColor: '#F7FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E4EAF0',
    padding: 24,
    alignItems: 'center',
  },
  emptyText: { fontSize: 13, color: '#829AB1' },
  form: { paddingBottom: 24 },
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
  inputLocked: { backgroundColor: '#EDF1F5', color: '#829AB1' },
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
  /** 「＋ 自定义」入口样式：虚线边框区别于已选项 */
  typeChipAdd: {
    backgroundColor: '#FFFFFF',
    borderStyle: 'dashed',
    borderColor: '#829AB1',
  },
  typeChipAddText: { fontSize: 13, fontWeight: '600', color: '#486581' },
  customRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  customInput: { flex: 1, marginBottom: 0 },
  customOkBtn: {
    backgroundColor: '#102A43',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  customOkText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  customCancelBtn: {
    backgroundColor: '#EDF2F7',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  customCancelText: { color: '#486581', fontSize: 13, fontWeight: '700' },
  deleteBtn: {
    marginTop: 22,
    alignItems: 'center',
    paddingVertical: 13,
    borderRadius: 12,
    backgroundColor: '#FDECEA',
    borderWidth: 1,
    borderColor: '#F5B5AC',
  },
  deleteBtnText: { fontSize: 15, fontWeight: '700', color: '#C0392B' },
  tip: { fontSize: 11, color: '#829AB1', lineHeight: 16, marginTop: 14 },
});
