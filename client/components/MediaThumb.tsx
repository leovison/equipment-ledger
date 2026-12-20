import { useState } from 'react';
import { View, Text, Image as RNImage } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

/**
 * 附件缩略图：使用 RN 内置 Image 渲染（对 file:// 本地路径支持最可靠），
 * 加载失败时显示占位，避免空白无法查看。
 */
export function MediaThumb({
  uri,
  className,
  onPress,
}: {
  uri: string;
  className?: string;
  onPress?: () => void;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <View
        className={`items-center justify-center bg-background-tertiary ${className ?? ''}`}
      >
        <Ionicons name="image-outline" size={20} color="#94A3B8" />
        <Text className="text-muted text-[10px] mt-0.5">无法加载</Text>
      </View>
    );
  }

  return (
    <RNImage
      source={{ uri }}
      className={className}
      resizeMode="cover"
      // Android 关键：resize 让原生按控件尺寸下采样解码，
      // 否则手机拍的大图会以原始分辨率进 Bitmap 堆，几十张就把 Java 堆（384MB）撑爆。
      resizeMethod="resize"
      fadeDuration={0}
      onError={() => setFailed(true)}
    />
  );
}
