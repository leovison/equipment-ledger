/**
 * 轻量诊断日志：把关键步骤与 JS 异常写进 AsyncStorage 环形缓冲，
 * 便于崩溃后（下次启动）在「ELA 管理」页查看并导出，定位闪退原因。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'lib_diag_log_v1';
const MAX_LINES = 120;

function safe(v: unknown): string {
  if (v === undefined) return '';
  try {
    const s = JSON.stringify(v);
    return s.length > 800 ? `${s.slice(0, 800)}…` : s;
  } catch {
    return String(v);
  }
}

/** 追加一条诊断日志（永不抛错，避免日志本身影响业务） */
export async function diagLog(tag: string, payload?: unknown): Promise<void> {
  try {
    const line = `${new Date().toISOString()} [${tag}] ${safe(payload)}`;
    const raw = await AsyncStorage.getItem(KEY);
    let arr: string[] = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) arr = parsed.filter((x): x is string => typeof x === 'string');
      } catch {
        arr = [];
      }
    }
    arr.push(line);
    while (arr.length > MAX_LINES) arr.shift();
    await AsyncStorage.setItem(KEY, JSON.stringify(arr));
  } catch {
    // 忽略
  }
}

/** 读取全部诊断日志（最新的在最后） */
export async function diagRead(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** 清空诊断日志 */
export async function diagClear(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    // 忽略
  }
}

/** 安装全局 JS 异常捕获：把未捕获异常记进诊断日志（保留原有处理器） */
export function installGlobalErrorHandler(): void {
  try {
    const g = globalThis as unknown as {
      ErrorUtils?: {
        getGlobalHandler?: () => (e: Error, isFatal?: boolean) => void;
        setGlobalHandler?: (h: (e: Error, isFatal?: boolean) => void) => void;
      };
    };
    const eu = g.ErrorUtils;
    if (!eu || typeof eu.setGlobalHandler !== 'function') return;
    const prev = typeof eu.getGlobalHandler === 'function' ? eu.getGlobalHandler() : undefined;
    eu.setGlobalHandler((e: Error, isFatal?: boolean) => {
      void diagLog('jsError', { message: e?.message, fatal: isFatal, stack: e?.stack?.slice(0, 1200) });
      if (prev) prev(e, isFatal);
    });
  } catch {
    // 忽略
  }
}
