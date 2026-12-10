import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { LogBox } from 'react-native';
import Toast from 'react-native-toast-message';
import { Provider } from '../components/Provider';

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
        <Stack.Screen name="(tabs)" options={{ title: '电气负载分析与显示系统' }} />
        <Stack.Screen name="detail" options={{ title: '设备详情' }} />
        <Stack.Screen name="loss-list" options={{ title: '失电清单' }} />
        <Stack.Screen name="import-data" options={{ title: '导入设备清单' }} />
        <Stack.Screen name="edit" options={{ title: '修改台账' }} />
      </Stack>
      <Toast />
    </Provider>
  );
}
