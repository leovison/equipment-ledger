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
import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, useWindowDimensions, Pressable } from 'react-native';
import Svg, { G, Line, Rect, Circle, Polyline, Text as SvgText } from 'react-native-svg';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedReaction,
  withTiming,
  runOnJS,
} from 'react-native-reanimated';
import type { ElectricalDevice, VoltageLevel } from '../lib/electrical/types';
import { splitUpstreamRef, upstreamCodeOf } from '../lib/electrical/types';

const COLOR_ON = '#D32F2F'; // 带电红
const COLOR_OFF = '#1565C0'; // 停电蓝
const COLOR_LOAD_ON = '#E53935'; // 负荷带电指示灯红
const COLOR_LOAD_OFF = '#43A047'; // 负荷失电指示灯绿
const COLOR_EDGE = '#90A4AE'; // 连线灰蓝
const COLOR_LABEL = '#37474F';
const LABEL_BG = 'rgba(255,255,255,0.88)';

interface Props {
  devices: ElectricalDevice[];
  energized: Map<string, boolean>;
  /** 电压等级（用于图例与标题） */
  level: VoltageLevel;
  /** 点击设备回调（返回该设备） */
  onDevicePress: (device: ElectricalDevice) => void;
}

const CANVAS_HEIGHT = 560;
const TOP_PAD = 28;
const MIN_SCALE = 1;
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

export function TopologyView({ devices, energized, level, onDevicePress }: Props) {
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

  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .onStart(() => {
          zoomVisible.value = 1;
          runOnJS(setZoomActive)(true);
        })
        .onUpdate((e) => {
          scale.value = Math.min(MAX_SCALE, Math.max(MIN_SCALE, savedScale.value * e.scale));
        })
        .onEnd(() => {
          savedScale.value = scale.value;
        }),
    [scale, savedScale, zoomVisible],
  );

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .minPointers(2)
        .onUpdate((e) => {
          tx.value = savedTx.value + e.translationX;
          ty.value = savedTy.value + e.translationY;
        })
        .onEnd(() => {
          savedTx.value = tx.value;
          savedTy.value = ty.value;
        }),
    [tx, ty, savedTx, savedTy],
  );

  const composed = useMemo(() => Gesture.Simultaneous(pinch, pan), [pinch, pan]);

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
    scale.value = Math.min(MAX_SCALE, Math.round(scale.value * 1.25 * 100) / 100);
    savedScale.value = scale.value;
  }, [scale, savedScale, zoomVisible]);

  const zoomOut = useCallback(() => {
    zoomVisible.value = 1;
    runOnJS(setZoomActive)(true);
    scale.value = Math.max(MIN_SCALE, Math.round((scale.value / 1.25) * 100) / 100);
    savedScale.value = scale.value;
  }, [scale, savedScale, zoomVisible]);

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
    const codeW = textWidth(d.code, 11) + 8;
    // 保持底板完整落在画布内：靠左/靠右时整体平移
    const halfW = codeW / 2;
    const minX = halfW + 2;
    const maxX = width - halfW - 2;
    const cx = Math.min(maxX, Math.max(minX, x));
    // 图中只显示设备编码，不显示名称（名称可在点击详情中查看）
    return (
      <G key={`lbl_${d.id}`} pointerEvents="none">
        <Rect x={cx - codeW / 2} y={codeY - 13} width={codeW} height={16} rx={3} fill={LABEL_BG} />
        <SvgText x={cx} y={codeY} fontSize={11} fontWeight="bold" fill={COLOR_LABEL} textAnchor="middle">
          {d.code}
        </SvgText>
      </G>
    );
  };

  /** 点击热区：淡虚线框出设备可点击范围，范围内点击弹出设备详情 */
  const DASH = '#B0BEC5';
  const DASH_PROPS = { stroke: DASH, strokeWidth: 1.2, strokeDasharray: '5 4' } as const;
  const hitArea = (d: ElectricalDevice, x: number, y: number) => {
    if (d.type === 'busbar') {
      const w = Math.min(46, width * 0.42) + 16;
      return <Rect x={x - w / 2} y={y - 13} width={w} height={26} rx={4} fill="transparent" {...DASH_PROPS} />;
    }
    if (d.type === 'switch') {
      return <Rect x={x - 22} y={y - 16} width={44} height={32} rx={6} fill="transparent" {...DASH_PROPS} />;
    }
    if (d.type === 'doubleSwitch') {
      return <Rect x={x - 22} y={y - 20} width={44} height={40} rx={8} fill="transparent" {...DASH_PROPS} />;
    }
    if (d.type === 'doubleTransformer') {
      return <Rect x={x - 22} y={y - 28} width={44} height={56} rx={8} fill="transparent" {...DASH_PROPS} />;
    }
    if (d.type === 'transformer') {
      return <Rect x={x - 18} y={y - 24} width={36} height={48} rx={8} fill="transparent" {...DASH_PROPS} />;
    }
    // load
    return <Rect x={x - 18} y={y - 18} width={36} height={36} rx={10} fill="transparent" {...DASH_PROPS} />;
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
              {edges.map(({ from, to, idx, cnt, port, toIdx, toCnt }) => {
                const on = isOn(to);
                // 上游端：普通设备从图符底部按序错开引出；
                // 开关为垂直上下两端接线，从下端（底部）引出；
                // 双切开关作为上游时，下游连线分别接到触点1（左）/触点2（右），
                // 下游多于 2 个时在触点1~触点2 之间按比例插值，避免重叠；
                // 双出线变压器作为上游时，下游连线分别接出线1（左下）/出线2（右下），
                // 同一出线多条连线按序错开
                let x1: number;
                let y1: number;
                if (from.type === 'doubleSwitch') {
                  const tapX = cnt > 1 ? -9 + (idx / (cnt - 1)) * 18 : 0;
                  x1 = px(from.x) + tapX;
                  y1 = py(from.y) - 16;
                } else if (from.type === 'doubleTransformer') {
                  const portX = port === '2' ? 10 : -10;
                  const startOffset = cnt > 1 ? (idx - (cnt - 1) / 2) * 6 : 0;
                  x1 = px(from.x) + portX + startOffset;
                  y1 = py(from.y) + 24;
                } else {
                  const startOffset = cnt > 1 ? (idx - (cnt - 1) / 2) * 8 : 0;
                  x1 = px(from.x) + startOffset;
                  y1 = py(from.y) + (from.type === 'switch' ? 14 : 8);
                }
                // 下游端：开关接上端（顶部）；双切开关接触点3（底部）；
                // 双出线变压器接上部触点（顶部）；
                // 多上游设备在接入点按序水平错开，避免多条进线在设备顶部重合
                const toOffset = toCnt > 1 ? (toIdx - (toCnt - 1) / 2) * 8 : 0;
                const x2 = px(to.x) + toOffset;
                const y2 =
                  to.type === 'doubleSwitch'
                    ? py(to.y) + 16
                    : py(to.y) - (to.type === 'switch' || to.type === 'doubleTransformer' ? 24 : 10);
                const sameX = Math.abs(x1 - x2) < 4;
                let points: string;
                if (sameX) {
                  // 同一列：直接竖直连线
                  points = `${x1},${y1} ${x2},${y2}`;
                } else {
                  // 不同列：直角折线（先竖直 → 水平 → 再竖直）。
                  // 同一上游多条连线时，水平段按序错开，避免线条重合到一块
                  const baseMid = (y1 + y2) / 2;
                  const spread = cnt > 1 ? 7 : 0;
                  const midY = baseMid + (idx - (cnt - 1) / 2) * spread;
                  points = `${x1},${y1} ${x1},${midY} ${x2},${midY} ${x2},${y2}`;
                }
                return (
                  <Polyline
                    key={`${from.id}_${to.id}`}
                    points={points}
                    fill="none"
                    stroke={on ? COLOR_ON : COLOR_EDGE}
                    strokeWidth={2.5}
                    strokeDasharray={on ? undefined : '5 4'}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                );
              })}

              {devices.map((d) => {
                const x = px(d.x);
                const y = py(d.y);
                const on = isOn(d);
                const color = on ? COLOR_ON : COLOR_OFF;
                switch (d.type) {
                  case 'busbar':
                    return (
                      <G key={d.id}>
                        <G onPress={() => onDevicePress(d)}>
                          {hitArea(d, x, y)}
                          <Rect
                            x={x - Math.min(46, width * 0.42) / 2}
                            y={y - 4.5}
                            width={Math.min(46, width * 0.42)}
                            height={9}
                            rx={3}
                            fill={color}
                            opacity={0.95}
                          />
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'switch':
                    // 国标刀闸开关符号（图1 形式）：上下游分别接开关两端——
                    // 上端垂直导线+叉形静触点，下端垂直导线，中间斜向动臂（合=竖直，分=倾斜）
                    return (
                      <G key={d.id}>
                        <G onPress={() => onDevicePress(d)}>
                          {hitArea(d, x, y)}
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
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'doubleTransformer':
                    // 双出线变压器：上部触点接上游电源；下部左侧线圈=出线1、右侧线圈=出线2，
                    // 分别接下游负荷（选择该变压器为上游时确认接入出线1还是出线2）
                    return (
                      <G key={d.id}>
                        <G onPress={() => onDevicePress(d)}>
                          {hitArea(d, x, y)}
                          {/* 上部触点（上游接线端） */}
                          <Line x1={x} y1={y - 26} x2={x} y2={y - 17} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x} cy={y - 26} r={2.2} fill={color} />
                          {/* 上部一次绕组线圈 */}
                          <Circle cx={x} cy={y - 11} r={6.5} stroke={color} strokeWidth={2.2} fill="none" />
                          {/* 下部出线1 绕组线圈（左） */}
                          <Circle cx={x - 10} cy={y + 10} r={6.5} stroke={color} strokeWidth={2.2} fill="none" />
                          <Line x1={x - 10} y1={y + 16.5} x2={x - 10} y2={y + 24} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x - 10} cy={y + 24} r={2.2} fill={color} />
                          {/* 下部出线2 绕组线圈（右） */}
                          <Circle cx={x + 10} cy={y + 10} r={6.5} stroke={color} strokeWidth={2.2} fill="none" />
                          <Line x1={x + 10} y1={y + 16.5} x2={x + 10} y2={y + 24} stroke={color} strokeWidth={2.5} />
                          <Circle cx={x + 10} cy={y + 24} r={2.2} fill={color} />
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
                        <G onPress={() => onDevicePress(d)}>
                          {hitArea(d, x, y)}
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
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'transformer':
                    // 电气标准变压器符号：双线圈（两个圆环上下布置，带中间铁芯线）
                    return (
                      <G key={d.id}>
                        <G onPress={() => onDevicePress(d)}>
                          {hitArea(d, x, y)}
                          <Line x1={x} y1={y - 16} x2={x} y2={y + 16} stroke={color} strokeWidth={2} />
                          <Circle cx={x} cy={y - 9} r={8} fill="none" stroke={color} strokeWidth={2.5} />
                          <Circle cx={x} cy={y + 9} r={8} fill="none" stroke={color} strokeWidth={2.5} />
                        </G>
                        {renderLabel(d, x, y)}
                      </G>
                    );
                  case 'load':
                    return (
                      <G key={d.id}>
                        <G onPress={() => onDevicePress(d)}>
                          {hitArea(d, x, y)}
                          <Circle
                            cx={x}
                            cy={y}
                            r={10}
                            fill={on ? COLOR_LOAD_ON : COLOR_LOAD_OFF}
                            stroke="#ffffff"
                            strokeWidth={2.5}
                          />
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
      </View>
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
