import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/acrylic.css';

const rootEl = document.getElementById('root')!;
const isDesktopLyricsMode = window.location.hash === '#/desktop-lyrics';

if (isDesktopLyricsMode) {
  document.documentElement.classList.add('desktop-lyrics-mode');
  document.body.classList.add('desktop-lyrics-mode');
  void import('./components/DesktopLyricsApp').then(({ DesktopLyricsApp }) => {
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <DesktopLyricsApp />
      </React.StrictMode>
    );
  });
} else {
  // 首帧挂载前同步写入主进程下发的初始主题与材质，消除浅色模式/材质切换首屏闪烁
  const initialAppearance = window.qianliAPI?.initialAppearance;
  if (initialAppearance) {
    document.documentElement.setAttribute('data-theme', initialAppearance.theme);
    document.documentElement.setAttribute('data-material', initialAppearance.windowMaterial);
  }
  void import('./App').then(({ App }) => {
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  });
}
