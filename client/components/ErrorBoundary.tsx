/**
 * 渲染错误兜底：任何子组件渲染抛错时显示可恢复界面，
 * 避免整屏白屏或反复闪退；同时把错误写进诊断日志。
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { diagLog } from '../utils/diag';

interface Props {
  children: React.ReactNode;
  /** 点「重置布局并重试」时执行（例如清掉异常坐标后再渲染） */
  onReset?: () => void;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error): void {
    void diagLog('renderError', { message: error.message, stack: error.stack?.slice(0, 1200) });
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  private resetAll = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render(): React.ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <View style={styles.wrap}>
        <Text style={styles.title}>电气图渲染出错</Text>
        <Text style={styles.msg} numberOfLines={6}>
          {this.state.error.message || '未知错误'}
        </Text>
        <Text style={styles.hint}>可先重试；若反复出错，重置布局后重新排布。</Text>
        <View style={styles.row}>
          <Pressable style={[styles.btn, styles.btnGhost]} onPress={this.retry}>
            <Text style={styles.btnGhostText}>重试</Text>
          </Pressable>
          <Pressable style={[styles.btn, styles.btnPrimary]} onPress={this.resetAll}>
            <Text style={styles.btnPrimaryText}>重置布局</Text>
          </Pressable>
        </View>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#FFFFFF',
  },
  title: { fontSize: 16, fontWeight: '800', color: '#102A43', marginBottom: 10 },
  msg: { fontSize: 12, color: '#B42318', textAlign: 'center', marginBottom: 10 },
  hint: { fontSize: 12, color: '#627D98', textAlign: 'center', marginBottom: 16 },
  row: { flexDirection: 'row', gap: 12 },
  btn: { paddingVertical: 10, paddingHorizontal: 20, borderRadius: 10 },
  btnGhost: { backgroundColor: '#E4EAF0' },
  btnGhostText: { color: '#334E68', fontWeight: '700' },
  btnPrimary: { backgroundColor: '#102A43' },
  btnPrimaryText: { color: '#FFFFFF', fontWeight: '700' },
});
