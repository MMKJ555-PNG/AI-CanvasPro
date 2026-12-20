import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useRecoilValue } from 'recoil';
import { CloseOutlined, MenuOutlined, MoonOutlined, SearchOutlined, SunOutlined, DesktopOutlined,
  FolderOutlined, FileTextOutlined, RobotOutlined, PictureOutlined, UserOutlined, FormatPainterOutlined, SettingOutlined } from '@ant-design/icons';
import { currentProjectState } from '../../store/projectStore';
import { useThemeMode } from '../../store/themeStore';
import { ButtonLens, ThinkingIndicator } from '../common/LiquidGlass';
import { useGlassSelection } from '../../utils/liquidGlass';
import styles from './MainLayout.module.css';

export default function MainLayout() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const currentProject = useRecoilValue(currentProjectState);
  const [theme, toggleTheme] = useThemeMode();
  const [query, setQuery] = useState('');
  const [showNav, setShowNav] = useState(false);
  const [offline, setOffline] = useState(false);
  const content = useRef<HTMLElement>(null);
  const links = useRef<HTMLElement>(null);
  useGlassSelection(links, pathname, !!query);
  const groups = [
    { title: '创作工作台', links: [
      { value: '/projects', label: '作品区', icon: <FolderOutlined /> },
      ...(currentProject ? [{ value: '/workspace/' + currentProject.id, label: '工作台', icon: <DesktopOutlined /> }] : []),
      { value: '/prompt-templates', label: '提示词库', icon: <FileTextOutlined /> },
    ] },
    { title: '角色与设置', links: [
      { value: '/ai-character', label: 'AI角色', icon: <RobotOutlined /> },
      { value: '/ai-scene', label: 'AI场景', icon: <PictureOutlined /> },
      { value: '/characters', label: '角色库', icon: <UserOutlined /> },
      { value: '/styles', label: '风格库', icon: <FormatPainterOutlined /> },
      { value: '/settings', label: '设置', icon: <SettingOutlined /> },
    ] },
  ];
  const normalize = (text: string) => text.replace(/\s/g, '').toLowerCase();
  const filtered = groups.map(group => ({
    ...group, links: group.links.filter(item => normalize(item.label).includes(normalize(query))),
  })).filter(group => group.links.length);

  useEffect(() => {
    const hot = import.meta.hot;
    if (!hot) return;
    const connected = () => setOffline(false);
    const disconnected = () => setOffline(true);
    hot.on('vite:ws:connect', connected);
    hot.on('vite:ws:disconnect', disconnected);
    return () => {
      hot.off('vite:ws:connect', connected);
      hot.off('vite:ws:disconnect', disconnected);
    };
  }, []);

  useEffect(() => {
    setShowNav(false);
    setQuery('');
    content.current?.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className={styles.layout}>
      <div className={styles.ambient} aria-hidden="true" />
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.wordmark} to="/projects">
            <span className={styles.mark} aria-hidden="true" />源极AI漫剧
          </Link>
          <div className={styles.headerRight}>
            {import.meta.env.DEV && (
              <span className={styles.hmrBadge} data-online={!offline} role="status"
                title="开发模式：保存代码后界面会即时更新，无需重启软件">
                {offline ? '重连中' : '热更新'}
              </span>
            )}
            <button type="button" onClick={toggleTheme}
              title="切换主题" aria-label={theme === 'dark' ? '切换到明亮模式' : '切换到暗黑模式'}>
              {theme === 'dark' ? <SunOutlined /> : <MoonOutlined />}
            </button>
            <button type="button" className={styles.mobileMenu} aria-expanded={showNav} aria-label="导航菜单"
              aria-controls="navigation" onClick={() => setShowNav(!showNav)}>
              {showNav ? <CloseOutlined /> : <MenuOutlined />}
            </button>
          </div>
        </div>
      </header>
      <div className={styles.body}>
        <aside id="navigation" className={styles.sider} data-open={showNav}>
          <label className={styles.search}>
            <SearchOutlined />
            <input type="search" placeholder="搜索导航" value={query}
              aria-label="搜索导航" onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') { setQuery(''); setShowNav(false); }
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && filtered.length) {
                  navigate(filtered[0].links[0].value);
                  setShowNav(false);
                }
              }} />
          </label>
          <nav ref={links} className={styles.links} aria-label="全部页面">
            {filtered.map(group => (
              <section key={group.title}>
                <h2>{group.title}</h2>
                {group.links.map(({ value, label, icon }) =>
                  <Link key={value} to={value} draggable={false} aria-current={value === pathname ? 'page' : undefined}
                    onClick={() => setShowNav(false)}>
                    <ButtonLens choice />
                    <span data-choice-label="">{icon}{label}</span>
                  </Link>)}
              </section>
            ))}
            {!filtered.length && <p role="status">无匹配页面</p>}
          </nav>
        </aside>
        <main className={styles.content} ref={content} tabIndex={-1} onClick={() => showNav && setShowNav(false)}>
          <Suspense fallback={<div className={styles.loading}><ThinkingIndicator /></div>}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}
