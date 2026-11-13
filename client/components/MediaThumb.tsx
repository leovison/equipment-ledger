import { useState } from 'react';
import { View, Text } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';

/**
 * 附件缩略图：expo-image 加载失败时显示占位，避免空白无法查看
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
    <Image
      source={{ uri }}
      className={className}
      contentFit="cover"
      onError={() => setFailed(true)}
      transition={120}
    />
  );
}
