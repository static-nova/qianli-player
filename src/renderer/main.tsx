import React from 'react';
import ReactDOM from 'react-dom/client';

const rootEl = document.getElementById('root')!;
const isDesktopLyricsMode = window.location.hash === '#/desktop-lyrics';
const isTrayMenuMode = window.location.hash === '#/tray-menu';

if (isDesktopLyricsMode) {
  document.documentElement.classList.add('desktop-lyrics-mode');
  document.body.classList.add('desktop-lyrics-mode');
  void Promise.all([
    import('./styles/acrylic.css'),
    import('./components/DesktopLyricsApp')
  ]).then(([, { DesktopLyricsApp }]) => {
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <DesktopLyricsApp />
      </React.StrictMode>
    );
  });
} else if (isTrayMenuMode) {
  document.documentElement.classList.add('tray-menu-mode');
  document.body.classList.add('tray-menu-mode');
  const initialAppearance = window.qianliAPI?.initialAppearance;
  if (initialAppearance) {
    document.documentElement.setAttribute('data-theme', initialAppearance.theme);
    document.documentElement.setAttribute('data-material', initialAppearance.windowMaterial);
  }
  void Promise.all([
    import('./styles/tray-menu.css'),
    import('./components/TrayMenuApp')
  ]).then(([, { TrayMenuApp }]) => {
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <TrayMenuApp />
      </React.StrictMode>
    );
  }).catch(() => {
    window.qianliAPI?.sendTrayMenuCommand?.({ type: 'load-failed' });
  });
} else {
  // 首帧挂载前同步写入主进程下发的初始主题与材质，消除浅色模式/材质切换首屏闪烁
  const initialAppearance = window.qianliAPI?.initialAppearance;
  if (initialAppearance) {
    document.documentElement.setAttribute('data-theme', initialAppearance.theme);
    document.documentElement.setAttribute('data-material', initialAppearance.windowMaterial);
  }
  void Promise.all([
    import('./styles/acrylic.css'),
    import('./App')
  ]).then(([, { App }]) => {
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  });
}
