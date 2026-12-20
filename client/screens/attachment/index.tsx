import { useState } from 'react';
import { View, Text, Pressable, Image as RNImage } from 'react-native';
import { Video, ResizeMode } from 'expo-av';
import { Ionicons } from '@expo/vector-icons';
import * as Sharing from 'expo-sharing';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/Screen';
import { NuclearHeader, NUCLEAR_BLUE } from '@/components/NuclearHeader';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';
import { AttachmentItem } from '@/utils/attachment';

/**
 * 单个附件查看：图片加载失败显示占位，视频失败提示不可播放
 */
function MediaViewer({ attachment }: { attachment: AttachmentItem }) {
  const [failed, setFailed] = useState(false);

  if (attachment.type === 'video') {
    if (failed) {
      return (
        <View className="flex-1 items-center justify-center">
          <Ionicons name="videocam-off" size={44} color="#FFFFFF55" />
          <Text className="text-white/50 text-sm mt-3">视频无法播放</Text>
        </View>
      );
    }
    return (
      <Video
        source={{ uri: attachment.uri }}
        style={{ flex: 1 }}
        useNativeControls
        resizeMode={ResizeMode.CONTAIN}
        shouldPlay
        onError={() => setFailed(true)}
      />
    );
  }

  if (failed) {
    return (
      <View className="flex-1 items-center justify-center">
        <Ionicons name="image-outline" size={48} color="#FFFFFF55" />
        <Text className="text-white/50 text-sm mt-3">图片无法加载</Text>
      </View>
    );
  }

  return (
    <RNImage
      source={{ uri: attachment.uri }}
      style={{ flex: 1, width: '100%', height: '100%' }}
      resizeMode="contain"
      // Android：按屏幕尺寸下采样解码，避免大图以原始分辨率占满 Bitmap 堆
      resizeMethod="resize"
      fadeDuration={0}
      onError={() => setFailed(true)}
    />
  );
}

/** 用系统看图/视频软件打开当前附件 */
async function openWithSystemApp(uri: string, type: 'image' | 'video') {
  try {
    if (!(await Sharing.isAvailableAsync())) {
      return false;
    }
    await Sharing.shareAsync(uri, {
      mimeType: type === 'video' ? 'video/*' : 'image/*',
      dialogTitle: type === 'video' ? '打开视频' : '打开图片',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 附件查看页：全屏展示图片或视频，支持左右切换该记录的全部附件。
 * 参数：{ attachments: AttachmentItem[]; initialIndex: number }
 */
export default function AttachmentPage() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ attachments?: AttachmentItem[]; initialIndex?: number }>();
  const attachments = params.attachments ?? [];
  const total = attachments.length;
  const [index, setIndex] = useState(() =>
    Math.max(0, Math.min(params.initialIndex ?? 0, Math.max(0, total - 1))),
  );

  const current = attachments[index];

  return (
    <Screen statusBarStyle="light" safeAreaEdges={['left', 'right']}>
      <NuclearHeader
        title={total > 0 ? `附件 ${index + 1} / ${total}` : '附件'}
        onBack={() => router.back()}
      />

      <View className="flex-1 bg-black">
        {!current ? (
          <View className="flex-1 items-center justify-center">
            <Ionicons name="image-outline" size={48} color="#FFFFFF55" />
            <Text className="text-white/50 text-sm mt-3">暂无附件</Text>
          </View>
        ) : (
          <MediaViewer key={`${current.type}-${current.uri}-${index}`} attachment={current} />
        )}

        {total > 1 ? (
          <>
            <Pressable
              onPress={() => setIndex((i) => Math.max(0, i - 1))}
              disabled={index === 0}
              className="absolute left-3 top-1/2 -mt-6 w-11 h-11 rounded-full bg-black/45 items-center justify-center active:opacity-70"
            >
              <Ionicons name="chevron-back" size={26} color={index === 0 ? '#666666' : '#FFFFFF'} />
            </Pressable>
            <Pressable
              onPress={() => setIndex((i) => Math.min(total - 1, i + 1))}
              disabled={index === total - 1}
              className="absolute right-3 top-1/2 -mt-6 w-11 h-11 rounded-full bg-black/45 items-center justify-center active:opacity-70"
            >
              <Ionicons name="chevron-forward" size={26} color={index === total - 1 ? '#666666' : '#FFFFFF'} />
            </Pressable>
          </>
        ) : null}
      </View>

      <View className="bg-surface border-t border-separator px-4 py-3" style={{ paddingBottom: insets.bottom + 8 }}>
        <View className="flex-row items-center justify-between">
          <Text className="text-muted text-xs">
            {current ? (current.type === 'video' ? '视频' : '图片') : ''}
            {total > 0 ? ` · 共 ${total} 个附件` : ''}
          </Text>
          {current ? (
            <Pressable
              onPress={() => openWithSystemApp(current.uri, current.type)}
              className="flex-row items-center gap-1 bg-accent-soft rounded-full px-3 py-1.5 active:opacity-70"
            >
              <Ionicons name="share-outline" size={15} color={NUCLEAR_BLUE} />
              <Text className="text-accent text-xs">用其他应用打开</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Screen>
  );
}
