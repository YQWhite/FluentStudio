import { Component, type ReactNode } from "react";
export class ErrorBoundary extends Component<
  { children: ReactNode; name: string; silent?: boolean },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    console.error(`[${this.props.name}]`, error);
  }
  // 采集场景使用静默模式，渲染失败时返回空画面。控制界面可手动重试渲染。
  render() {
    if (this.state.failed && this.props.silent) return null;
    return this.state.failed ? (
      <div className="module-error">
        {this.props.name} 已暂停{" "}
        <button onClick={() => this.setState({ failed: false })}>重试</button>
      </div>
    ) : (
      this.props.children
    );
  }
}
