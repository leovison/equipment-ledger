import { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, Pressable, Alert } from 'react-native';
import { Video, ResizeMode } from 'expo-av';
import { Ionicons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/Screen';
import { NuclearHeader } from '@/components/NuclearHeader';
import { MediaThumb } from '@/components/MediaThumb';
import { Button } from '@/heroui';
import { Equipment, getEquipmentById, deleteEquipment } from '@/utils/database';
import { MprRecord, getMprById, deleteMpr } from '@/utils/mpr-database';
import { buildAttachments } from '@/utils/attachment';
import { formatModTime } from '@/utils/datetime';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';

type RecordType = 'equipment' | 'mpr';

function DetailRow({ label, value }: { label: string; value: string }) {
  if (!value?.trim()) return null;
  return (
    <View className="flex-row py-2.5 border-b border-separator/60">
      <Text className="text-muted text-sm w-[92px] flex-shrink-0">{label}</Text>
      <Text className="text-foreground text-sm flex-1 leading-5">{value.trim()}</Text>
    </View>
  );
}

function DetailImages({
  title,
  images,
  onManage,
  onOpenAttachment,
}: {
  title: string;
  images: string[];
  onManage?: () => void;
  onOpenAttachment?: (imageIndex: number) => void;
}) {
  return (
    <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-foreground font-semibold">{title}（{images.length}）</Text>
        {onManage ? (
          <Pressable onPress={onManage} className="active:opacity-70">
            <Text className="text-accent text-sm">添加/管理</Text>
          </Pressable>
        ) : null}
      </View>
      {images.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {images.map((img, i) => (
            <Pressable key={`${i}-${img}`} onPress={() => onOpenAttachment?.(i)} className="active:opacity-80">
              <MediaThumb uri={img} className="w-[96px] h-[96px] rounded-lg bg-background-tertiary" />
            </Pressable>
          ))}
        </View>
      ) : (
        <Text className="text-muted text-sm py-2">暂无图片</Text>
      )}
    </View>
  );
}

function DetailVideos({ title, videos, onManage }: { title: string; videos: string[]; onManage?: () => void }) {
  const [players, setPlayers] = useState<Record<number, boolean>>({});
  if (videos.length === 0) return null;
  return (
    <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-foreground font-semibold">{title}（{videos.length}）</Text>
        {onManage ? (
          <Pressable onPress={onManage} className="active:opacity-70">
            <Text className="text-accent text-sm">添加/管理</Text>
          </Pressable>
        ) : null}
      </View>
      <View className="gap-3">
        {videos.map((video, i) => (
          <View key={`${i}-${video}`} className="overflow-hidden rounded-xl bg-background-tertiary">
            <Video
              source={{ uri: video }}
              style={{ width: '100%', height: 190 }}
              useNativeControls
              resizeMode={ResizeMode.CONTAIN}
              shouldPlay={false}
            />
            <Text className="text-muted text-xs px-3 py-1.5">视频 {i + 1}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** 设备（EQL）详情 */
function EquipmentDetail({ id }: { id: number }) {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [item, setItem] = useState<Equipment | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      const data = await getEquipmentById(id);
      if (!active) return;
      setItem(data);
      setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [id]);

  const handleDelete = useCallback(() => {
    if (!item) return;
    Alert.alert('删除设备', `确定删除「${item.name || item.code}」？删除后不可恢复。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          await deleteEquipment(item.id);
          Toast.show({ type: 'success', text1: '已删除', position: 'bottom' });
          router.back();
        },
      },
    ]);
  }, [item, router]);

  const openAttachment = useCallback(
    (imageIndex: number) => {
      const attachments = buildAttachments(item?.images, item?.videos);
      if (!item || attachments.length === 0) return;
      router.push('/attachment', {
        attachments,
        initialIndex: Math.min(imageIndex, attachments.length - 1),
      });
    },
    [item, router],
  );

  if (loading || !item) {
    return (
      <View className="flex-1 items-center justify-center">
        <Text className="text-muted">加载中…</Text>
      </View>
    );
  }

  const positions = [
    { label: '本体位置', value: item.body_location },
    { label: '操作机构位置', value: item.operator_location },
    { label: '供电位置', value: item.power_location },
    { label: '气源位置', value: item.gas_location },
  ];

  return (
    <>
      <NuclearHeader
        title={item.name || '设备详情'}
        onBack={() => router.back()}
        right={
          <View className="flex-row items-center gap-3">
            <Pressable onPress={() => router.push('/edit', { id: item.id })} className="flex-row items-center p-1.5 active:opacity-70">
              <Ionicons name="create-outline" size={18} color="#FFFFFF" />
              <Text className="text-white text-sm font-medium ml-1">修改</Text>
            </Pressable>
            <Pressable onPress={handleDelete} className="p-1.5 active:opacity-70">
              <Ionicons name="trash-outline" size={20} color="#FFD9D9" />
            </Pressable>
          </View>
        }
      />

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 120 }}>
        <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
          <Text className="text-foreground font-semibold mb-1">基本信息</Text>
          <DetailRow label="序号" value={String(item.seq ?? '')} />
          <DetailRow label="编码" value={item.code} />
          <DetailRow label="名称" value={item.name} />
          <DetailRow label="分级" value={item.level} />
          <DetailRow label="修改时间" value={formatModTime(item.updated_at)} />
          {!item.code?.trim() && !item.name?.trim() && !item.level?.trim() ? (
            <Text className="text-muted text-sm py-1.5">未填写基本信息</Text>
          ) : null}
        </View>

        <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
          <Text className="text-foreground font-semibold mb-1">位置信息</Text>
          {positions.some((p) => p.value?.trim()) ? (
            positions.map((p) => <DetailRow key={p.label} label={p.label} value={p.value} />)
          ) : (
            <Text className="text-muted text-sm py-1.5">未填写位置信息</Text>
          )}
        </View>

        <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
          <Text className="text-foreground font-semibold mb-1">其他信息</Text>
          <DetailRow label="备注" value={item.remark} />
          {!item.remark?.trim() ? (
            <Text className="text-muted text-sm py-1.5">暂无备注</Text>
          ) : null}
        </View>

        <DetailImages title="图片" images={item.images} onManage={() => router.push('/edit', { id: item.id })} onOpenAttachment={openAttachment} />
        <DetailVideos title="视频" videos={item.videos} onManage={() => router.push('/edit', { id: item.id })} />
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 bg-surface/95 border-t border-separator px-4 py-3 flex-row gap-3" style={{ paddingBottom: insets.bottom + 8 }}>
        <Button variant="outline" size="md" className="flex-1" onPress={() => router.back()}>
          <Button.Label>返回</Button.Label>
        </Button>
        <Button size="md" className="flex-1" onPress={() => router.push('/edit', { id: item.id })}>
          <Button.Label>快速修改</Button.Label>
        </Button>
      </View>
    </>
  );
}

/** PMS 详情 */
function MprDetail({ id }: { id: number }) {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [item, setItem] = useState<MprRecord | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      const data = await getMprById(id);
      if (!active) return;
      setItem(data);
      setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [id]);

  const handleDelete = useCallback(() => {
    if (!item) return;
    Alert.alert('删除 PMS 记录', `确定删除「${item.name || item.code}」？删除后不可恢复。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          await deleteMpr(item.id);
          Toast.show({ type: 'success', text1: '已删除', position: 'bottom' });
          router.back();
        },
      },
    ]);
  }, [item, router]);

  const openAttachment = useCallback(
    (imageIndex: number) => {
      const attachments = buildAttachments(item?.images, item?.videos);
      if (!item || attachments.length === 0) return;
      router.push('/attachment', {
        attachments,
        initialIndex: Math.min(imageIndex, attachments.length - 1),
      });
    },
    [item, router],
  );

  if (loading || !item) {
    return (
      <View className="flex-1 items-center justify-center">
        <Text className="text-muted">加载中…</Text>
      </View>
    );
  }

  return (
    <>
      <NuclearHeader
        title={item.name || 'PMS 详情'}
        onBack={() => router.back()}
        right={
          <View className="flex-row items-center gap-3">
            <Pressable onPress={() => router.push('/edit', { id: item.id, type: 'mpr' })} className="flex-row items-center p-1.5 active:opacity-70">
              <Ionicons name="create-outline" size={18} color="#FFFFFF" />
              <Text className="text-white text-sm font-medium ml-1">修改</Text>
            </Pressable>
            <Pressable onPress={handleDelete} className="p-1.5 active:opacity-70">
              <Ionicons name="trash-outline" size={20} color="#FFD9D9" />
            </Pressable>
          </View>
        }
      />

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 120 }}>
        <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
          <Text className="text-foreground font-semibold mb-1">基本信息</Text>
          <DetailRow label="序号" value={String(item.seq ?? '')} />
          <DetailRow label="编码" value={item.code} />
          <DetailRow label="名称" value={item.name} />
          <DetailRow label="报警" value={item.alarm} />
          <DetailRow label="修改时间" value={formatModTime(item.updated_at)} />
          {!item.code?.trim() && !item.name?.trim() && !item.alarm?.trim() ? (
            <Text className="text-muted text-sm py-1.5">未填写基本信息</Text>
          ) : null}
        </View>

        <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
          <Text className="text-foreground font-semibold mb-1">参数信息</Text>
          <DetailRow label="范围" value={item.range} />
          <DetailRow label="定值" value={item.set_value} />
          {!item.range?.trim() && !item.set_value?.trim() ? (
            <Text className="text-muted text-sm py-1.5">未填写参数信息</Text>
          ) : null}
        </View>

        <View className="bg-surface rounded-xl border border-separator p-4 mb-4">
          <Text className="text-foreground font-semibold mb-1">其他信息</Text>
          <DetailRow label="备注" value={item.remark} />
          {!item.remark?.trim() ? (
            <Text className="text-muted text-sm py-1.5">暂无备注</Text>
          ) : null}
        </View>

        <DetailImages title="图片" images={item.images} onManage={() => router.push('/edit', { id: item.id, type: 'mpr' })} onOpenAttachment={openAttachment} />
        <DetailVideos title="视频" videos={item.videos} onManage={() => router.push('/edit', { id: item.id, type: 'mpr' })} />
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 bg-surface/95 border-t border-separator px-4 py-3 flex-row gap-3" style={{ paddingBottom: insets.bottom + 8 }}>
        <Button variant="outline" size="md" className="flex-1" onPress={() => router.back()}>
          <Button.Label>返回</Button.Label>
        </Button>
        <Button size="md" className="flex-1" onPress={() => router.push('/edit', { id: item.id, type: 'mpr' })}>
          <Button.Label>快速修改</Button.Label>
        </Button>
      </View>
    </>
  );
}

export default function DetailPage() {
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ id: number; type?: string }>();
  const type: RecordType = params.type === 'mpr' ? 'mpr' : 'equipment';

  return (
    <Screen statusBarStyle="light" safeAreaEdges={['left', 'right']}>
      {type === 'mpr' ? (
        <MprDetail id={Number(params.id)} />
      ) : (
        <EquipmentDetail id={Number(params.id)} />
      )}
    </Screen>
  );
}
