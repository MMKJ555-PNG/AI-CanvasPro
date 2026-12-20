import * as React from 'react';
import { useEffect, lazy, Suspense } from 'react';
import { App as AntdApp, ConfigProvider } from 'antd';
import { BrowserRouter, HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useRecoilValue } from 'recoil';
import { themeState } from './store/themeStore';
import { getComponentTheme } from './styles/antdTheme';
import { ThinkingIndicator } from './components/common/LiquidGlass';
import MainLayout from './components/layout/MainLayout';
import { checkForUpdate } from './services/updateService';
import { AntdAppBridge } from './utils/antdApp';
import { loadAndApplyUiZoom } from './utils/uiZoom';
import { clearLegacyGlobalDownloadSettings } from './utils/downloadHelper';
import 'antd/dist/reset.css';

// 页面级懒加载：每个页面单独打包，按需加载，大幅减小首屏体积
const ProjectList = lazy(() => import('./pages/ProjectList'));
const Workspace = lazy(() => import('./pages/Workspace'));
const CharacterLibrary = lazy(() => import('./pages/CharacterLibrary'));
const AICharacter = lazy(() => import('./pages/AICharacter'));
const AIScene = lazy(() => import('./pages/AIScene'));
const Settings = lazy(() => import('./pages/Settings'));
const StyleLibrary = lazy(() => import('./pages/StyleLibrary'));
const PromptTemplates = lazy(() => import('./pages/PromptTemplates'));

// 懒加载页面切换时的兜底 loading
const PageFallback: React.FC = () => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', minHeight: 240 }}>
    <ThinkingIndicator />
  </div>
);

const App: React.FC = () => {
  const currentTheme = useRecoilValue(themeState);
  const componentTheme = React.useMemo(() => getComponentTheme(currentTheme === 'dark'), [currentTheme]);

  // 启动时应用已保存的界面缩放比例
  useEffect(() => {
    loadAndApplyUiZoom();
    // 旧版「设置 → 全局下载地址」已下线，清理遗留配置；
    // 新版下载位置由每个工作台各自保存。
    void clearLegacyGlobalDownloadSettings();
  }, []);

  // 启动时静默检查更新
  useEffect(() => {
    checkForUpdate().catch(() => {
      // 静默失败，不影响用户使用
    });
  }, []);

  const useHashRouter = import.meta.env.BASE_URL !== '/';

  const routerContent = (
    <Routes>
      <Route path="/" element={<MainLayout />}>
        <Route index element={<Navigate to="/projects" replace />} />
        <Route path="projects" element={<ProjectList />} />
        <Route path="ai-character" element={<AICharacter />} />
        <Route path="ai-scene" element={<AIScene />} />
        <Route path="characters" element={<CharacterLibrary />} />
        <Route path="styles" element={<StyleLibrary />} />
        <Route path="settings" element={<Settings />} />
        <Route path="prompt-templates" element={<PromptTemplates />} />
      </Route>
      <Route
        path="workspace/:projectId"
        element={
          <Suspense fallback={<PageFallback />}>
            <Workspace />
          </Suspense>
        }
      />
    </Routes>
  );

  return (
    <ConfigProvider theme={componentTheme} button={{ autoInsertSpace: false }} wave={{ disabled: true }}>
      <AntdApp>
        <AntdAppBridge />
        {useHashRouter ? (
          <HashRouter>{routerContent}</HashRouter>
        ) : (
          <BrowserRouter basename={import.meta.env.BASE_URL}>{routerContent}</BrowserRouter>
        )}
      </AntdApp>
    </ConfigProvider>
  );
};

export default App;
