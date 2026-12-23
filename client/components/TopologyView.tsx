/**
 * 电气负载分析与显示系统 - 拓扑单线图组件
 *
 * 使用 react-native-svg 渲染母线/开关/变压器/负荷，状态配色：
 * - 母线：带电红色粗线，停电蓝色粗线
 * - 负荷：带电红色指示灯，失电绿色指示灯
 * - 开关/变压器：带电红色，停电蓝色
 *
 * 交互：
 * - 捏合/双指拖动：地图式缩放平移（1x~4x）
 * - 缩放/手形控制按钮由外层悬浮渲染（不随拓扑图滚动）；默认模式单指左右滑动可水平平移画布
 * - focusDevice 搜索定位：居中放大并黄色底色高亮
 * - 双击图符：弹出设备详情（停电/送电/详情页操作）
 * - 按下图符直接拖动（Visio 式）；手形工具模式下任意位置单指平移画布
 * - 设备文字标签显示在图符上方空白处，带半透明白底板防遮挡
 */
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, useWindowDimensions, Pressable } from 'react-native';
import Svg, { G, Line, Rect, Circle, Path, Text as SvgText } from 'react-native-svg';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedReaction,
  runOnJS,
} from 'react-native-reanimated';
import type { ElectricalDevice, VoltageLevel } from '../lib/electrical/types';
import { splitUpstreamRef, upstreamCodeOf, DEVICE_TYPE_NAMES } from '../lib/electrical/types';

const COLOR_ON = '#D32F2F'; // 带电红
const COLOR_OFF = '#1565C0'; // 停电蓝
const COLOR_LOAD_ON = '#E53935'; // 负荷带电指示灯红
const COLOR_LOAD_OFF = '#43A047'; // 负荷失电指示灯绿
const COLOR_EDGE = '#90A4AE'; // 连线灰蓝
const COLOR_EDGE_SEL = '#FB8C00'; // 选中连线（Visio 式编辑高亮）
const COLOR_HANDLE = '#FB8C00'; // 连线把手
const COLOR_LABEL = '#37474F';
const LABEL_BG = 'rgba(255,255,255,0.88)';

/** 坐标兜底：非有限值或越界坐标会让 SVG 绘制异常甚至原生崩溃，统一夹到安全范围 */
const clampPct = (v: number): number => (Number.isFinite(v) ? Math.min(200, Math.max(-50, v)) : 50);

/** 像素→百分比换算系数兜底：画布尺寸异常（0 或负数）时避免出现 Infinity/NaN 坐标 */
const safeK = (span: number, pixels: number): number => {
  // 该函数会在手势 worklet（UI 线程）中被调用，必须声明为 worklet，否则 UI 线程调用普通 JS 函数会直接崩溃
  'worklet';
  if (!Number.isFinite(span) || !Number.isFinite(pixels) || pixels <= 1) return 0;
  const k = span / pixels;
  if (!Number.isFinite(k)) return 0;
  return Math.min(20, Math.max(-20, k));
};

/**
 * 设备命中热区尺寸（与 SVG 虚线框 hitArea 一致）。
 * 命中层使用 RN 布局 View（绝对定位矩形）+ 独立 GestureDetector 实现，
 * 触摸命中由布局位置保证，与 RNGH 触摸坐标语义无关，彻底消除画布级命中检测的坐标歧义。
 */
function hitSizeFor(d: ElectricalDevice, width: number): { w: number; h: number } {
  if (d.type === 'busbar') {
    const w = Math.min(46, width * 0.42) + 16;
    return { w, h: 26 };
  }
  if (d.type === 'switch') return d.orientation === 'h' ? { w: 32, h: 44 } : { w: 44, h: 32 };
  if (d.type === 'doubleSwitch') return d.orientation === 'h' ? { w: 40, h: 44 } : { w: 44, h: 40 };
  if (d.type === 'tieSwitch') return d.orientation === 'v' ? { w: 32, h: 44 } : { w: 44, h: 32 };
  if (d.type === 'doubleTransformer') return { w: 44, h: 56 };
  if (d.type === 'transformer') return { w: 36, h: 48 };
  if (d.type === 'generator') return { w: 42, h: 42 };
  if (d.type === 'battery') return { w: 46, h: 34 };
  return { w: 36, h: 36 }; // load
}

interface Props {
  devices: ElectricalDevice[];
  energized: Map<string, boolean>;
  /** 电压等级（用于图例与标题） */
  level: VoltageLevel;
  /** 可视视口高度（外层传入，用于初始 fit 全部图形；缺省用容器高度） */
  viewportHeight?: number;
  /** 双击设备回调（返回该设备） */
  onDevicePress: (device: ElectricalDevice) => void;
  /** 拖动设备结束回调（新坐标，百分比；父组件持久化后设备坐标随连线更新） */
  onMoveDevice?: (device: ElectricalDevice, x: number, y: number) => void;
  /** 手形模式切换回调（true=进入平移模式），供外部悬浮按钮高亮 */
  onPanModeChange?: (pan: boolean) => void;
  /** 水平滚动状态回调（平移/缩放/画布变化时上报），供外部水平滚动条显示与拖动 */
  onScrollStateChange?: (s: ScrollState) => void;
  /** 全选整体移动模式：开启后拖动任一设备，所有设备同步平移（Visio 式整图移动） */
  groupMove?: boolean;
  /** 整体移动结束回调（一次提交所有设备新坐标） */
  onMoveDevices?: (updates: { device: ElectricalDevice; x: number; y: number }[]) => void;
  /** 连线中段手工微调结束回调（fromCode/toCode 定位连线，shift 为垂直偏移像素） */
  onEdgeShift?: (fromCode: string, toCode: string, shift: number) => void;
}

/** 水平滚动状态：tx=当前水平平移量（<=0）；minTx=最小平移量（<=0）；viewW=可视宽度；contentW=内容宽度 */
export interface ScrollState {
  tx: number;
  minTx: number;
  viewW: number;
  contentW: number;
}

/** 通过 ref 暴露给外部悬浮按钮的控制方法 */
export interface TopologyViewHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  zoomReset: () => void;
  togglePanMode: () => void;
  /** 定位到指定设备（居中放大）并高亮底色突出显示 */
  focusDevice: (deviceId: string) => void;
  /** 水平滚动到指定平移量（clamp 到可视范围；供外部水平滚动条拖动） */
  scrollTo: (tx: number) => void;
}

const CANVAS_HEIGHT = 560;
/** 画布顶部留白：图形从画布最顶端开始排布（只留极小的呼吸间距） */
const TOP_PAD = 8;
/** 画布横向留白：保证最右侧/最左侧设备图符与连线端点完整显示不被裁剪 */
const X_PAD = 70;
const MIN_SCALE = 0.5;
/** 设备拖动时的栅格步长（百分比）：移动按栅格吸附，便于对齐 */
const GRID = 2;
/** 点击/拖动区分阈值（屏幕像素）：按下设备后位移小于该值视为点击（参与双击检测），大于等于视为拖动 */
const TAP_DRAG_THRESHOLD = 8;
const MAX_SCALE = 4;
/** 每个设备横向槽位最小像素宽度（设备多时画布自动扩展，避免标签/线条重叠） */
const SLOT_WIDTH = 108;
/** 拓扑深度每层参考像素高度（画布高度随最大深度自动扩展） */
const DEPTH_ROW_PX = 118;

/** 估算文本像素宽度（中文按 1em，ASCII 按 0.62em） */
function textWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) {
    w += ch.charCodeAt(0) > 255 ? fontSize : fontSize * 0.62;
  }
  return w;
}

export const TopologyView = forwardRef<TopologyViewHandle, Props>(function TopologyView(
  { devices, energized, level, onDevicePress, onMoveDevice, onPanModeChange, onScrollStateChange, viewportHeight, groupMove, onMoveDevices, onEdgeShift },
  ref,
) {
  const { width: windowWidth } = useWindowDimensions();
  const [containerWidth, setContainerWidth] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
  /** 设备拖动中的实时覆盖坐标（拖动中画布范围需实时扩展，避免设备拖出画布被裁剪） */
  const [dragOverrides, setDragOverrides] = useState<Record<string, { x: number; y: number }>>({});
  const dragOverridesRef = useRef<Record<string, { x: number; y: number }>>({});

  const onLayout = useCallback((e: { nativeEvent: { layout: { width: number; height: number } } }) => {
    setContainerWidth(e.nativeEvent.layout.width);
    setContainerHeight(e.nativeEvent.layout.height);
  }, []);

  // 任意拓展（Visio 式）：设备 x/y 允许超出 0-100，画布按设备实际范围扩展；
  // 拖动中的设备用实时覆盖坐标参与范围计算（拖出原范围时画布实时扩展，不被右侧裁剪）
  const minX = useMemo(() => {
    let m = 0;
    for (const d of devices) {
      const v = dragOverrides[d.id]?.x ?? d.x;
      if (v < m) m = v;
    }
    return m;
  }, [devices, dragOverrides]);
  const maxX = useMemo(() => {
    let m = 100;
    for (const d of devices) {
      const v = dragOverrides[d.id]?.x ?? d.x;
      if (v > m) m = v;
    }
    return m;
  }, [devices, dragOverrides]);
  const minY = useMemo(() => {
    let m = 0;
    for (const d of devices) {
      const v = dragOverrides[d.id]?.y ?? d.y;
      if (v < m) m = v;
    }
    return m;
  }, [devices, dragOverrides]);
  const maxY = useMemo(() => {
    let m = 100;
    for (const d of devices) {
      const v = dragOverrides[d.id]?.y ?? d.y;
      if (v > m) m = v;
    }
    return m;
  }, [devices, dragOverrides]);

  const width = useMemo(() => {
    // 画布自动扩展：按设备 x 实际范围（可超出 0-100）+ 同行最多设备数计算最小宽度
    const countByRow = new Map<number, number>();
    for (const d of devices) {
      countByRow.set(d.y, (countByRow.get(d.y) ?? 0) + 1);
    }
    const maxRowCount = Math.max(1, ...countByRow.values());
    const base = containerWidth > 0 ? containerWidth : Math.min(windowWidth - 32, 420);
    // 自适应画布（Visio 式）：图形超出边界时按范围自动增大；
    // 图形集中在小范围时画布收缩到容器宽度（下限 base），px 归一化把图形放大映射填满画布、
    // 左右各留 X_PAD 边距居中显示，避免画布出现大片空白（px(maxX)=width-X_PAD 保证图符完整）
    return Math.max(base, ((base * (maxX - minX)) / 100) + X_PAD * 2, maxRowCount * SLOT_WIDTH + X_PAD * 2);
  }, [containerWidth, windowWidth, devices, minX, maxX]);

  // 画布自动扩展：高度按设备 y 实际范围（可超出 0-100）动态增长
  const height = useMemo(() => {
    return Math.max(CANVAS_HEIGHT, TOP_PAD * 2 + ((maxY - minY) / 100) * 900 + 70);
  }, [devices, minY, maxY]);

  // 除零保护：全部设备坐标相同（如单台设备）时 span 为 0，避免 px/py 产生 NaN 导致 SVG 崩溃
  const spanX = useMemo(() => Math.max(1e-6, maxX - minX), [maxX, minX]);
  const spanY = useMemo(() => Math.max(1e-6, maxY - minY), [maxY, minY]);

  const px = useCallback(
    (v: number) => X_PAD + ((v - minX) / spanX) * (width - X_PAD * 2),
    [width, minX, spanX],
  );
  const py = useCallback((v: number) => TOP_PAD + ((v - minY) / spanY) * (height - TOP_PAD * 2), [height, minY, spanY]);

  const edges = useMemo(() => {
    const byCode = new Map<string, ElectricalDevice>();
    for (const d of devices) byCode.set(d.code, d);

    type Spec = {
      from: ElectricalDevice;
      to: ElectricalDevice;
      fromContact: number | null;
      toContact: number;
      port: '1' | '2' | null;
      ref: string;
    };
    const specs: Spec[] = [];

    /** 双出线变压器出线端口（用于分组错开），其余设备返回 null */
    const portOf = (d: ElectricalDevice, ref: string): '1' | '2' | null => {
      if (d.type !== 'doubleTransformer') return null;
      const { port } = splitUpstreamRef(ref);
      return port === '1' || port === '2' ? port : '1';
    };

    // ---- 1) 联络开关触点连接边 ----
    // 触点1 = tieConnections[0]、触点2 = tieConnections[1]；对方为联络开关时可指定对方触点（CODE#C1/C2）。
    // 两个触点之间的对象相同（互指同一对开关）时只画一根线，触点配对以「对方连回来时用的触点」为准。
    type TieRec = {
      self: ElectricalDevice;
      selfContact: number;
      other: ElectricalDevice;
      otherContact: number | null;
      ref: string;
    };
    const recs: TieRec[] = [];
    for (const d of devices) {
      if (d.type !== 'tieSwitch') continue;
      (d.tieConnections ?? []).forEach((conn, i) => {
        const other = byCode.get(upstreamCodeOf(conn));
        if (!other) return;
        const { port } = splitUpstreamRef(conn);
        recs.push({
          self: d,
          selfContact: i + 1,
          other,
          otherContact:
            other.type === 'tieSwitch' && (port === 'C1' || port === 'C2')
              ? port === 'C1'
                ? 1
                : 2
              : null,
          ref: conn,
        });
      });
    }
    const consumed = new Set<TieRec>();
    for (const r of recs) {
      if (consumed.has(r)) continue;
      consumed.add(r);
      // 对方也是联络开关，且它有一个触点连回本开关：两点之间对象相同 → 合并为一根线
      const back =
        r.other.type === 'tieSwitch'
          ? recs.find((x) => x !== r && !consumed.has(x) && x.self.id === r.other.id && x.other.id === r.self.id)
          : undefined;
      if (back) {
        consumed.add(back);
        specs.push({
          from: r.other,
          to: r.self,
          fromContact: back.selfContact,
          toContact: r.selfContact,
          port: portOf(r.other, back.ref),
          ref: back.ref,
        });
        continue;
      }
      specs.push({
        from: r.other,
        to: r.self,
        fromContact: r.otherContact,
        toContact: r.selfContact,
        port: portOf(r.other, r.ref),
        ref: r.ref,
      });
    }

    // ---- 2) 普通上游边（与已画的联络边端点完全相同则跳过，避免重复连线）----
    const nodeKey = (d: ElectricalDevice, contact: number | null, port: '1' | '2' | null): string => {
      if (d.type === 'tieSwitch') return `${d.id}#C${contact ?? 1}`;
      if (d.type === 'doubleTransformer' && port) return `${d.id}#${port}`;
      return d.id;
    };
    const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const drawn = new Set<string>();
    for (const s of specs) {
      drawn.add(pairKey(nodeKey(s.from, s.fromContact, s.port), nodeKey(s.to, s.toContact, null)));
    }
    for (const d of devices) {
      for (const up of d.upstreamCodes) {
        const from = byCode.get(upstreamCodeOf(up));
        if (!from) continue;
        const { port } = splitUpstreamRef(up);
        const fromContact =
          from.type === 'tieSwitch' ? (port === 'C2' ? 2 : port === 'C1' ? 1 : null) : null;
        const p = portOf(from, up);
        const key = pairKey(nodeKey(from, fromContact, p), nodeKey(d, null, null));
        if (drawn.has(key)) continue;
        drawn.add(key);
        specs.push({ from, to: d, fromContact, toContact: 1, port: p, ref: up });
      }
    }

    // ---- 3) 分组计数与索引（按最终边集统计，保证多路出线错开不重叠）----
    const fromKey = (f: ElectricalDevice, up: string): string => {
      if (f.type === 'doubleTransformer') {
        const { port } = splitUpstreamRef(up);
        return `${f.id}#${port ?? '1'}`;
      }
      return f.id;
    };
    const fromCount = new Map<string, number>();
    const toCount = new Map<string, number>();
    for (const s of specs) {
      const key = fromKey(s.from, s.ref);
      fromCount.set(key, (fromCount.get(key) ?? 0) + 1);
      toCount.set(s.to.id, (toCount.get(s.to.id) ?? 0) + 1);
    }
    const fromIdx = new Map<string, number>();
    const toIdx = new Map<string, number>();
    return specs.map((s) => {
      const key = fromKey(s.from, s.ref);
      const idx = fromIdx.get(key) ?? 0;
      fromIdx.set(key, idx + 1);
      const tIdx = toIdx.get(s.to.id) ?? 0;
      toIdx.set(s.to.id, tIdx + 1);
      return {
        from: s.from,
        to: s.to,
        idx,
        cnt: fromCount.get(key) ?? 1,
        port: s.port,
        toIdx: tIdx,
        toCnt: toCount.get(s.to.id) ?? 1,
        fromContact: s.fromContact,
        toContact: s.toContact,
      };
    });
  }, [devices]);

  const isOn = useCallback(
    (d: ElectricalDevice) => energized.get(d.id) === true,
    [energized],
  );

  /**
   * 连线几何：把每条边展开为折线，并做全量交叉检测。
   * 垂直段 × 水平段相交时，后绘制的边在交点画拱桥弧（跨线），
   * 另一条线保持连续——用"跨线"方式明确表示两线只是相交而非连接。
   */
  /**
   * 设备长按拖动状态：dragOverrides 保存拖动中的实时坐标（渲染 + 连线跟随），
   * 松手后 commitDrag 回调 onMoveDevice 持久化（layoutManual 标记后 autoLayout 不再重排）。
   */
  const dragSV = useSharedValue<{ id: string; x0: number; y0: number } | null>(null);
  /** 设备拖动手势是否已激活（onStart 置 true / onFinalize 置 false）；用于区分"纯点击未激活"与"已激活拖动" */
  const dragActiveSV = useSharedValue(false);
  /** 双击检测：记录上一次点击 { id, time }，350ms 内同设备再次点击判定为双击弹详情 */
  const lastTapRef = useRef<{ id: string; time: number } | null>(null);
  const updateDrag = useCallback((id: string, x: number, y: number) => {
    const next = { ...dragOverridesRef.current, [id]: { x: clampPct(x), y: clampPct(y) } };
    dragOverridesRef.current = next;
    setDragOverrides(next);
  }, []);

  const commitDrag = useCallback(
    (id: string, x: number, y: number) => {
      const d = devices.find((dev) => dev.id === id);
      if (d && onMoveDevice) onMoveDevice(d, clampPct(x), clampPct(y));
      dragOverridesRef.current = {};
      setDragOverrides({});
    },
    [devices, onMoveDevice],
  );

  /** 连线中段拖动中的实时偏移（像素）：拖动时连线实时跟随，松手持久化 */
  const [edgeShiftDraft, setEdgeShiftDraft] = useState<{ key: string; shift: number } | null>(null);

  const edgeGeoms = useMemo(() => {
    // 设备拖动覆盖坐标：连线跟随设备实时位置
    const posOf = (d: ElectricalDevice) => dragOverrides[d.id] ?? { x: d.x, y: d.y };
    const r2 = (v: number) => Math.round(v * 10) / 10;
    const ARC = 3.5; // 拱桥弧半径
    const EPS = 4.5; // 忽略距段端点过近的接触（相邻边共享端点不算交叉）
    const ptsList: { x: number; y: number }[][] = [];
    const geoms: { id: string; on: boolean; edgeKey: string }[] = [];
    // 设备障碍矩形（连线自动避让用）：设备图符外接矩形外扩 6px 作为安全间距
    const obstacles = devices.map((d) => {
      const p = posOf(d);
      const s = hitSizeFor(d, width);
      const cx = px(p.x);
      const cy = py(p.y);
      return {
        id: d.id,
        left: cx - s.w / 2 - 6,
        right: cx + s.w / 2 + 6,
        top: cy - s.h / 2 - 6,
        bottom: cy + s.h / 2 + 6,
      };
    });
    for (const { from, to, idx, cnt, port, toIdx, toCnt, fromContact, toContact } of edges) {
      const on = isOn(to);
      geoms.push({ id: `${from.id}_${to.id}`, on, edgeKey: `${from.code}->${to.code}` });
      let x1: number;
      let y1: number;
      if (from.type === 'doubleSwitch') {
        if (from.orientation === 'h') {
          // 水平双切开关：触点1/2 在左侧，出线在左端垂直分布
          const tapY = cnt > 1 ? -9 + (idx / (cnt - 1)) * 18 : 0;
          x1 = px(posOf(from).x) - 16;
          y1 = py(posOf(from).y) + tapY;
        } else {
          const tapX = cnt > 1 ? -9 + (idx / (cnt - 1)) * 18 : 0;
          x1 = px(posOf(from).x) + tapX;
          y1 = py(posOf(from).y) - 16;
        }
      } else if (from.type === 'doubleTransformer') {
        // 双出线变压器出线端口：出线1（左 x-6.5）/出线2（右 x+6.5），引线底部 y+22
        const portX = port === '2' ? 6.5 : -6.5;
        const startOffset = cnt > 1 ? (idx - (cnt - 1) / 2) * 6 : 0;
        x1 = px(posOf(from).x) + portX + startOffset;
        y1 = py(posOf(from).y) + 22;
      } else if (from.type === 'tieSwitch') {
        // 联络开关引出端：触点1=左端/上端、触点2=右端/下端（对方触点由连接指定；
        // 普通上游引用无触点信息时默认触点2，保持原右端/下端引出）
        const fc = fromContact ?? 2;
        if (from.orientation === 'v') {
          x1 = px(posOf(from).x);
          y1 = py(posOf(from).y) + (fc === 1 ? -22 : 22);
        } else {
          x1 = px(posOf(from).x) + (fc === 1 ? -22 : 22);
          y1 = py(posOf(from).y);
        }
      } else {
        const startOffset = cnt > 1 ? (idx - (cnt - 1) / 2) * 8 : 0;
        if (from.type === 'switch' && from.orientation === 'h') {
          // 水平开关：下游端在右侧，出线从右端水平引出（多路垂直分布）
          x1 = px(posOf(from).x) + 14;
          y1 = py(posOf(from).y) + startOffset;
        } else {
          x1 = px(posOf(from).x) + startOffset;
          y1 = py(posOf(from).y) + (from.type === 'switch' ? 14 : 8);
        }
      }
      const toOffset = toCnt > 1 ? (toIdx - (toCnt - 1) / 2) * 8 : 0;
      let x2: number;
      let y2: number;
      if (to.type === 'doubleSwitch') {
        if (to.orientation === 'h') {
          // 水平双切开关：公共端在右侧，下游接入右端
          x2 = px(posOf(to).x) + 16;
          y2 = py(posOf(to).y) + toOffset;
        } else {
          x2 = px(posOf(to).x) + toOffset;
          y2 = py(posOf(to).y) + 16;
        }
      } else if (to.type === 'tieSwitch') {
        // 联络开关：触点1接入左端/上端、触点2接入右端/下端
        if (to.orientation === 'v') {
          x2 = px(posOf(to).x);
          y2 = py(posOf(to).y) + (toContact === 1 ? -22 : 22);
        } else {
          x2 = px(posOf(to).x) + (toContact === 1 ? -22 : 22);
          y2 = py(posOf(to).y);
        }
      } else if (to.type === 'switch' && to.orientation === 'h') {
        // 水平开关：上游端在左侧，下游接入左端
        x2 = px(posOf(to).x) - 24;
        y2 = py(posOf(to).y) + toOffset;
      } else {
        x2 = px(posOf(to).x) + toOffset;
        y2 = py(posOf(to).y) - (to.type === 'switch' || to.type === 'doubleTransformer' ? 24 : 10);
      }
      const sameX = Math.abs(x1 - x2) < 4;
      let pts: { x: number; y: number }[];
      if (sameX) {
        pts = [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
        ];
      } else {
        const baseMid = (y1 + y2) / 2;
        const spread = cnt > 1 ? 7 : 0;
        let midY = baseMid + (idx - (cnt - 1) / 2) * spread;
        // 自动避让：水平中段若穿过其它设备图符，逐级向下让行，直到找到空白通道
        const loX = Math.min(x1, x2);
        const hiX = Math.max(x1, x2);
        for (let attempt = 0; attempt < 14; attempt += 1) {
          const blocked = obstacles.some(
            (o) =>
              o.id !== from.id &&
              o.id !== to.id &&
              hiX > o.left &&
              loX < o.right &&
              midY > o.top &&
              midY < o.bottom,
          );
          if (!blocked) break;
          midY += 16;
        }
        // Visio 式手工微调：用户拖动该连线中段后保存的垂直偏移（拖动中优先用实时草稿）
        const key = `${from.code}->${to.code}`;
        const manual =
          edgeShiftDraft && edgeShiftDraft.key === key ? edgeShiftDraft.shift : to.edgeShifts?.[from.code] ?? 0;
        midY += manual;
        pts = [
          { x: x1, y: y1 },
          { x: x1, y: midY },
          { x: x2, y: midY },
          { x: x2, y: y2 },
        ];
      }
      ptsList.push(pts);
    }
    // 中段水平线重合错开：不同边的水平中段 y 相同且 x 范围重叠时，
    // 后绘制的边整体下移 7px，避免多根连线水平段完全重合
    const midSegs: { ei: number; x1: number; x2: number; y: number }[] = [];
    ptsList.forEach((pts, ei) => {
      if (pts.length === 4) {
        const a = pts[1];
        const b = pts[2];
        midSegs.push({ ei, x1: Math.min(a.x, b.x), x2: Math.max(a.x, b.x), y: a.y });
      }
    });
    for (let i = 0; i < midSegs.length; i += 1) {
      for (let j = 0; j < i; j += 1) {
        const a = midSegs[i];
        const b = midSegs[j];
        if (Math.abs(a.y - b.y) < 1 && a.x1 < b.x2 - EPS && b.x1 < a.x2 - EPS) {
          const dy = 7;
          ptsList[a.ei][1].y += dy;
          ptsList[a.ei][2].y += dy;
          a.y += dy;
        }
      }
    }
    // 段列表
    const segs: { ei: number; si: number; x1: number; y1: number; x2: number; y2: number; horiz: boolean }[] = [];
    ptsList.forEach((pts, ei) => {
      for (let si = 0; si < pts.length - 1; si++) {
        const a = pts[si];
        const b = pts[si + 1];
        segs.push({ ei, si, x1: a.x, y1: a.y, x2: b.x, y2: b.y, horiz: Math.abs(a.y - b.y) < 0.01 });
      }
    });
    // 交叉检测（仅 垂直×水平 产生十字交叉）
    const crosses: { si: number; x: number; y: number }[][] = ptsList.map(() => []);
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const a = segs[i];
        const b = segs[j];
        if (a.ei === b.ei) continue;
        let xp = 0;
        let yp = 0;
        let hit = false;
        if (a.horiz && !b.horiz) {
          xp = b.x1;
          yp = a.y1;
          hit =
            xp > Math.min(a.x1, a.x2) + EPS &&
            xp < Math.max(a.x1, a.x2) - EPS &&
            yp > Math.min(b.y1, b.y2) + EPS &&
            yp < Math.max(b.y1, b.y2) - EPS;
        } else if (!a.horiz && b.horiz) {
          xp = a.x1;
          yp = b.y1;
          hit =
            xp > Math.min(b.x1, b.x2) + EPS &&
            xp < Math.max(b.x1, b.x2) - EPS &&
            yp > Math.min(a.y1, a.y2) + EPS &&
            yp < Math.max(a.y1, a.y2) - EPS;
        } else {
          hit = false;
        }
        if (hit) {
          // 后绘制的边（索引大者）在交点画拱桥跨线
          const jumper = a.ei > b.ei ? a : b;
          crosses[jumper.ei].push({ si: jumper.si, x: xp, y: yp });
        }
      }
    }
    // 组装 Path（含拱桥弧）
    return geoms.map((g, ei) => {
      const pts = ptsList[ei];
      const cs = crosses[ei].sort((p, q) => p.si - q.si || (p.x + p.y) - (q.x + q.y));
      let d = `M ${r2(pts[0].x)} ${r2(pts[0].y)}`;
      for (let si = 0; si < pts.length - 1; si++) {
        const a = pts[si];
        const b = pts[si + 1];
        const horiz = Math.abs(a.y - b.y) < 0.01;
        const onSeg = cs.filter((c) => c.si === si);
        if (onSeg.length === 0) {
          d += ` L ${r2(b.x)} ${r2(b.y)}`;
        } else if (horiz) {
          // 水平段：拱桥向上凸（sweep 依方向取 0/1）
          const dir = b.x >= a.x ? 1 : -1;
          const sweep = dir === 1 ? 0 : 1;
          const sorted = [...onSeg].sort((p, q) => (dir === 1 ? p.x - q.x : q.x - p.x));
          for (const c of sorted) {
            d += ` L ${r2(c.x - dir * ARC)} ${r2(a.y)}`;
            d += ` A ${ARC} ${ARC} 0 0 ${sweep} ${r2(c.x + dir * ARC)} ${r2(a.y)}`;
          }
          d += ` L ${r2(b.x)} ${r2(b.y)}`;
        } else {
          // 垂直段：拱桥向右凸
          const dir = b.y >= a.y ? 1 : -1;
          const sweep = dir === 1 ? 0 : 1;
          const sorted = [...onSeg].sort((p, q) => (dir === 1 ? p.y - q.y : q.y - p.y));
          for (const c of sorted) {
            d += ` L ${r2(a.x)} ${r2(c.y - dir * ARC)}`;
            d += ` A ${ARC} ${ARC} 0 0 ${sweep} ${r2(a.x)} ${r2(c.y + dir * ARC)}`;
          }
          d += ` L ${r2(b.x)} ${r2(b.y)}`;
        }
      }
      return {
        id: g.id,
        on: g.on,
        edgeKey: g.edgeKey,
        d,
        /** 连线中点（用于选中后显示拖动把手） */
        mid: {
          x: (pts[0].x + pts[pts.length - 1].x) / 2,
          y: pts.length === 4 ? pts[1].y : (pts[0].y + pts[pts.length - 1].y) / 2,
        },
        /** 中段命中区（透明热区，点击选中该连线；无水平中段时为 null） */
        hit:
          pts.length === 4
            ? {
                left: Math.min(pts[1].x, pts[2].x),
                top: pts[1].y - 9,
                width: Math.abs(pts[2].x - pts[1].x),
                height: 18,
              }
            : null,
      };
    });
  }, [edges, px, py, isOn, dragOverrides, devices, width, edgeShiftDraft]);

  // ==================== 缩放与平移（地图式） ====================
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);
  /** 缩放按钮是否显示（1=显示，0=透明隐藏） */
  const zoomVisible = useSharedValue(0);
  const [zoomActive, setZoomActive] = useState(false);
  /** 画布操作模式：default=常规（点击详情/按住设备拖动/双指缩放）；pan=移动画布（单指任意位置平移） */
  type ViewMode = 'default' | 'pan';
  const [viewMode, setViewMode] = useState<ViewMode>('default');
  /** 当前正在拖动（位移超过阈值激活后）的设备：用于浅蓝色背景提示用户可拖动 */
  const [draggingDeviceId, setDraggingDeviceId] = useState<string | null>(null);
  /** 搜索定位后高亮（黄色底色）的设备 */
  const [highlightId, setHighlightId] = useState<string | null>(null);
  /** 当前选中的连线（key=fromCode->toCode）：选中后该连线高亮并显示中段拖动把手 */
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const selectedEdgeRef = useRef<string | null>(null);
  /** 连线中段拖动中的实时偏移（像素）：拖动时连线实时跟随，松手持久化（声明在 edgeGeoms 之前） */
  const edgeShiftDraftRef = useRef<{ key: string; shift: number } | null>(null);
  /** 拖动把手时的起始偏移（已保存的偏移量） */
  const edgeShiftBaseRef = useRef(0);
  /** worklet 侧的选中连线 / 起始偏移 / 拖动中偏移镜像（手势对象身份稳定，不能读 ref） */
  const selectedEdgeSV = useSharedValue<string | null>(null);
  const edgeShiftBaseSV = useSharedValue(0);
  const edgeShiftDraftSV = useSharedValue<{ key: string; shift: number } | null>(null);
  /** 整体移动：按下瞬间记录全部设备基准坐标 */
  const groupBaseRef = useRef<Record<string, { x: number; y: number }> | null>(null);

  useEffect(() => {
    selectedEdgeRef.current = selectedEdge;
    selectedEdgeSV.value = selectedEdge;
  }, [selectedEdge, selectedEdgeSV]);
  useEffect(() => {
    edgeShiftDraftRef.current = edgeShiftDraft;
    edgeShiftDraftSV.value = edgeShiftDraft;
  }, [edgeShiftDraft, edgeShiftDraftSV]);

  /** 选中/取消选中一条连线（Visio 式：点连线选中，再点取消） */
  const selectEdge = useCallback(
    (key: string) => {
      const [fromCode, toCode] = key.split('->');
      const to = devices.find((d) => d.code === toCode);
      const base = to?.edgeShifts?.[fromCode] ?? 0;
      edgeShiftBaseRef.current = base;
      edgeShiftBaseSV.value = base;
      setSelectedEdge((prev) => (prev === key ? null : key));
    },
    [devices, edgeShiftBaseSV],
  );

  /** 提交连线中段偏移 */
  const commitEdgeShift = useCallback(
    (key: string, shift: number) => {
      const [fromCode, toCode] = key.split('->');
      setEdgeShiftDraft(null);
      if (fromCode && toCode && onEdgeShift) onEdgeShift(fromCode, toCode, shift);
    },
    [onEdgeShift],
  );

  /** 整体移动：开始拖动时记录全部设备基准坐标 */
  const beginGroupDrag = useCallback(() => {
    const base: Record<string, { x: number; y: number }> = {};
    for (const d of devices) base[d.id] = dragOverridesRef.current[d.id] ?? { x: d.x, y: d.y };
    groupBaseRef.current = base;
  }, [devices]);

  /** 整体移动：所有设备按同一增量平移（拖动中实时预览） */
  const updateGroupDrag = useCallback(
    (dxPct: number, dyPct: number) => {
      const base = groupBaseRef.current;
      if (!base) return;
      const next: Record<string, { x: number; y: number }> = {};
      for (const d of devices) {
        const b = base[d.id];
        if (!b) continue;
        next[d.id] = {
          x: clampPct(Math.round((b.x + dxPct) / GRID) * GRID),
          y: clampPct(Math.round((b.y + dyPct) / GRID) * GRID),
        };
      }
      dragOverridesRef.current = next;
      setDragOverrides(next);
    },
    [devices],
  );

  /** 整体移动结束：一次性提交所有设备新坐标 */
  const commitGroupDrag = useCallback(() => {
    const cur = dragOverridesRef.current;
    groupBaseRef.current = null;
    dragOverridesRef.current = {};
    setDragOverrides({});
    if (!onMoveDevices) return;
    const updates = devices.filter((d) => cur[d.id]).map((d) => ({ device: d, x: cur[d.id].x, y: cur[d.id].y }));
    if (updates.length > 0) onMoveDevices(updates);
  }, [devices, onMoveDevices]);

  /**
   * 限制平移范围：缩小（scale<1）时保证画布内容不越出视野（缩小后图形不会消失）；
   * 未缩放/放大（scale>=1）时自由平移（双指平移参照手形工具，可任意移动画面看全图）。
   */
  const clampTxTy = useCallback(() => {
    'worklet';
    // scale>=1：内容不小于视野，自由平移不会导致内容消失
    if (scale.value >= 1) return;
    const cw = width * scale.value;
    const ch = height * scale.value;
    const minTx = Math.min(0, width - cw);
    const minTy = Math.min(0, height - ch);
    tx.value = Math.min(0, Math.max(minTx, tx.value));
    ty.value = Math.min(0, Math.max(minTy, ty.value));
  }, [width, height, scale, tx, ty]);

  /** 默认模式水平滑动专用：始终按容器视野限制 tx（画布扩展宽 > 容器宽时可左右滑动查看） */
  const clampTxDefault = useCallback(() => {
    'worklet';
    const cw = width * scale.value;
    const minTx = Math.min(0, containerWidth - cw);
    tx.value = Math.min(0, Math.max(minTx, tx.value));
  }, [width, containerWidth, scale, tx]);

  const pinchBase = useSharedValue({ tx: 0, ty: 0, fx: 0, fy: 0 });
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .onStart((e) => {
          // 拖动设备期间忽略双指缩放（不重建手势，只在 worklet 内判断）
          if (dragActiveSV.value) return;
          zoomVisible.value = 1;
          runOnJS(setZoomActive)(true);
          // 记录双指起点：以当前平移为基准，后续按 focal 位移更新（双指可移动画面）
          pinchBase.value = { tx: tx.value, ty: ty.value, fx: e.focalX, fy: e.focalY };
        })
        .onUpdate((e) => {
          if (dragActiveSV.value) return;
          const s0 = savedScale.value;
          const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, s0 * e.scale));
          const k = newScale / s0;
          scale.value = newScale;
          const b = pinchBase.value;
          // 照片式缩放：以双指焦点为锚点，焦点处的内容点保持在该屏幕位置，
          // 双指移动时画面跟随（与手机相册捏合缩放一致）
          tx.value = e.focalX - (b.fx - b.tx) * k;
          ty.value = e.focalY - (b.fy - b.ty) * k;
          clampTxTy();
        })
        .onEnd(() => {
          savedScale.value = scale.value;
          savedTx.value = tx.value;
          savedTy.value = ty.value;
        }),
    [scale, savedScale, tx, ty, savedTx, savedTy, zoomVisible, pinchBase, clampTxTy, dragActiveSV],
  );

  /**
   * 点击候选（双击检测）：350ms 内同设备第二次点击视为双击 → 弹出设备详情；
   * 单击仅记录时间戳，不弹窗（双击弹详情）。
   */
  const handleTapCandidate = useCallback(
    (id: string) => {
      const now = Date.now();
      const d = devices.find((dev) => dev.id === id);
      // 开关类设备（刀闸/双切/联络）：单击直接弹出断开/合闸操作，无需双击
      if (d && (d.type === 'switch' || d.type === 'doubleSwitch' || d.type === 'tieSwitch')) {
        lastTapRef.current = null;
        onDevicePress(d);
        return;
      }
      const last = lastTapRef.current;
      if (last && last.id === id && now - last.time <= 350) {
        lastTapRef.current = null;
        if (d) onDevicePress(d);
      } else {
        lastTapRef.current = { id, time: now };
      }
    },
    [devices, onDevicePress],
  );

  // ==================== 手势稳定性保障（拖动闪退的根因修复） ====================
  // RNGH 在 GestureDetector 已挂载期间替换 gesture 对象会重新绑定原生手势；
  // 若此时正有手势处于激活状态，Android 原生层会直接崩溃。
  // 因此所有手势对象必须"身份稳定"：useMemo 依赖只允许 sharedValue 和身份稳定的回调；
  // 任何会随拖动变化的 React state（draggingDeviceId / groupMove / viewMode 等）
  // 一律镜像进 sharedValue，在 worklet 里读取，绝不出现在依赖数组中。
  const viewModeSV = useSharedValue(0);
  const groupMoveSV = useSharedValue(0);
  const draggingIdSV = useSharedValue<string | null>(null);

  useEffect(() => {
    viewModeSV.value = viewMode === 'pan' ? 1 : 0;
  }, [viewMode, viewModeSV]);
  useEffect(() => {
    groupMoveSV.value = groupMove ? 1 : 0;
  }, [groupMove, groupMoveSV]);

  /** 稳定回调桥：worklet 里 runOnJS 的函数必须身份不变，内部再转发到最新实现 */
  const jsBridge = useRef({
    updateDrag,
    commitDrag,
    handleTapCandidate,
    beginGroupDrag,
    updateGroupDrag,
    commitGroupDrag,
    commitEdgeShift,
  });
  jsBridge.current = {
    updateDrag,
    commitDrag,
    handleTapCandidate,
    beginGroupDrag,
    updateGroupDrag,
    commitGroupDrag,
    commitEdgeShift,
  };
  const jsUpdateDrag = useCallback((id: string, x: number, y: number) => jsBridge.current.updateDrag(id, x, y), []);
  const jsCommitDrag = useCallback((id: string, x: number, y: number) => jsBridge.current.commitDrag(id, x, y), []);
  const jsTap = useCallback((id: string) => jsBridge.current.handleTapCandidate(id), []);
  const jsBeginGroupDrag = useCallback(() => jsBridge.current.beginGroupDrag(), []);
  const jsUpdateGroupDrag = useCallback(
    (dx: number, dy: number) => jsBridge.current.updateGroupDrag(dx, dy),
    [],
  );
  const jsCommitGroupDrag = useCallback(() => jsBridge.current.commitGroupDrag(), []);
  const jsCommitEdgeShift = useCallback(
    (key: string, shift: number) => jsBridge.current.commitEdgeShift(key, shift),
    [],
  );

  /**
   * 设备拖动（Visio 式：按下即拖，松手落位）——每设备独立手势层：
   * - 每个设备一个独立 Pan 手势 + 独立 GestureDetector，挂在该设备的透明命中 View 上；
   *   触摸命中由 RN 布局位置保证（设备 View 的绝对定位矩形即热区），
   *   不再依赖画布级命中检测（消除 RNGH 触摸坐标语义差异导致的真机失效）。
   * - 按下即激活：onTouchesDown 里 manager.activate()（立即激活，无需移动）；
   *   minDistance(0) 双保险：activate 不可用时首次移动（0 距离）即激活。
   * - 手形工具模式：manager.fail() 让位给画面平移（画布 pan 通过
   *   requireExternalGestureToFail 等待本手势失败后激活，跨 GestureDetector 互斥）。
   * - 拖动中：按 GRID 栅格吸附，实时通过 dragOverrides 更新渲染坐标（连线自动跟随）；
   *   位移超过阈值才进入拖动视觉（高亮 + 跟随），避免点击时设备抖动。
   * - 松手：位移 < 阈值视为点击（参与双击检测）；>= 阈值视为拖动 → 回调 onMoveDevice 持久化。
   *   位移换算直接使用布局坐标（命中 View 无 transform，translationX 即布局位移，与缩放无关）。
   */
  const deviceGestures = useMemo(() => {
    return devices.map((d) => {
      const id = d.id;
      const x0 = d.x;
      const y0 = d.y;
      return Gesture.Pan()
        .maxPointers(1)
        .minDistance(0)
        .onTouchesDown((_e, manager) => {
          if (viewModeSV.value === 1) {
            if (manager && typeof manager.fail === 'function') manager.fail();
            return;
          }
          dragSV.value = { id, x0, y0 };
          if (groupMoveSV.value === 1) runOnJS(jsBeginGroupDrag)();
          if (manager && typeof manager.activate === 'function') manager.activate();
        })
        .onStart(() => {
          dragActiveSV.value = true;
        })
        .onUpdate((e) => {
          const st = dragSV.value;
          if (!st || st.id !== id) return;
          const dist = Math.abs(e.translationX) + Math.abs(e.translationY);
          if (dist < TAP_DRAG_THRESHOLD) return;
          // 只在首次越过阈值时回主线程改 state，避免每帧 runOnJS 造成抖动
          if (draggingIdSV.value !== id) {
            draggingIdSV.value = id;
            runOnJS(setDraggingDeviceId)(id);
          }
          const kx = safeK(maxX - minX, width - X_PAD * 2);
          const ky = safeK(maxY - minY, height - TOP_PAD * 2);
          if (groupMoveSV.value === 1) {
            // 全选整体移动：所有设备同步平移（保持相对位置）
            runOnJS(jsUpdateGroupDrag)(e.translationX * kx, e.translationY * ky);
            return;
          }
          const nx = Math.round((st.x0 + e.translationX * kx) / GRID) * GRID;
          const ny = Math.round((st.y0 + e.translationY * ky) / GRID) * GRID;
          runOnJS(jsUpdateDrag)(id, nx, ny);
        })
        .onEnd((e) => {
          const st = dragSV.value;
          if (!st || st.id !== id) return;
          const dist = Math.abs(e.translationX) + Math.abs(e.translationY);
          if (dist < TAP_DRAG_THRESHOLD) {
            runOnJS(jsTap)(id);
          } else if (groupMoveSV.value === 1) {
            runOnJS(jsCommitGroupDrag)();
          } else {
            const kx = safeK(maxX - minX, width - X_PAD * 2);
            const ky = safeK(maxY - minY, height - TOP_PAD * 2);
            const nx = Math.round((st.x0 + e.translationX * kx) / GRID) * GRID;
            const ny = Math.round((st.y0 + e.translationY * ky) / GRID) * GRID;
            runOnJS(jsCommitDrag)(id, nx, ny);
          }
          dragSV.value = null;
        })
        .onFinalize((_e, success) => {
          // 手势未激活（纯点击无位移，onEnd 不触发）：补发点击候选参与双击检测
          const st = dragSV.value;
          if (!success && st && st.id === id && !dragActiveSV.value) {
            runOnJS(jsTap)(id);
          }
          dragSV.value = null;
          dragActiveSV.value = false;
          if (draggingIdSV.value !== null) {
            draggingIdSV.value = null;
            runOnJS(setDraggingDeviceId)(null);
          }
        });
    });
  }, [
    devices,
    maxX,
    minX,
    maxY,
    minY,
    width,
    height,
    viewModeSV,
    groupMoveSV,
    draggingIdSV,
    jsUpdateDrag,
    jsCommitDrag,
    jsTap,
    jsBeginGroupDrag,
    jsUpdateGroupDrag,
    jsCommitGroupDrag,
  ]);

  /** 连线中段把手：选中某条连线后，拖动把手上下移动折线中段（Visio 式手工走线微调）。
   *  偏移量以像素记账（edgeShifts[上游编码]），随 saveAppData 持久化。 */
  const edgeHandleGesture = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .onUpdate((e) => {
          const key = selectedEdgeSV.value;
          if (!key) return;
          // 屏幕位移换算成画布坐标（缩放状态下按 scale 折算），按 GRID 吸附
          const sc = Math.max(0.2, scale.value);
          const shift = Math.round((edgeShiftBaseSV.value + e.translationY / sc) / GRID) * GRID;
          edgeShiftDraftSV.value = { key, shift };
          runOnJS(setEdgeShiftDraft)({ key, shift });
        })
        .onEnd(() => {
          const key = selectedEdgeSV.value;
          const draft = edgeShiftDraftSV.value;
          if (!key || !draft) return;
          edgeShiftBaseSV.value = draft.shift;
          runOnJS(jsCommitEdgeShift)(key, draft.shift);
        }),
    [scale, selectedEdgeSV, edgeShiftBaseSV, edgeShiftDraftSV, jsCommitEdgeShift],
  );

  /** 常规模式：只做水平平移，垂直交给页面滚动（缩放后/移动画布模式才任意方向平移） */
  const compactMode = viewMode === 'default' && !zoomActive;

  const pan = useMemo(
    () => {
    let basePan = Gesture.Pan()
      .minPointers(1)
      // 单指平移：默认模式支持左右滑动（仅水平平移，垂直交给页面滚动）；
      // 缩放状态下空白区域任意方向平移；移动画布模式下任意位置（含未缩放）任意方向平移
      .maxPointers(1)
      // 跨组件互斥：等待所有设备手势失败后才激活（设备手势未参与触摸时视为已满足）。
      // 空白区域触摸 → 设备手势未参与 → pan 立即激活；设备触摸 → 设备手势激活 → pan 等待不激活
      .requireExternalGestureToFail(...deviceGestures, edgeHandleGesture);
    // 默认模式只响应水平滑动（activeOffsetX），垂直滑动让给外层 ScrollView 上下滚动
    if (compactMode) {
      basePan = basePan.activeOffsetX([-8, 8]);
    }
    return basePan
        .onUpdate((e) => {
          // 默认模式：仅左右滑动水平平移画布（上下滚动交给页面）
          if (compactMode) {
            tx.value = savedTx.value + e.translationX;
            clampTxDefault();
          } else {
            tx.value = savedTx.value + e.translationX;
            ty.value = savedTy.value + e.translationY;
            // 手形工具模式：像 PDF/AutoCAD 一样自由平移画面（不做边界约束）；
            // 其余模式（缩放后空白单指平移）保持边界约束，防止内容移出视野
            if (viewModeSV.value !== 1) clampTxTy();
          }
        })
        .onEnd(() => {
          savedTx.value = tx.value;
          savedTy.value = ty.value;
        });
    },
    // 依赖只允许 sharedValue / 稳定回调 / 模式类别，保证拖动过程中不重建手势
    [compactMode, tx, ty, savedTx, savedTy, viewModeSV, clampTxTy, clampTxDefault, deviceGestures, edgeHandleGesture],
  );


  // 画布手势 = 双指缩放 + 单指平移（并行）；设备拖动由各设备独立手势层负责，
  // 画布 pan 已通过 requireExternalGestureToFail 与所有设备手势建立跨组件互斥
  const composed = useMemo(() => Gesture.Simultaneous(pinch, pan), [pinch, pan]);

  const canvasStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value },
      { translateY: ty.value },
      { scale: scale.value },
    ],
  }));

  /** 初始 fit：数据/视口就绪后自动缩放显示全部图形（适当缩小），用户手动缩放后停止自动 fit */
  const fitEnabled = useRef(true);
  useEffect(() => {
    if (!fitEnabled.current) return;
    if (containerWidth <= 0 || width <= 0 || height <= 0) return;
    const vh = viewportHeight && viewportHeight > 0 ? viewportHeight : containerHeight;
    if (vh <= 0) return;
    // 最大化展示全图：宽度按可视区宽度铺满，图形从画布最顶端开始（顶部对齐，不垂直居中）
    const fs = Math.min(containerWidth / width, vh / height);
    scale.value = fs;
    savedScale.value = fs;
    tx.value = (containerWidth - width * fs) / 2;
    ty.value = 0;
    savedTx.value = tx.value;
    savedTy.value = ty.value;
    if (fs !== 1) {
      zoomVisible.value = 1;
      runOnJS(setZoomActive)(true);
    }
  }, [containerWidth, containerHeight, viewportHeight, width, height, scale, tx, ty, savedScale, savedTx, savedTy]);

  /** 当缩放复位回 1 时隐藏按钮 */
  useAnimatedReaction(
    () => scale.value,
    (cur) => {
      if (cur === 1) {
        zoomVisible.value = 0;
        runOnJS(setZoomActive)(false);
      }
    },
    [scale, zoomVisible],
  );

  const zoomIn = useCallback(() => {
    fitEnabled.current = false;
    zoomVisible.value = 1;
    runOnJS(setZoomActive)(true);
    const newScale = Math.min(MAX_SCALE, Math.round(scale.value * 1.25 * 100) / 100);
    const k = newScale / scale.value;
    scale.value = newScale;
    // 围绕视野中心缩放，并限制平移范围
    const cx = width / 2;
    const cy = height / 2;
    tx.value = cx - (cx - tx.value) * k;
    ty.value = cy - (cy - ty.value) * k;
    clampTxTy();
    savedScale.value = scale.value;
    savedTx.value = tx.value;
    savedTy.value = ty.value;
  }, [scale, savedScale, tx, ty, savedTx, savedTy, zoomVisible, width, height, clampTxTy]);

  const zoomOut = useCallback(() => {
    fitEnabled.current = false;
    zoomVisible.value = 1;
    runOnJS(setZoomActive)(true);
    const newScale = Math.max(MIN_SCALE, Math.round((scale.value / 1.25) * 100) / 100);
    const k = newScale / scale.value;
    scale.value = newScale;
    const cx = width / 2;
    const cy = height / 2;
    tx.value = cx - (cx - tx.value) * k;
    ty.value = cy - (cy - ty.value) * k;
    clampTxTy();
    savedScale.value = scale.value;
    savedTx.value = tx.value;
    savedTy.value = ty.value;
  }, [scale, savedScale, tx, ty, savedTx, savedTy, zoomVisible, width, height, clampTxTy]);

  const zoomReset = useCallback(() => {
    fitEnabled.current = false;
    scale.value = 1;
    savedScale.value = 1;
    tx.value = 0;
    ty.value = 0;
    savedTx.value = 0;
    savedTy.value = 0;
    zoomVisible.value = 0;
    runOnJS(setZoomActive)(false);
  }, [scale, savedScale, tx, ty, savedTx, savedTy, zoomVisible]);

  /** 手形工具按钮：进入后像 PDF/AutoCAD 一样单指自由平移画面（任意位置、未缩放也可），再次点击退出 */
  const togglePanMode = useCallback(() => {
    fitEnabled.current = false;
    setViewMode((m) => {
      const next = m === 'pan' ? 'default' : 'pan';
      onPanModeChange?.(next === 'pan');
      return next;
    });
  }, [onPanModeChange]);

  /** 上报水平滚动状态（供外部水平滚动条显示滑块位置与可滚范围） */
  const reportScroll = useCallback(() => {
    if (!onScrollStateChange) return;
    const contentW = width * scale.value;
    const minTx = Math.min(0, containerWidth - contentW);
    onScrollStateChange({ tx: tx.value, minTx, viewW: containerWidth, contentW });
  }, [onScrollStateChange, width, containerWidth, scale, tx]);

  /** tx/scale 变化（平移/缩放/滚动）时实时上报 */
  useAnimatedReaction(
    () => ({ tx: tx.value, scale: scale.value }),
    () => {
      runOnJS(reportScroll)();
    },
    [tx, scale, reportScroll],
  );

  /** 画布宽度/可视宽度变化（设备拖动扩展画布、容器尺寸变化）时补充上报 */
  useEffect(() => {
    reportScroll();
  }, [reportScroll, width, containerWidth]);

  /** 水平滚动：把画布水平平移到目标位置（clamp 到可视范围），供外部水平滚动条拖动 */
  const scrollTo = useCallback(
    (targetTx: number) => {
      fitEnabled.current = false;
      const contentW = width * scale.value;
      const minTx = Math.min(0, containerWidth - contentW);
      tx.value = Math.min(0, Math.max(minTx, targetTx));
      savedTx.value = tx.value;
    },
    [width, scale, containerWidth, tx, savedTx],
  );

  /** 搜索定位：居中放大到目标设备并高亮底色，3 秒后自动取消高亮 */
  const focusDevice = useCallback(
    (deviceId: string) => {
      fitEnabled.current = false;
      const dev = devices.find((d) => d.id === deviceId);
      if (!dev) return;
      const targetScale = 1.6;
      scale.value = targetScale;
      savedScale.value = targetScale;
      const cx = px(dev.x);
      const cy = py(dev.y);
      const nx = width / 2 - cx * targetScale;
      const ny = height / 2 - cy * targetScale;
      tx.value = Math.min(0, Math.max(width - width * targetScale, nx));
      ty.value = Math.min(0, Math.max(height - height * targetScale, ny));
      savedTx.value = tx.value;
      savedTy.value = ty.value;
      setHighlightId(deviceId);
      setTimeout(() => setHighlightId(null), 3000);
    },
    [devices, width, height, px, py, scale, tx, ty, savedScale, savedTx, savedTy],
  );

  useImperativeHandle(ref, () => ({ zoomIn, zoomOut, zoomReset, togglePanMode, focusDevice, scrollTo }), [
    zoomIn,
    zoomOut,
    zoomReset,
    togglePanMode,
    focusDevice,
    scrollTo,
  ]);

  if (devices.length === 0) {
    return (
      <View style={styles.emptyWrap}>
        <Text style={styles.emptyText}>当前电压等级暂无设备</Text>
      </View>
    );
  }

  /** 设备文字标签（编号 + 名称，带半透明白底板；顶部第一行设备放图符下方，其余放上方）。
   *  底板使用 pointerEvents="none"，确保不拦截下方图符的点击；
    靠边设备自动向内偏移，避免文字被画布边缘裁剪。 */
  const renderLabel = (d: ElectricalDevice, x: number, y: number) => {
    // 第一行（y 较小，即拓扑深度 0）标签放下方空白处，其余行放上方
    const above = d.y > 10;
    // 开关（垂直上下两端接线）与双切开关（上方触点1/2、下方触点3）图符较高，
    // 标签再上移一层，避免遮住接线端
    const isTall = d.type === 'switch' || d.type === 'doubleSwitch' || d.type === 'tieSwitch' || d.type === 'doubleTransformer';
    const codeY = above ? y - (isTall ? 28 : 16) : y + (isTall ? 30 : 24);
    const codeW = textWidth(d.code, 10) + 8;
    // 保持底板完整落在画布内：靠左/靠右时整体平移
    const halfW = codeW / 2;
    const minX = halfW + 2;
    const maxX = width - halfW - 2;
    const cx = Math.min(maxX, Math.max(minX, x));
    // 图中只显示设备编码，不显示名称（名称可在点击详情中查看）
    return (
      <G key={`lbl_${d.id}`} pointerEvents="none">
        <Rect x={cx - codeW / 2} y={codeY - 12} width={codeW} height={14} rx={3} fill={LABEL_BG} />
        <SvgText x={cx} y={codeY} fontSize={10} fontWeight="bold" fill={COLOR_LABEL} textAnchor="middle">
          {d.code}
        </SvgText>
      </G>
    );
  };

  /** 设备虚线热区：淡虚线框出设备可交互范围，拖动中填充浅蓝色背景提示用户。
   *  注意：本层不绑定任何触摸事件（pointerEvents=none），触摸由设备命中层
   *  （独立 GestureDetector + 透明 View）负责，SVG 图形仅做视觉展示。 */
  const DASH = '#B0BEC5';
  const DASH_ACTIVE = '#29B6F6';
  const DASH_PROPS = { stroke: DASH, strokeWidth: 1.2, strokeDasharray: '5 4' } as const;
  const hitArea = (d: ElectricalDevice, x: number, y: number) => {
    const isDragging = draggingDeviceId === d.id;
    const isHighlighted = highlightId === d.id;
    const dragFill = isDragging
      ? 'rgba(144,202,249,0.45)'
      : isHighlighted
        ? 'rgba(255,193,7,0.55)'
        : 'rgba(0,0,0,0.01)';
    const dragProps = isDragging ? { stroke: DASH_ACTIVE, strokeWidth: 1.8, strokeDasharray: '5 4' } : DASH_PROPS;
    const pen = { pointerEvents: 'none' as const };
    if (d.type === 'busbar') {
      const w = Math.min(46, width * 0.42) + 16;
      return <Rect x={x - w / 2} y={y - 13} width={w} height={26} rx={4} fill={dragFill} {...dragProps} {...pen} />;
    }
    if (d.type === 'switch') {
      if (d.orientation === 'h') {
        return <Rect x={x - 16} y={y - 22} width={32} height={44} rx={6} fill={dragFill} {...dragProps} {...pen} />;
      }
      return <Rect x={x - 22} y={y - 16} width={44} height={32} rx={6} fill={dragFill} {...dragProps} {...pen} />;
    }
    if (d.type === 'doubleSwitch') {
      if (d.orientation === 'h') {
        return <Rect x={x - 20} y={y - 22} width={40} height={44} rx={8} fill={dragFill} {...dragProps} {...pen} />;
      }
      return <Rect x={x - 22} y={y - 20} width={44} height={40} rx={8} fill={dragFill} {...dragProps} {...pen} />;
    }
    if (d.type === 'tieSwitch') {
      if (d.orientation === 'v') {
        return <Rect x={x - 16} y={y - 22} width={32} height={44} rx={6} fill={dragFill} {...dragProps} {...pen} />;
      }
      return <Rect x={x - 22} y={y - 16} width={44} height={32} rx={6} fill={dragFill} {...dragProps} {...pen} />;
    }
    if (d.type === 'doubleTransformer') {
      return <Rect x={x - 22} y={y - 28} width={44} height={56} rx={8} fill={dragFill} {...dragProps} {...pen} />;
    }
    if (d.type === 'transformer') {
      return <Rect x={x - 18} y={y - 24} width={36} height={48} rx={8} fill={dragFill} {...dragProps} {...pen} />;
    }
    if (d.type === 'generator') {
      return <Rect x={x - 21} y={y - 21} width={42} height={42} rx={12} fill={dragFill} {...dragProps} {...pen} />;
    }
    if (d.type === 'battery') {
      return <Rect x={x - 23} y={y - 17} width={46} height={34} rx={8} fill={dragFill} {...dragProps} {...pen} />;
    }
    // load
    return <Rect x={x - 18} y={y - 18} width={36} height={36} rx={10} fill={dragFill} {...dragProps} {...pen} />;
  };

  return (
    <View style={styles.container} onLayout={onLayout}>
      <View style={[styles.canvasWrap, { height }]}>
        <GestureDetector gesture={composed}>
          <Animated.View style={[styles.canvasInner, canvasStyle]}>
            <Svg width={width} height={height}>
              {/* 连线（上游 → 下游）：优先竖直布置，竖直无法排布时使用直角折线。
                  同一上游多条连线：起点从上游图符底部按序错开，水平段高度再错开，
                  彻底避免多条线重合到一块 */}
              {edgeGeoms.map((g) => {
                const sel = selectedEdge === g.edgeKey;
                return (
                  <G key={g.id}>
                    {/* 加宽透明命中线：点线即选中该连线（用 SVG onPress，避免为每条线加原生手势层） */}
                    <Path
                      d={g.d}
                      fill="none"
                      stroke="rgba(0,0,0,0.01)"
                      strokeWidth={18}
                      strokeLinecap="round"
                      onPress={() => selectEdge(g.edgeKey)}
                    />
                    <Path
                      d={g.d}
                      fill="none"
                      stroke={sel ? COLOR_EDGE_SEL : g.on ? COLOR_ON : COLOR_EDGE}
                      strokeWidth={sel ? 3.6 : 2.5}
                      strokeDasharray={g.on ? undefined : '5 4'}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                  </G>
                );
              })}

              {/* 选中连线的中段把手（Visio 式走线微调）：按住上下拖动可调整折线中段高度 */}
              {edgeGeoms.map((g) =>
                selectedEdge === g.edgeKey ? (
                  <G key={`h_${g.id}`} pointerEvents="none">
                    <Circle cx={g.mid.x} cy={g.mid.y} r={7} fill="#FFFFFF" stroke={COLOR_HANDLE} strokeWidth={2.4} />
                    <Circle cx={g.mid.x} cy={g.mid.y} r={2.4} fill={COLOR_HANDLE} />
                  </G>
                ) : null,
              )}

              {devices.map((d) => {
                // 拖动中的设备使用实时覆盖坐标（松手持久化后由 props 生效）
                const pos = dragOverrides[d.id] ?? { x: d.x, y: d.y };
                const x = px(pos.x);
                const y = py(pos.y);
                const on = isOn(d);
                const color = on ? COLOR_ON : COLOR_OFF;
                switch (d.type) {
                  case 'busbar':
                    return (
                      <G key={d.id}>
                        <G>
                          <Rect
                            x={x - Math.min(46, width * 0.42) / 2}
                            y={y - 4.5}
                            width={Math.min(46, width * 0.42)}
                            height={9}
                            rx={3}
                            fill={color}
                            opacity={0.95}
                          />
                        {hitArea(d, x, y)}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'switch':
                    // 国标刀闸开关符号（图1 形式）：上下游分别接开关两端——
                    // 上端垂直导线+叉形静触点，下端垂直导线，中间斜向动臂（合=竖直，分=倾斜）
                    // 水平方向（orientation=h）：整体绕中心顺时针旋转 90°，上游接左、下游接右
                    return (
                      <G key={d.id}>
                        <G transform={d.orientation === 'h' ? `rotate(90 ${x} ${y})` : undefined}>
                          {/* 上端导线（上游接线端） */}
                          <Line x1={x} y1={y - 14} x2={x} y2={y - 9} stroke={color} strokeWidth={2.5} />
                          {/* 叉形静触点 */}
                          <Line x1={x - 3.5} y1={y - 12.5} x2={x + 3.5} y2={y - 5.5} stroke={color} strokeWidth={2.2} />
                          <Line x1={x - 3.5} y1={y - 5.5} x2={x + 3.5} y2={y - 12.5} stroke={color} strokeWidth={2.2} />
                          {/* 动臂：从下端导线顶部向上（合闸竖直接通，分闸向左上倾斜断开，按实际分/合闸状态显示） */}
                          <Line
                            x1={x}
                            y1={y + 6}
                            x2={d.switchedOn ? x : x - 6}
                            y2={y - 7}
                            stroke={color}
                            strokeWidth={2.5}
                            strokeLinecap="round"
                          />
                          {/* 下端导线（下游接线端） */}
                          <Line x1={x} y1={y + 6} x2={x} y2={y + 14} stroke={color} strokeWidth={2.5} />
                        {hitArea(d, x, y)}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'tieSwitch':
                    // 联络开关：不分上下游，两侧各连接一台设备；
                    // 水平布置（默认）——左/右接线端导线 + 竖叉静触点，动臂合闸=水平接通、分闸=右端上翘断开；
                    // 垂直布置（orientation=v）——上/下接线端导线 + 横叉静触点，动臂合闸=竖直接通、分闸=下端右偏断开
                    return (
                      <G key={d.id}>
                        <G>
                          {d.orientation === 'v' ? (
                            <>
                              {/* 上接线端导线（连接设备1） */}
                              <Line x1={x} y1={y - 22} x2={x} y2={y - 12} stroke={color} strokeWidth={2.5} />
                              {/* 下接线端导线（连接设备2） */}
                              <Line x1={x} y1={y + 12} x2={x} y2={y + 22} stroke={color} strokeWidth={2.5} />
                              {/* 上横叉静触点 */}
                              <Line x1={x - 3.5} y1={y - 8} x2={x + 3.5} y2={y - 8} stroke={color} strokeWidth={2.2} />
                              {/* 下横叉静触点 */}
                              <Line x1={x - 3.5} y1={y + 8} x2={x + 3.5} y2={y + 8} stroke={color} strokeWidth={2.2} />
                              {/* 动臂：合闸=竖直接通，分闸=下端右偏断开（按实际分/合闸状态显示） */}
                              <Line
                                x1={x}
                                y1={y - 8}
                                x2={d.switchedOn ? x : x + 6}
                                y2={y + 8}
                                stroke={color}
                                strokeWidth={2.5}
                                strokeLinecap="round"
                              />
                            </>
                          ) : (
                            <>
                              {/* 左接线端导线（连接设备1） */}
                              <Line x1={x - 22} y1={y} x2={x - 12} y2={y} stroke={color} strokeWidth={2.5} />
                              {/* 右接线端导线（连接设备2） */}
                              <Line x1={x + 12} y1={y} x2={x + 22} y2={y} stroke={color} strokeWidth={2.5} />
                              {/* 左竖叉静触点 */}
                              <Line x1={x - 8} y1={y - 3.5} x2={x - 8} y2={y + 3.5} stroke={color} strokeWidth={2.2} />
                              {/* 右竖叉静触点 */}
                              <Line x1={x + 8} y1={y - 3.5} x2={x + 8} y2={y + 3.5} stroke={color} strokeWidth={2.2} />
                              {/* 动臂：合闸=水平接通，分闸=右端上翘断开（按实际分/合闸状态显示） */}
                              <Line
                                x1={x - 8}
                                y1={y}
                                x2={d.switchedOn ? x + 8 : x + 2}
                                y2={d.switchedOn ? y : y - 9}
                                stroke={color}
                                strokeWidth={2.5}
                                strokeLinecap="round"
                              />
                            </>
                          )}
                        {hitArea(d, x, y)}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'doubleTransformer':
                    // 双出线变压器：上部触点接上游电源；下部左侧线圈=出线1、右侧线圈=出线2，
                    // 分别接下游负荷（选择该变压器为上游时确认接入出线1还是出线2）
                    return (
                      <G key={d.id}>
                        <G>
                          {/* 上部触点（上游接线端） */}
                          <Line x1={x} y1={y - 26} x2={x} y2={y - 15} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x} cy={y - 26} r={2.2} fill={color} />
                          {/* 三绕组线圈交叠：上部一次绕组 + 下部出线1（左）/出线2（右）二次绕组 */}
                          <Circle cx={x} cy={y - 5} r={7} stroke={color} strokeWidth={2.2} fill="none" />
                          <Circle cx={x - 6.5} cy={y + 5} r={7} stroke={color} strokeWidth={2.2} fill="none" />
                          <Circle cx={x + 6.5} cy={y + 5} r={7} stroke={color} strokeWidth={2.2} fill="none" />
                          {/* 出线1（左）引线 + 接线圆点 */}
                          <Line x1={x - 6.5} y1={y + 12} x2={x - 6.5} y2={y + 22} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x - 6.5} cy={y + 22} r={2.2} fill={color} />
                          {/* 出线2（右）引线 + 接线圆点 */}
                          <Line x1={x + 6.5} y1={y + 12} x2={x + 6.5} y2={y + 22} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x + 6.5} cy={y + 22} r={2.2} fill={color} />
                        {hitArea(d, x, y)}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'doubleSwitch':
                    // 双切开关（单刀双掷，图2 形式）：上方从左到右为触点1、触点2，下方为触点3（公共端）。
                    // 上游接触点3，下游分别接触点1/触点2；图形：上方两条垂直引线+横杠静触点+顶部圆点，
                    // 底部公共端基座+触点3 垂直引线，中间 V 形动臂从公共端分叉指向两个静触点。
                    // 水平方向（orientation=h）：整体绕中心顺时针旋转 90°，触点1/2 在左、公共端在右
                    return (
                      <G key={d.id}>
                        <G transform={d.orientation === 'h' ? `rotate(90 ${x} ${y})` : undefined}>
                          {/* 触点1（左上）：垂直引线 + 静触点横杠 + 顶部接线圆点 */}
                          <Line x1={x - 9} y1={y - 16} x2={x - 9} y2={y - 7} stroke={color} strokeWidth={2.5} />
                          <Line x1={x - 13} y1={y - 7} x2={x - 5} y2={y - 7} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x - 9} cy={y - 16} r={2.2} fill={color} />
                          {/* 触点2（右上）：垂直引线 + 静触点横杠 + 顶部接线圆点 */}
                          <Line x1={x + 9} y1={y - 16} x2={x + 9} y2={y - 7} stroke={color} strokeWidth={2.5} />
                          <Line x1={x + 5} y1={y - 7} x2={x + 13} y2={y - 7} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x + 9} cy={y - 16} r={2.2} fill={color} />
                          {/* V 形动臂：合闸时从公共端分叉接触触点1/触点2；分闸时下移与静触点分离（按实际分/合闸状态显示） */}
                          {d.switchedOn ? (
                            <>
                              <Line x1={x} y1={y + 5} x2={x - 9} y2={y - 5} stroke={color} strokeWidth={2.5} strokeLinecap="round" />
                              <Line x1={x} y1={y + 5} x2={x + 9} y2={y - 5} stroke={color} strokeWidth={2.5} strokeLinecap="round" />
                            </>
                          ) : (
                            <>
                              <Line x1={x} y1={y + 9} x2={x - 5} y2={y + 3} stroke={color} strokeWidth={2.5} strokeLinecap="round" />
                              <Line x1={x} y1={y + 9} x2={x + 5} y2={y + 3} stroke={color} strokeWidth={2.5} strokeLinecap="round" />
                            </>
                          )}
                          {/* 底部公共端基座 + 触点3 引线（下游/上游接线端） */}
                          <Rect x={x - 3.5} y={y + 2} width={7} height={6} rx={1.5} fill={color} />
                          <Line x1={x} y1={y + 8} x2={x} y2={y + 16} stroke={color} strokeWidth={2.5} />
                        {hitArea(d, x, y)}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'transformer':
                    // 电气标准变压器符号：双线圈（两个圆环上下布置，带中间铁芯线）
                    return (
                      <G key={d.id}>
                        <G>
                          <Line x1={x} y1={y - 16} x2={x} y2={y + 16} stroke={color} strokeWidth={2} />
                          <Circle cx={x} cy={y - 9} r={8} fill="none" stroke={color} strokeWidth={2.5} />
                          <Circle cx={x} cy={y + 9} r={8} fill="none" stroke={color} strokeWidth={2.5} />
                        {hitArea(d, x, y)}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'generator':
                    // 发电机：外圆 + 内部"G"字母（电气标准发电符号），启动=带电色，停止=失电色
                    return (
                      <G key={d.id}>
                        <G>
                          <Circle cx={x} cy={y} r={13} fill={on ? COLOR_LOAD_ON : COLOR_LOAD_OFF} stroke={color} strokeWidth={2.5} />
                          <SvgText x={x} y={y + 4.5} fontSize={14} fontWeight="bold" fill="#FFFFFF" textAnchor="middle">
                            G
                          </SvgText>
                          {/* 上下接线端 */}
                          <Line x1={x} y1={y - 13} x2={x} y2={y - 17} stroke={color} strokeWidth={2.5} />
                          <Line x1={x} y1={y + 13} x2={x} y2={y + 17} stroke={color} strokeWidth={2.5} />
                        {hitArea(d, x, y)}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'battery':
                    // 蓄电池：电池体（长矩形）+ 顶部正极凸起 + 中间分隔竖线 + 正负极标记
                    return (
                      <G key={d.id}>
                        <G>
                          <Rect x={x - 13} y={y - 11} width={26} height={22} rx={3} fill={on ? COLOR_LOAD_ON : COLOR_LOAD_OFF} stroke={color} strokeWidth={2.2} />
                          {/* 正极凸起（顶部） */}
                          <Rect x={x - 2.5} y={y - 15} width={5} height={5} fill={color} />
                          {/* 中间分隔竖线 */}
                          <Line x1={x} y1={y - 9} x2={x} y2={y + 9} stroke="#FFFFFF" strokeWidth={2} />
                          {/* 正负极标记 */}
                          <Line x1={x - 7.5} y1={y - 3} x2={x - 2.5} y2={y - 3} stroke="#FFFFFF" strokeWidth={2.2} strokeLinecap="round" />
                          <Line x1={x + 2.5} y1={y + 3} x2={x + 7.5} y2={y + 3} stroke="#FFFFFF" strokeWidth={2.2} strokeLinecap="round" />
                          <Line x1={x + 2.5} y1={y} x2={x + 2.5} y2={y + 6} stroke="#FFFFFF" strokeWidth={2.2} strokeLinecap="round" />
                          {/* 上下接线端 */}
                          <Line x1={x} y1={y - 15} x2={x} y2={y - 17} stroke={color} strokeWidth={2.5} />
                          <Line x1={x} y1={y + 11} x2={x} y2={y + 17} stroke={color} strokeWidth={2.5} />
                        {hitArea(d, x, y)}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'load':
                    return (
                      <G key={d.id}>
                        <G>
                          <Circle
                            cx={x}
                            cy={y}
                            r={10}
                            fill={on ? COLOR_LOAD_ON : COLOR_LOAD_OFF}
                            stroke="#ffffff"
                            strokeWidth={2.5}
                          />
                        {hitArea(d, x, y)}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  default:
                    return null;
                }
              })}
            </Svg>

            {/* 连线把手层：仅选中的那条连线渲染一个圆形拖动把手（原生手势层只此一个） */}
            {edgeGeoms.map((g) =>
              selectedEdge === g.edgeKey ? (
                <GestureDetector key={`eh_${g.id}`} gesture={edgeHandleGesture}>
                  <View
                    style={{
                      position: 'absolute',
                      left: g.mid.x - 16,
                      top: g.mid.y - 16,
                      width: 32,
                      height: 32,
                      borderRadius: 16,
                      backgroundColor: 'transparent',
                    }}
                  />
                </GestureDetector>
              ) : null,
            )}

            {/* 设备命中层：每个设备一个透明 View + 独立 GestureDetector（触摸命中由布局保证）。
                位置与 SVG 虚线框热区一致；设备拖动/双击检测均在此层处理 */}
            {devices.map((d, i) => {
              const pos = dragOverrides[d.id] ?? { x: d.x, y: d.y };
              const hx = px(pos.x);
              const hy = py(pos.y);
              const hs = hitSizeFor(d, width);
              return (
                <GestureDetector key={`hit_${d.id}`} gesture={deviceGestures[i]}>
                  <View
                    style={{
                      position: 'absolute',
                      left: hx - hs.w / 2,
                      top: hy - hs.h / 2,
                      width: hs.w,
                      height: hs.h,
                      backgroundColor: 'transparent',
                    }}
                  />
                </GestureDetector>
              );
            })}
          </Animated.View>
        </GestureDetector>

      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  canvasWrap: {
    width: '100%',
    overflow: 'hidden',
    borderRadius: 12,
    backgroundColor: '#FBFDFE',
    borderWidth: 1,
    borderColor: '#E4EAF0',
    position: 'relative',
  },
  canvasInner: {
    width: '100%',
  },
  pickerOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickerCard: {
    width: '84%',
    maxHeight: '70%',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
  },
  pickerTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#263238',
    marginBottom: 12,
    textAlign: 'center',
  },
  pickerList: {
    flexGrow: 0,
  },
  pickerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#EEF2F6',
  },
  pickerCode: {
    fontSize: 15,
    fontWeight: '700',
    color: '#263238',
    flex: 1,
  },
  pickerType: {
    fontSize: 13,
    color: '#627D98',
    marginRight: 10,
  },
  pickerCheck: {
    fontSize: 16,
    color: '#1565C0',
    width: 18,
    textAlign: 'center',
  },
  pickerCancel: {
    marginTop: 14,
    height: 40,
    borderRadius: 8,
    backgroundColor: '#EEF2F6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickerCancelText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#455A64',
  },
  emptyWrap: {
    height: 200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    fontSize: 15,
    color: '#90A4AE',
  },
});
