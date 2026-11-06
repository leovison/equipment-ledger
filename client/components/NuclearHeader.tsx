import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export const NUCLEAR_BLUE = '#0E5FAF';

interface NuclearHeaderProps {
  title: string;
  showBack?: boolean;
  onBack?: () => void;
  right?: React.ReactNode;
  rightAction?: React.ReactNode;
  /** 右上角文字型操作按钮（如“保存”） */
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  actionLoading?: boolean;
}

/**
 * 沉浸式核电蓝 Header：背景延伸到状态栏，自动处理安全区。
 */
export function NuclearHeader({
  title,
  showBack = true,
  onBack,
  right,
  rightAction,
  actionLabel,
  onAction,
  actionDisabled,
  actionLoading,
}: NuclearHeaderProps) {
  const insets = useSafeAreaInsets();
  return (
    <View
      className="bg-[#0E5FAF] px-4 pb-4 rounded-b-2xl flex-row items-center justify-between"
      style={{ paddingTop: insets.top + 12 }}
    >
      <View className="flex-row items-center flex-shrink">
        {showBack ? (
          <Pressable onPress={onBack} className="p-1 mr-2 active:opacity-70">
            <Ionicons name="chevron-back" size={26} color="#FFFFFF" />
          </Pressable>
        ) : null}
        <Text className="text-white text-lg font-bold flex-shrink" numberOfLines={1}>
          {title}
        </Text>
      </View>
      {right ?? (
        actionLabel ? (
          <Pressable
            onPress={onAction}
            disabled={actionDisabled}
            className="flex-row items-center p-1.5 active:opacity-70"
          >
            <Ionicons name="checkmark-circle" size={20} color="#FFFFFF" />
            <Text className="text-white text-sm font-semibold ml-1">
              {actionLoading ? '保存中…' : actionLabel}
            </Text>
          </Pressable>
        ) : (
          rightAction ?? <View />
        )
      )}
    </View>
  );
}
