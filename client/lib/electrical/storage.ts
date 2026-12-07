/**
 * 电气负载分析与显示系统 - 本地持久化（AsyncStorage）
 * 离线版：所有数据保存在设备本地。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AppData } from './types';
import { createDefaultAppData } from './defaultData';

const STORAGE_KEY = 'electrical_load_app_data_v1';

/** 读取应用数据；无数据时返回默认示例数据 */
export async function loadAppData(): Promise<AppData> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultAppData();
    const parsed = JSON.parse(raw) as AppData;
    if (!parsed || !Array.isArray(parsed.devices)) {
      return createDefaultAppData();
    }
    return parsed;
  } catch (e) {
    console.warn('[storage] load failed, fallback to default', e);
    return createDefaultAppData();
  }
}

/** 保存应用数据 */
export async function saveAppData(data: AppData): Promise<void> {
  try {
    await AsyncStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...data, updatedAt: new Date().toISOString() }),
    );
  } catch (e) {
    console.warn('[storage] save failed', e);
    throw e;
  }
}

/** 恢复默认示例数据 */
export async function resetAppData(): Promise<AppData> {
  const data = createDefaultAppData();
  await saveAppData(data);
  return data;
}
