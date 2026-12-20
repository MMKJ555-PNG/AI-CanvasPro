import * as React from "react";
import * as ReactDOM from "react-dom/client";
import { RecoilRoot } from "recoil";
import App from "./App";
import AppErrorBoundary from "./components/common/AppErrorBoundary";
import { installRuntimeGuards } from "./utils/runtimeGuards";
import "@thegw/liquidglass-vue/style.css";
import "./styles/index.css";
import "./styles/glass-ui.css";

// 热开发兜底：未捕获异常只记录不中断，避免改代码时整窗白屏/退出
installRuntimeGuards();

// Tauri 桌面环境禁止右键菜单（网站环境保留，便于刷新/调试）
try {
  if (typeof window !== 'undefined' && (window as any).__TAURI__) {
    document.addEventListener("contextmenu", (e) => e.preventDefault());

    document.addEventListener("selectstart", (e) => {
      // 兼容 Text 节点（从文字上开始拖选时 target 可能是文本节点，无 tagName/closest）
      const rawTarget = e.target as Node | null;
      const el = rawTarget
        ? (rawTarget.nodeType === Node.TEXT_NODE
            ? (rawTarget.parentElement as HTMLElement | null)
            : (rawTarget as HTMLElement))
        : null;
      // target 是 Text 节点且无父元素：按坐标找元素兜底
      const mouseEvt = e as MouseEvent;
      const targetEl = el || (document.elementFromPoint(mouseEvt.clientX, mouseEvt.clientY) as HTMLElement | null);
      if (!targetEl) return;
      // 允许输入框/文本域/富文本/下拉框内的选择
      if (
        targetEl.tagName === "INPUT" ||
        targetEl.tagName === "TEXTAREA" ||
        targetEl.tagName === "SELECT" ||
        targetEl.isContentEditable
      ) {
        return;
      }
      // 允许标记为 data-selectable 的容器（如 AI 对话弹窗气泡）内的选择复制
      if (targetEl.closest?.("[data-selectable='true']")) {
        return;
      }
      e.preventDefault();
    }, true);
  }
} catch {
  // 浏览器环境，不做限制
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <RecoilRoot>
        <App />
      </RecoilRoot>
    </AppErrorBoundary>
  </React.StrictMode>
);
