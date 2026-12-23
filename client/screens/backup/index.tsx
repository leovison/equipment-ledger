/**
 * 数据备份与恢复
 *
 * - 备份：勾选范围（EQL / MPR / ELA）→ 选择存放位置 → 生成 LIB_Backup_时间戳 文件夹
 *   （数据清单 manifest.json + media/images、media/videos 实体文件；ELA 含图形位置）
 * - 恢复：选择备份文件夹 → 显示备份信息 → 二次确认 → 用备份内容覆盖当前数据
 */
import React, { useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { Directory } from 'expo-file-system';
import { Screen } from '../../components/Screen';
import { useSafeRouter, useSafeSearchParams } from '../../hooks/useSafeRouter';
import {
  ALL_SCOPES,
  SCOPE_LABELS,
  type BackupManifest,
  type BackupScope,
  createBackup,
  openBackup,
  pickDirectory,
  restoreBackup,
  scopesOf,
} from '../../utils/backup';

type Busy = null | 'backup' | 'restore' | 'inspect';

export default function BackupScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ scope?: string }>();

  // 从 EQL / MPR / ELA 页面进入时，默认只勾选对应范围
  const initialScopes = useMemo<BackupScope[]>(() => {
    const s = params.scope;
    return s === 'eql' || s === 'mpr' || s === 'ela' ? [s] : [...ALL_SCOPES];
  }, [params.scope]);

  const [scopes, setScopes] = useState<BackupScope[]>(initialScopes);
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 已选中的待恢复备份 */
  const [pending, setPending] = useState<{
    dir: Directory;
    manifest: BackupManifest;
    available: BackupScope[];
  } | null>(null);
  const [restoreScopes, setRestoreScopes] = useState<BackupScope[]>([...ALL_SCOPES]);

  const toggleScope = useCallback((scope: BackupScope) => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }, []);

  const toggleRestoreScope = useCallback((scope: BackupScope) => {
    setRestoreScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }, []);

  const backupSummary = useMemo(() => scopes.map((s) => SCOPE_LABELS[s]).join('、'), [scopes]);

  const handleBackup = useCallback(async () => {
    if (scopes.length === 0) {
      setError('请至少选择一个备份范围');
      return;
    }
    setError(null);
    setMessage(null);
    setBusy('backup');
    try {
      const target = await pickDirectory();
      if (!target) {
        setBusy(null);
        return;
      }
      const result = await createBackup(target, scopes);
      setMessage(
        `备份完成：${result.dirName}\n` +
          `设备台账 ${result.counts.equipment} 条 · 仪表台账 ${result.counts.mpr} 条 · 电气图 ${result.counts.ela} 台\n` +
          `图片 ${result.counts.images} 个 · 视频 ${result.counts.videos} 个`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : '备份失败，请重试');
    } finally {
      setBusy(null);
    }
  }, [scopes]);

  const handleInspect = useCallback(async () => {
    setError(null);
    setMessage(null);
    setPending(null);
    setBusy('inspect');
    try {
      const picked = await pickDirectory();
      if (!picked) {
        setBusy(null);
        return;
      }
      const { dir, manifest } = await openBackup(picked);
      const available = scopesOf(manifest);
      if (available.length === 0) {
        throw new Error('该备份里没有可恢复的数据');
      }
      setPending({ dir, manifest, available });
      setRestoreScopes(available);
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取备份失败');
    } finally {
      setBusy(null);
    }
  }, []);

  const handleRestore = useCallback(() => {
    if (!pending) return;
    const chosen = restoreScopes.filter((s) => pending.available.includes(s));
    if (chosen.length === 0) {
      setError('请至少选择一个恢复范围');
      return;
    }
    const c = pending.manifest.counts;
    const detail =
      `备份时间：${new Date(pending.manifest.createdAt).toLocaleString()}\n` +
      `设备台账 ${c.equipment} 条 · 仪表台账 ${c.mpr} 条 · 电气图 ${c.ela} 台 · 图片 ${c.images} 个 · 视频 ${c.videos} 个\n\n` +
      '恢复将用备份内容覆盖当前数据，当前数据会被清空。建议先做一次备份再恢复。';
    Alert.alert('确认恢复？', detail, [
      { text: '取消', style: 'cancel' },
      {
        text: '覆盖恢复',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusy('restore');
            setError(null);
            setMessage(null);
            try {
              const result = await restoreBackup(pending.dir, pending.manifest, chosen);
              setMessage(
                `恢复完成：设备台账 ${result.equipment} 条 · 仪表台账 ${result.mpr} 条 · 电气图 ${result.ela} 台\n` +
                  `图片 ${result.images} 个 · 视频 ${result.videos} 个` +
                  (result.skipped > 0 ? `\n跳过 ${result.skipped} 条（编码重复或数据异常）` : ''),
              );
              setPending(null);
            } catch (e) {
              setError(e instanceof Error ? e.message : '恢复失败，请重试');
            } finally {
              setBusy(null);
            }
          })();
        },
      },
    ]);
  }, [pending, restoreScopes]);

  return (
    <Screen statusBarStyle="light" safeAreaEdges={['left', 'right', 'bottom']}>
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
        <Pressable
          onPress={() => router.back()}
          hitSlop={12}
          style={styles.backBtn}
        >
          <Ionicons name="chevron-back" size={24} color="#FFFFFF" />
        </Pressable>
        <Text style={styles.headerTitle}>数据备份与恢复</Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
      >
        {/* 备份 */}
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <Ionicons name="cloud-upload-outline" size={18} color="#0E5FAF" />
            <Text style={styles.cardTitle}>备份数据</Text>
          </View>
          <Text style={styles.cardHint}>
            备份内容包含数据清单和全部图片、视频；ELA 还会记录电气图中每台设备的位置和连线走线微调。
          </Text>
          <Text style={styles.sectionLabel}>备份范围</Text>
          <View style={styles.chipRow}>
            {ALL_SCOPES.map((s) => {
              const active = scopes.includes(s);
              return (
                <Pressable
                  key={s}
                  onPress={() => toggleScope(s)}
                  style={[styles.chip, active && styles.chipActive]}
                >
                  <Ionicons
                    name={active ? 'checkmark-circle' : 'ellipse-outline'}
                    size={15}
                    color={active ? '#FFFFFF' : '#5A6B80'}
                  />
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {SCOPE_LABELS[s]}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.sectionLabel}>存放位置</Text>
          <Text style={styles.cardHint}>
            点击下方按钮后选择文件夹，备份会保存为其中的 LIB_Backup_日期_时间 子文件夹。
          </Text>
          <Pressable
            style={[styles.primaryBtn, busy !== null && styles.btnDisabled]}
            onPress={handleBackup}
            disabled={busy !== null}
          >
            {busy === 'backup' ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <Ionicons name="folder-open-outline" size={17} color="#FFFFFF" />
            )}
            <Text style={styles.primaryBtnText}>
              {busy === 'backup' ? '正在备份…' : '选择存放位置并备份'}
            </Text>
          </Pressable>
          <Text style={styles.planText}>当前范围：{backupSummary || '未选择'}</Text>
        </View>

        {/* 恢复 */}
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <Ionicons name="download-outline" size={18} color="#B44D12" />
            <Text style={styles.cardTitle}>恢复数据</Text>
          </View>
          <Text style={styles.cardHint}>
            选择备份所在文件夹，恢复会用它覆盖当前数据。ELA 的图形位置依赖设备台账记录，建议 EQL 与 ELA 一起恢复。
          </Text>
          <Pressable
            style={[styles.outlineBtn, busy !== null && styles.btnDisabled]}
            onPress={handleInspect}
            disabled={busy !== null}
          >
            {busy === 'inspect' ? (
              <ActivityIndicator color="#B44D12" size="small" />
            ) : (
              <Ionicons name="folder-outline" size={17} color="#B44D12" />
            )}
            <Text style={styles.outlineBtnText}>
              {busy === 'inspect' ? '正在读取…' : '选择备份文件夹'}
            </Text>
          </Pressable>

          {pending ? (
            <View style={styles.pendingBox}>
              <Text style={styles.pendingTitle}>已选择备份</Text>
              <Text style={styles.pendingLine}>
                备份时间：{new Date(pending.manifest.createdAt).toLocaleString()}
              </Text>
              <Text style={styles.pendingLine}>
                设备台账 {pending.manifest.counts.equipment} 条 · 仪表台账{' '}
                {pending.manifest.counts.mpr} 条 · 电气图 {pending.manifest.counts.ela} 台
              </Text>
              <Text style={styles.pendingLine}>
                图片 {pending.manifest.counts.images} 个 · 视频 {pending.manifest.counts.videos} 个
              </Text>
              <Text style={styles.sectionLabel}>恢复范围</Text>
              <View style={styles.chipRow}>
                {pending.available.map((s) => {
                  const active = restoreScopes.includes(s);
                  return (
                    <Pressable
                      key={s}
                      onPress={() => toggleRestoreScope(s)}
                      style={[styles.chip, active && styles.chipActiveWarn]}
                    >
                      <Ionicons
                        name={active ? 'checkmark-circle' : 'ellipse-outline'}
                        size={15}
                        color={active ? '#FFFFFF' : '#5A6B80'}
                      />
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>
                        {SCOPE_LABELS[s]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Pressable
                style={[styles.warnBtn, busy !== null && styles.btnDisabled]}
                onPress={handleRestore}
                disabled={busy !== null}
              >
                {busy === 'restore' ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <Ionicons name="warning-outline" size={17} color="#FFFFFF" />
                )}
                <Text style={styles.primaryBtnText}>
                  {busy === 'restore' ? '正在恢复…' : '覆盖恢复'}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {message ? (
          <View style={styles.resultCard}>
            <Ionicons name="checkmark-circle" size={18} color="#2E7D32" />
            <Text style={styles.resultText}>{message}</Text>
          </View>
        ) : null}
        {error ? (
          <View style={styles.errorCard}>
            <Ionicons name="alert-circle" size={18} color="#C62828" />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: '#0E5FAF',
    paddingHorizontal: 8,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
  },
  backBtn: { width: 40, height: 32, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 14, gap: 14 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#D9E2EC',
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cardTitle: { fontSize: 15, fontWeight: '700', color: '#102A43' },
  cardHint: { marginTop: 6, fontSize: 12, lineHeight: 18, color: '#6B7C93' },
  sectionLabel: { marginTop: 12, fontSize: 12, fontWeight: '700', color: '#334E68' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: '#EEF3F9',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#C7D4E3',
  },
  chipActive: { backgroundColor: '#0E5FAF', borderColor: '#0E5FAF' },
  chipActiveWarn: { backgroundColor: '#B44D12', borderColor: '#B44D12' },
  chipText: { fontSize: 12, fontWeight: '600', color: '#334E68' },
  chipTextActive: { color: '#FFFFFF' },
  primaryBtn: {
    marginTop: 14,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#0E5FAF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  warnBtn: {
    marginTop: 14,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#B44D12',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  outlineBtn: {
    marginTop: 14,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#B44D12',
    backgroundColor: '#FFF7F2',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  outlineBtnText: { color: '#B44D12', fontSize: 14, fontWeight: '700' },
  primaryBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  btnDisabled: { opacity: 0.6 },
  planText: { marginTop: 8, fontSize: 11, color: '#829AB1' },
  pendingBox: {
    marginTop: 14,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#F7F9FC',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#D9E2EC',
  },
  pendingTitle: { fontSize: 13, fontWeight: '700', color: '#102A43' },
  pendingLine: { marginTop: 4, fontSize: 12, color: '#52606D' },
  resultCard: {
    flexDirection: 'row',
    gap: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#EEF7EE',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#BFDCC0',
  },
  resultText: { flex: 1, fontSize: 12, lineHeight: 18, color: '#2E6B33' },
  errorCard: {
    flexDirection: 'row',
    gap: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#FDECEC',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#F3C2C2',
  },
  errorText: { flex: 1, fontSize: 12, lineHeight: 18, color: '#C62828' },
});
