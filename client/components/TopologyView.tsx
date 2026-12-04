/**
 * 电气负载分析与显示系统 - 拓扑单线图组件
 *
 * 使用 react-native-svg 渲染母线/开关/变压器/负荷，状态配色：
 * - 母线：带电红色粗线，停电蓝色粗线
 * - 负荷：带电红色指示灯，失电绿色指示灯
 * - 开关/变压器：带电红色，停电蓝色
 */
import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import Svg, { G, Line, Rect, Circle, Polygon, Text as SvgText } from 'react-native-svg';
import type { ElectricalDevice, VoltageLevel } from '../lib/electrical/types';

const COLOR_ON = '#D32F2F'; // 带电红
const COLOR_OFF = '#1565C0'; // 停电蓝
const COLOR_LOAD_ON = '#E53935'; // 负荷带电指示灯红
const COLOR_LOAD_OFF = '#43A047'; // 负荷失电指示灯绿
const COLOR_EDGE = '#90A4AE'; // 连线灰蓝
const COLOR_LABEL = '#37474F';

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

export function TopologyView({ devices, energized, level, onDevicePress }: Props) {
  const { width: windowWidth } = useWindowDimensions();
  const [containerWidth, setContainerWidth] = useState(0);

  const onLayout = useCallback((e: { nativeEvent: { layout: { width: number } } }) => {
    setContainerWidth(e.nativeEvent.layout.width);
  }, []);

  const width = containerWidth > 0 ? containerWidth : Math.min(windowWidth - 32, 420);
  const height = CANVAS_HEIGHT;

  const px = useCallback(
    (v: number) => (v / 100) * width,
    [width],
  );
  const py = useCallback((v: number) => TOP_PAD + (v / 100) * (height - TOP_PAD * 2), [height]);

  const edges = useMemo(() => {
    const byCode = new Map<string, ElectricalDevice>();
    for (const d of devices) byCode.set(d.code, d);
    const list: { from: ElectricalDevice; to: ElectricalDevice }[] = [];
    for (const d of devices) {
      for (const up of d.upstreamCodes) {
        const from = byCode.get(up);
        if (from) list.push({ from, to: d });
      }
    }
    return list;
  }, [devices]);

  const isOn = useCallback(
    (d: ElectricalDevice) => energized.get(d.id) === true,
    [energized],
  );

  if (devices.length === 0) {
    return (
      <View style={styles.emptyWrap}>
        <Text style={styles.emptyText}>当前电压等级暂无设备</Text>
      </View>
    );
  }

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
      </View>
      <Svg width={width} height={height} style={styles.svg}>
        {/* 连线（上游 → 下游） */}
        {edges.map(({ from, to }) => {
          const on = isOn(to);
          return (
            <Line
              key={`${from.id}_${to.id}`}
              x1={px(from.x)}
              y1={py(from.y) + 8}
              x2={px(to.x)}
              y2={py(to.y) - 10}
              stroke={on ? COLOR_ON : COLOR_EDGE}
              strokeWidth={2.5}
              strokeDasharray={on ? undefined : '5 4'}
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
                <G key={d.id} onPress={() => onDevicePress(d)}>
                  <Rect
                    x={x - Math.min(46, width * 0.42) / 2}
                    y={y - 4.5}
                    width={Math.min(46, width * 0.42)}
                    height={9}
                    rx={3}
                    fill={color}
                    opacity={0.95}
                  />
                  <SvgText
                    x={x}
                    y={y + 20}
                    fontSize={11}
                    fontWeight="bold"
                    fill={COLOR_LABEL}
                    textAnchor="middle"
                  >
                    {d.code}
                  </SvgText>
                  <SvgText x={x} y={y + 33} fontSize={9} fill={COLOR_LABEL} textAnchor="middle">
                    {d.name}
                  </SvgText>
                </G>
              );
            case 'switch':
              return (
                <G key={d.id} onPress={() => onDevicePress(d)}>
                  <Polygon
                    points={`${x},${y - 11} ${x + 11},${y} ${x},${y + 11} ${x - 11},${y}`}
                    fill={on ? COLOR_ON : COLOR_OFF}
                    opacity={0.92}
                  />
                  <SvgText
                    x={x}
                    y={y + 4}
                    fontSize={10}
                    fontWeight="bold"
                    fill="#ffffff"
                    textAnchor="middle"
                  >
                    {on ? '合' : '分'}
                  </SvgText>
                  <SvgText x={x} y={y + 24} fontSize={11} fontWeight="bold" fill={COLOR_LABEL} textAnchor="middle">
                    {d.code}
                  </SvgText>
                  <SvgText x={x} y={y + 36} fontSize={9} fill={COLOR_LABEL} textAnchor="middle">
                    {d.name}
                  </SvgText>
                </G>
              );
            case 'transformer':
              return (
                <G key={d.id} onPress={() => onDevicePress(d)}>
                  <Circle cx={x} cy={y} r={11} fill="none" stroke={color} strokeWidth={2.5} />
                  <Circle cx={x} cy={y} r={6.5} fill="none" stroke={color} strokeWidth={2} />
                  <SvgText
                    x={x}
                    y={y + 3.5}
                    fontSize={8}
                    fontWeight="bold"
                    fill={color}
                    textAnchor="middle"
                  >
                    变
                  </SvgText>
                  <SvgText x={x} y={y + 26} fontSize={11} fontWeight="bold" fill={COLOR_LABEL} textAnchor="middle">
                    {d.code}
                  </SvgText>
                  <SvgText x={x} y={y + 38} fontSize={9} fill={COLOR_LABEL} textAnchor="middle">
                    {d.name}
                  </SvgText>
                </G>
              );
            case 'load':
              return (
                <G key={d.id} onPress={() => onDevicePress(d)}>
                  <Circle
                    cx={x}
                    cy={y}
                    r={10}
                    fill={on ? COLOR_LOAD_ON : COLOR_LOAD_OFF}
                    stroke="#ffffff"
                    strokeWidth={2.5}
                  />
                  <SvgText
                    x={x}
                    y={y - 15}
                    fontSize={11}
                    fontWeight="bold"
                    fill={COLOR_LABEL}
                    textAnchor="middle"
                  >
                    {d.code}
                  </SvgText>
                  <SvgText x={x} y={y + 26} fontSize={9} fill={COLOR_LABEL} textAnchor="middle">
                    {d.name}
                  </SvgText>
                </G>
              );
            default:
              return null;
          }
        })}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  svg: {
    alignSelf: 'center',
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
