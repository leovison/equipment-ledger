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
 * - 右上角按钮：放大 / 缩小 / 复位
 * - 点击图符：弹出停电/送电/详情操作
 * - 设备文字标签显示在图符上方空白处，带半透明白底板防遮挡
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, useWindowDimensions, Pressable, Modal, ScrollView } from 'react-native';
import Svg, { G, Line, Rect, Circle, Path, Text as SvgText } from 'react-native-svg';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedReaction,
  withTiming,
  runOnJS,
} from 'react-native-reanimated';
import type { ElectricalDevice, VoltageLevel } from '../lib/electrical/types';
import { splitUpstreamRef, upstreamCodeOf, DEVICE_TYPE_NAMES } from '../lib/electrical/types';

const COLOR_ON = '#D32F2F'; // 带电红
const COLOR_OFF = '#1565C0'; // 停电蓝
const COLOR_LOAD_ON = '#E53935'; // 负荷带电指示灯红
const COLOR_LOAD_OFF = '#43A047'; // 负荷失电指示灯绿
const COLOR_EDGE = '#90A4AE'; // 连线灰蓝
const COLOR_LABEL = '#37474F';
const LABEL_BG = 'rgba(255,255,255,0.88)';

/**
 * 设备命中检测（worklet）：把画布坐标 (sx, sy)（已扣除平移/缩放）与各设备图符矩形比较，
 * 命中则返回设备 id；命中范围与各图符尺寸一致（含虚线框可点击范围）。
 */
function hitTestDevice(
  sx: number,
  sy: number,
  devices: ElectricalDevice[],
  width: number,
  height: number,
): string | null {
  'worklet';
  for (let i = devices.length - 1; i >= 0; i -= 1) {
    const d = devices[i];
    const xPx = (d.x / 100) * width;
    const yPx = TOP_PAD + (d.y / 100) * (height - TOP_PAD * 2);
    let hw = 18;
    let hh = 18;
    if (d.type === 'busbar') {
      const w = Math.min(46, width * 0.42) + 16;
      hw = w / 2;
      hh = 13;
    } else if (d.type === 'switch') {
      hw = 22;
      hh = 16;
    } else if (d.type === 'doubleSwitch') {
      hw = 22;
      hh = 20;
    } else if (d.type === 'doubleTransformer') {
      hw = 22;
      hh = 28;
    } else if (d.type === 'transformer') {
      hw = 18;
      hh = 24;
    }
    if (sx >= xPx - hw && sx <= xPx + hw && sy >= yPx - hh && sy <= yPx + hh) {
      return d.id;
    }
  }
  return null;
}

/**
 * 触摸坐标 → 画布内容坐标（worklet）。
 * GestureDetector 附加视图带有 transform: translate(tx,ty) 后 scale(s)（缩放围绕视图中心），
 * 触摸事件坐标是相对未变换视图布局的坐标，需先减平移、除缩放，并校正"先平移后缩放"的中心偏移：
 *   C = (P - t)/s + c*(1 - 1/s)，c = 视图中心
 */
function toCanvasX(e: number, tx: number, scale: number, width: number): number {
  'worklet';
  const cx = width / 2;
  return (e - tx) / scale + cx * (1 - 1 / scale);
}
function toCanvasY(e: number, ty: number, scale: number, height: number): number {
  'worklet';
  const cy = height / 2;
  return (e - ty) / scale + cy * (1 - 1 / scale);
}

interface Props {
  devices: ElectricalDevice[];
  energized: Map<string, boolean>;
  /** 电压等级（用于图例与标题） */
  level: VoltageLevel;
  /** 点击设备回调（返回该设备） */
  onDevicePress: (device: ElectricalDevice) => void;
  /** 长按拖动设备结束回调（新坐标，百分比；父组件持久化后设备坐标随连线更新） */
  onMoveDevice?: (device: ElectricalDevice, x: number, y: number) => void;
}

const CANVAS_HEIGHT = 560;
const TOP_PAD = 28;
const MIN_SCALE = 0.5;
/** 设备长按拖动时的栅格步长（百分比）：移动按栅格吸附，便于对齐 */
const GRID = 2;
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

export function TopologyView({ devices, energized, level, onDevicePress, onMoveDevice }: Props) {
  const { width: windowWidth } = useWindowDimensions();
  const [containerWidth, setContainerWidth] = useState(0);

  const onLayout = useCallback((e: { nativeEvent: { layout: { width: number } } }) => {
    setContainerWidth(e.nativeEvent.layout.width);
  }, []);

  const width = useMemo(() => {
    // 画布自动扩展：按同一深度行最多设备数计算最小宽度，设备多时画布变宽，
    // 设备少时保持容器宽度，避免所有设备挤在固定宽度内导致标签/线条重叠
    const countByRow = new Map<number, number>();
    for (const d of devices) {
      countByRow.set(d.y, (countByRow.get(d.y) ?? 0) + 1);
    }
    const maxRowCount = Math.max(1, ...countByRow.values());
    const base = containerWidth > 0 ? containerWidth : Math.min(windowWidth - 32, 420);
    return Math.max(base, maxRowCount * SLOT_WIDTH);
  }, [containerWidth, windowWidth, devices]);

  // 画布自动扩展：高度随拓扑最大深度（设备最大 y）动态增长，层级多时画布变高
  const height = useMemo(() => {
    const maxY = devices.reduce((m, d) => Math.max(m, d.y), 0);
    return Math.max(CANVAS_HEIGHT, TOP_PAD * 2 + (maxY / 100) * 900 + 70);
  }, [devices]);

  const px = useCallback(
    (v: number) => (v / 100) * width,
    [width],
  );
  const py = useCallback((v: number) => TOP_PAD + (v / 100) * (height - TOP_PAD * 2), [height]);

  const edges = useMemo(() => {
    const byCode = new Map<string, ElectricalDevice>();
    for (const d of devices) byCode.set(d.code, d);
    const list: {
      from: ElectricalDevice;
      to: ElectricalDevice;
      idx: number;
      cnt: number;
      port: '1' | '2' | null;
      toIdx: number;
      toCnt: number;
    }[] = [];
    // 上游端分组键：双出线变压器按出线端口分组（出线1/出线2 各自独立错开），其余按设备分组
    const fromKey = (f: ElectricalDevice, up: string): string => {
      if (f.type === 'doubleTransformer') {
        const { port } = splitUpstreamRef(up);
        return `${f.id}#${port ?? '1'}`;
      }
      return f.id;
    };
    const fromCount = new Map<string, number>();
    const toCount = new Map<string, number>();
    for (const d of devices) {
      let toN = 0;
      for (const up of d.upstreamCodes) {
        const from = byCode.get(upstreamCodeOf(up));
        if (from) {
          const key = fromKey(from, up);
          fromCount.set(key, (fromCount.get(key) ?? 0) + 1);
          toN += 1;
        }
      }
      if (toN > 0) toCount.set(d.id, toN);
    }
    const fromIdx = new Map<string, number>();
    const toIdx = new Map<string, number>();
    for (const d of devices) {
      for (const up of d.upstreamCodes) {
        const from = byCode.get(upstreamCodeOf(up));
        if (from) {
          const key = fromKey(from, up);
          const idx = fromIdx.get(key) ?? 0;
          fromIdx.set(key, idx + 1);
          const tIdx = toIdx.get(d.id) ?? 0;
          toIdx.set(d.id, tIdx + 1);
          const { port } = splitUpstreamRef(up);
          list.push({
            from,
            to: d,
            idx,
            cnt: fromCount.get(key) ?? 1,
            port: from.type === 'doubleTransformer' ? (port ?? '1') : null,
            toIdx: tIdx,
            toCnt: toCount.get(d.id) ?? 1,
          });
        }
      }
    }
    return list;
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
  /** 设备拖动手势是否已激活（onStart 置 true / onFinalize 置 false）；用于清理"长按高亮后未拖动直接抬起"的残留状态 */
  const dragActiveSV = useSharedValue(false);
  const [dragOverrides, setDragOverrides] = useState<Record<string, { x: number; y: number }>>({});
  const dragOverridesRef = useRef<Record<string, { x: number; y: number }>>({});
  const suppressPressRef = useRef(false);

  const updateDrag = useCallback((id: string, x: number, y: number) => {
    const next = { ...dragOverridesRef.current, [id]: { x, y } };
    dragOverridesRef.current = next;
    setDragOverrides(next);
  }, []);

  const commitDrag = useCallback(
    (id: string, x: number, y: number) => {
      const d = devices.find((dev) => dev.id === id);
      if (d && onMoveDevice) onMoveDevice(d, x, y);
      dragOverridesRef.current = {};
      setDragOverrides({});
      // 拖动刚结束时抑制一次 SVG onPress，避免松手误弹详情
      suppressPressRef.current = true;
      setTimeout(() => {
        suppressPressRef.current = false;
      }, 400);
    },
    [devices, onMoveDevice],
  );

  const edgeGeoms = useMemo(() => {
    // 设备拖动覆盖坐标：连线跟随设备实时位置
    const posOf = (d: ElectricalDevice) => dragOverrides[d.id] ?? { x: d.x, y: d.y };
    const r2 = (v: number) => Math.round(v * 10) / 10;
    const ARC = 3.5; // 拱桥弧半径
    const EPS = 4.5; // 忽略距段端点过近的接触（相邻边共享端点不算交叉）
    const ptsList: { x: number; y: number }[][] = [];
    const geoms: { id: string; on: boolean }[] = [];
    for (const { from, to, idx, cnt, port, toIdx, toCnt } of edges) {
      const on = isOn(to);
      geoms.push({ id: `${from.id}_${to.id}`, on });
      let x1: number;
      let y1: number;
      if (from.type === 'doubleSwitch') {
        const tapX = cnt > 1 ? -9 + (idx / (cnt - 1)) * 18 : 0;
        x1 = px(posOf(from).x) + tapX;
        y1 = py(posOf(from).y) - 16;
      } else if (from.type === 'doubleTransformer') {
        // 双出线变压器出线端口：出线1（左 x-6.5）/出线2（右 x+6.5），引线底部 y+22
        const portX = port === '2' ? 6.5 : -6.5;
        const startOffset = cnt > 1 ? (idx - (cnt - 1) / 2) * 6 : 0;
        x1 = px(posOf(from).x) + portX + startOffset;
        y1 = py(posOf(from).y) + 22;
      } else {
        const startOffset = cnt > 1 ? (idx - (cnt - 1) / 2) * 8 : 0;
        x1 = px(posOf(from).x) + startOffset;
        y1 = py(posOf(from).y) + (from.type === 'switch' ? 14 : 8);
      }
      const toOffset = toCnt > 1 ? (toIdx - (toCnt - 1) / 2) * 8 : 0;
      const x2 = px(posOf(to).x) + toOffset;
      const y2 =
        to.type === 'doubleSwitch'
          ? py(posOf(to).y) + 16
          : py(posOf(to).y) - (to.type === 'switch' || to.type === 'doubleTransformer' ? 24 : 10);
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
        const midY = baseMid + (idx - (cnt - 1) / 2) * spread;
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
      return { id: g.id, on: g.on, d };
    });
  }, [edges, px, py, isOn, dragOverrides]);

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
  /** 画布操作模式：default=常规（点击详情/长按拖动/双指缩放）；pan=移动画布（单指任意位置平移）；moveDevice=选中设备直接拖动 */
  type ViewMode = 'default' | 'pan' | 'moveDevice';
  const [viewMode, setViewMode] = useState<ViewMode>('default');
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);
  /** 当前正在拖动（长按激活后）的设备：用于浅蓝色背景提示用户可拖动 */
  const [draggingDeviceId, setDraggingDeviceId] = useState<string | null>(null);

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

  const pinchBase = useSharedValue({ tx: 0, ty: 0, fx: 0, fy: 0 });
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        // 拖动设备期间禁用双指手势，避免与设备拖动指令冲突
        .enabled(!draggingDeviceId)
        .onStart((e) => {
          zoomVisible.value = 1;
          runOnJS(setZoomActive)(true);
          // 记录双指起点：以当前平移为基准，后续按 focal 位移更新（双指可移动画面）
          pinchBase.value = { tx: tx.value, ty: ty.value, fx: e.focalX, fy: e.focalY };
        })
        .onUpdate((e) => {
          const s0 = savedScale.value;
          const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, s0 * e.scale));
          const k = newScale / s0;
          scale.value = newScale;
          const b = pinchBase.value;
          // 围绕视野中心缩放（内容不随缩小移出视野），并叠加双指 focal 位移平移
          const cx = width / 2;
          const cy = height / 2;
          tx.value = cx - (cx - b.tx) * k + (e.focalX - b.fx);
          ty.value = cy - (cy - b.ty) * k + (e.focalY - b.fy);
          clampTxTy();
        })
        .onEnd(() => {
          savedScale.value = scale.value;
          savedTx.value = tx.value;
          savedTy.value = ty.value;
        }),
    [scale, savedScale, tx, ty, savedTx, savedTy, zoomVisible, pinchBase, width, height, clampTxTy, draggingDeviceId],
  );

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .minPointers(1)
        // 单指平移：缩放状态下空白区域可平移；移动画布模式下任意位置（含未缩放）可平移；
        // 拖动设备期间禁用，避免与设备拖动指令冲突
        .maxPointers(1)
        .enabled((zoomActive || viewMode === 'pan') && !draggingDeviceId)
        .onTouchesDown((e, manager) => {
          // 手形工具模式：任意位置单指都可移动画面
          if (viewMode === 'pan') return;
          // 其余模式：单指按在设备虚线框内时不移动画面（让位给设备点击/长按拖动）
          const t = e.changedTouches[0];
          if (!t) return;
          const sx = toCanvasX(t.x, tx.value, scale.value, width);
          const sy = toCanvasY(t.y, ty.value, scale.value, height);
          if (hitTestDevice(sx, sy, devices, width, height)) {
            manager.fail();
          }
        })
        .onUpdate((e) => {
          tx.value = savedTx.value + e.translationX;
          ty.value = savedTy.value + e.translationY;
          // 手形工具模式：像 PDF/AutoCAD 一样自由平移画面（不做边界约束）；
          // 其余模式（缩放后空白单指平移）保持边界约束，防止内容移出视野
          if (viewMode !== 'pan') clampTxTy();
        })
        .onEnd(() => {
          savedTx.value = tx.value;
          savedTy.value = ty.value;
        }),
    [tx, ty, savedTx, savedTy, zoomActive, viewMode, devices, width, height, scale, clampTxTy, draggingDeviceId],
  );

  /**
   * 默认模式长按设备：记录拖动起点并高亮（由 SVG 层 onLongPress 触发，不依赖 RNGH 长按定时器——
   * activateAfterLongPress 在 RNGH + react-native-svg 组合下不可靠，会与 SVG Pressability 竞争导致永不激活）。
   */
  const beginDragFromLongPress = useCallback(
    (d: ElectricalDevice) => {
      // 已在拖动/高亮中：忽略重复长按（拖动中手指持续按住可能再次触发 onLongPress）
      if (draggingDeviceId) return;
      const pos = dragOverridesRef.current[d.id] ?? { x: d.x, y: d.y };
      dragSV.value = { id: d.id, x0: pos.x, y0: pos.y };
      setDraggingDeviceId(d.id);
    },
    [dragSV, draggingDeviceId],
  );

  /**
   * 长按/选择设备拖动：
   * - 选择设备模式（moveDevice）：按下选中设备（双坐标系命中检测）立即 manager.activate() 激活拖动，
   *   无需长按——Pan 未设置 activateAfterLongPress，manager.activate() 会立即生效；
   * - 默认模式：SVG 层 onLongPress（beginDragFromLongPress）记录拖动起点并高亮，
   *   手指移动超过 Pan 最小距离后手势激活，进入拖动。
   * 拖动按 GRID 栅格吸附，实时通过 dragOverrides 更新渲染坐标（连线自动跟随），
   * 松手后回调 onMoveDevice 持久化。缩放/平移状态下坐标经 toCanvas 中心校正。
   */
  const deviceDrag = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .onTouchesDown((e, manager) => {
          // 清理上一次长按但未激活拖动（长按高亮后手指直接抬起）的残留高亮/起点：
          // dragSV 有值但手势从未激活（onStart 未执行），说明高亮残留，清除后恢复画面操作
          if (dragSV.value && !dragActiveSV.value) {
            dragSV.value = null;
            runOnJS(setDraggingDeviceId)(null);
          }
          // 手形工具模式：禁用设备拖动，画面移动优先
          if (viewMode === 'pan') {
            manager.fail();
            return;
          }
          // 选择设备模式：按下选中设备立即激活拖动（无需长按）
          if (viewMode === 'moveDevice' && selectedDeviceId) {
            const t = e.changedTouches[0];
            if (!t) return;
            // 双坐标系命中检测：RNGH 触摸坐标语义（内容坐标 vs 布局坐标）在不同环境存在差异，
            // 任一坐标系命中选中设备即激活；只检查选中设备，避免空白区域误触发
            const hitDirect = hitTestDevice(t.x, t.y, devices, width, height);
            const hitCanvas = hitTestDevice(
              toCanvasX(t.x, tx.value, scale.value, width),
              toCanvasY(t.y, ty.value, scale.value, height),
              devices,
              width,
              height,
            );
            if (hitDirect === selectedDeviceId || hitCanvas === selectedDeviceId) {
              const d0 = devices.find((dev) => dev.id === selectedDeviceId);
              if (d0) {
                dragSV.value = { id: selectedDeviceId, x0: d0.x, y0: d0.y };
                manager.activate();
              }
            }
            return;
          }
          // 默认模式：拖动起点由 SVG 层 onLongPress 设置（beginDragFromLongPress），此处不处理；
          // 长按后手指移动超过 Pan 最小距离即激活手势进入拖动
        })
        .onStart(() => {
          // 已激活拖动：浅蓝色背景提示用户可拖动（拖动起点由 onTouchesDown/onLongPress 设置）
          const st = dragSV.value;
          if (!st) return;
          dragActiveSV.value = true;
          runOnJS(setDraggingDeviceId)(st.id);
        })
        .onUpdate((e) => {
          const st = dragSV.value;
          if (!st) return;
          // e.translationX/Y 为自手势开始的总位移；x0/y0 为设备初始坐标，始终不变
          const kx = 100 / (width * scale.value);
          const ky = 100 / ((height - TOP_PAD * 2) * scale.value);
          const nx = Math.min(100, Math.max(0, Math.round((st.x0 + e.translationX * kx) / GRID) * GRID));
          const ny = Math.min(100, Math.max(0, Math.round((st.y0 + e.translationY * ky) / GRID) * GRID));
          runOnJS(updateDrag)(st.id, nx, ny);
        })
        .onEnd((e) => {
          const st = dragSV.value;
          if (!st) return;
          const kx = 100 / (width * scale.value);
          const ky = 100 / ((height - TOP_PAD * 2) * scale.value);
          const nx = Math.min(100, Math.max(0, Math.round((st.x0 + e.translationX * kx) / GRID) * GRID));
          const ny = Math.min(100, Math.max(0, Math.round((st.y0 + e.translationY * ky) / GRID) * GRID));
          runOnJS(commitDrag)(st.id, nx, ny);
          dragSV.value = null;
        })
        .onFinalize(() => {
          dragSV.value = null;
          dragActiveSV.value = false;
          runOnJS(setDraggingDeviceId)(null);
        }),
    [devices, width, height, scale, tx, ty, updateDrag, commitDrag, viewMode, selectedDeviceId],
  );

  const composed = useMemo(
    () => Gesture.Simultaneous(pinch, Gesture.Exclusive(deviceDrag, pan)),
    [pinch, deviceDrag, pan],
  );

  const canvasStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value },
      { translateY: ty.value },
      { scale: scale.value },
    ],
  }));

  /** 缩放按钮透明度：有缩放操作时显示，复位后恢复透明 */
  const zoomControlsStyle = useAnimatedStyle(() => ({
    opacity: withTiming(zoomVisible.value, { duration: 200 }),
  }));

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
    setViewMode((m) => (m === 'pan' ? 'default' : 'pan'));
    setSelectedDeviceId(null);
    setPickerVisible(false);
  }, []);

  /** 选择设备按钮：打开设备选择框；已进入拖动模式时再次点击取消 */
  const toggleDeviceMode = useCallback(() => {
    if (viewMode === 'moveDevice') {
      setViewMode('default');
      setSelectedDeviceId(null);
      setPickerVisible(false);
    } else {
      setPickerVisible(true);
    }
  }, [viewMode]);

  /** 选择设备后进入拖动模式：选中设备无需长按即可拖动 */
  const pickDevice = useCallback((id: string) => {
    setSelectedDeviceId(id);
    setViewMode('moveDevice');
    setPickerVisible(false);
  }, []);

  /** 取消设备选择 */
  const cancelPick = useCallback(() => {
    setPickerVisible(false);
  }, []);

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
    const isTall = d.type === 'switch' || d.type === 'doubleSwitch' || d.type === 'doubleTransformer';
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

  /** 点击热区：淡虚线框出设备可点击范围，范围内任意点击都弹出设备详情；
   *  长按激活拖动时填充浅蓝色背景提示用户可拖动 */
  const DASH = '#B0BEC5';
  const DASH_ACTIVE = '#29B6F6';
  const DASH_PROPS = { stroke: DASH, strokeWidth: 1.2, strokeDasharray: '5 4' } as const;
  const hitArea = (d: ElectricalDevice, x: number, y: number, onPress: () => void) => {
    // 长按拖动刚结束时抑制一次点击，避免松手误弹详情；移动画布/选择设备模式下不弹详情
    const handlePress = () => {
      if (suppressPressRef.current || viewMode === 'pan' || viewMode === 'moveDevice') return;
      onPress();
    };
    const isDragging = draggingDeviceId === d.id || (viewMode === 'moveDevice' && selectedDeviceId === d.id);
    const dragFill = isDragging ? 'rgba(144,202,249,0.45)' : 'rgba(0,0,0,0.01)';
    const dragProps = isDragging ? { stroke: DASH_ACTIVE, strokeWidth: 1.8, strokeDasharray: '5 4' } : DASH_PROPS;
    // 默认模式长按设备：开始拖动（SVG 层 Pressability 事件，不依赖 RNGH 长按定时器）
    const longPressProps = {
      onLongPress: () => {
        if (viewMode !== 'pan' && viewMode !== 'moveDevice') beginDragFromLongPress(d);
      },
    };
    if (d.type === 'busbar') {
      const w = Math.min(46, width * 0.42) + 16;
      return <Rect x={x - w / 2} y={y - 13} width={w} height={26} rx={4} fill={dragFill} {...dragProps} onPress={handlePress} {...longPressProps} />;
    }
    if (d.type === 'switch') {
      return <Rect x={x - 22} y={y - 16} width={44} height={32} rx={6} fill={dragFill} {...dragProps} onPress={handlePress} {...longPressProps} />;
    }
    if (d.type === 'doubleSwitch') {
      return <Rect x={x - 22} y={y - 20} width={44} height={40} rx={8} fill={dragFill} {...dragProps} onPress={handlePress} {...longPressProps} />;
    }
    if (d.type === 'doubleTransformer') {
      return <Rect x={x - 22} y={y - 28} width={44} height={56} rx={8} fill={dragFill} {...dragProps} onPress={handlePress} {...longPressProps} />;
    }
    if (d.type === 'transformer') {
      return <Rect x={x - 18} y={y - 24} width={36} height={48} rx={8} fill={dragFill} {...dragProps} onPress={handlePress} {...longPressProps} />;
    }
    // load
    return <Rect x={x - 18} y={y - 18} width={36} height={36} rx={10} fill={dragFill} {...dragProps} onPress={handlePress} {...longPressProps} />;
  };

  return (
    <View style={styles.container} onLayout={onLayout}>
      <View style={styles.legendRow}>
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: COLOR_ON }]} />
          <Text style={styles.legendText}>带电</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: COLOR_OFF }]} />
          <Text style={styles.legendText}>停电</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: COLOR_LOAD_OFF }]} />
          <Text style={styles.legendText}>负荷失电(绿)</Text>
        </View>
        <Text style={styles.legendLevel}>{level}</Text>
        <View style={styles.zoomHint}>
          <Text style={styles.zoomHintText}>双指缩放 · 拖动</Text>
        </View>
      </View>

      <View style={[styles.canvasWrap, { height }]}>
        <GestureDetector gesture={composed}>
          <Animated.View style={[styles.canvasInner, canvasStyle]}>
            <Svg width={width} height={height}>
              {/* 连线（上游 → 下游）：优先竖直布置，竖直无法排布时使用直角折线。
                  同一上游多条连线：起点从上游图符底部按序错开，水平段高度再错开，
                  彻底避免多条线重合到一块 */}
              {edgeGeoms.map((g) => (
                <Path
                  key={g.id}
                  d={g.d}
                  fill="none"
                  stroke={g.on ? COLOR_ON : COLOR_EDGE}
                  strokeWidth={2.5}
                  strokeDasharray={g.on ? undefined : '5 4'}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}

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
                        {hitArea(d, x, y, () => onDevicePress(d))}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'switch':
                    // 国标刀闸开关符号（图1 形式）：上下游分别接开关两端——
                    // 上端垂直导线+叉形静触点，下端垂直导线，中间斜向动臂（合=竖直，分=倾斜）
                    return (
                      <G key={d.id}>
                        <G>
                          {/* 上端导线（上游接线端） */}
                          <Line x1={x} y1={y - 14} x2={x} y2={y - 9} stroke={color} strokeWidth={2.5} />
                          {/* 叉形静触点 */}
                          <Line x1={x - 3.5} y1={y - 12.5} x2={x + 3.5} y2={y - 5.5} stroke={color} strokeWidth={2.2} />
                          <Line x1={x - 3.5} y1={y - 5.5} x2={x + 3.5} y2={y - 12.5} stroke={color} strokeWidth={2.2} />
                          {/* 动臂：从下端导线顶部向上（合闸竖直接通，分闸向左上倾斜断开） */}
                          <Line
                            x1={x}
                            y1={y + 6}
                            x2={on ? x : x - 6}
                            y2={y - 7}
                            stroke={color}
                            strokeWidth={2.5}
                            strokeLinecap="round"
                          />
                          {/* 下端导线（下游接线端） */}
                          <Line x1={x} y1={y + 6} x2={x} y2={y + 14} stroke={color} strokeWidth={2.5} />
                        {hitArea(d, x, y, () => onDevicePress(d))}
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
                        {hitArea(d, x, y, () => onDevicePress(d))}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'doubleSwitch':
                    // 双切开关（单刀双掷，图2 形式）：上方从左到右为触点1、触点2，下方为触点3（公共端）。
                    // 上游接触点3，下游分别接触点1/触点2；图形：上方两条垂直引线+横杠静触点+顶部圆点，
                    // 底部公共端基座+触点3 垂直引线，中间 V 形动臂从公共端分叉指向两个静触点。
                    return (
                      <G key={d.id}>
                        <G>
                          {/* 触点1（左上）：垂直引线 + 静触点横杠 + 顶部接线圆点 */}
                          <Line x1={x - 9} y1={y - 16} x2={x - 9} y2={y - 7} stroke={color} strokeWidth={2.5} />
                          <Line x1={x - 13} y1={y - 7} x2={x - 5} y2={y - 7} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x - 9} cy={y - 16} r={2.2} fill={color} />
                          {/* 触点2（右上）：垂直引线 + 静触点横杠 + 顶部接线圆点 */}
                          <Line x1={x + 9} y1={y - 16} x2={x + 9} y2={y - 7} stroke={color} strokeWidth={2.5} />
                          <Line x1={x + 5} y1={y - 7} x2={x + 13} y2={y - 7} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x + 9} cy={y - 16} r={2.2} fill={color} />
                          {/* V 形动臂：从底部公共端分叉指向触点1/触点2 */}
                          <Line x1={x} y1={y + 5} x2={x - 9} y2={y - 5} stroke={color} strokeWidth={2.5} strokeLinecap="round" />
                          <Line x1={x} y1={y + 5} x2={x + 9} y2={y - 5} stroke={color} strokeWidth={2.5} strokeLinecap="round" />
                          {/* 底部公共端基座 + 触点3 引线（下游/上游接线端） */}
                          <Rect x={x - 3.5} y={y + 2} width={7} height={6} rx={1.5} fill={color} />
                          <Line x1={x} y1={y + 8} x2={x} y2={y + 16} stroke={color} strokeWidth={2.5} />
                        {hitArea(d, x, y, () => onDevicePress(d))}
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
                        {hitArea(d, x, y, () => onDevicePress(d))}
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
                        {hitArea(d, x, y, () => onDevicePress(d))}
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  default:
                    return null;
                }
              })}
            </Svg>
          </Animated.View>
        </GestureDetector>

        {/* 缩放控制按钮（类似地图软件）：平时透明隐藏，发生缩放操作后显示 */}
        <Animated.View
          style={[styles.zoomControls, zoomControlsStyle]}
          pointerEvents={zoomActive ? 'auto' : 'none'}
        >
          <Pressable style={styles.zoomBtn} onPress={zoomIn}>
            <Text style={styles.zoomBtnText}>＋</Text>
          </Pressable>
          <Pressable style={styles.zoomBtn} onPress={zoomOut}>
            <Text style={styles.zoomBtnText}>－</Text>
          </Pressable>
          <Pressable style={styles.zoomBtn} onPress={zoomReset}>
            <Text style={styles.zoomBtnText}>复位</Text>
          </Pressable>
        </Animated.View>

        {/* 画布操作按钮：移动画布 / 选择设备直接拖动 */}
        <View style={styles.modeControls}>
          <Pressable
            style={[styles.modeBtn, viewMode === 'pan' && styles.modeBtnActive]}
            onPress={togglePanMode}
          >
            <Text style={styles.modeBtnText}>{viewMode === 'pan' ? '✋ 退出手形' : '✋ 手形工具'}</Text>
          </Pressable>
          <Pressable
            style={[styles.modeBtn, viewMode === 'moveDevice' && styles.modeBtnActive]}
            onPress={toggleDeviceMode}
          >
            <Text style={styles.modeBtnText}>
              {viewMode === 'moveDevice' ? '退出拖动' : '选择设备'}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* 设备选择框（单选）：选中后无需长按即可拖动该设备 */}
      <Modal visible={pickerVisible} transparent animationType="fade" onRequestClose={cancelPick}>
        <Pressable style={styles.pickerOverlay} onPress={cancelPick}>
          <View style={styles.pickerCard}>
            <Text style={styles.pickerTitle}>选择要移动的设备</Text>
            <ScrollView style={styles.pickerList} showsVerticalScrollIndicator={false}>
              {devices.map((d) => (
                <Pressable key={d.id} style={styles.pickerItem} onPress={() => pickDevice(d.id)}>
                  <Text style={styles.pickerCode}>{d.code}</Text>
                  <Text style={styles.pickerType}>{DEVICE_TYPE_NAMES[d.type]}</Text>
                  <Text style={styles.pickerCheck}>{selectedDeviceId === d.id ? '✓' : ''}</Text>
                </Pressable>
              ))}
            </ScrollView>
            <Pressable style={styles.pickerCancel} onPress={cancelPick}>
              <Text style={styles.pickerCancelText}>取消</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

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
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    paddingHorizontal: 4,
    paddingVertical: 8,
    gap: 10,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  legendDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  legendText: {
    fontSize: 12,
    color: '#546E7A',
  },
  legendLevel: {
    marginLeft: 'auto',
    fontSize: 12,
    fontWeight: '700',
    color: '#263238',
  },
  zoomHint: {
    backgroundColor: '#EDF2F7',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  zoomHintText: {
    fontSize: 10,
    color: '#627D98',
  },
  zoomControls: {
    position: 'absolute',
    right: 10,
    top: 10,
    gap: 6,
  },
  zoomBtn: {
    width: 40,
    height: 34,
    borderRadius: 8,
    backgroundColor: 'rgba(16, 42, 67, 0.85)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
  modeControls: {
    position: 'absolute',
    left: 10,
    bottom: 10,
    flexDirection: 'row',
    gap: 8,
  },
  modeBtn: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: 'rgba(16, 42, 67, 0.78)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeBtnActive: {
    backgroundColor: '#1565C0',
  },
  modeBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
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
