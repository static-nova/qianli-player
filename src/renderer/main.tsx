import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/acrylic.css';
import { App } from './App';

// 首帧挂载前同步写入主进程下发的初始主题与材质，消除浅色模式/材质切换首屏闪烁
const initialAppearance = window.qianliAPI?.initialAppearance;
if (initialAppearance) {
  document.documentElement.setAttribute('data-theme', initialAppearance.theme);
  document.documentElement.setAttribute('data-material', initialAppearance.windowMaterial);
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
