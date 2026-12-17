/**
 * 设备选择结果传递 store（页面间返回传值）
 *
 * ELA 表单页（ela-device-form）与设备选择页（ela-device-picker）是
 * 两个独立全屏路由页面。选择页点击设备后通过本模块把结果暂存，
 * 然后 router.back() 返回表单页；表单页在 useFocusEffect 中取走结果。
 *
 * 使用模块级单例而非 Context：选择页/表单页生命周期独立，Context 跨页面
 * 传递需要 Provider 包裹导航，模块级变量在 App 进程内全局可见，简单可靠。
 */

export interface PickerResult {
  /** 选择用途：code=新增设备编码（从 EQL 台账）；upstream=上游设备；tie=联络开关触点连接 */
  mode: 'code' | 'upstream' | 'tie';
  /** 要填入的行号（upstream/tie 时有效；code 模式固定 0） */
  index: number;
  /** 要填入输入框的文本（可能是编码，也可能是 编码#1 / 编码#C1） */
  text: string;
  /** 原设备编码（code 模式带出时使用） */
  code?: string;
  /** 设备名称（code 模式带出时使用） */
  name?: string;
  /** 本体位置（code 模式带出柜号/位置时使用） */
  bodyLocation?: string;
}

let pending: PickerResult | null = null;

export function setPickerResult(result: PickerResult): void {
  pending = result;
}

/** 取走待处理的选择结果（取走后清空，避免重复应用） */
export function takePickerResult(): PickerResult | null {
  const r = pending;
  pending = null;
  return r;
}
