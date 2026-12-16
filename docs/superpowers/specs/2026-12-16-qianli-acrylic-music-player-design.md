# 浅璃（Glaze）— 简约亚克力双平台音乐播放器设计规范

> 文档日期：2026-12-16  
> 目标平台：Windows 11（已验证本机 Build 26300 原生支持 Electron DWM Acrylic）  
> 核心定位：一款极致简约、真实系统级亚克力磨砂质感的 Windows 桌面音乐播放器，统一接入**网易云音乐**与**汽水音乐**账号歌单、聚合搜索、混排队列与沉浸同步歌词。

---

## 1. 产品目标与范围边界

### 1.1 纳入范围（v1 核心能力）
1. **Windows 11 原生亚克力单窗口应用**：
   - 系统级窗口亚克力穿透桌面背景，支持**暗夜磨砂（默认）**与**浅色冰透**一键切换，联动封面主色柔和氛围微光。
   - 极简双栏主界面 + 底部悬浮亚克力播控条 + 侧滑混排队列抽屉 + 全屏沉浸流光歌词页。
2. **网易云音乐完整接入**：
   - 应用内二维码扫码登录（附手动 Cookie 粘贴兜底），凭证经 Windows `safeStorage`（DPAPI）加密保存。
   - 同步“我喜欢的音乐”及自建/收藏歌单、曲目搜索、分享链接直达解析、高音质优先/自动降级播放、试听片段识别、原文与译文同步歌词。
3. **汽水音乐完整接入**：
   - 通过 Electron 隔离会话（`partition: 'persist:qishui'`）拉起官方登录窗口完成授权（附手动 Cookie 粘贴兜底），全程不触碰明文密码。
   - 同步“我喜欢”与歌单、曲目搜索、分享链接直达解析；播放流采用“官方登录会话 + 隐藏渲染签名桥为主、H5 公开接口（`seo_track`）为兜底”的双层降级策略。
4. **双平台统一播放与桌面联动**：
   - 网易云与汽水曲目共享统一播放队列，无缝混排连播；支持顺序循环、随机播放、单曲循环。
   - 本地 `127.0.0.1` 音频流代理（解决防盗链 `Referer`/跨域，完整支持 `Range` 拖动）。
   - 集成 Windows 11 系统媒体控台（SMTC / `MediaSession`）、全局媒体快捷键、系统托盘与本地轻量状态记忆（队列/循环模式/音量/主题）。

### 1.2 明确排除（YAGNI 边界）
- 不构建独立透明桌面悬浮歌词窗或独立桌面迷你条（保持单窗口极简架构）。
- 不做本地磁盘音乐扫描或跨平台持久化自建本地歌单（混排集中在当前播放队列）。
- 不包含评论区、动态、私信、MV 视频播放与批量离线下载器。

---

## 2. 技术栈与工程结构

### 2.1 技术选型
- **桌面壳与构建**：`Electron`（支持原生 `backgroundMaterial: 'acrylic'`）+ `electron-vite` + `TypeScript`
- **前端界面与状态**：`React 19` + `Tailwind CSS` + `Zustand` + `lucide-react`
- **网易云音源模块**：`@neteasecloudmusicapienhanced/api`（在 Electron 主进程内以模块方式直接调用）
- **汽水音源模块**：自研隔离适配器（主进程 `net.fetch` + Electron `persist:qishui` 会话 Cookie + 按需隐藏签名桥窗口）
- **测试工具**：`Vitest`

### 2.2 目录与模块隔离

```text
d:\播放器\
├── docs/superpowers/specs/
│   └── 2026-12-16-qianli-acrylic-music-player-design.md
├── electron.vite.config.ts
├── package.json
├── src/
│   ├── shared/                           # 零运行环境依赖的共享契约与纯函数
│   │   ├── types.ts                      # 统一实体类型与错误码
│   │   ├── ipc-channels.ts               # 强类型 IPC 通道常量与签名
│   │   ├── lyrics.ts                     # LRC / 译文歌词解析与二分时间定位
│   │   └── share-url.ts                  # 网易云/汽水分享链接识别与 ID 提取
│   ├── main/                             # Electron 主进程
│   │   ├── index.ts                      # 应用启动、单实例锁、生命周期编排
│   │   ├── window/
│   │   │   ├── main-window.ts            # Win11 Acrylic 主窗口、主题同步、窗口控制
│   │   │   └── tray-and-shortcuts.ts     # 系统托盘与全局媒体键
│   │   ├── storage/
│   │   │   ├── credential-store.ts       # safeStorage 加密读写双平台 Cookie
│   │   │   └── state-store.ts            # 播放队列/音量/主题/模式持久化
│   │   ├── proxy/
│   │   │   └── audio-proxy.ts            # 127.0.0.1 临时令牌音频代理（支持 Range）
│   │   ├── providers/
│   │   │   ├── provider.interface.ts     # 统一 MusicProvider 接口定义
│   │   │   ├── registry.ts               # 双平台注册、聚合搜索与分享链分发
│   │   │   ├── netease/
│   │   │   │   ├── netease-provider.ts   # 网易云接口调用、扫码登录与错误映射
│   │   │   │   └── netease-mapper.ts     # 网易云原始结构 → Unified 模型纯函数
│   │   │   └── qishui/
│   │   │       ├── qishui-provider.ts    # 汽水接口调用、双层流降级与登录协调
│   │   │       ├── qishui-session.ts     # persist:qishui 官方登录窗与隐藏签名桥
│   │   │       └── qishui-mapper.ts      # 汽水原始结构 → Unified 模型纯函数
│   │   └── ipc/
│   │       └── register-handlers.ts      # IPC 注册与统一 Result<T> 包装
│   ├── preload/
│   │   └── index.ts                      # contextIsolation 安全桥（window.qianliAPI）
│   └── renderer/                         # React UI 与音频播控层
│       ├── audio/
│       │   ├── audio-engine.ts           # HTMLAudioElement 单例 + 失效自愈 + MediaSession
│       │   └── cover-palette.ts          # Canvas 低饱和封面主色提取（驱动氛围微光）
│       ├── stores/
│       │   ├── auth-store.ts             # 双平台登录状态与账号信息
│       │   ├── library-store.ts          # 双平台歌单列表、歌单曲目缓存、搜索状态
│       │   ├── player-store.ts           # 混排队列状态机、播放进度、歌词与容错熔断
│       │   └── ui-store.ts               # 主题（dark/light）、当前视图、抽屉/歌词浮层/Toast
│       ├── components/
│       │   ├── TitleBar.tsx              # 自定义极简标题栏与窗口控制
│       │   ├── Sidebar.tsx               # 搜索入口、账号卡片、双平台歌单导航
│       │   ├── PlaylistView.tsx          # 歌单头部与极简曲目列表
│       │   ├── SearchView.tsx            # 聚合搜索框、分享链识别横幅、来源筛选与结果表
│       │   ├── FloatingDock.tsx          # 底部悬浮亚克力播控条
│       │   ├── QueueDrawer.tsx           # 右侧滑出双平台混排队列抽屉
│       │   ├── ImmersiveLyrics.tsx       # 全屏封面流光与可点击同步歌词覆盖层
│       │   ├── AuthModal.tsx             # 网易云扫码 + 汽水官方授权窗口 / Cookie 导入弹窗
│       │   └── ToastBanner.tsx           # 非阻塞毛玻璃提示与单平台过期提醒条
│       └── styles/
│           └── acrylic.css               # 深/浅双模亚克力 Design Tokens、微噪点与过渡动画
└── tests/                                # Vitest 单元与代理集成测试
```

---

## 3. 核心数据契约与接口边界

### 3.1 统一领域模型（`src/shared/types.ts`）

```ts
export type ProviderId = 'netease' | 'qishui';

export interface UnifiedTrack {
  uid: string;                // `${provider}:${trackId}`
  id: string;
  provider: ProviderId;
  title: string;
  artists: string[];
  album: string;
  coverUrl: string;
  durationMs: number;
  isPreviewOnly?: boolean;    // 仅支持 VIP 试听片段时为 true
  playable: boolean;          // 已知无版权/不可播时为 false
}

export interface UnifiedPlaylist {
  uid: string;                // `${provider}:${playlistId}`
  id: string;
  provider: ProviderId;
  name: string;
  description: string;
  coverUrl: string;
  trackCount: number;
  isLiked?: boolean;          // 标记“我喜欢的音乐”/“我喜欢”
}

export interface LyricLine {
  timeMs: number;
  text: string;
  translation?: string;
}

export interface StreamResolution {
  streamUrl: string;          // 经本地代理包装后的 http://127.0.0.1:<port>/stream/<token>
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

export interface AppResult<T> {
  ok: boolean;
  data?: T;
  error?: {
    code: ProviderErrorCode;
    message: string;
    provider?: ProviderId;
  };
}
```

### 3.2 统一音源适配器契约（`MusicProvider`）

网易云与汽水适配器必须实现完全一致的异步接口，渲染层禁止出现任何平台专属字段判断：

- `getAuthStatus(): Promise<AuthStatus>`
- `logout(): Promise<void>`
- `setManualCookie(cookie: string): Promise<AuthStatus>`
- `getUserPlaylists(): Promise<UnifiedPlaylist[]>`
- `getPlaylistTracks(playlistId: string, limit?: number, offset?: number): Promise<UnifiedTrack[]>`
- `searchTracks(keyword: string, limit?: number, offset?: number): Promise<UnifiedTrack[]>`
- `resolveShareUrl(url: string): Promise<{ track?: UnifiedTrack; playlist?: UnifiedPlaylist }>`
- `resolveRawStream(trackId: string): Promise<{ url: string; headers?: Record<string, string>; isPreviewOnly: boolean; bitrate?: number }>`
- `getLyrics(trackId: string): Promise<LyricLine[]>`

---

## 4. 双平台接入与核心数据流

### 4.1 网易云音乐（`NeteaseProvider`）
- **扫码登录流**：`login_qr_key` 获取 key → `login_qr_create` 生成 base64 二维码返回前端 → 前端每 2 秒轮询 `login_qr_check`（状态码 800 过期 / 801 等待 / 802 待确认 / 803 成功）→ 成功时通过 `credential-store` 加密落盘 Cookie，并立刻拉取账号与歌单。
- **数据接口**：
  - 账号与歌单：`user_account` + `user_playlist`（首项自动标识 `isLiked: true`）；
  - 歌单曲目：`playlist_track_all`（分页拉取，单页默认 100 首）；
  - 聚合搜索：`cloudsearch`（`type: 1` 单曲）；
  - 音频流：`song_url_v1`（优先 `level: 'exhigh'`，无可用地址时降级 `'standard'`；若返回 `freeTrialInfo` 则标记 `isPreviewOnly: true`）；
  - 歌词：`lyric`（合并 `lrc.lyric` 与 `tlyric.lyric` 翻译行）。

### 4.2 汽水音乐（`QishuiProvider` + `QishuiSession`）
- **官方隔离登录流**：
  - 打开绑定 `partition: 'persist:qishui'` 的子 `BrowserWindow` 加载汽水音乐官方网页登录页；
  - 监听 `session.cookies.on('changed')` 检测关键鉴权 Cookie 写入且可成功拉取用户信息后，自动关闭登录窗、备份加密 Cookie 快照并通知渲染层刷新状态；
  - 同时支持在登录弹窗内手动粘贴 Cookie（直接写入 `persist:qishui` 会话与加密存储）作为兜底。
- **接口与隐式签名桥**：
  - 常规读取通过绑定 `persist:qishui` 会话的 `session.fetch` 调用汽水 Web/Luna 接口（搜索 `search/track`、歌单与收藏列表、歌单详情 `playlist/detail`、曲目详情）；
  - 当接口返回风控拦截或缺少动态签名参数（如 `msToken` / `a_bogus`）时，惰性创建隐藏的 `BrowserWindow`（同 `persist:qishui` 分区、`show: false`，空闲 5 分钟自动销毁以节约内存），在官方网页上下文内代理执行对应请求；
  - **播放流双层降级**：优先使用已登录会话/签名桥获取完整音频流与歌词；若未登录或签名桥不可用，则自动回退到 `https://beta-luna.douyin.com/luna/h5/seo_track?track_id=<id>&device_platform=web` 提取免费全曲或 30–60 秒试听流与 LRC 歌词。
- **分享链接直达**：识别 `qishui.douyin.com/s/...` 短链（主进程跟随 302 跳转提取 `track_id` / `playlist_id`）及 `music.douyin.com/qishui/share/...`，在搜索框粘贴即可直达播放。

### 4.3 本地音频流代理（`AudioProxy`）
- 主进程启动时在 `127.0.0.1` 监听随机空闲端口（`port: 0`），不对外网开放。
- 主进程解析出真实 CDN 音频 URL 与所需请求头（如 `Referer`、`User-Agent`）后，生成一次性随机高熵 `token` 存入内存表（TTL 30 分钟），仅将 `http://127.0.0.1:<port>/stream/<token>` 返回给渲染进程。
- 收到 `<audio>` 请求时，透传客户端 `Range` 头向上游发起流式管道转发，完整返回 `206 Partial Content`、`Content-Range`、`Content-Length`、`Content-Type`，确保任意进度拖动秒响应；未知或过期 token 返回 `404`，杜绝任意 URL 代理（SSRF）。

### 4.4 播放状态机与系统联动
- **混排队列**：`playerStore` 维护 `queue: UnifiedTrack[]`、`currentIndex`、`playMode: 'list' | 'shuffle' | 'repeat-one'`、`volume`、`consecutiveFailCount`。
- **切歌流程**：设置当前曲目 → 并行调用 `qianliAPI.getStream(provider, id)` 与 `qianliAPI.getLyrics(provider, id)`（带请求序号防竞态丢弃过期响应）→ `AudioEngine` 加载本地代理地址播放 → `cover-palette` 提取封面低饱和主色更新氛围光晕 → 更新 `navigator.mediaSession.metadata` 与托盘提示。
- **状态持久化**：队列、索引、循环模式、音量与主题防抖（500ms）写入 `userData/state.json`，下次启动自动恢复上次位置（暂停态）。

---

## 5. 错误处理与容错矩阵

| 场景 | 错误码 | 用户体验与恢复动作 |
| :--- | :--- | :--- |
| 曲目为 VIP 试听片段 | `VIP_PREVIEW_ONLY`（软标记） | 正常播放试听流，播控条与列表显示极简 `试听` 徽章 |
| 无版权 / 灰色曲目 | `UNAVAILABLE_TRACK` | 顶部轻量毛玻璃 Toast 提示原因，并自动切下一首；连续失败达 3 首触发熔断停止播放 |
| 暂停过久 CDN 链接过期 | 音频元素 `MEDIA_ERR_SRC_NOT_SUPPORTED` / `MEDIA_ERR_NETWORK` | `AudioEngine` 自动静默重新向主进程换取 1 次新流地址，并恢复至原播放秒数；再次失败再提示 |
| 单平台登录失效 | `AUTH_EXPIRED` | 仅该平台顶部展示非阻塞重登提示条，不影响另一平台歌单与当前播放队列 |
| 平台风控限流 | `RATE_LIMITED` | Toast 提示稍后重试，自动退避不反复轰炸上游 |
| 网络中断或超时（10s） | `NETWORK_ERROR` | Toast 提示检查网络并保留当前界面缓存 |

---

## 6. 简约亚克力视觉系统与界面规范

### 6.1 Windows 11 主窗口配置
- `BrowserWindow` 参数：`width: 1140, height: 720, minWidth: 960, minHeight: 640, backgroundColor: '#00000000', backgroundMaterial: 'acrylic', titleBarStyle: 'hidden', show: false`（`ready-to-show` 后显示避免白屏闪烁）。
- 切换主题时同步设置 `nativeTheme.themeSource = theme` 并触发渲染层 `data-theme="dark" | "light"`，保持系统原生圆角、阴影、Snap Layouts 与真实亚克力穿透。
- 顶部 `44px` 自定义标题栏：左侧 `浅璃 · GLAZE` 极简标识（`-webkit-app-region: drag`），右侧主题切换按钮 + 极简 Win11 风格最小化/最大化/关闭按钮（`-webkit-app-region: no-drag`）。

### 6.2 深 / 浅双模亚克力 Tokens

| Token | 暗夜磨砂（默认 `dark`） | 浅色冰透（`light`） |
| :--- | :--- | :--- |
| 窗口底色层 `--win-bg` | `rgba(16, 19, 27, 0.54)` | `rgba(248, 250, 253, 0.56)` |
| 侧边栏 `--sidebar-bg` | `rgba(255, 255, 255, 0.035)` | `rgba(255, 255, 255, 0.28)` |
| 浮层卡片 `--surface-1` | `rgba(255, 255, 255, 0.055)` | `rgba(255, 255, 255, 0.44)` |
| 悬浮播控条 `--dock-bg` | `rgba(22, 26, 36, 0.62)` + `blur(32px)` | `rgba(255, 255, 255, 0.62)` + `blur(32px)` |
| 玻璃高光描边 `--border` | `rgba(255, 255, 255, 0.10)` | `rgba(255, 255, 255, 0.78)` / 内分隔 `rgba(15, 23, 42, 0.075)` |
| 主文字 `--text-primary` | `rgba(247, 249, 252, 0.96)` | `rgba(18, 23, 34, 0.94)` |
| 次文字 `--text-secondary` | `rgba(235, 240, 248, 0.60)` | `rgba(18, 23, 34, 0.56)` |

- 全局叠加一层 `opacity: 0.03` 的细粒度 SVG 分形噪点增强物理磨砂质感并消除梯度色带；数字时间统一使用 `tabular-nums`；来源微徽章克制区分为网易云（柔和玫红 `云`）与汽水（柔和青蓝 `汽`）。

### 6.3 四大界面视图
1. **左侧极简导航栏（232px）**：聚合搜索快捷入口（`Ctrl+K`）、网易云/汽水账号连接状态卡、双平台分组歌单树（我喜欢置顶）。
2. **主内容区（歌单详情 / 聚合搜索）**：大留白头部 + 无边框极简曲目列表；搜索页支持双平台并行查询、胶囊来源过滤（全部/网易云/汽水）与粘贴分享链自动识别直达条。
3. **底部悬浮亚克力播控条 + 混排队列抽屉**：距底部 `16px` 悬浮圆角胶囊，左封面可点击进入沉浸歌词页，中播控与细线进度条，右音量与混排队列侧滑抽屉开关。
4. **全屏沉浸歌词页**：铺满主窗口的磨砂弥散覆盖层，封面主色双光晕缓慢呼吸，左大封面与极简播控，右大字号同步滚动歌词（当前行高亮锐利、非当前行轻柔虚化、支持原文+翻译双行及点击任意行跳转进度）。

---

## 7. 测试与验收策略

### 7.1 自动化测试（Vitest）
- `tests/lyrics.test.ts`：标准 LRC、多时间戳合并行、双语翻译对齐、空行/异常时间标签容错、二分查找当前行索引。
- `tests/share-url.test.ts`：网易云/汽水单曲与歌单链接、短链模式识别与普通搜索词区分。
- `tests/mappers.test.ts`：网易云与汽水原始 JSON（含缺失封面、多歌手、试听字段、无版权标记）→ `UnifiedTrack` / `UnifiedPlaylist` 标准化映射。
- `tests/player-store.test.ts`：双平台混排队列入队/移除、顺序/随机/单曲循环切歌、连续播放失败 3 次熔断机制。
- `tests/audio-proxy.test.ts`：本地代理起停、有效 token 流式转发与 `Range: bytes=0-15` 返回 `206`、无效/过期 token 返回 `404`。

### 7.2 构建与实机冒烟验收
1. 运行 `npm run typecheck`、`npm run test`、`npm run build` 全部通过且零报错。
2. 在 Windows 11 本机启动打包/开发态 Electron 窗口，逐项核验：
   - 系统级亚克力毛玻璃穿透桌面背景与深/浅双模一键切换；
   - 网易云扫码登录弹窗二维码正常生成与状态轮询；
   - 汽水官方登录窗口正常以 `persist:qishui` 独立会话拉起；
   - 搜索、歌单加载、音频播放进度拖动（本地代理 `Range`）、沉浸歌词同步滚动及系统托盘/媒体键响应正常。
