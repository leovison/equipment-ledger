import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/Screen';
import { getEquipmentByCode } from '@/utils/database';
import { getMprByCode } from '@/utils/mpr-database';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';

type RecordType = 'equipment' | 'mpr';

export default function ScanPage() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const params = useSafeSearchParams<{ type?: string }>();
  const type: RecordType = params.type === 'mpr' ? 'mpr' : 'equipment';
  const isMpr = type === 'mpr';

  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [scanError, setScanError] = useState('');
  const busyRef = useRef(false);

  // 页面加载时自动申请相机权限
  useEffect(() => {
    if (!permission) {
      requestPermission();
    }
  }, [permission, requestPermission]);

  const handleBarcode = useCallback(
    async ({ data }: { data: string }) => {
      const value = (data || '').trim();
      if (!value || busyRef.current) return;
      busyRef.current = true;
      setScanned(true);
      setScanError('');

      try {
        const existing = isMpr ? await getMprByCode(value) : await getEquipmentByCode(value);
        if (existing) {
          Toast.show({
            type: 'success',
            text1: `已找到记录「${existing.name || existing.code}」`,
            position: 'bottom',
          });
          router.replace('/detail', { id: existing.id, type: isMpr ? 'mpr' : 'equipment' });
        } else {
          Toast.show({
            type: 'info',
            text1: `未找到编码 ${value}`,
            text2: '将为您打开新增页面，可补充记录信息',
            position: 'bottom',
          });
          router.replace('/edit', { code: value, type: isMpr ? 'mpr' : 'equipment' });
        }
      } catch (e) {
        setScanError(e instanceof Error ? e.message : '扫码处理失败');
        setScanned(false);
        busyRef.current = false;
      }
    },
    [router, isMpr],
  );

  const resetScan = useCallback(() => {
    setScanned(false);
    setScanError('');
    busyRef.current = false;
  }, []);

  return (
    <Screen statusBarStyle="light" safeAreaEdges={['left', 'right', 'bottom']}>
      <View className="flex-1 bg-black">
        {permission?.granted ? (
          <CameraView
            className="flex-1"
            facing="back"
            barcodeScannerSettings={{
              barcodeTypes: ['qr', 'ean13', 'ean8', 'code128', 'code39', 'code93', 'pdf417', 'itf14', 'upc_a', 'upc_e', 'codabar', 'aztec', 'datamatrix'],
            }}
            onBarcodeScanned={scanned ? undefined : handleBarcode}
            enableTorch={torchOn}
          />
        ) : (
          <View className="flex-1 items-center justify-center px-8">
            <Ionicons name="camera-outline" size={56} color="#8A94A6" />
            <Text className="text-white text-base font-medium mt-4 text-center">
              {permission?.granted === false ? '相机权限未开启' : '正在请求相机权限…'}
            </Text>
            {permission?.granted === false ? (
              <>
                <Text className="text-gray-400 text-sm mt-1 text-center">
                  需要相机权限才能扫描{isMpr ? 'PMS 记录' : '设备'}编码二维码/条码
                </Text>
                <Pressable
                  onPress={requestPermission}
                  className="mt-5 bg-white/15 rounded-xl px-6 py-3 active:opacity-70"
                >
                  <Text className="text-white font-medium">重新授权</Text>
                </Pressable>
              </>
            ) : null}
          </View>
        )}

        {/* 扫描框 */}
        {permission?.granted ? (
          <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
            <View className="w-[260px] h-[260px]">
              <View className="absolute top-0 left-0 w-9 h-9 border-t-[3px] border-l-[3px] border-white" />
              <View className="absolute top-0 right-0 w-9 h-9 border-t-[3px] border-r-[3px] border-white" />
              <View className="absolute bottom-0 left-0 w-9 h-9 border-b-[3px] border-l-[3px] border-white" />
              <View className="absolute bottom-0 right-0 w-9 h-9 border-b-[3px] border-r-[3px] border-white" />
              <View className="absolute inset-0 bg-black/10" style={styles.scanArea} />
            </View>
            <Text className="text-white/80 text-sm mt-6 text-center px-10">
              将{isMpr ? 'PMS 记录' : '设备'}编码二维码或条码对准扫描框
            </Text>
          </View>
        ) : null}

        {scanError ? (
          <View className="absolute top-24 left-4 right-4 bg-red-500/90 rounded-xl px-4 py-3">
            <Text className="text-white text-sm">{scanError}</Text>
          </View>
        ) : null}

        {/* 顶部返回 */}
        <View className="absolute left-4 flex-row items-center" style={{ top: insets.top + 12 }}>
          <Pressable onPress={() => router.back()} className="p-2 bg-black/40 rounded-full active:opacity-70">
            <Ionicons name="close" size={24} color="#FFFFFF" />
          </Pressable>
        </View>

        {/* 底部操作 */}
        <View className="absolute bottom-0 left-0 right-0 flex-row items-center justify-center gap-6" style={{ paddingBottom: insets.bottom + 24 }}>
          {scanned ? (
            <Pressable
              onPress={resetScan}
              className="flex-row items-center bg-white/20 rounded-full px-6 py-3 active:opacity-70"
            >
              <Ionicons name="refresh" size={20} color="#FFFFFF" />
              <Text className="text-white font-medium ml-2">继续扫描</Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={() => setTorchOn((v) => !v)}
              className="flex-row items-center bg-white/20 rounded-full px-6 py-3 active:opacity-70"
            >
              <Ionicons name={torchOn ? 'flash' : 'flash-off'} size={20} color="#FFFFFF" />
              <Text className="text-white font-medium ml-2">{torchOn ? '关闭手电' : '开启手电'}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scanArea: {
    borderRadius: 12,
  },
});
