# 浅璃（Glaze）简约亚克力双平台音乐播放器实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `d:\播放器` 从零构建基于 Electron + React + TypeScript 的 Windows 11 原生亚克力双平台（网易云音乐 + 汽水音乐）简约桌面音乐播放器「浅璃（Glaze）」。

**Architecture:** 采用 `electron-vite` 四层隔离架构（`shared` 纯契约与解析器 / `main` 主进程音源适配与本地 Range 流代理 / `preload` 强类型安全桥 / `renderer` 亚克力声明式 UI 与 AudioEngine 单例）。网易云与汽水音乐统一实现 `MusicProvider` 接口并输出标准化 `UnifiedTrack`/`UnifiedPlaylist`，渲染层与混排队列完全与平台细节解耦。

**Tech Stack:** Electron 45 (Windows 11 原生 `backgroundMaterial: 'acrylic'`), electron-vite 6, Vite 8, React 19, TypeScript, Tailwind CSS 4 (`@tailwindcss/vite`), Zustand 5, lucide-react, `@neteasecloudmusicapienhanced/api`, Vitest 5.

**Spec:** `docs/superpowers/specs/2026-12-16-qianli-acrylic-music-player-design.md`

## Global Constraints

- 运行环境：Windows 11（本机 Build 26300），Node `v24.21.0`，npm `11.19.0`；PowerShell 5.1 兼容命令（不用 `&&`/`||`）。
- 品牌与窗口：名称 `浅璃`（副标 `GLAZE`，`appId: com.qianli.player`）；单窗口模式，主窗口 `backgroundMaterial: 'acrylic'`、`backgroundColor: '#00000000'`、`titleBarStyle: 'hidden'`、`minWidth: 960`、`minHeight: 640`；默认 `dark`（暗夜磨砂），可一键切 `light`（浅色冰透）。
- 安全边界：`contextIsolation: true`、`nodeIntegration: false`；Cookie 使用 `safeStorage` 加密存盘；本地音频代理仅绑定 `127.0.0.1:0` 且强制校验一次性高熵 token，拒绝任意 URL 代理（防 SSRF）。
- YAGNI 边界：不做独立桌面悬浮歌词窗/迷你条、不做本地磁盘扫描或持久化跨平台自建歌单、不做社交评论/MV/批量下载器。
- 容错硬要求：VIP 试听显式标注 `试听`；不可播曲目自动跳下一首且连续失败 3 首熔断；CDN 链接过期自动静默换链 1 次并续播原进度；单平台登录过期仅显示非阻塞提示条。
- 提交规范：每个 Task 验收通过后立即独立 Git 提交，提交信息采用中文 Conventional Commits（如 `feat: ...` / `chore: ...`）。

---

## 文件职责映射总览

| 文件路径 | 职责 |
| :--- | :--- |
| `package.json`, `electron.vite.config.ts`, `tsconfig*.json`, `vitest.config.ts` | 工程脚本、构建与测试配置 |
| `src/shared/types.ts`, `src/shared/ipc-channels.ts` | 跨进程共享领域模型、错误码与 IPC 契约 |
| `src/shared/lyrics.ts`, `src/shared/share-url.ts` | LRC/译文解析定位与双平台分享链识别 |
| `src/main/storage/credential-store.ts`, `src/main/storage/state-store.ts` | `safeStorage` 凭证加密与播放状态防抖持久化 |
| `src/main/proxy/audio-proxy.ts` | `127.0.0.1` 令牌化 HTTP Range 音频流代理 |
| `src/main/providers/provider.interface.ts`, `src/main/providers/registry.ts` | 统一音源契约接口、双源聚合搜索与路由 |
| `src/main/providers/netease/*` | 网易云数据映射与扫码/歌单/搜索/音频/歌词适配 |
| `src/main/providers/qishui/*` | 汽水数据映射、`persist:qishui` 会话/隐藏桥与 H5 双层降级适配 |
| `src/main/window/*`, `src/main/ipc/*`, `src/main/index.ts`, `src/preload/index.ts` | Win11 亚克力窗口、托盘/媒体键、IPC 注册与安全桥 |
| `src/renderer/audio/*`, `src/renderer/stores/*` | 音频引擎、封面取色与 Zustand 播放/账号/歌单/UI 状态 |
| `src/renderer/styles/acrylic.css`, `src/renderer/components/*`, `src/renderer/App.tsx` | 深/浅亚克力视觉系统与全部 9 个界面组件 |

---

### Task 1: 工程脚手架、构建配置与共享领域契约

**Files:**
- Create: `.gitignore`
- Create: `package.json`
- Create: `electron.vite.config.ts`
- Create: `tsconfig.json`
- Create: `tsconfig.node.json`
- Create: `tsconfig.web.json`
- Create: `vitest.config.ts`
- Create: `src/renderer/index.html`
- Create: `src/shared/types.ts`
- Create: `src/shared/ipc-channels.ts`

**Interfaces:**
- Consumes: 无（首任务）
- Produces:
  - `ProviderId`, `UnifiedTrack`, `UnifiedPlaylist`, `LyricLine`, `StreamResolution`, `AuthStatus`, `ProviderErrorCode`, `AppResult<T>`, `PlayMode`, `ThemeMode`, `PersistedPlayerState`, `QrLoginSession`, `QrLoginPollResult`, `ShareResolveResult`（from `src/shared/types.ts`）
  - `IPC_CHANNELS`, `QianliAPI`（from `src/shared/ipc-channels.ts`）

- [ ] **Step 1: 创建基础配置与 `package.json`**

创建 `.gitignore`：
```gitignore
node_modules/
out/
dist/
.DS_Store
*.log
```

创建 `package.json`：
```json
{
  "name": "qianli-player",
  "version": "0.1.0",
  "description": "浅璃（Glaze）— 简约亚克力双平台桌面音乐播放器",
  "main": "./out/main/index.js",
  "scripts": {
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "preview": "electron-vite preview",
    "typecheck": "tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@neteasecloudmusicapienhanced/api": "^4.42.0",
    "lucide-react": "^1.93.0",
    "react": "^19.3.1",
    "react-dom": "^19.3.1",
    "zustand": "^5.1.0"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.3.5",
    "@types/node": "^26.6.12",
    "@types/react": "^19.3.4",
    "@types/react-dom": "^19.3.0",
    "@vitejs/plugin-react": "^6.3.1",
    "electron": "^45.7.0",
    "electron-vite": "^6.0.0",
    "tailwindcss": "^4.3.5",
    "typescript": "^5.8.3",
    "vite": "^8.4.4",
    "vitest": "^5.1.2"
  }
}
```

创建 `electron.vite.config.ts`：
```ts
import { resolve } from 'path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@main': resolve('src/main')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@renderer': resolve('src/renderer')
      }
    },
    plugins: [react(), tailwindcss()]
  }
});
```

创建 `tsconfig.json`：
```json
{
  "files": [],
  "references": [
    { "path": "./tsconfig.node.json" },
    { "path": "./tsconfig.web.json" }
  ]
}
```

创建 `tsconfig.node.json`：
```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "types": ["node"],
    "paths": {
      "@shared/*": ["./src/shared/*"],
      "@main/*": ["./src/main/*"],
      "@renderer/*": ["./src/renderer/*"]
    }
  },
  "include": [
    "electron.vite.config.ts",
    "vitest.config.ts",
    "src/main/**/*",
    "src/preload/**/*",
    "src/shared/**/*",
    "tests/**/*"
  ]
}
```

创建 `tsconfig.web.json`：
```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "paths": {
      "@shared/*": ["./src/shared/*"],
      "@renderer/*": ["./src/renderer/*"]
    }
  },
  "include": [
    "src/renderer/**/*",
    "src/shared/**/*"
  ]
}
```

创建 `vitest.config.ts`：
```ts
import { resolve } from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@main': resolve(__dirname, 'src/main'),
      '@renderer': resolve(__dirname, 'src/renderer')
    }
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts']
  }
});
```

创建 `src/renderer/index.html`：
```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>浅璃 · Glaze</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 2: 编写共享领域模型与 IPC 通道定义**

创建 `src/shared/types.ts`：
```ts
export type ProviderId = 'netease' | 'qishui';
export type PlayMode = 'list' | 'shuffle' | 'repeat-one';
export type ThemeMode = 'dark' | 'light';

export interface UnifiedTrack {
  uid: string;
  id: string;
  provider: ProviderId;
  title: string;
  artists: string[];
  album: string;
  coverUrl: string;
  durationMs: number;
  isPreviewOnly?: boolean;
  playable: boolean;
}

export interface UnifiedPlaylist {
  uid: string;
  id: string;
  provider: ProviderId;
  name: string;
  description: string;
  coverUrl: string;
  trackCount: number;
  isLiked?: boolean;
}

export interface LyricLine {
  timeMs: number;
  text: string;
  translation?: string;
}

export interface StreamResolution {
  streamUrl: string;
  isPreviewOnly: boolean;
  previewStartMs?: number;
  previewEndMs?: number;
  bitrate?: number;
  expiresAt: number;
}

export interface AuthStatus {
  provider: ProviderId;
  loggedIn: boolean;
  expired?: boolean;
  nickname?: string;
  avatarUrl?: string;
  vipLabel?: string;
}

export type ProviderErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_EXPIRED'
  | 'VIP_PREVIEW_ONLY'
  | 'UNAVAILABLE_TRACK'
  | 'NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'INVALID_SHARE_URL'
  | 'UNKNOWN_ERROR';

export interface AppError {
  code: ProviderErrorCode;
  message: string;
  provider?: ProviderId;
}

export interface AppResult<T> {
  ok: boolean;
  data?: T;
  error?: AppError;
}

export interface QrLoginSession {
  key: string;
  qrImageDataUrl: string;
}

export interface QrLoginPollResult {
  status: 'expired' | 'waiting' | 'scanned' | 'confirmed';
  authStatus?: AuthStatus;
}

export interface ShareResolveResult {
  provider: ProviderId;
  track?: UnifiedTrack;
  playlist?: UnifiedPlaylist;
}

export interface PersistedPlayerState {
  queue: UnifiedTrack[];
  currentIndex: number;
  playMode: PlayMode;
  volume: number;
  theme: ThemeMode;
}
```

创建 `src/shared/ipc-channels.ts`：
```ts
import type {
  AppResult,
  AuthStatus,
  LyricLine,
  PersistedPlayerState,
  ProviderId,
  QrLoginPollResult,
  QrLoginSession,
  ShareResolveResult,
  StreamResolution,
  ThemeMode,
  UnifiedPlaylist,
  UnifiedTrack
} from './types';

export const IPC_CHANNELS = {
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggle-maximize',
  WINDOW_CLOSE: 'window:close',
  THEME_SET: 'theme:set',

  AUTH_GET_ALL: 'auth:get-all',
  AUTH_NETEASE_QR_START: 'auth:netease-qr-start',
  AUTH_NETEASE_QR_POLL: 'auth:netease-qr-poll',
  AUTH_QISHUI_OPEN_LOGIN: 'auth:qishui-open-login',
  AUTH_SET_COOKIE: 'auth:set-cookie',
  AUTH_LOGOUT: 'auth:logout',

  LIBRARY_GET_PLAYLISTS: 'library:get-playlists',
  LIBRARY_GET_PLAYLIST_TRACKS: 'library:get-playlist-tracks',
  SEARCH_TRACKS: 'search:tracks',
  SHARE_RESOLVE: 'share:resolve',

  TRACK_GET_STREAM: 'track:get-stream',
  TRACK_GET_LYRICS: 'track:get-lyrics',

  STATE_LOAD: 'state:load',
  STATE_SAVE: 'state:save',

  EVENT_MEDIA_ACTION: 'event:media-action',
  EVENT_AUTH_UPDATED: 'event:auth-updated'
} as const;

export type MediaAction = 'play-pause' | 'next' | 'prev';

export interface QianliAPI {
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
  setTheme(theme: ThemeMode): Promise<void>;

  getAllAuthStatus(): Promise<AppResult<Record<ProviderId, AuthStatus>>>;
  startNeteaseQrLogin(): Promise<AppResult<QrLoginSession>>;
  pollNeteaseQrLogin(key: string): Promise<AppResult<QrLoginPollResult>>;
  openQishuiLoginWindow(): Promise<AppResult<AuthStatus>>;
  setManualCookie(provider: ProviderId, cookie: string): Promise<AppResult<AuthStatus>>;
  logout(provider: ProviderId): Promise<AppResult<AuthStatus>>;

  getPlaylists(provider: ProviderId): Promise<AppResult<UnifiedPlaylist[]>>;
  getPlaylistTracks(provider: ProviderId, playlistId: string, limit?: number, offset?: number): Promise<AppResult<UnifiedTrack[]>>;
  searchTracks(keyword: string, provider: ProviderId | 'all', limit?: number): Promise<AppResult<UnifiedTrack[]>>;
  resolveShareUrl(url: string): Promise<AppResult<ShareResolveResult>>;

  getTrackStream(provider: ProviderId, trackId: string): Promise<AppResult<StreamResolution>>;
  getTrackLyrics(provider: ProviderId, trackId: string): Promise<AppResult<LyricLine[]>>;

  loadState(): Promise<AppResult<PersistedPlayerState | null>>;
  saveState(state: PersistedPlayerState): Promise<void>;

  onMediaAction(cb: (action: MediaAction) => void): () => void;
  onAuthUpdated(cb: (status: AuthStatus) => void): () => void;
}
```

- [ ] **Step 3: 安装依赖并验证配置**

Run: `npm install`
Expected: 依赖安装完成且 `node_modules/electron` 存在。

- [ ] **Step 4: 提交 Task 1**

Run:
```powershell
git add .gitignore package.json package-lock.json electron.vite.config.ts tsconfig.json tsconfig.node.json tsconfig.web.json vitest.config.ts src/renderer/index.html src/shared/types.ts src/shared/ipc-channels.ts
git commit -m "chore: 初始化浅璃 Electron+React 工程脚手架与共享类型契约"
```

---

### Task 2: 纯共享工具 — 歌词解析器与双平台分享链接识别

**Files:**
- Create: `tests/lyrics.test.ts`
- Create: `src/shared/lyrics.ts`
- Create: `tests/share-url.test.ts`
- Create: `src/shared/share-url.ts`

**Interfaces:**
- Consumes: `LyricLine`, `ProviderId` from `src/shared/types.ts`
- Produces:
  - `parseLrc(lrc: string, translationLrc?: string): LyricLine[]`
  - `findActiveLyricIndex(lines: LyricLine[], currentTimeMs: number): number`
  - `detectShareTarget(input: string): { provider: ProviderId; kind: 'track' | 'playlist' | 'shortlink'; id?: string; url: string } | null`

- [ ] **Step 1: 编写失败测试 `tests/lyrics.test.ts` 与 `tests/share-url.test.ts`**

创建 `tests/lyrics.test.ts`：
```ts
import { describe, expect, it } from 'vitest';
import { findActiveLyricIndex, parseLrc } from '@shared/lyrics';

describe('parseLrc', () => {
  it('解析标准 LRC、多时间戳合并行与 2/3 位毫秒', () => {
    const raw = `
[ti:测试曲目]
[00:01.50]第一句
[00:10.250][00:25.00]副歌重复句
[00:15.00]
`;
    const lines = parseLrc(raw);
    expect(lines).toEqual([
      { timeMs: 1500, text: '第一句' },
      { timeMs: 10250, text: '副歌重复句' },
      { timeMs: 25000, text: '副歌重复句' }
    ]);
  });

  it('按时间戳对齐并合并翻译歌词', () => {
    const lrc = '[00:05.00]Hello world\n[00:12.30]Under acrylic sky';
    const tlyric = '[00:05.00]你好世界\n[00:12.32]在亚克力天空下';
    const lines = parseLrc(lrc, tlyric);
    expect(lines).toEqual([
      { timeMs: 5000, text: 'Hello world', translation: '你好世界' },
      { timeMs: 12300, text: 'Under acrylic sky', translation: '在亚克力天空下' }
    ]);
  });

  it('二分定位当前时间对应的歌词索引', () => {
    const lines = [
      { timeMs: 2000, text: 'A' },
      { timeMs: 6000, text: 'B' },
      { timeMs: 12000, text: 'C' }
    ];
    expect(findActiveLyricIndex(lines, 1000)).toBe(-1);
    expect(findActiveLyricIndex(lines, 2000)).toBe(0);
    expect(findActiveLyricIndex(lines, 11999)).toBe(1);
    expect(findActiveLyricIndex(lines, 15000)).toBe(2);
    expect(findActiveLyricIndex([], 5000)).toBe(-1);
  });
});
```

创建 `tests/share-url.test.ts`：
```ts
import { describe, expect, it } from 'vitest';
import { detectShareTarget } from '@shared/share-url';

describe('detectShareTarget', () => {
  it('识别网易云单曲与歌单链接', () => {
    expect(detectShareTarget('https://music.163.com/#/song?id=186016')).toEqual({
      provider: 'netease',
      kind: 'track',
      id: '186016',
      url: 'https://music.163.com/#/song?id=186016'
    });
    expect(detectShareTarget('分享歌单 https://y.music.163.com/m/playlist?id=24381616 快听')).toEqual({
      provider: 'netease',
      kind: 'playlist',
      id: '24381616',
      url: 'https://y.music.163.com/m/playlist?id=24381616'
    });
  });

  it('识别汽水短链与标准分享页链接', () => {
    expect(detectShareTarget('看看这首歌 https://qishui.douyin.com/s/ik9x8aQ2/')).toEqual({
      provider: 'qishui',
      kind: 'shortlink',
      url: 'https://qishui.douyin.com/s/ik9x8aQ2/'
    });
    expect(detectShareTarget('https://music.douyin.com/qishui/share/track?track_id=7123456789')).toEqual({
      provider: 'qishui',
      kind: 'track',
      id: '7123456789',
      url: 'https://music.douyin.com/qishui/share/track?track_id=7123456789'
    });
  });

  it('普通搜索关键词返回 null', () => {
    expect(detectShareTarget('晴天 周杰伦')).toBeNull();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/lyrics.test.ts tests/share-url.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `src/shared/lyrics.ts` 与 `src/shared/share-url.ts`**

创建 `src/shared/lyrics.ts`：
```ts
import type { LyricLine } from './types';

const TIME_TAG_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

function parseRawLines(raw: string): Array<{ timeMs: number; text: string }> {
  const result: Array<{ timeMs: number; text: string }> = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    TIME_TAG_RE.lastIndex = 0;
    const times: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = TIME_TAG_RE.exec(rawLine)) !== null) {
      const min = Number(match[1]);
      const sec = Number(match[2]);
      const fracRaw = match[3] ?? '0';
      const ms = fracRaw.length === 1
        ? Number(fracRaw) * 100
        : fracRaw.length === 2
          ? Number(fracRaw) * 10
          : Number(fracRaw.slice(0, 3));
      times.push(min * 60_000 + sec * 1_000 + ms);
    }
    if (times.length === 0) continue;
    const text = rawLine.replace(TIME_TAG_RE, '').trim();
    if (!text) continue;
    for (const timeMs of times) {
      result.push({ timeMs, text });
    }
  }
  result.sort((a, b) => a.timeMs - b.timeMs);
  return result;
}

export function parseLrc(lrc: string, translationLrc?: string): LyricLine[] {
  if (!lrc?.trim()) return [];
  const mainLines = parseRawLines(lrc);
  const transLines = translationLrc?.trim() ? parseRawLines(translationLrc) : [];
  if (transLines.length === 0) return mainLines;

  return mainLines.map((line) => {
    const matched = transLines.find((t) => Math.abs(t.timeMs - line.timeMs) <= 250);
    return matched ? { ...line, translation: matched.text } : line;
  });
}

export function findActiveLyricIndex(lines: LyricLine[], currentTimeMs: number): number {
  if (lines.length === 0 || currentTimeMs < lines[0].timeMs) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= currentTimeMs) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hi;
}
```

创建 `src/shared/share-url.ts`：
```ts
import type { ProviderId } from './types';

export interface ShareTarget {
  provider: ProviderId;
  kind: 'track' | 'playlist' | 'shortlink';
  id?: string;
  url: string;
}

const URL_RE = /https?:\/\/[^\s<>"{}|\\^`[\]]+/i;

export function detectShareTarget(input: string): ShareTarget | null {
  const urlMatch = input.match(URL_RE);
  if (!urlMatch) return null;
  const rawUrl = urlMatch[0];

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const fullPath = `${parsed.pathname}${parsed.hash}${parsed.search}`;

  if (host.endsWith('music.163.com')) {
    const songMatch = fullPath.match(/song\?[^#]*id=(\d+)/i);
    if (songMatch) {
      return { provider: 'netease', kind: 'track', id: songMatch[1], url: rawUrl };
    }
    const playlistMatch = fullPath.match(/playlist\?[^#]*id=(\d+)/i);
    if (playlistMatch) {
      return { provider: 'netease', kind: 'playlist', id: playlistMatch[1], url: rawUrl };
    }
    if (host === '163cn.tv') {
      return { provider: 'netease', kind: 'shortlink', url: rawUrl };
    }
  }

  if (host === '163cn.tv') {
    return { provider: 'netease', kind: 'shortlink', url: rawUrl };
  }

  if (host === 'qishui.douyin.com' && parsed.pathname.startsWith('/s/')) {
    return { provider: 'qishui', kind: 'shortlink', url: rawUrl };
  }

  if (host.endsWith('douyin.com') || host.endsWith('qishui.com')) {
    const trackId = parsed.searchParams.get('track_id') || parsed.searchParams.get('id');
    if (parsed.pathname.includes('track') && trackId) {
      return { provider: 'qishui', kind: 'track', id: trackId, url: rawUrl };
    }
    const playlistId = parsed.searchParams.get('playlist_id') || parsed.searchParams.get('id');
    if (parsed.pathname.includes('playlist') && playlistId) {
      return { provider: 'qishui', kind: 'playlist', id: playlistId, url: rawUrl };
    }
  }

  return null;
}
```

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npx vitest run tests/lyrics.test.ts tests/share-url.test.ts`
Expected: PASS（全部用例通过）。

```powershell
git add src/shared/lyrics.ts src/shared/share-url.ts tests/lyrics.test.ts tests/share-url.test.ts
git commit -m "feat: 实现 LRC 歌词解析器与双平台分享链接识别器"
```

---

### Task 3: 本地加密凭证存储、状态持久化与 HTTP Range 音频流代理

**Files:**
- Create: `tests/audio-proxy.test.ts`
- Create: `src/main/proxy/audio-proxy.ts`
- Create: `src/main/storage/credential-store.ts`
- Create: `src/main/storage/state-store.ts`

**Interfaces:**
- Consumes: `ProviderId`, `PersistedPlayerState` from `src/shared/types.ts`
- Produces:
  - `class AudioProxyServer` (`start()`, `stop()`, `registerStream(targetUrl, headers?, ttlMs?)`, `getPort()`)
  - `class CredentialStore` (`getCookie(provider)`, `setCookie(provider, cookie)`, `clearCookie(provider)`)
  - `class StateStore` (`load()`, `save(state)`)

- [ ] **Step 1: 编写失败测试 `tests/audio-proxy.test.ts`**

创建 `tests/audio-proxy.test.ts`：
```ts
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AudioProxyServer } from '@main/proxy/audio-proxy';

describe('AudioProxyServer', () => {
  const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  let upstreamServer: http.Server;
  let upstreamUrl: string;
  let lastReferer: string | undefined;
  let proxy: AudioProxyServer;

  beforeAll(async () => {
    upstreamServer = http.createServer((req, res) => {
      lastReferer = req.headers.referer;
      const range = req.headers.range;
      if (range) {
        const match = /bytes=(\d+)-(\d*)/.exec(range);
        const start = match ? Number(match[1]) : 0;
        const end = match && match[2] ? Number(match[2]) : payload.length - 1;
        const chunk = payload.subarray(start, end + 1);
        res.writeHead(206, {
          'Content-Type': 'audio/mpeg',
          'Content-Range': `bytes ${start}-${end}/${payload.length}`,
          'Content-Length': String(chunk.length),
          'Accept-Ranges': 'bytes'
        });
        res.end(chunk);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(payload.length),
        'Accept-Ranges': 'bytes'
      });
      res.end(payload);
    });
    await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
    const addr = upstreamServer.address();
    if (!addr || typeof addr === 'string') throw new Error('no upstream addr');
    upstreamUrl = `http://127.0.0.1:${addr.port}/song.mp3`;

    proxy = new AudioProxyServer();
    await proxy.start();
  });

  afterAll(async () => {
    await proxy.stop();
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
  });

  it('透传 Range 请求并返回 206 与自定义 Referer', async () => {
    const { streamUrl } = proxy.registerStream(upstreamUrl, { Referer: 'https://music.163.com/' });
    const res = await fetch(streamUrl, { headers: { Range: 'bytes=4-11' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 4-11/${payload.length}`);
    expect(await res.text()).toBe('456789AB');
    expect(lastReferer).toBe('https://music.163.com/');
  });

  it('拒绝未知或过期 token 并返回 404', async () => {
    const res = await fetch(`http://127.0.0.1:${proxy.getPort()}/stream/nonexistent-token`);
    expect(res.status).toBe(404);

    const { streamUrl } = proxy.registerStream(upstreamUrl, undefined, -1);
    const expiredRes = await fetch(streamUrl);
    expect(expiredRes.status).toBe(404);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/audio-proxy.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `audio-proxy.ts`、`credential-store.ts` 与 `state-store.ts`**

创建 `src/main/proxy/audio-proxy.ts`：
```ts
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';

interface StreamEntry {
  targetUrl: string;
  headers: Record<string, string>;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;

export class AudioProxyServer {
  private server: http.Server | null = null;
  private port = 0;
  private readonly tokens = new Map<string, StreamEntry>();

  async start(): Promise<number> {
    if (this.server) return this.port;
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = this.server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind local AudioProxyServer port');
    }
    this.port = addr.port;
    return this.port;
  }

  async stop(): Promise<void> {
    this.tokens.clear();
    if (!this.server) return;
    const s = this.server;
    this.server = null;
    this.port = 0;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  getPort(): number {
    return this.port;
  }

  registerStream(
    targetUrl: string,
    headers: Record<string, string> = {},
    ttlMs: number = DEFAULT_TTL_MS
  ): { streamUrl: string; expiresAt: number } {
    if (!this.port) throw new Error('AudioProxyServer is not started');
    this.pruneExpired();
    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + ttlMs;
    this.tokens.set(token, { targetUrl, headers, expiresAt });
    return {
      streamUrl: `http://127.0.0.1:${this.port}/stream/${token}`,
      expiresAt
    };
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.tokens.entries()) {
      if (entry.expiresAt <= now) this.tokens.delete(key);
    }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const urlPath = req.url ?? '';
    const match = /^\/stream\/([A-Za-z0-9_-]+)$/.exec(urlPath);
    if (!match) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const token = match[1];
    const entry = this.tokens.get(token);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.tokens.delete(token);
      res.writeHead(404);
      res.end('Stream expired');
      return;
    }

    const forwardHeaders: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ...entry.headers
    };
    if (req.headers.range) {
      forwardHeaders.Range = req.headers.range;
    }

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    try {
      const upstream = await fetch(entry.targetUrl, {
        headers: forwardHeaders,
        redirect: 'follow',
        signal: controller.signal
      });

      const responseHeaders: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes'
      };
      for (const h of ['content-type', 'content-length', 'content-range']) {
        const val = upstream.headers.get(h);
        if (val) responseHeaders[h] = val;
      }

      res.writeHead(upstream.status, responseHeaders);
      if (!upstream.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      nodeStream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.writeHead(502);
        res.end('Upstream audio error');
      }
    }
  }
}
```

创建 `src/main/storage/credential-store.ts`：
```ts
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { ProviderId } from '@shared/types';

interface EncryptedVault {
  encrypted: boolean;
  data: Partial<Record<ProviderId, string>>;
}

export class CredentialStore {
  private readonly filePath: string;
  private cache: Partial<Record<ProviderId, string>> = {};

  constructor(baseDir?: string) {
    const dir = baseDir ?? app.getPath('userData');
    this.filePath = path.join(dir, 'credentials.vault.json');
    this.loadFromDisk();
  }

  getCookie(provider: ProviderId): string {
    return this.cache[provider] ?? '';
  }

  setCookie(provider: ProviderId, cookie: string): void {
    const trimmed = cookie.trim();
    if (!trimmed) {
      delete this.cache[provider];
    } else {
      this.cache[provider] = trimmed;
    }
    this.saveToDisk();
  }

  clearCookie(provider: ProviderId): void {
    delete this.cache[provider];
    this.saveToDisk();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as EncryptedVault;
      const canDecrypt = raw.encrypted && safeStorage.isEncryptionAvailable();
      for (const key of ['netease', 'qishui'] as ProviderId[]) {
        const value = raw.data?.[key];
        if (!value) continue;
        this.cache[key] = canDecrypt
          ? safeStorage.decryptString(Buffer.from(value, 'base64'))
          : Buffer.from(value, 'base64').toString('utf-8');
      }
    } catch {
      this.cache = {};
    }
  }

  private saveToDisk(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const encrypt = safeStorage.isEncryptionAvailable();
    const out: EncryptedVault = { encrypted: encrypt, data: {} };
    for (const key of ['netease', 'qishui'] as ProviderId[]) {
      const val = this.cache[key];
      if (!val) continue;
      out.data[key] = encrypt
        ? safeStorage.encryptString(val).toString('base64')
        : Buffer.from(val, 'utf-8').toString('base64');
    }
    fs.writeFileSync(this.filePath, JSON.stringify(out, null, 2), 'utf-8');
  }
}
```

创建 `src/main/storage/state-store.ts`：
```ts
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { PersistedPlayerState } from '@shared/types';

export class StateStore {
  private readonly filePath: string;

  constructor(baseDir?: string) {
    const dir = baseDir ?? app.getPath('userData');
    this.filePath = path.join(dir, 'player-state.json');
  }

  load(): PersistedPlayerState | null {
    if (!fs.existsSync(this.filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as PersistedPlayerState;
    } catch {
      return null;
    }
  }

  save(state: PersistedPlayerState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(state, null, 2), 'utf-8');
  }
}
```

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npx vitest run tests/audio-proxy.test.ts`
Expected: PASS（2 个代理测试全部通过）。

```powershell
git add src/main/proxy/audio-proxy.ts src/main/storage/credential-store.ts src/main/storage/state-store.ts tests/audio-proxy.test.ts
git commit -m "feat: 实现本地加密凭证存储、状态持久化与 Range 音频流代理"
```

---

### Task 4: 统一音源接口与网易云音乐适配器

**Files:**
- Create: `src/main/providers/provider.interface.ts`
- Create: `tests/netease-mapper.test.ts`
- Create: `src/main/providers/netease/netease-mapper.ts`
- Create: `src/main/providers/netease/netease-provider.ts`

**Interfaces:**
- Consumes: `UnifiedTrack`, `UnifiedPlaylist`, `AuthStatus`, `LyricLine`, `ProviderErrorCode`, `QrLoginSession`, `QrLoginPollResult` (`src/shared/types.ts`), `parseLrc` (`src/shared/lyrics.ts`), `CredentialStore` (`src/main/storage/credential-store.ts`)
- Produces:
  - `MusicProvider`, `RawStreamResult`, `ProviderError` (`src/main/providers/provider.interface.ts`)
  - `mapNeteaseTrack`, `mapNeteasePlaylist` (`src/main/providers/netease/netease-mapper.ts`)
  - `class NeteaseProvider` (`src/main/providers/netease/netease-provider.ts`)

- [ ] **Step 1: 定义 `MusicProvider` 契约并编写 `tests/netease-mapper.test.ts`**

创建 `src/main/providers/provider.interface.ts`：
```ts
import type {
  AuthStatus,
  LyricLine,
  ProviderErrorCode,
  ProviderId,
  ShareResolveResult,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';

export interface RawStreamResult {
  url: string;
  headers?: Record<string, string>;
  isPreviewOnly: boolean;
  previewStartMs?: number;
  previewEndMs?: number;
  bitrate?: number;
}

export class ProviderError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string,
    public readonly provider?: ProviderId
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface MusicProvider {
  readonly id: ProviderId;
  getAuthStatus(): Promise<AuthStatus>;
  logout(): Promise<AuthStatus>;
  setManualCookie(cookie: string): Promise<AuthStatus>;
  getUserPlaylists(): Promise<UnifiedPlaylist[]>;
  getPlaylistTracks(playlistId: string, limit?: number, offset?: number): Promise<UnifiedTrack[]>;
  searchTracks(keyword: string, limit?: number, offset?: number): Promise<UnifiedTrack[]>;
  resolveShare(kind: 'track' | 'playlist' | 'shortlink', idOrUrl: string): Promise<ShareResolveResult>;
  resolveRawStream(trackId: string): Promise<RawStreamResult>;
  getLyrics(trackId: string): Promise<LyricLine[]>;
}
```

创建 `tests/netease-mapper.test.ts`：
```ts
import { describe, expect, it } from 'vitest';
import { mapNeteasePlaylist, mapNeteaseTrack } from '@main/providers/netease/netease-mapper';

describe('netease-mapper', () => {
  it('将网易云原始歌曲映射为 UnifiedTrack 并识别 VIP/无版权状态', () => {
    const track = mapNeteaseTrack({
      id: 186016,
      name: '晴天',
      ar: [{ name: '周杰伦' }],
      al: { name: '叶惠美', picUrl: 'http://p1.music.126.net/cover.jpg' },
      dt: 269000,
      fee: 1,
      privilege: { st: 0, fee: 1 }
    });
    expect(track).toEqual({
      uid: 'netease:186016',
      id: '186016',
      provider: 'netease',
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      coverUrl: 'https://p1.music.126.net/cover.jpg?param=400y400',
      durationMs: 269000,
      isPreviewOnly: false,
      playable: true
    });

    const greyTrack = mapNeteaseTrack({
      id: 999,
      name: '下架曲目',
      ar: [{ name: '未知' }],
      al: { name: '' },
      dt: 180000,
      privilege: { st: -200 }
    });
    expect(greyTrack.playable).toBe(false);
  });

  it('将首项“我喜欢的音乐”歌单正确标注 isLiked', () => {
    const pl = mapNeteasePlaylist(
      {
        id: 12345,
        name: '林深见鹿喜欢的音乐',
        description: null,
        coverImgUrl: 'http://p2.music.126.net/pl.jpg',
        trackCount: 248,
        specialType: 5
      },
      0
    );
    expect(pl.uid).toBe('netease:12345');
    expect(pl.isLiked).toBe(true);
    expect(pl.coverUrl).toBe('https://p2.music.126.net/pl.jpg?param=400y400');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/netease-mapper.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `netease-mapper.ts` 与 `netease-provider.ts`**

创建 `src/main/providers/netease/netease-mapper.ts`：
```ts
import type { UnifiedPlaylist, UnifiedTrack } from '@shared/types';

function toHttpsCover(url?: string): string {
  if (!url) return '';
  const httpsUrl = url.replace(/^http:\/\//i, 'https://');
  return httpsUrl.includes('?') ? httpsUrl : `${httpsUrl}?param=400y400`;
}

export function mapNeteaseTrack(raw: Record<string, any>): UnifiedTrack {
  const id = String(raw.id ?? '');
  const artistsRaw = Array.isArray(raw.ar) ? raw.ar : Array.isArray(raw.artists) ? raw.artists : [];
  const albumRaw = raw.al ?? raw.album ?? {};
  const privilege = raw.privilege ?? {};
  const st = typeof privilege.st === 'number' ? privilege.st : 0;

  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    title: String(raw.name ?? '未知歌曲'),
    artists: artistsRaw.map((a: Record<string, any>) => String(a?.name ?? '')).filter(Boolean),
    album: String(albumRaw.name ?? ''),
    coverUrl: toHttpsCover(albumRaw.picUrl),
    durationMs: Number(raw.dt ?? raw.duration ?? 0),
    isPreviewOnly: false,
    playable: st >= 0
  };
}

export function mapNeteasePlaylist(raw: Record<string, any>, index: number): UnifiedPlaylist {
  const id = String(raw.id ?? '');
  return {
    uid: `netease:${id}`,
    id,
    provider: 'netease',
    name: String(raw.name ?? '未命名歌单'),
    description: String(raw.description ?? ''),
    coverUrl: toHttpsCover(raw.coverImgUrl),
    trackCount: Number(raw.trackCount ?? 0),
    isLiked: raw.specialType === 5 || index === 0
  };
}
```

创建 `src/main/providers/netease/netease-provider.ts`：
```ts
import * as ncmApi from '@neteasecloudmusicapienhanced/api';
import { parseLrc } from '@shared/lyrics';
import type {
  AuthStatus,
  LyricLine,
  QrLoginPollResult,
  QrLoginSession,
  ShareResolveResult,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import type { CredentialStore } from '@main/storage/credential-store';
import { ProviderError, type MusicProvider, type RawStreamResult } from '../provider.interface';
import { mapNeteasePlaylist, mapNeteaseTrack } from './netease-mapper';

type NcmFn = (params: Record<string, unknown>) => Promise<{ status: number; body: Record<string, any> }>;

export class NeteaseProvider implements MusicProvider {
  readonly id = 'netease' as const;
  private cachedUid: number | null = null;

  constructor(private readonly credentials: CredentialStore) {}

  private cookie(): string {
    return this.credentials.getCookie('netease');
  }

  private async callApi(name: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const fn = (ncmApi as unknown as Record<string, NcmFn | undefined>)[name];
    if (typeof fn !== 'function') {
      throw new ProviderError('UNKNOWN_ERROR', `网易云接口 ${name} 不可用`, 'netease');
    }
    try {
      const res = await fn({
        ...params,
        cookie: this.cookie(),
        realIP: '116.25.146.177'
      });
      if (res.body?.code === 301) {
        throw new ProviderError('AUTH_EXPIRED', '网易云登录状态已失效，请重新扫码登录', 'netease');
      }
      return res.body ?? {};
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError('NETWORK_ERROR', `网易云请求失败：${(err as Error).message}`, 'netease');
    }
  }

  async getAuthStatus(): Promise<AuthStatus> {
    if (!this.cookie()) {
      this.cachedUid = null;
      return { provider: 'netease', loggedIn: false };
    }
    try {
      const body = await this.callApi('user_account');
      const profile = body.profile;
      const account = body.account;
      if (!profile?.userId) {
        this.cachedUid = null;
        return { provider: 'netease', loggedIn: false, expired: true };
      }
      this.cachedUid = Number(profile.userId);
      const isVip = Number(account?.vipType ?? profile.vipType ?? 0) > 0;
      return {
        provider: 'netease',
        loggedIn: true,
        nickname: String(profile.nickname ?? '网易云用户'),
        avatarUrl: String(profile.avatarUrl ?? '').replace(/^http:\/\//i, 'https://'),
        vipLabel: isVip ? 'VIP' : undefined
      };
    } catch {
      return { provider: 'netease', loggedIn: false, expired: true };
    }
  }

  async startQrLogin(): Promise<QrLoginSession> {
    const keyRes = await this.callApi('login_qr_key', { timestamp: Date.now() });
    const key = String(keyRes.data?.unikey ?? '');
    if (!key) throw new ProviderError('NETWORK_ERROR', '获取网易云登录二维码 key 失败', 'netease');
    const qrRes = await this.callApi('login_qr_create', { key, qrimg: true, timestamp: Date.now() });
    const qrImageDataUrl = String(qrRes.data?.qrimg ?? '');
    if (!qrImageDataUrl) throw new ProviderError('NETWORK_ERROR', '生成网易云登录二维码失败', 'netease');
    return { key, qrImageDataUrl };
  }

  async pollQrLogin(key: string): Promise<QrLoginPollResult> {
    const res = await this.callApi('login_qr_check', { key, timestamp: Date.now(), noCookie: true });
    const code = Number(res.code);
    if (code === 800) return { status: 'expired' };
    if (code === 801) return { status: 'waiting' };
    if (code === 802) return { status: 'scanned' };
    if (code === 803 && res.cookie) {
      this.credentials.setCookie('netease', String(res.cookie));
      const authStatus = await this.getAuthStatus();
      return { status: 'confirmed', authStatus };
    }
    return { status: 'waiting' };
  }

  async setManualCookie(cookie: string): Promise<AuthStatus> {
    this.credentials.setCookie('netease', cookie);
    return this.getAuthStatus();
  }

  async logout(): Promise<AuthStatus> {
    this.credentials.clearCookie('netease');
    this.cachedUid = null;
    return { provider: 'netease', loggedIn: false };
  }

  async getUserPlaylists(): Promise<UnifiedPlaylist[]> {
    if (!this.cachedUid) {
      const status = await this.getAuthStatus();
      if (!status.loggedIn || !this.cachedUid) return [];
    }
    const body = await this.callApi('user_playlist', { uid: this.cachedUid, limit: 100, offset: 0 });
    const list = Array.isArray(body.playlist) ? body.playlist : [];
    return list.map((item: Record<string, any>, idx: number) => mapNeteasePlaylist(item, idx));
  }

  async getPlaylistTracks(playlistId: string, limit = 100, offset = 0): Promise<UnifiedTrack[]> {
    const body = await this.callApi('playlist_track_all', { id: playlistId, limit, offset });
    const songs = Array.isArray(body.songs) ? body.songs : [];
    const privileges = Array.isArray(body.privileges) ? body.privileges : [];
    const privMap = new Map<string, Record<string, any>>();
    for (const p of privileges) privMap.set(String(p.id), p);

    return songs.map((s: Record<string, any>) =>
      mapNeteaseTrack({ ...s, privilege: privMap.get(String(s.id)) ?? s.privilege })
    );
  }

  async searchTracks(keyword: string, limit = 30, offset = 0): Promise<UnifiedTrack[]> {
    const body = await this.callApi('cloudsearch', { keywords: keyword, type: 1, limit, offset });
    const songs = Array.isArray(body.result?.songs) ? body.result.songs : [];
    return songs.map((s: Record<string, any>) => mapNeteaseTrack(s));
  }

  async resolveShare(kind: 'track' | 'playlist' | 'shortlink', idOrUrl: string): Promise<ShareResolveResult> {
    let targetKind = kind;
    let targetId = idOrUrl;

    if (kind === 'shortlink') {
      const res = await fetch(idOrUrl, { redirect: 'follow' });
      const finalUrl = res.url;
      const songMatch = finalUrl.match(/song\?[^#]*id=(\d+)/i);
      const plMatch = finalUrl.match(/playlist\?[^#]*id=(\d+)/i);
      if (songMatch) {
        targetKind = 'track';
        targetId = songMatch[1];
      } else if (plMatch) {
        targetKind = 'playlist';
        targetId = plMatch[1];
      } else {
        throw new ProviderError('INVALID_SHARE_URL', '无法解析该网易云短链', 'netease');
      }
    }

    if (targetKind === 'track') {
      const body = await this.callApi('song_detail', { ids: targetId });
      const song = body.songs?.[0];
      if (!song) throw new ProviderError('UNAVAILABLE_TRACK', '未找到对应网易云歌曲', 'netease');
      return { provider: 'netease', track: mapNeteaseTrack(song) };
    }

    const body = await this.callApi('playlist_detail', { id: targetId });
    if (!body.playlist) throw new ProviderError('INVALID_SHARE_URL', '未找到对应网易云歌单', 'netease');
    return { provider: 'netease', playlist: mapNeteasePlaylist(body.playlist, 1) };
  }

  async resolveRawStream(trackId: string): Promise<RawStreamResult> {
    for (const level of ['exhigh', 'standard']) {
      const body = await this.callApi('song_url_v1', { id: trackId, level });
      const item = Array.isArray(body.data) ? body.data[0] : null;
      if (item?.url) {
        const trial = item.freeTrialInfo;
        return {
          url: String(item.url).replace(/^http:\/\//i, 'https://'),
          headers: { Referer: 'https://music.163.com/' },
          isPreviewOnly: Boolean(trial && (trial.end > 0 || trial.start > 0)),
          previewStartMs: trial?.start ? Number(trial.start) * 1000 : undefined,
          previewEndMs: trial?.end ? Number(trial.end) * 1000 : undefined,
          bitrate: Number(item.br ?? 0) || undefined
        };
      }
    }
    throw new ProviderError('UNAVAILABLE_TRACK', '该网易云曲目暂无可用播放版权或音源', 'netease');
  }

  async getLyrics(trackId: string): Promise<LyricLine[]> {
    const body = await this.callApi('lyric', { id: trackId });
    return parseLrc(String(body.lrc?.lyric ?? ''), String(body.tlyric?.lyric ?? ''));
  }
}
```

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npx vitest run tests/netease-mapper.test.ts`
Expected: PASS。

```powershell
git add src/main/providers/provider.interface.ts src/main/providers/netease/netease-mapper.ts src/main/providers/netease/netease-provider.ts tests/netease-mapper.test.ts
git commit -m "feat: 实现统一 MusicProvider 接口与网易云音乐适配器"
```

---

### Task 5: 汽水音乐适配器、隔离会话桥与双平台聚合注册中心

**Files:**
- Create: `tests/qishui-mapper.test.ts`
- Create: `src/main/providers/qishui/qishui-mapper.ts`
- Create: `src/main/providers/qishui/qishui-session.ts`
- Create: `src/main/providers/qishui/qishui-provider.ts`
- Create: `src/main/providers/registry.ts`

**Interfaces:**
- Consumes: `MusicProvider`, `RawStreamResult`, `ProviderError` (`provider.interface.ts`), `NeteaseProvider` (`netease-provider.ts`), `CredentialStore`, `parseLrc`, `detectShareTarget`
- Produces:
  - `mapQishuiTrack`, `mapQishuiPlaylist`, `extractQishuiSeoStreamAndLyrics` (`src/main/providers/qishui/qishui-mapper.ts`)
  - `class QishuiSessionManager` (`src/main/providers/qishui/qishui-session.ts`)
  - `class QishuiProvider` (`src/main/providers/qishui/qishui-provider.ts`)
  - `class ProviderRegistry` (`src/main/providers/registry.ts`)

- [ ] **Step 1: 编写失败测试 `tests/qishui-mapper.test.ts`**

创建 `tests/qishui-mapper.test.ts`：
```ts
import { describe, expect, it } from 'vitest';
import {
  extractQishuiSeoStreamAndLyrics,
  mapQishuiPlaylist,
  mapQishuiTrack
} from '@main/providers/qishui/qishui-mapper';

describe('qishui-mapper', () => {
  it('将汽水 Luna 曲目结构映射为 UnifiedTrack', () => {
    const track = mapQishuiTrack({
      id: '7291827361',
      name: '午夜便利店的微光',
      artists: [{ name: '橘子海' }],
      album: {
        name: '浪潮上岸',
        url_cover: { urls: ['https://p3.douyinpic.com/cover~tplv.jpeg'] }
      },
      duration: 234000,
      only_vip_playable: false
    });
    expect(track).toEqual({
      uid: 'qishui:7291827361',
      id: '7291827361',
      provider: 'qishui',
      title: '午夜便利店的微光',
      artists: ['橘子海'],
      album: '浪潮上岸',
      coverUrl: 'https://p3.douyinpic.com/cover~tplv.jpeg',
      durationMs: 234000,
      isPreviewOnly: false,
      playable: true
    });
  });

  it('从汽水 H5 seo_track 响应中提取音频地址与歌词', () => {
    const parsed = extractQishuiSeoStreamAndLyrics({
      track: {
        id: '7291827361',
        name: '海风与合成器',
        duration: 218000,
        preview: { duration: 30000 }
      },
      track_player: {
        url_player_info: 'https://v1.douyinvod.com/audio.m4a',
        expire_time: 1999999999
      },
      lyric: {
        content: '[00:05.00]晚风吹过海岸线'
      }
    });
    expect(parsed.streamUrl).toBe('https://v1.douyinvod.com/audio.m4a');
    expect(parsed.lyrics).toEqual([{ timeMs: 5000, text: '晚风吹过海岸线' }]);
  });

  it('映射汽水歌单并识别我喜欢标识', () => {
    const pl = mapQishuiPlaylist(
      {
        id: 'pl-01',
        title: '我喜欢的音乐',
        desc: '自动同步',
        count_tracks: 112,
        is_default: true,
        url_cover: { urls: ['https://p3.douyinpic.com/pl.jpeg'] }
      },
      0
    );
    expect(pl.uid).toBe('qishui:pl-01');
    expect(pl.isLiked).toBe(true);
    expect(pl.trackCount).toBe(112);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/qishui-mapper.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `qishui-mapper.ts`、`qishui-session.ts`、`qishui-provider.ts` 与 `registry.ts`**

创建 `src/main/providers/qishui/qishui-mapper.ts`：
```ts
import { parseLrc } from '@shared/lyrics';
import type { LyricLine, UnifiedPlaylist, UnifiedTrack } from '@shared/types';

function pickCoverUrl(obj: Record<string, any> | undefined): string {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  if (Array.isArray(obj.urls) && obj.urls[0]) return String(obj.urls[0]);
  if (obj.uri && Array.isArray(obj.url_list) && obj.url_list[0]) return String(obj.url_list[0]);
  if (obj.url_cover) return pickCoverUrl(obj.url_cover);
  if (obj.cover) return pickCoverUrl(obj.cover);
  return '';
}

export function mapQishuiTrack(rawInput: Record<string, any>): UnifiedTrack {
  const raw = rawInput.track ?? rawInput.entity?.track ?? rawInput;
  const id = String(raw.id ?? raw.track_id ?? '');
  const artistsRaw = Array.isArray(raw.artists) ? raw.artists : [];
  const albumRaw = raw.album ?? {};
  const durationVal = Number(raw.duration ?? raw.duration_ms ?? 0);
  const durationMs = durationVal > 0 && durationVal < 10_000 ? durationVal * 1000 : durationVal;

  return {
    uid: `qishui:${id}`,
    id,
    provider: 'qishui',
    title: String(raw.name ?? raw.title ?? '未知歌曲'),
    artists: artistsRaw.map((a: Record<string, any>) => String(a?.name ?? '')).filter(Boolean),
    album: String(albumRaw.name ?? ''),
    coverUrl: pickCoverUrl(albumRaw.url_cover ?? raw.url_cover ?? albumRaw),
    durationMs,
    isPreviewOnly: Boolean(raw.only_vip_playable),
    playable: raw.status !== -1
  };
}

export function mapQishuiPlaylist(rawInput: Record<string, any>, index: number): UnifiedPlaylist {
  const raw = rawInput.playlist ?? rawInput;
  const id = String(raw.id ?? raw.playlist_id ?? '');
  const title = String(raw.title ?? raw.name ?? '未命名歌单');
  return {
    uid: `qishui:${id}`,
    id,
    provider: 'qishui',
    name: title,
    description: String(raw.desc ?? raw.description ?? ''),
    coverUrl: pickCoverUrl(raw.url_cover ?? raw.cover),
    trackCount: Number(raw.count_tracks ?? raw.track_count ?? 0),
    isLiked: Boolean(raw.is_default || raw.type === 'liked' || title.includes('我喜欢') || index === 0)
  };
}

export function extractQishuiSeoStreamAndLyrics(body: Record<string, any>): {
  streamUrl: string;
  isPreviewOnly: boolean;
  lyrics: LyricLine[];
  track?: UnifiedTrack;
} {
  const player = body.track_player ?? body.player_info ?? {};
  const urlList: string[] = [];
  if (typeof player.url_player_info === 'string') urlList.push(player.url_player_info);
  if (typeof player.main_url === 'string') urlList.push(player.main_url);
  if (Array.isArray(player.url_list)) {
    for (const u of player.url_list) {
      if (typeof u === 'string') urlList.push(u);
    }
  }
  const streamUrl = urlList.find((u) => /^https?:\/\//i.test(u)) ?? '';
  const lrcRaw = String(body.lyric?.content ?? body.lyrics?.content ?? '');
  const transRaw = String(body.lyric?.translation ?? '');
  const isPreviewOnly = Boolean(
    body.track?.only_vip_playable ||
      (body.track?.preview?.duration &&
        body.track?.duration &&
        Number(body.track.preview.duration) < Number(body.track.duration))
  );

  return {
    streamUrl,
    isPreviewOnly,
    lyrics: parseLrc(lrcRaw, transRaw),
    track: body.track ? mapQishuiTrack(body.track) : undefined
  };
}
```

创建 `src/main/providers/qishui/qishui-session.ts`：
```ts
import { BrowserWindow, session } from 'electron';

export const QISHUI_PARTITION = 'persist:qishui';
const QISHUI_WEB_ORIGIN = 'https://music.douyin.com';
const QISHUI_LOGIN_URL = 'https://music.douyin.com/qishui';
const BRIDGE_IDLE_MS = 5 * 60 * 1000;

export class QishuiSessionManager {
  private bridgeWindow: BrowserWindow | null = null;
  private bridgeIdleTimer: NodeJS.Timeout | null = null;

  getSession() {
    return session.fromPartition(QISHUI_PARTITION);
  }

  async getCookieHeader(): Promise<string> {
    const ses = this.getSession();
    const [douyinCookies, qishuiCookies] = await Promise.all([
      ses.cookies.get({ domain: 'douyin.com' }),
      ses.cookies.get({ domain: 'qishui.com' })
    ]);
    const map = new Map<string, string>();
    for (const c of [...douyinCookies, ...qishuiCookies]) {
      map.set(c.name, c.value);
    }
    return Array.from(map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async hasAuthCookie(): Promise<boolean> {
    const header = await this.getCookieHeader();
    return /(?:^|;\s*)(sessionid|sessionid_ss|sid_tt|passport_auth_status)=[^;]+/i.test(header);
  }

  async importCookieString(cookieStr: string): Promise<void> {
    const ses = this.getSession();
    const pairs = cookieStr
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const pair of pairs) {
      const idx = pair.indexOf('=');
      if (idx <= 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      for (const url of ['https://music.douyin.com', 'https://api.qishui.com']) {
        await ses.cookies.set({ url, name, value, path: '/' }).catch(() => {});
      }
    }
  }

  async clearSession(): Promise<void> {
    this.destroyBridge();
    await this.getSession().clearStorageData({ storages: ['cookies', 'localstorage'] });
  }

  async openLoginWindow(parent?: BrowserWindow | null): Promise<boolean> {
    const ses = this.getSession();
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const win = new BrowserWindow({
        width: 520,
        height: 680,
        parent: parent ?? undefined,
        modal: false,
        title: '浅璃 · 登录汽水音乐',
        autoHideMenuBar: true,
        webPreferences: {
          partition: QISHUI_PARTITION,
          contextIsolation: true,
          nodeIntegration: false
        }
      });

      const finish = (loggedIn: boolean) => {
        if (settled) return;
        settled = true;
        ses.cookies.removeListener('changed', onCookieChange);
        if (!win.isDestroyed()) win.close();
        resolve(loggedIn);
      };

      const onCookieChange = async (_e: Electron.Event, cookie: Electron.Cookie) => {
        if (/^(sessionid|sessionid_ss|sid_tt)$/i.test(cookie.name) && cookie.value) {
          setTimeout(() => finish(true), 800);
        }
      };

      ses.cookies.on('changed', onCookieChange);
      win.on('closed', () => {
        void this.hasAuthCookie().then((ok) => finish(ok));
      });
      void win.loadURL(QISHUI_LOGIN_URL);
    });
  }

  /**
   * 隐藏签名桥：在官方 persist:qishui 页面上下文内发起同源/带签名请求，
   * 空闲 5 分钟自动销毁以节约内存。
   */
  async fetchJsonViaBridge<T = Record<string, any>>(url: string): Promise<T> {
    const win = await this.ensureBridgeWindow();
    this.resetBridgeIdleTimer();
    const script = `
      (async () => {
        const res = await fetch(${JSON.stringify(url)}, { credentials: 'include' });
        const text = await res.text();
        return { ok: res.ok, status: res.status, text };
      })();
    `;
    const result = (await win.webContents.executeJavaScript(script, true)) as {
      ok: boolean;
      status: number;
      text: string;
    };
    if (!result.ok) {
      throw new Error(`Qishui bridge HTTP ${result.status}`);
    }
    return JSON.parse(result.text) as T;
  }

  destroyBridge(): void {
    if (this.bridgeIdleTimer) {
      clearTimeout(this.bridgeIdleTimer);
      this.bridgeIdleTimer = null;
    }
    if (this.bridgeWindow && !this.bridgeWindow.isDestroyed()) {
      this.bridgeWindow.destroy();
    }
    this.bridgeWindow = null;
  }

  private async ensureBridgeWindow(): Promise<BrowserWindow> {
    if (this.bridgeWindow && !this.bridgeWindow.isDestroyed()) {
      return this.bridgeWindow;
    }
    const win = new BrowserWindow({
      show: false,
      width: 960,
      height: 640,
      webPreferences: {
        partition: QISHUI_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    });
    this.bridgeWindow = win;
    win.on('closed', () => {
      if (this.bridgeWindow === win) this.bridgeWindow = null;
    });
    await win.loadURL(QISHUI_WEB_ORIGIN);
    this.resetBridgeIdleTimer();
    return win;
  }

  private resetBridgeIdleTimer(): void {
    if (this.bridgeIdleTimer) clearTimeout(this.bridgeIdleTimer);
    this.bridgeIdleTimer = setTimeout(() => this.destroyBridge(), BRIDGE_IDLE_MS);
  }
}
```

创建 `src/main/providers/qishui/qishui-provider.ts`：
```ts
import type { BrowserWindow } from 'electron';
import type {
  AuthStatus,
  LyricLine,
  ShareResolveResult,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import type { CredentialStore } from '@main/storage/credential-store';
import { ProviderError, type MusicProvider, type RawStreamResult } from '../provider.interface';
import {
  extractQishuiSeoStreamAndLyrics,
  mapQishuiPlaylist,
  mapQishuiTrack
} from './qishui-mapper';
import { QishuiSessionManager } from './qishui-session';

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://music.douyin.com/'
};

export class QishuiProvider implements MusicProvider {
  readonly id = 'qishui' as const;

  constructor(
    private readonly credentials: CredentialStore,
    private readonly sessionManager: QishuiSessionManager
  ) {}

  private async buildCookie(): Promise<string> {
    const sessionCookie = await this.sessionManager.getCookieHeader();
    return sessionCookie || this.credentials.getCookie('qishui');
  }

  private async fetchLunaJson(url: string, allowBridgeFallback = true): Promise<Record<string, any>> {
    const cookie = await this.buildCookie();
    try {
      const res = await fetch(url, {
        headers: {
          ...DEFAULT_HEADERS,
          ...(cookie ? { Cookie: cookie } : {})
        }
      });
      if (res.status === 429) {
        throw new ProviderError('RATE_LIMITED', '汽水音乐接口触发限流，请稍后再试', 'qishui');
      }
      if (res.ok) {
        const json = (await res.json()) as Record<string, any>;
        if (json && json.status_code !== 8 && json.status_code !== 2483) {
          return json;
        }
      }
    } catch (err) {
      if (err instanceof ProviderError) throw err;
    }

    if (allowBridgeFallback) {
      try {
        return await this.sessionManager.fetchJsonViaBridge(url);
      } catch {
        // fallback handled by caller
      }
    }
    throw new ProviderError('NETWORK_ERROR', '汽水音乐接口请求受限或网络异常', 'qishui');
  }

  async openOfficialLogin(parent?: BrowserWindow | null): Promise<AuthStatus> {
    const ok = await this.sessionManager.openLoginWindow(parent);
    if (ok) {
      const cookie = await this.sessionManager.getCookieHeader();
      if (cookie) this.credentials.setCookie('qishui', cookie);
    }
    return this.getAuthStatus();
  }

  async getAuthStatus(): Promise<AuthStatus> {
    const cookie = await this.buildCookie();
    if (!cookie) return { provider: 'qishui', loggedIn: false };

    const hasSessionToken = /(?:^|;\s*)(sessionid|sessionid_ss|sid_tt|passport_auth_status)=[^;]+/i.test(cookie);
    if (!hasSessionToken) {
      return { provider: 'qishui', loggedIn: false, expired: true };
    }

    try {
      const body = await this.fetchLunaJson('https://api.qishui.com/luna/pc/user/profile?device_platform=web', false);
      const user = body.user ?? body.data?.user;
      if (user?.nickname) {
        return {
          provider: 'qishui',
          loggedIn: true,
          nickname: String(user.nickname),
          avatarUrl: String(user.avatar_thumb?.urls?.[0] ?? ''),
          vipLabel: user.vip_info?.is_vip ? 'VIP' : undefined
        };
      }
    } catch {
      // Cookie 存在但 profile 端点受风控时保持已连接态
    }

    return {
      provider: 'qishui',
      loggedIn: true,
      nickname: '汽水音乐用户'
    };
  }

  async setManualCookie(cookie: string): Promise<AuthStatus> {
    this.credentials.setCookie('qishui', cookie);
    await this.sessionManager.importCookieString(cookie);
    return this.getAuthStatus();
  }

  async logout(): Promise<AuthStatus> {
    this.credentials.clearCookie('qishui');
    await this.sessionManager.clearSession();
    return { provider: 'qishui', loggedIn: false };
  }

  async getUserPlaylists(): Promise<UnifiedPlaylist[]> {
    const cookie = await this.buildCookie();
    if (!cookie) return [];

    try {
      const body = await this.fetchLunaJson(
        'https://api.qishui.com/luna/pc/me/playlists?count=50&device_platform=web'
      );
      const list = Array.isArray(body.playlists)
        ? body.playlists
        : Array.isArray(body.data?.playlists)
          ? body.data.playlists
          : [];
      if (list.length > 0) {
        return list.map((item: Record<string, any>, idx: number) => mapQishuiPlaylist(item, idx));
      }
    } catch {
      // 回退到公开推荐歌单以便至少可浏览
    }

    try {
      const discover = await this.fetchLunaJson(
        'https://beta-luna.douyin.com/luna/discover/mix?device_platform=web',
        false
      );
      const blocks = Array.isArray(discover.blocks) ? discover.blocks : [];
      const playlists: UnifiedPlaylist[] = [];
      for (const block of blocks) {
        for (const item of block.resources ?? []) {
          if (item.entity?.playlist) {
            playlists.push(mapQishuiPlaylist(item.entity.playlist, playlists.length));
          }
        }
      }
      return playlists.slice(0, 12);
    } catch {
      return [];
    }
  }

  async getPlaylistTracks(playlistId: string, limit = 100): Promise<UnifiedTrack[]> {
    const body = await this.fetchLunaJson(
      `https://api.qishui.com/luna/pc/playlist/detail?playlist_id=${encodeURIComponent(playlistId)}&count=${limit}&device_platform=web`
    );
    const resources = Array.isArray(body.media_resources)
      ? body.media_resources
      : Array.isArray(body.tracks)
        ? body.tracks
        : [];
    return resources
      .map((item: Record<string, any>) => mapQishuiTrack(item))
      .filter((t: UnifiedTrack) => Boolean(t.id));
  }

  async searchTracks(keyword: string, limit = 20, offset = 0): Promise<UnifiedTrack[]> {
    const url = `https://api.qishui.com/luna/pc/search/track?q=${encodeURIComponent(keyword)}&count=${limit}&cursor=${offset}&device_platform=web`;
    const body = await this.fetchLunaJson(url);
    const items = Array.isArray(body.result_groups)
      ? body.result_groups.flatMap((g: Record<string, any>) => g.data ?? [])
      : Array.isArray(body.tracks)
        ? body.tracks
        : [];
    return items
      .map((item: Record<string, any>) => mapQishuiTrack(item))
      .filter((t: UnifiedTrack) => Boolean(t.id));
  }

  async resolveShare(kind: 'track' | 'playlist' | 'shortlink', idOrUrl: string): Promise<ShareResolveResult> {
    let targetKind = kind;
    let targetId = idOrUrl;

    if (kind === 'shortlink') {
      const res = await fetch(idOrUrl, { redirect: 'follow', headers: DEFAULT_HEADERS });
      const parsed = new URL(res.url);
      const tid = parsed.searchParams.get('track_id') || parsed.searchParams.get('id');
      const pid = parsed.searchParams.get('playlist_id');
      if (tid) {
        targetKind = 'track';
        targetId = tid;
      } else if (pid) {
        targetKind = 'playlist';
        targetId = pid;
      } else {
        throw new ProviderError('INVALID_SHARE_URL', '无法从汽水分享短链中提取曲目或歌单 ID', 'qishui');
      }
    }

    if (targetKind === 'track') {
      const seoBody = await this.fetchH5SeoTrack(targetId);
      const parsed = extractQishuiSeoStreamAndLyrics(seoBody);
      if (!parsed.track?.id) {
        throw new ProviderError('UNAVAILABLE_TRACK', '未找到对应汽水音乐曲目', 'qishui');
      }
      return { provider: 'qishui', track: parsed.track };
    }

    const detail = await this.fetchLunaJson(
      `https://api.qishui.com/luna/pc/playlist/detail?playlist_id=${encodeURIComponent(targetId)}&count=1&device_platform=web`
    );
    const pl = detail.playlist;
    if (!pl) throw new ProviderError('INVALID_SHARE_URL', '未找到对应汽水歌单', 'qishui');
    return { provider: 'qishui', playlist: mapQishuiPlaylist(pl, 1) };
  }

  async resolveRawStream(trackId: string): Promise<RawStreamResult> {
    // 1. 主链路：已登录会话 / 隐藏签名桥请求完整流
    const hasCookie = Boolean(await this.buildCookie());
    if (hasCookie) {
      try {
        const body = await this.fetchLunaJson(
          `https://api.qishui.com/luna/pc/track_v2?track_id=${encodeURIComponent(trackId)}&device_platform=web`
        );
        const parsed = extractQishuiSeoStreamAndLyrics(body);
        if (parsed.streamUrl) {
          return {
            url: parsed.streamUrl,
            headers: DEFAULT_HEADERS,
            isPreviewOnly: parsed.isPreviewOnly
          };
        }
      } catch {
        // 降级到 H5 公开接口
      }
    }

    // 2. 兜底链路：H5 公开 seo_track 接口（免签名）
    const seoBody = await this.fetchH5SeoTrack(trackId);
    const parsed = extractQishuiSeoStreamAndLyrics(seoBody);
    if (parsed.streamUrl) {
      return {
        url: parsed.streamUrl,
        headers: DEFAULT_HEADERS,
        isPreviewOnly: parsed.isPreviewOnly
      };
    }

    throw new ProviderError('UNAVAILABLE_TRACK', '该汽水曲目暂无可用播放流（可能需要 VIP 或重新登录）', 'qishui');
  }

  async getLyrics(trackId: string): Promise<LyricLine[]> {
    try {
      const seoBody = await this.fetchH5SeoTrack(trackId);
      return extractQishuiSeoStreamAndLyrics(seoBody).lyrics;
    } catch {
      return [];
    }
  }

  private async fetchH5SeoTrack(trackId: string): Promise<Record<string, any>> {
    const url = `https://beta-luna.douyin.com/luna/h5/seo_track?track_id=${encodeURIComponent(trackId)}&device_platform=web`;
    const res = await fetch(url, { headers: DEFAULT_HEADERS });
    if (!res.ok) {
      throw new ProviderError('NETWORK_ERROR', `汽水 H5 曲目接口异常 (${res.status})`, 'qishui');
    }
    return (await res.json()) as Record<string, any>;
  }
}
```

创建 `src/main/providers/registry.ts`：
```ts
import { detectShareTarget } from '@shared/share-url';
import type {
  AuthStatus,
  LyricLine,
  ProviderId,
  ShareResolveResult,
  UnifiedPlaylist,
  UnifiedTrack
} from '@shared/types';
import { ProviderError, type MusicProvider, type RawStreamResult } from './provider.interface';
import type { NeteaseProvider } from './netease/netease-provider';
import type { QishuiProvider } from './qishui/qishui-provider';

export class ProviderRegistry {
  private readonly map: Record<ProviderId, MusicProvider>;

  constructor(
    public readonly netease: NeteaseProvider,
    public readonly qishui: QishuiProvider
  ) {
    this.map = { netease, qishui };
  }

  get(id: ProviderId): MusicProvider {
    return this.map[id];
  }

  async getAllAuthStatus(): Promise<Record<ProviderId, AuthStatus>> {
    const [netease, qishui] = await Promise.all([
      this.netease.getAuthStatus(),
      this.qishui.getAuthStatus()
    ]);
    return { netease, qishui };
  }

  async search(keyword: string, scope: ProviderId | 'all', limit = 25): Promise<UnifiedTrack[]> {
    const q = keyword.trim();
    if (!q) return [];
    if (scope !== 'all') {
      return this.get(scope).searchTracks(q, limit);
    }

    const [neRes, qsRes] = await Promise.allSettled([
      this.netease.searchTracks(q, Math.ceil(limit / 2)),
      this.qishui.searchTracks(q, Math.ceil(limit / 2))
    ]);

    const neTracks = neRes.status === 'fulfilled' ? neRes.value : [];
    const qsTracks = qsRes.status === 'fulfilled' ? qsRes.value : [];

    // 交错混排，兼顾双平台结果可见性
    const merged: UnifiedTrack[] = [];
    const maxLen = Math.max(neTracks.length, qsTracks.length);
    for (let i = 0; i < maxLen; i++) {
      if (neTracks[i]) merged.push(neTracks[i]);
      if (qsTracks[i]) merged.push(qsTracks[i]);
    }
    return merged;
  }

  async resolveShareUrl(input: string): Promise<ShareResolveResult> {
    const target = detectShareTarget(input);
    if (!target) {
      throw new ProviderError('INVALID_SHARE_URL', '未识别到有效的网易云或汽水音乐分享链接');
    }
    const provider = this.get(target.provider);
    return provider.resolveShare(target.kind, target.id ?? target.url);
  }

  getUserPlaylists(provider: ProviderId): Promise<UnifiedPlaylist[]> {
    return this.get(provider).getUserPlaylists();
  }

  getPlaylistTracks(provider: ProviderId, playlistId: string, limit?: number, offset?: number): Promise<UnifiedTrack[]> {
    return this.get(provider).getPlaylistTracks(playlistId, limit, offset);
  }

  resolveRawStream(provider: ProviderId, trackId: string): Promise<RawStreamResult> {
    return this.get(provider).resolveRawStream(trackId);
  }

  getLyrics(provider: ProviderId, trackId: string): Promise<LyricLine[]> {
    return this.get(provider).getLyrics(trackId);
  }
}
```

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `npx vitest run tests/qishui-mapper.test.ts`
Expected: PASS。

```powershell
git add src/main/providers/qishui/ src/main/providers/registry.ts tests/qishui-mapper.test.ts
git commit -m "feat: 实现汽水音乐适配器、隔离会话签名桥与双源聚合注册中心"
```

---

### Task 6: Electron 主进程、Win11 亚克力主窗口、托盘/媒体键、IPC 与 Preload 安全桥

**Files:**
- Create: `src/main/window/main-window.ts`
- Create: `src/main/window/tray-and-shortcuts.ts`
- Create: `src/main/ipc/register-handlers.ts`
- Create: `src/main/index.ts`
- Create: `src/preload/index.ts`

**Interfaces:**
- Consumes: `IPC_CHANNELS`, `QianliAPI`, `AppResult`, `ThemeMode` (`src/shared/*`), `ProviderRegistry`, `AudioProxyServer`, `CredentialStore`, `StateStore`, `QishuiSessionManager`
- Produces:
  - Electron 主进程完整运行闭环与渲染层 `window.qianliAPI: QianliAPI`

- [ ] **Step 1: 创建 Windows 11 原生亚克力主窗口与托盘/全局媒体键模块**

创建 `src/main/window/main-window.ts`：
```ts
import path from 'node:path';
import { BrowserWindow, nativeTheme, shell } from 'electron';
import type { ThemeMode } from '@shared/types';

export function createMainWindow(initialTheme: ThemeMode = 'dark'): BrowserWindow {
  nativeTheme.themeSource = initialTheme;

  const win = new BrowserWindow({
    width: 1140,
    height: 720,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: '浅璃 · Glaze',
    backgroundColor: '#00000000',
    backgroundMaterial: 'acrylic',
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return win;
}

export function applyWindowTheme(win: BrowserWindow | null, theme: ThemeMode): void {
  nativeTheme.themeSource = theme;
  if (win && !win.isDestroyed()) {
    win.setBackgroundMaterial('acrylic');
  }
}
```

创建 `src/main/window/tray-and-shortcuts.ts`：
```ts
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray } from 'electron';
import { IPC_CHANNELS, type MediaAction } from '@shared/ipc-channels';

const TRAY_SVG = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#182032"/><circle cx="16" cy="16" r="9" fill="none" stroke="#38bdf8" stroke-width="2.5"/><circle cx="16" cy="16" r="3" fill="#f8fafc"/></svg>'
).toString('base64')}`;

export function setupTrayAndShortcuts(
  getWindow: () => BrowserWindow | null,
  onQuit: () => void
): Tray {
  const sendAction = (action: MediaAction) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.EVENT_MEDIA_ACTION, action);
    }
  };

  const icon = nativeImage.createFromDataURL(TRAY_SVG);
  const tray = new Tray(icon);
  tray.setToolTip('浅璃 · Glaze');

  const showWindow = () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  const menu = Menu.buildFromTemplate([
    { label: '显示浅璃', click: showWindow },
    { type: 'separator' },
    { label: '播放 / 暂停', click: () => sendAction('play-pause') },
    { label: '上一首', click: () => sendAction('prev') },
    { label: '下一首', click: () => sendAction('next') },
    { type: 'separator' },
    { label: '退出浅璃', click: () => { onQuit(); app.quit(); } }
  ]);

  tray.setContextMenu(menu);
  tray.on('double-click', showWindow);

  globalShortcut.register('MediaPlayPause', () => sendAction('play-pause'));
  globalShortcut.register('MediaNextTrack', () => sendAction('next'));
  globalShortcut.register('MediaPreviousTrack', () => sendAction('prev'));

  return tray;
}
```

- [ ] **Step 2: 创建 IPC 注册器、主进程入口与 Preload 安全桥**

创建 `src/main/ipc/register-handlers.ts`：
```ts
import { ipcMain, type BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import type { AppResult, PersistedPlayerState, ProviderId, ThemeMode } from '@shared/types';
import { ProviderError } from '@main/providers/provider.interface';
import type { ProviderRegistry } from '@main/providers/registry';
import type { AudioProxyServer } from '@main/proxy/audio-proxy';
import type { StateStore } from '@main/storage/state-store';
import { applyWindowTheme } from '@main/window/main-window';

async function wrapResult<T>(fn: () => Promise<T>): Promise<AppResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof ProviderError) {
      return {
        ok: false,
        error: { code: err.code, message: err.message, provider: err.provider }
      };
    }
    return {
      ok: false,
      error: { code: 'UNKNOWN_ERROR', message: (err as Error)?.message ?? '未知错误' }
    };
  }
}

export function registerIpcHandlers(deps: {
  getWindow: () => BrowserWindow | null;
  registry: ProviderRegistry;
  audioProxy: AudioProxyServer;
  stateStore: StateStore;
}): void {
  const { getWindow, registry, audioProxy, stateStore } = deps;

  ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, () => {
    getWindow()?.minimize();
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE, () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, () => {
    getWindow()?.hide();
  });
  ipcMain.handle(IPC_CHANNELS.THEME_SET, (_e, theme: ThemeMode) => {
    applyWindowTheme(getWindow(), theme);
  });

  ipcMain.handle(IPC_CHANNELS.AUTH_GET_ALL, () => wrapResult(() => registry.getAllAuthStatus()));
  ipcMain.handle(IPC_CHANNELS.AUTH_NETEASE_QR_START, () => wrapResult(() => registry.netease.startQrLogin()));
  ipcMain.handle(IPC_CHANNELS.AUTH_NETEASE_QR_POLL, (_e, key: string) =>
    wrapResult(async () => {
      const res = await registry.netease.pollQrLogin(key);
      if (res.status === 'confirmed' && res.authStatus) {
        getWindow()?.webContents.send(IPC_CHANNELS.EVENT_AUTH_UPDATED, res.authStatus);
      }
      return res;
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_QISHUI_OPEN_LOGIN, () =>
    wrapResult(async () => {
      const status = await registry.qishui.openOfficialLogin(getWindow());
      getWindow()?.webContents.send(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      return status;
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_SET_COOKIE, (_e, provider: ProviderId, cookie: string) =>
    wrapResult(async () => {
      const status = await registry.get(provider).setManualCookie(cookie);
      getWindow()?.webContents.send(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      return status;
    })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_LOGOUT, (_e, provider: ProviderId) =>
    wrapResult(async () => {
      const status = await registry.get(provider).logout();
      getWindow()?.webContents.send(IPC_CHANNELS.EVENT_AUTH_UPDATED, status);
      return status;
    })
  );

  ipcMain.handle(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS, (_e, provider: ProviderId) =>
    wrapResult(() => registry.getUserPlaylists(provider))
  );
  ipcMain.handle(
    IPC_CHANNELS.LIBRARY_GET_PLAYLIST_TRACKS,
    (_e, provider: ProviderId, playlistId: string, limit?: number, offset?: number) =>
      wrapResult(() => registry.getPlaylistTracks(provider, playlistId, limit, offset))
  );
  ipcMain.handle(IPC_CHANNELS.SEARCH_TRACKS, (_e, keyword: string, provider: ProviderId | 'all', limit?: number) =>
    wrapResult(() => registry.search(keyword, provider, limit))
  );
  ipcMain.handle(IPC_CHANNELS.SHARE_RESOLVE, (_e, url: string) =>
    wrapResult(() => registry.resolveShareUrl(url))
  );

  ipcMain.handle(IPC_CHANNELS.TRACK_GET_STREAM, (_e, provider: ProviderId, trackId: string) =>
    wrapResult(async () => {
      const raw = await registry.resolveRawStream(provider, trackId);
      const { streamUrl, expiresAt } = audioProxy.registerStream(raw.url, raw.headers);
      return {
        streamUrl,
        isPreviewOnly: raw.isPreviewOnly,
        previewStartMs: raw.previewStartMs,
        previewEndMs: raw.previewEndMs,
        bitrate: raw.bitrate,
        expiresAt
      };
    })
  );

  ipcMain.handle(IPC_CHANNELS.TRACK_GET_LYRICS, (_e, provider: ProviderId, trackId: string) =>
    wrapResult(() => registry.getLyrics(provider, trackId))
  );

  ipcMain.handle(IPC_CHANNELS.STATE_LOAD, () => wrapResult(async () => stateStore.load()));
  ipcMain.handle(IPC_CHANNELS.STATE_SAVE, (_e, state: PersistedPlayerState) => {
    stateStore.save(state);
  });
}
```

创建 `src/main/index.ts`：
```ts
import { app, BrowserWindow, globalShortcut, type Tray } from 'electron';
import { registerIpcHandlers } from './ipc/register-handlers';
import { NeteaseProvider } from './providers/netease/netease-provider';
import { QishuiProvider } from './providers/qishui/qishui-provider';
import { QishuiSessionManager } from './providers/qishui/qishui-session';
import { ProviderRegistry } from './providers/registry';
import { AudioProxyServer } from './proxy/audio-proxy';
import { CredentialStore } from './storage/credential-store';
import { StateStore } from './storage/state-store';
import { createMainWindow } from './window/main-window';
import { setupTrayAndShortcuts } from './window/tray-and-shortcuts';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

const audioProxy = new AudioProxyServer();
const qishuiSession = new QishuiSessionManager();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(async () => {
    await audioProxy.start();

    const credentialStore = new CredentialStore();
    const stateStore = new StateStore();
    const savedState = stateStore.load();

    const netease = new NeteaseProvider(credentialStore);
    const qishui = new QishuiProvider(credentialStore, qishuiSession);
    const registry = new ProviderRegistry(netease, qishui);

    registerIpcHandlers({
      getWindow: () => mainWindow,
      registry,
      audioProxy,
      stateStore
    });

    mainWindow = createMainWindow(savedState?.theme ?? 'dark');
    mainWindow.on('close', (event) => {
      if (!isQuitting) {
        event.preventDefault();
        mainWindow?.hide();
      }
    });

    tray = setupTrayAndShortcuts(
      () => mainWindow,
      () => {
        isQuitting = true;
      }
    );
  });

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
    qishuiSession.destroyBridge();
    void audioProxy.stop();
    tray?.destroy();
  });
}
```

创建 `src/preload/index.ts`：
```ts
import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, type MediaAction, type QianliAPI } from '@shared/ipc-channels';
import type { AuthStatus, PersistedPlayerState, ProviderId, ThemeMode } from '@shared/types';

const api: QianliAPI = {
  minimizeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE),
  toggleMaximizeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_TOGGLE_MAXIMIZE),
  closeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE),
  setTheme: (theme: ThemeMode) => ipcRenderer.invoke(IPC_CHANNELS.THEME_SET, theme),

  getAllAuthStatus: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_GET_ALL),
  startNeteaseQrLogin: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_NETEASE_QR_START),
  pollNeteaseQrLogin: (key: string) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_NETEASE_QR_POLL, key),
  openQishuiLoginWindow: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_QISHUI_OPEN_LOGIN),
  setManualCookie: (provider: ProviderId, cookie: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AUTH_SET_COOKIE, provider, cookie),
  logout: (provider: ProviderId) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGOUT, provider),

  getPlaylists: (provider: ProviderId) => ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_PLAYLISTS, provider),
  getPlaylistTracks: (provider: ProviderId, playlistId: string, limit?: number, offset?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.LIBRARY_GET_PLAYLIST_TRACKS, provider, playlistId, limit, offset),
  searchTracks: (keyword: string, provider: ProviderId | 'all', limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_TRACKS, keyword, provider, limit),
  resolveShareUrl: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.SHARE_RESOLVE, url),

  getTrackStream: (provider: ProviderId, trackId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRACK_GET_STREAM, provider, trackId),
  getTrackLyrics: (provider: ProviderId, trackId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRACK_GET_LYRICS, provider, trackId),

  loadState: () => ipcRenderer.invoke(IPC_CHANNELS.STATE_LOAD),
  saveState: (state: PersistedPlayerState) => ipcRenderer.invoke(IPC_CHANNELS.STATE_SAVE, state),

  onMediaAction: (cb: (action: MediaAction) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, action: MediaAction) => cb(action);
    ipcRenderer.on(IPC_CHANNELS.EVENT_MEDIA_ACTION, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_MEDIA_ACTION, listener);
  },
  onAuthUpdated: (cb: (status: AuthStatus) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, status: AuthStatus) => cb(status);
    ipcRenderer.on(IPC_CHANNELS.EVENT_AUTH_UPDATED, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_AUTH_UPDATED, listener);
  }
};

contextBridge.exposeInMainWorld('qianliAPI', api);
```

- [ ] **Step 3: 校验主进程与 Preload 类型检查并提交**

Run: `npx tsc --noEmit -p tsconfig.node.json`
Expected: 0 error。

```powershell
git add src/main/ src/preload/
git commit -m "feat: 实现 Win11 亚克力主窗口、托盘媒体键、IPC 通道与 Preload 安全桥"
```

---

### Task 7: 渲染层核心状态机（Zustand）、AudioEngine 与封面氛围取色

**Files:**
- Create: `src/renderer/env.d.ts`
- Create: `tests/player-store.test.ts`
- Create: `src/renderer/stores/ui-store.ts`
- Create: `src/renderer/stores/auth-store.ts`
- Create: `src/renderer/stores/library-store.ts`
- Create: `src/renderer/stores/player-store.ts`
- Create: `src/renderer/audio/audio-engine.ts`
- Create: `src/renderer/audio/cover-palette.ts`

**Interfaces:**
- Consumes: `window.qianliAPI` (`QianliAPI`), `UnifiedTrack`, `UnifiedPlaylist`, `LyricLine`, `AuthStatus`, `PlayMode`, `ThemeMode`
- Produces:
  - `useUiStore`, `useAuthStore`, `useLibraryStore`, `usePlayerStore`, `computeNextIndex`
  - `audioEngine` (`src/renderer/audio/audio-engine.ts`)
  - `extractAmbientColors(coverUrl)` (`src/renderer/audio/cover-palette.ts`)

- [ ] **Step 1: 编写失败测试 `tests/player-store.test.ts`**

创建 `tests/player-store.test.ts`：
```ts
import { describe, expect, it } from 'vitest';
import { computeNextIndex, createInitialQueueState, enqueueTrack, recordPlaybackFailure } from '@renderer/stores/queue-logic';
import type { UnifiedTrack } from '@shared/types';

const makeTrack = (uid: string, provider: 'netease' | 'qishui'): UnifiedTrack => ({
  uid,
  id: uid.split(':')[1],
  provider,
  title: `Track ${uid}`,
  artists: ['Artist'],
  album: 'Album',
  coverUrl: '',
  durationMs: 180_000,
  playable: true
});

describe('queue-logic', () => {
  it('支持网易云与汽水曲目去重混排入队', () => {
    const t1 = makeTrack('netease:1', 'netease');
    const t2 = makeTrack('qishui:2', 'qishui');
    let q = createInitialQueueState().queue;
    q = enqueueTrack(q, t1);
    q = enqueueTrack(q, t2);
    q = enqueueTrack(q, t1);
    expect(q.map((t) => t.uid)).toEqual(['netease:1', 'qishui:2']);
  });

  it('按 list / repeat-one / shuffle 模式计算下一首索引', () => {
    expect(computeNextIndex(2, 3, 'list', 1)).toBe(0);
    expect(computeNextIndex(0, 3, 'list', -1)).toBe(2);
    expect(computeNextIndex(1, 3, 'repeat-one', 1)).toBe(1);
    const nextShuffle = computeNextIndex(1, 4, 'shuffle', 1, () => 0.9);
    expect(nextShuffle).not.toBe(1);
    expect(nextShuffle).toBeGreaterThanOrEqual(0);
    expect(nextShuffle).toBeLessThan(4);
  });

  it('连续播放失败达 3 次触发熔断', () => {
    expect(recordPlaybackFailure(0)).toEqual({ nextCount: 1, shouldTripCircuit: false });
    expect(recordPlaybackFailure(1)).toEqual({ nextCount: 2, shouldTripCircuit: false });
    expect(recordPlaybackFailure(2)).toEqual({ nextCount: 3, shouldTripCircuit: true });
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/player-store.test.ts`
Expected: FAIL（`queue-logic` 不存在）。

- [ ] **Step 3: 实现 `queue-logic.ts`、全部 Zustand stores、`audio-engine.ts` 与 `cover-palette.ts`**

创建 `src/renderer/env.d.ts`：
```ts
import type { QianliAPI } from '@shared/ipc-channels';

declare global {
  interface Window {
    qianliAPI: QianliAPI;
  }
}
```

创建 `src/renderer/stores/queue-logic.ts`：
```ts
import type { PlayMode, UnifiedTrack } from '@shared/types';

export const MAX_CONSECUTIVE_FAILURES = 3;

export function createInitialQueueState(): { queue: UnifiedTrack[]; currentIndex: number } {
  return { queue: [], currentIndex: -1 };
}

export function enqueueTrack(queue: UnifiedTrack[], track: UnifiedTrack): UnifiedTrack[] {
  if (queue.some((t) => t.uid === track.uid)) return queue;
  return [...queue, track];
}

export function computeNextIndex(
  currentIndex: number,
  length: number,
  mode: PlayMode,
  step: 1 | -1,
  rand: () => number = Math.random
): number {
  if (length <= 0) return -1;
  if (length === 1) return 0;
  if (mode === 'repeat-one') return currentIndex >= 0 ? currentIndex : 0;
  if (mode === 'shuffle') {
    let idx = Math.floor(rand() * length);
    if (idx === currentIndex) idx = (idx + 1) % length;
    return idx;
  }
  const base = currentIndex < 0 ? 0 : currentIndex;
  return (base + step + length) % length;
}

export function recordPlaybackFailure(currentCount: number): {
  nextCount: number;
  shouldTripCircuit: boolean;
} {
  const nextCount = currentCount + 1;
  return { nextCount, shouldTripCircuit: nextCount >= MAX_CONSECUTIVE_FAILURES };
}
```

创建 `src/renderer/stores/ui-store.ts`：
```ts
import { create } from 'zustand';
import type { ProviderId, ThemeMode } from '@shared/types';

export type ActiveView = 'playlist' | 'search';

interface ToastState {
  id: number;
  message: string;
}

interface UiStore {
  theme: ThemeMode;
  activeView: ActiveView;
  queueOpen: boolean;
  lyricsOpen: boolean;
  authModalProvider: ProviderId | null;
  toast: ToastState | null;
  ambientColors: [string, string];

  setTheme(theme: ThemeMode): void;
  toggleTheme(): void;
  setActiveView(view: ActiveView): void;
  setQueueOpen(open: boolean): void;
  setLyricsOpen(open: boolean): void;
  openAuthModal(provider: ProviderId): void;
  closeAuthModal(): void;
  showToast(message: string): void;
  setAmbientColors(colors: [string, string]): void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useUiStore = create<UiStore>((set, get) => ({
  theme: 'dark',
  activeView: 'playlist',
  queueOpen: false,
  lyricsOpen: false,
  authModalProvider: null,
  toast: null,
  ambientColors: ['#38bdf8', '#6366f1'],

  setTheme(theme) {
    set({ theme });
    document.documentElement.setAttribute('data-theme', theme);
    void window.qianliAPI?.setTheme(theme);
  },

  toggleTheme() {
    get().setTheme(get().theme === 'dark' ? 'light' : 'dark');
  },

  setActiveView(activeView) {
    set({ activeView, lyricsOpen: false });
  },

  setQueueOpen(queueOpen) {
    set({ queueOpen });
  },

  setLyricsOpen(lyricsOpen) {
    set({ lyricsOpen, ...(lyricsOpen ? { queueOpen: false } : {}) });
  },

  openAuthModal(provider) {
    set({ authModalProvider: provider });
  },

  closeAuthModal() {
    set({ authModalProvider: null });
  },

  showToast(message) {
    const id = Date.now();
    set({ toast: { id, message } });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 2600);
  },

  setAmbientColors(ambientColors) {
    set({ ambientColors });
  }
}));
```

创建 `src/renderer/stores/auth-store.ts`：
```ts
import { create } from 'zustand';
import type { AuthStatus, ProviderId } from '@shared/types';

interface AuthStore {
  statuses: Record<ProviderId, AuthStatus>;
  loading: boolean;
  refreshAll(): Promise<void>;
  updateStatus(status: AuthStatus): void;
  logout(provider: ProviderId): Promise<void>;
}

export const useAuthStore = create<AuthStore>((set) => ({
  statuses: {
    netease: { provider: 'netease', loggedIn: false },
    qishui: { provider: 'qishui', loggedIn: false }
  },
  loading: false,

  async refreshAll() {
    set({ loading: true });
    const res = await window.qianliAPI.getAllAuthStatus();
    if (res.ok && res.data) {
      set({ statuses: res.data, loading: false });
    } else {
      set({ loading: false });
    }
  },

  updateStatus(status) {
    set((s) => ({
      statuses: { ...s.statuses, [status.provider]: status }
    }));
  },

  async logout(provider) {
    const res = await window.qianliAPI.logout(provider);
    if (res.ok && res.data) {
      set((s) => ({
        statuses: { ...s.statuses, [provider]: res.data! }
      }));
    }
  }
}));
```

创建 `src/renderer/stores/library-store.ts`：
```ts
import { create } from 'zustand';
import type { ProviderId, ShareResolveResult, UnifiedPlaylist, UnifiedTrack } from '@shared/types';
import { useUiStore } from './ui-store';

interface LibraryStore {
  playlists: Record<ProviderId, UnifiedPlaylist[]>;
  activePlaylist: UnifiedPlaylist | null;
  activeTracks: UnifiedTrack[];
  loadingPlaylists: Record<ProviderId, boolean>;
  loadingTracks: boolean;

  searchKeyword: string;
  searchFilter: ProviderId | 'all';
  searchResults: UnifiedTrack[];
  searching: boolean;
  resolvedShare: ShareResolveResult | null;

  fetchPlaylists(provider: ProviderId): Promise<void>;
  selectPlaylist(playlist: UnifiedPlaylist): Promise<void>;
  setSearchKeyword(keyword: string): void;
  setSearchFilter(filter: ProviderId | 'all'): void;
  executeSearch(keyword?: string): Promise<void>;
  clearResolvedShare(): void;
}

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  playlists: { netease: [], qishui: [] },
  activePlaylist: null,
  activeTracks: [],
  loadingPlaylists: { netease: false, qishui: false },
  loadingTracks: false,

  searchKeyword: '',
  searchFilter: 'all',
  searchResults: [],
  searching: false,
  resolvedShare: null,

  async fetchPlaylists(provider) {
    set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: true } }));
    const res = await window.qianliAPI.getPlaylists(provider);
    if (res.ok && res.data) {
      set((s) => ({
        playlists: { ...s.playlists, [provider]: res.data! },
        loadingPlaylists: { ...s.loadingPlaylists, [provider]: false }
      }));
      if (!get().activePlaylist && res.data.length > 0) {
        await get().selectPlaylist(res.data[0]);
      }
    } else {
      set((s) => ({ loadingPlaylists: { ...s.loadingPlaylists, [provider]: false } }));
    }
  },

  async selectPlaylist(playlist) {
    useUiStore.getState().setActiveView('playlist');
    set({ activePlaylist: playlist, loadingTracks: true, activeTracks: [] });
    const res = await window.qianliAPI.getPlaylistTracks(playlist.provider, playlist.id, 100, 0);
    if (res.ok && res.data) {
      set({ activeTracks: res.data, loadingTracks: false });
    } else {
      set({ loadingTracks: false });
      useUiStore.getState().showToast(res.error?.message ?? '加载歌单曲目失败');
    }
  },

  setSearchKeyword(searchKeyword) {
    set({ searchKeyword });
  },

  setSearchFilter(searchFilter) {
    set({ searchFilter });
    if (get().searchKeyword.trim()) {
      void get().executeSearch();
    }
  },

  async executeSearch(explicitKeyword) {
    const keyword = (explicitKeyword ?? get().searchKeyword).trim();
    if (!keyword) {
      set({ searchResults: [], resolvedShare: null });
      return;
    }
    set({ searching: true, resolvedShare: null });

    if (/https?:\/\//i.test(keyword)) {
      const shareRes = await window.qianliAPI.resolveShareUrl(keyword);
      if (shareRes.ok && shareRes.data) {
        set({
          resolvedShare: shareRes.data,
          searchResults: shareRes.data.track ? [shareRes.data.track] : [],
          searching: false
        });
        return;
      }
    }

    const res = await window.qianliAPI.searchTracks(keyword, get().searchFilter, 30);
    if (res.ok && res.data) {
      set({ searchResults: res.data, searching: false });
    } else {
      set({ searching: false });
      useUiStore.getState().showToast(res.error?.message ?? '搜索失败');
    }
  },

  clearResolvedShare() {
    set({ resolvedShare: null });
  }
}));
```

创建 `src/renderer/audio/cover-palette.ts`：
```ts
const FALLBACK_COLORS: Record<'netease' | 'qishui', [string, string]> = {
  netease: ['#fb7185', '#6366f1'],
  qishui: ['#22d3ee', '#38bdf8']
};

export async function extractAmbientColors(
  coverUrl: string,
  provider: 'netease' | 'qishui'
): Promise<[string, string]> {
  if (!coverUrl || typeof document === 'undefined') return FALLBACK_COLORS[provider];
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(FALLBACK_COLORS[provider]);
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        let r1 = 0, g1 = 0, b1 = 0, c1 = 0;
        let r2 = 0, g2 = 0, b2 = 0, c2 = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (i < data.length / 2) {
            r1 += r; g1 += g; b1 += b; c1++;
          } else {
            r2 += r; g2 += g; b2 += b; c2++;
          }
        }
        const rgb1 = `rgb(${Math.round(r1 / Math.max(1, c1))}, ${Math.round(g1 / Math.max(1, c1))}, ${Math.round(b1 / Math.max(1, c1))})`;
        const rgb2 = `rgb(${Math.round(r2 / Math.max(1, c2))}, ${Math.round(g2 / Math.max(1, c2))}, ${Math.round(b2 / Math.max(1, c2))})`;
        resolve([rgb1, rgb2]);
      } catch {
        resolve(FALLBACK_COLORS[provider]);
      }
    };
    img.onerror = () => resolve(FALLBACK_COLORS[provider]);
    img.src = coverUrl;
  });
}
```

创建 `src/renderer/audio/audio-engine.ts`：
```ts
import type { UnifiedTrack } from '@shared/types';

export interface AudioEngineCallbacks {
  onTimeUpdate(currentMs: number, durationMs: number): void;
  onEnded(): void;
  onPlayingChange(isPlaying: boolean): void;
  onStreamExpiredRecovery(resumeAtSec: number): Promise<string | null>;
  onFatalError(message: string): void;
  onNext(): void;
  onPrev(): void;
}

class AudioEngine {
  private audio: HTMLAudioElement | null = null;
  private callbacks: AudioEngineCallbacks | null = null;
  private recoveredCurrentSrc = false;

  init(callbacks: AudioEngineCallbacks): void {
    this.callbacks = callbacks;
    if (this.audio || typeof Audio === 'undefined') return;
    const el = new Audio();
    el.preload = 'auto';

    el.addEventListener('timeupdate', () => {
      this.callbacks?.onTimeUpdate(el.currentTime * 1000, (el.duration || 0) * 1000);
    });
    el.addEventListener('play', () => this.callbacks?.onPlayingChange(true));
    el.addEventListener('pause', () => this.callbacks?.onPlayingChange(false));
    el.addEventListener('ended', () => this.callbacks?.onEnded());
    el.addEventListener('error', async () => {
      if (!el.src) return;
      if (!this.recoveredCurrentSrc && this.callbacks) {
        this.recoveredCurrentSrc = true;
        const resumeSec = el.currentTime || 0;
        const freshUrl = await this.callbacks.onStreamExpiredRecovery(resumeSec);
        if (freshUrl) {
          el.src = freshUrl;
          el.currentTime = resumeSec;
          await el.play().catch(() => {});
          return;
        }
      }
      this.callbacks?.onFatalError('音频流加载失败');
    });

    this.audio = el;
    this.bindMediaSession();
  }

  async loadAndPlay(url: string, track: UnifiedTrack): Promise<void> {
    if (!this.audio) return;
    this.recoveredCurrentSrc = false;
    this.audio.src = url;
    this.updateMediaSessionMetadata(track);
    await this.audio.play();
  }

  togglePlay(): void {
    if (!this.audio) return;
    if (this.audio.paused) {
      void this.audio.play().catch(() => {});
    } else {
      this.audio.pause();
    }
  }

  pause(): void {
    this.audio?.pause();
  }

  seek(timeMs: number): void {
    if (!this.audio) return;
    this.audio.currentTime = Math.max(0, timeMs / 1000);
  }

  setVolume(volume: number): void {
    if (!this.audio) return;
    this.audio.volume = Math.min(1, Math.max(0, volume));
  }

  private bindMediaSession(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    navigator.mediaSession.setActionHandler('play', () => this.audio?.play());
    navigator.mediaSession.setActionHandler('pause', () => this.audio?.pause());
    navigator.mediaSession.setActionHandler('nexttrack', () => this.callbacks?.onNext());
    navigator.mediaSession.setActionHandler('previoustrack', () => this.callbacks?.onPrev());
  }

  private updateMediaSessionMetadata(track: UnifiedTrack): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') {
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artists.join(' / '),
      album: track.album,
      artwork: track.coverUrl ? [{ src: track.coverUrl, sizes: '400x400', type: 'image/jpeg' }] : []
    });
  }
}

export const audioEngine = new AudioEngine();
```

创建 `src/renderer/stores/player-store.ts`：
```ts
import { create } from 'zustand';
import type { LyricLine, PlayMode, UnifiedTrack } from '@shared/types';
import { audioEngine } from '@renderer/audio/audio-engine';
import { extractAmbientColors } from '@renderer/audio/cover-palette';
import { computeNextIndex, enqueueTrack, recordPlaybackFailure } from './queue-logic';
import { useUiStore } from './ui-store';

interface PlayerStore {
  queue: UnifiedTrack[];
  currentIndex: number;
  isPlaying: boolean;
  isLoadingStream: boolean;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  playMode: PlayMode;
  isPreviewOnly: boolean;
  lyrics: LyricLine[];
  consecutiveFailures: number;

  init(): Promise<void>;
  playTrack(track: UnifiedTrack, replaceQueue?: UnifiedTrack[]): Promise<void>;
  playIndex(index: number): Promise<void>;
  addToQueue(track: UnifiedTrack): void;
  removeFromQueue(uid: string): void;
  clearQueue(): void;
  togglePlay(): void;
  nextTrack(): Promise<void>;
  prevTrack(): Promise<void>;
  seek(timeMs: number): void;
  setVolume(volume: number): void;
  cyclePlayMode(): void;
}

let requestSeq = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersist(state: PlayerStore) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void window.qianliAPI?.saveState({
      queue: state.queue.slice(0, 200),
      currentIndex: state.currentIndex,
      playMode: state.playMode,
      volume: state.volume,
      theme: useUiStore.getState().theme
    });
  }, 500);
}

export const usePlayerStore = create<PlayerStore>((set, get) => ({
  queue: [],
  currentIndex: -1,
  isPlaying: false,
  isLoadingStream: false,
  currentTimeMs: 0,
  durationMs: 0,
  volume: 0.72,
  playMode: 'list',
  isPreviewOnly: false,
  lyrics: [],
  consecutiveFailures: 0,

  async init() {
    audioEngine.init({
      onTimeUpdate: (currentTimeMs, durMs) => {
        set((s) => ({
          currentTimeMs,
          durationMs: durMs > 0 ? durMs : s.durationMs
        }));
      },
      onEnded: () => {
        void get().nextTrack();
      },
      onPlayingChange: (isPlaying) => set({ isPlaying }),
      onStreamExpiredRecovery: async () => {
        const current = get().queue[get().currentIndex];
        if (!current) return null;
        const res = await window.qianliAPI.getTrackStream(current.provider, current.id);
        return res.ok && res.data ? res.data.streamUrl : null;
      },
      onFatalError: (msg) => {
        void handleTrackFailure(msg);
      },
      onNext: () => void get().nextTrack(),
      onPrev: () => void get().prevTrack()
    });

    const loaded = await window.qianliAPI.loadState();
    if (loaded.ok && loaded.data) {
      const saved = loaded.data;
      useUiStore.getState().setTheme(saved.theme ?? 'dark');
      set({
        queue: saved.queue ?? [],
        currentIndex: saved.currentIndex ?? -1,
        playMode: saved.playMode ?? 'list',
        volume: typeof saved.volume === 'number' ? saved.volume : 0.72
      });
      audioEngine.setVolume(typeof saved.volume === 'number' ? saved.volume : 0.72);
    } else {
      audioEngine.setVolume(get().volume);
    }

    async function handleTrackFailure(reason: string) {
      const { nextCount, shouldTripCircuit } = recordPlaybackFailure(get().consecutiveFailures);
      set({ consecutiveFailures: nextCount, isLoadingStream: false, isPlaying: false });
      if (shouldTripCircuit || get().queue.length <= 1) {
        useUiStore.getState().showToast(`${reason}（连续失败已暂停）`);
        return;
      }
      useUiStore.getState().showToast(`${reason}，自动切换下一首`);
      await get().nextTrack();
    }
  },

  async playTrack(track, replaceQueue) {
    let nextQueue = replaceQueue ? [...replaceQueue] : enqueueTrack(get().queue, track);
    let idx = nextQueue.findIndex((t) => t.uid === track.uid);
    if (idx < 0) {
      nextQueue = [track, ...nextQueue];
      idx = 0;
    }
    set({ queue: nextQueue, consecutiveFailures: 0 });
    await get().playIndex(idx);
  },

  async playIndex(index) {
    const queue = get().queue;
    const track = queue[index];
    if (!track) return;

    const mySeq = ++requestSeq;
    set({
      currentIndex: index,
      currentTimeMs: 0,
      durationMs: track.durationMs,
      isLoadingStream: true,
      isPreviewOnly: Boolean(track.isPreviewOnly),
      lyrics: []
    });
    schedulePersist(get());

    void extractAmbientColors(track.coverUrl, track.provider).then((colors) => {
      if (mySeq === requestSeq) useUiStore.getState().setAmbientColors(colors);
    });

    const [streamRes, lyricsRes] = await Promise.all([
      window.qianliAPI.getTrackStream(track.provider, track.id),
      window.qianliAPI.getTrackLyrics(track.provider, track.id)
    ]);

    if (mySeq !== requestSeq) return;

    if (lyricsRes.ok && lyricsRes.data) {
      set({ lyrics: lyricsRes.data });
    }

    if (!streamRes.ok || !streamRes.data) {
      const { nextCount, shouldTripCircuit } = recordPlaybackFailure(get().consecutiveFailures);
      set({ consecutiveFailures: nextCount, isLoadingStream: false, isPlaying: false });
      const errMsg = streamRes.error?.message ?? '暂无可用音源';
      if (shouldTripCircuit || get().queue.length <= 1) {
        useUiStore.getState().showToast(`${track.title}：${errMsg}`);
        return;
      }
      useUiStore.getState().showToast(`${track.title} 不可播，自动跳下一首`);
      await get().nextTrack();
      return;
    }

    set({
      isPreviewOnly: streamRes.data.isPreviewOnly,
      isLoadingStream: false,
      consecutiveFailures: 0
    });

    try {
      await audioEngine.loadAndPlay(streamRes.data.streamUrl, track);
    } catch {
      set({ isPlaying: false });
    }
  },

  addToQueue(track) {
    const next = enqueueTrack(get().queue, track);
    set({ queue: next });
    schedulePersist(get());
    useUiStore.getState().showToast(`已加入队列 · ${track.title}`);
  },

  removeFromQueue(uid) {
    const { queue, currentIndex } = get();
    const idx = queue.findIndex((t) => t.uid === uid);
    if (idx < 0) return;
    const nextQueue = queue.filter((t) => t.uid !== uid);
    let nextIdx = currentIndex;
    if (idx < currentIndex) nextIdx = currentIndex - 1;
    else if (idx === currentIndex) {
      audioEngine.pause();
      nextIdx = Math.min(currentIndex, nextQueue.length - 1);
    }
    set({ queue: nextQueue, currentIndex: nextIdx, ...(nextQueue.length === 0 ? { isPlaying: false } : {}) });
    schedulePersist(get());
  },

  clearQueue() {
    audioEngine.pause();
    set({ queue: [], currentIndex: -1, isPlaying: false, lyrics: [], currentTimeMs: 0, durationMs: 0 });
    schedulePersist(get());
  },

  togglePlay() {
    const { queue, currentIndex, isPlaying } = get();
    if (queue.length === 0) return;
    if (currentIndex < 0) {
      void get().playIndex(0);
      return;
    }
    if (!isPlaying && get().currentTimeMs === 0 && !get().isLoadingStream) {
      void get().playIndex(currentIndex);
      return;
    }
    audioEngine.togglePlay();
  },

  async nextTrack() {
    const { queue, currentIndex, playMode } = get();
    const nextIdx = computeNextIndex(currentIndex, queue.length, playMode, 1);
    if (nextIdx >= 0) await get().playIndex(nextIdx);
  },

  async prevTrack() {
    const { queue, currentIndex, playMode } = get();
    const prevIdx = computeNextIndex(currentIndex, queue.length, playMode, -1);
    if (prevIdx >= 0) await get().playIndex(prevIdx);
  },

  seek(timeMs) {
    audioEngine.seek(timeMs);
    set({ currentTimeMs: timeMs });
  },

  setVolume(volume) {
    const v = Math.min(1, Math.max(0, volume));
    audioEngine.setVolume(v);
    set({ volume: v });
    schedulePersist(get());
  },

  cyclePlayMode() {
    const order: PlayMode[] = ['list', 'shuffle', 'repeat-one'];
    const labels: Record<PlayMode, string> = { list: '列表顺序循环', shuffle: '双平台随机混排', 'repeat-one': '单曲循环' };
    const next = order[(order.indexOf(get().playMode) + 1) % order.length];
    set({ playMode: next });
    schedulePersist(get());
    useUiStore.getState().showToast(`播放模式：${labels[next]}`);
  }
}));
```

- [ ] **Step 4: 运行测试与类型检查并提交**

Run: `npx vitest run tests/player-store.test.ts`
Expected: PASS。

```powershell
git add src/renderer/env.d.ts src/renderer/stores/ src/renderer/audio/ tests/player-store.test.ts
git commit -m "feat: 实现双平台混排播放状态机、AudioEngine 与封面氛围取色"
```

---

### Task 8: 简约亚克力视觉系统、全套 UI 组件与端到端构建实机验证

**Files:**
- Create: `src/renderer/styles/acrylic.css`
- Create: `src/renderer/components/TitleBar.tsx`
- Create: `src/renderer/components/Sidebar.tsx`
- Create: `src/renderer/components/TrackRow.tsx`
- Create: `src/renderer/components/PlaylistView.tsx`
- Create: `src/renderer/components/SearchView.tsx`
- Create: `src/renderer/components/FloatingDock.tsx`
- Create: `src/renderer/components/QueueDrawer.tsx`
- Create: `src/renderer/components/ImmersiveLyrics.tsx`
- Create: `src/renderer/components/AuthModal.tsx`
- Create: `src/renderer/components/ToastBanner.tsx`
- Create: `src/renderer/App.tsx`
- Create: `src/renderer/main.tsx`

**Interfaces:**
- Consumes: `useUiStore`, `useAuthStore`, `useLibraryStore`, `usePlayerStore`, `findActiveLyricIndex` (`src/shared/lyrics.ts`), `window.qianliAPI`
- Produces: 完整可运行与可构建的「浅璃 · Glaze」Windows 11 亚克力桌面客户端

- [ ] **Step 1: 创建深/浅双模亚克力样式 `src/renderer/styles/acrylic.css`**

创建 `src/renderer/styles/acrylic.css`：
```css
@import "tailwindcss";

* {
  box-sizing: border-box;
  user-select: none;
}

html,
body,
#root {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: transparent !important;
  font-family: "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif;
}

:root,
[data-theme="dark"] {
  --win-bg: rgba(16, 19, 27, 0.54);
  --sidebar-bg: rgba(255, 255, 255, 0.035);
  --surface-1: rgba(255, 255, 255, 0.055);
  --surface-2: rgba(255, 255, 255, 0.095);
  --surface-hover: rgba(255, 255, 255, 0.08);
  --dock-bg: rgba(22, 26, 36, 0.64);
  --dock-border: rgba(255, 255, 255, 0.14);
  --divider: rgba(255, 255, 255, 0.08);
  --text-primary: rgba(247, 249, 252, 0.96);
  --text-secondary: rgba(235, 240, 248, 0.60);
  --text-muted: rgba(235, 240, 248, 0.38);
  --pill-bg: rgba(255, 255, 255, 0.10);
  --pill-active-bg: rgba(255, 255, 255, 0.92);
  --pill-active-text: #10131b;
  --accent-btn-bg: rgba(255, 255, 255, 0.92);
  --accent-btn-text: #10131b;
  --overlay-bg: rgba(13, 15, 22, 0.74);
  --modal-bg: rgba(22, 25, 35, 0.84);
}

[data-theme="light"] {
  --win-bg: rgba(248, 250, 253, 0.56);
  --sidebar-bg: rgba(255, 255, 255, 0.28);
  --surface-1: rgba(255, 255, 255, 0.44);
  --surface-2: rgba(255, 255, 255, 0.68);
  --surface-hover: rgba(255, 255, 255, 0.56);
  --dock-bg: rgba(255, 255, 255, 0.64);
  --dock-border: rgba(255, 255, 255, 0.84);
  --divider: rgba(15, 23, 42, 0.075);
  --text-primary: rgba(18, 23, 34, 0.94);
  --text-secondary: rgba(18, 23, 34, 0.56);
  --text-muted: rgba(18, 23, 34, 0.38);
  --pill-bg: rgba(15, 23, 42, 0.06);
  --pill-active-bg: rgba(18, 23, 34, 0.90);
  --pill-active-text: #f8fafc;
  --accent-btn-bg: rgba(18, 23, 34, 0.92);
  --accent-btn-text: #ffffff;
  --overlay-bg: rgba(246, 248, 252, 0.78);
  --modal-bg: rgba(255, 255, 255, 0.82);
}

.app-drag { -webkit-app-region: drag; }
.app-no-drag { -webkit-app-region: no-drag; }

.acrylic-noise {
  background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.032'/%3E%3C/svg%3E");
}

.thin-scroll::-webkit-scrollbar { width: 5px; height: 5px; }
.thin-scroll::-webkit-scrollbar-track { background: transparent; }
.thin-scroll::-webkit-scrollbar-thumb { background: var(--divider); border-radius: 99px; }

input[type="range"].acrylic-range {
  -webkit-appearance: none;
  appearance: none;
  background: transparent;
  cursor: pointer;
}
input[type="range"].acrylic-range::-webkit-slider-runnable-track {
  height: 3px;
  border-radius: 99px;
  background: var(--divider);
}
input[type="range"].acrylic-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 10px;
  height: 10px;
  margin-top: -3.5px;
  border-radius: 999px;
  background: var(--text-primary);
  opacity: 0;
  transition: opacity 0.15s ease;
}
.range-group:hover input[type="range"].acrylic-range::-webkit-slider-thumb {
  opacity: 1;
}

.tabular-nums { font-variant-numeric: tabular-nums; }
```

- [ ] **Step 2: 创建全部 10 个核心组件与 `App.tsx` / `main.tsx`**

按设计规范依次实现：
- `src/renderer/components/TitleBar.tsx`：极简 `浅璃 · GLAZE` 标识 + 暗夜/冰透切换按钮 + Win11 最小化/最大化/隐藏托盘关闭按钮。
- `src/renderer/components/Sidebar.tsx`：聚合搜索触发按钮（`Ctrl+K` 快捷键）、网易云 & 汽水双账号状态卡片、按平台分组的歌单列表（含“我喜欢”置顶）。
- `src/renderer/components/TrackRow.tsx`：无边框极简曲目行（来源微徽章 `网易云`/`汽水`、`试听` 标签、当前播放动效、悬浮 `+` 加入混排队列）。
- `src/renderer/components/PlaylistView.tsx`：歌单大封面头图、“播放全部”与“随机混排”按钮、空登录引导页与曲目列表。
- `src/renderer/components/SearchView.tsx`：聚合搜索框（支持回车/粘贴分享链接直达识别横幅）、来源筛选胶囊（全部双平台/仅网易云/仅汽水音乐）与结果列表。
- `src/renderer/components/FloatingDock.tsx`：底部 `16px` 悬浮圆角亚克力播控胶囊（点击封面展开沉浸歌词、播控/循环/进度拖动、音量、混排队列抽屉入口）。
- `src/renderer/components/QueueDrawer.tsx`：右侧磨砂滑出双平台混排队列抽屉（点击切歌、单条移除、一键清空）。
- `src/renderer/components/ImmersiveLyrics.tsx`：全屏封面流光弥散覆盖层 + 左侧大封面与极简播控 + 右侧自动居中滚动同步歌词（利用 `findActiveLyricIndex` 高亮当前行、轻柔虚化非当前行、原文+译文双行展示、点击任意歌词行调用 `seek` 跳转）。
- `src/renderer/components/AuthModal.tsx`：网易云实时二维码扫码弹窗（2s 轮询与过期刷新）+ 汽水官方隔离窗口授权入口 + 双平台手动 Cookie 粘贴兜底表单。
- `src/renderer/components/ToastBanner.tsx`：顶部非阻塞毛玻璃 Toast 与单平台登录失效重登提醒条。
- `src/renderer/App.tsx` 与 `src/renderer/main.tsx`：组装主布局，初始化 `authStore` / `playerStore` / `libraryStore`，绑定 `Ctrl+K`、全局媒体键 IPC 与 `onAuthUpdated` 事件监听。

- [ ] **Step 3: 执行全量类型检查、自动化测试与生产构建**

Run:
```powershell
npm run typecheck; if ($LASTEXITCODE -eq 0) { npm run test }; if ($LASTEXITCODE -eq 0) { npm run build }
```
Expected: `typecheck` 0 errors，`vitest run` 全部测试 PASS，`electron-vite build` 成功产出 `out/main`、`out/preload`、`out/renderer`。

- [ ] **Step 4: Windows 11 实机启动冒烟验证**

Run: 启动构建后的 Electron 应用（`npx electron .` 短时启动验证无主进程异常与窗口成功渲染，确认后正常关闭）。
Expected: 进程无未捕获异常、主窗口正常渲染、本地代理与 IPC 就绪。

- [ ] **Step 5: 提交 Task 8**

```powershell
git add src/renderer/
git commit -m "feat: 实现浅璃简约亚克力深浅双模界面与沉浸歌词体验"
```

---

## 自检核对清单（Spec Coverage）
- [x] Win11 原生 `backgroundMaterial: 'acrylic'` + `titleBarStyle: 'hidden'` + 深/浅双模同步 `nativeTheme.themeSource`（Task 6, 8）
- [x] 网易云扫码登录 + Cookie 兜底 + `safeStorage` 加密 + 歌单/搜索/分享链/音频/双语歌词（Task 3, 4, 8）
- [x] 汽水 `persist:qishui` 官方登录窗 + Cookie 兜底 + 隐式签名桥（5 分钟空闲回收）+ H5 `seo_track` 双层降级 + 短链 302 解析（Task 5, 8）
- [x] 本地 `127.0.0.1:0` 令牌化 HTTP Range 音频代理 + 单测覆盖（Task 3）
- [x] 混排播放队列、顺序/随机/单曲循环、失效链接 1 次自愈、连续 3 次失败熔断、SMTC 与系统托盘/全局媒体键、本地状态持久化（Task 6, 7）
- [x] 零占位符、全部任务带清晰接口契约与独立验证命令
