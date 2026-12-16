import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { LogBox } from 'react-native';
import Toast from 'react-native-toast-message';
import { Provider } from '@/components/Provider';

import '../global.css';

LogBox.ignoreLogs([
  "TurboModuleRegistry.getEnforcing(...): 'RNMapsAirModule' could not be found",
  // 添加其它想暂时忽略的错误或警告信息
]);

export default function RootLayout() {
  return (
    <Provider>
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
        <Stack.Screen name="ela-loss-list" options={{ title: "失电处置" }} />
        <Stack.Screen name="ela-import-data" options={{ title: "导入清单" }} />
      </Stack>
      <Toast />
    </Provider>
  );
}
