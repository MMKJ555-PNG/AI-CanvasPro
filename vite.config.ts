// @ts-ignore
import { defineConfig } from "vite";
// @ts-ignore
import react from "@vitejs/plugin-react";

const host = process.env.TAURI_DEV_HOST;
const isGitHub = process.env.GITHUB_PAGES === 'true';

export default defineConfig(async () => ({
  base: isGitHub ? '/AI-CanvasPro/' : '/',
  plugins: [react()],
  clearScreen: false,
  // 预打包核心依赖：避免开发中途发现新依赖触发 re-optimize + 整页重载（表现为"改代码闪一下/白屏"）
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react-router-dom',
      'recoil',
      'antd',
      '@ant-design/icons',
      '@xyflow/react',
      'uuid',
      'idb',
    ],
  },
  build: {
    // 提高警告阈值，vendor 分包后单块仍可能偏大属正常
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        // 手动分包：把重量级第三方库拆出，与业务代码分离，
        // 利用浏览器长效缓存（业务改动不影响 vendor 缓存），并让首屏只加载所需 chunk
        manualChunks: {
          'react-vendor': ['react', 'react-dom', 'react-router-dom', 'recoil'],
          'antd-vendor': ['antd', '@ant-design/icons'],
          'flow-vendor': ['@xyflow/react'],
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : {
          // 桌面 WebView 里 HMR 走本机 ws；报错保留 overlay 便于定位，但不会中断进程
          overlay: true,
        },
    watch: {
      // 等编辑器把文件写完再触发，避免读到半截文件导致 HMR 报语法错误
      awaitWriteFinish: {
        stabilityThreshold: 120,
        pollInterval: 30,
      },
      // 忽略产物、构建缓存、测试/调试目录，避免文件锁导致 watcher 崩溃（EBUSY）
      ignored: [
        "**/src-tauri/**",
        "**/.dbg/**",
        "**/dist/**",
        "**/node_modules/**",
        "**/.git/**",
        "**/*.log",
      ],
    },
  },
}));
