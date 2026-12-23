import { useEffect, useState } from 'react';
import { Animated, Image, StyleSheet, Text, View } from 'react-native';
import Constants from 'expo-constants';
import * as SplashScreen from 'expo-splash-screen';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { LogBox } from 'react-native';
import Toast from 'react-native-toast-message';
import { Provider } from '@/components/Provider';
import { installGlobalErrorHandler } from '@/utils/diag';

import '../global.css';

LogBox.ignoreLogs([
  "TurboModuleRegistry.getEnforcing(...): 'RNMapsAirModule' could not be found",
  // 添加其它想暂时忽略的错误或警告信息
]);

// 阻止原生启动图自动隐藏，由自定义启动封面接管后手动隐藏
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

// 未捕获 JS 异常写入诊断日志（ELA 管理页可查看），便于定位闪退
installGlobalErrorHandler();

export default function RootLayout() {
  const [coverDone, setCoverDone] = useState(false);
  const [opacity] = useState(() => new Animated.Value(1));

  useEffect(() => {
    const t = setTimeout(() => {
      Animated.timing(opacity, {
        toValue: 0,
        duration: 350,
        useNativeDriver: true,
      }).start(() => {
        setCoverDone(true);
        void SplashScreen.hideAsync().catch(() => undefined);
      });
    }, 1200);
    return () => clearTimeout(t);
  }, [opacity]);

  const appVersion = Constants.expoConfig?.version ?? '1.0.0';

  return (
    <Provider>
      <View style={{ flex: 1 }}>
        <Stack
          screenOptions={{
            animation: 'slide_from_right',
            gestureEnabled: true,
            gestureDirection: 'horizontal',
            headerShown: false
          }}
        >
          <Stack.Screen name="(tabs)" options={{ title: "LIB" }} />
          <Stack.Screen name="detail" options={{ title: "记录详情" }} />
          <Stack.Screen name="edit" options={{ title: "记录编辑" }} />
          <Stack.Screen name="import" options={{ title: "导入清单" }} />
          <Stack.Screen name="scan" options={{ title: "扫码录入" }} />
          <Stack.Screen name="attachment" options={{ title: "附件查看" }} />
          <Stack.Screen name="ela-manage" options={{ title: "ELA 管理" }} />
          <Stack.Screen name="ela-detail" options={{ title: "设备详情" }} />
          <Stack.Screen name="ela-edit" options={{ title: "设备编辑" }} />
          <Stack.Screen name="ela-device-form" options={{ title: "设备表单" }} />
          <Stack.Screen name="ela-device-picker" options={{ title: "设备选择" }} />
          <Stack.Screen name="ela-loss-list" options={{ title: "失电处置" }} />
          <Stack.Screen name="ela-import-data" options={{ title: "导入清单" }} />
          <Stack.Screen name="backup" options={{ title: "数据备份与恢复" }} />
        </Stack>
        {!coverDone && (
          <Animated.View style={[styles.splash, { opacity }]}>
            <Image
              source={require('../assets/images/splash-icon.png')}
              style={styles.splashIcon}
              resizeMode="contain"
            />
            <Text style={styles.splashName}>LIB</Text>
            <Text style={styles.splashVersion}>v{appVersion}</Text>
          </Animated.View>
        )}
        <Toast />
      </View>
    </Provider>
  );
}

const styles = StyleSheet.create({
  splash: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 999,
    elevation: 999,
  },
  splashIcon: {
    width: 120,
    height: 120,
  },
  splashName: {
    marginTop: 16,
    fontSize: 28,
    fontWeight: '800',
    color: '#102A43',
  },
  splashVersion: {
    marginTop: 8,
    fontSize: 14,
    fontWeight: '600',
    color: '#829AB1',
  },
});
