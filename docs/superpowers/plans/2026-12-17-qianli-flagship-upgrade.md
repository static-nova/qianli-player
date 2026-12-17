# 浅璃（Glaze）旗舰级桌面音乐播放器全量升级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按第一、第二、第三优先级系统补齐浅璃（Glaze）相对主流桌面音乐播放器的全部核心能力缺口，将其从轻听歌工具升级为功能完备的旗舰级网易云+本地音乐桌面客户端。

**Architecture:** 延续现有 Electron 主进程（Provider / 本地代理与缓存 / 窗口与托盘 / 加密与状态存储）+ Sandbox Preload + React 19 / Zustand 5 渲染架构。所有在线与本地音频统一经 `AudioProxyServer`（`127.0.0.1` 随机端口 + Range + 限时令牌）进入单一 Web Audio 双音轨管线，天然复用智能过渡、10 段 EQ、响度归一化与 SMTC；桌面悬浮歌词复用现有 `index.html` 的 `#/desktop-lyrics` 路由启动第二个 `sandbox: true` 透明置顶窗，不额外引入构建入口与安全面。

**Tech Stack:** Electron 45、React 19、TypeScript 5.8（strict）、Vite 8（`electron-vite` 6）、Tailwind CSS 4、Zustand 5、Vitest 5、`@neteasecloudmusicapienhanced/api@4.42.0`、`electron-builder@26.18.0`、`electron-updater`（仅 Task 10 按需引入）。

**Baseline:** 当前工作区已收敛为「网易云单平台」并完成安全红队全量修复（8/8 测试文件 83/83 通过、`typecheck` 与 `build` 均 0 错误）。

## Global Constraints
- 保持单平台在线源为 `netease`，新增本地曲库作为 `provider: 'local'`（扩展 `ProviderId = 'netease' | 'local'` 时，所有网易云专属操作须显式守卫 `provider === 'netease'`，绝不把 `'local'` 传入网易云接口或 `ProviderRegistry`）。
- 严格遵守现有 Electron 安全基线：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、所有新增 IPC 必须通过 `assertAuthorizedSender` + 运行时参数校验、本地文件仅允许访问用户已授权扫描目录内的音频文件（严防任意路径读取）。
- 所有新增 UI 必须同时适配深/浅双主题与 Win11 `acrylic`/`mica`/`tabbed`/`solid` 材质，并保持 `960×640` 最小窗口不裁切。
- 严禁触碰用户未跟踪文件 `resources/qianli.ico`。
- 每个 Task 结束必须确保 `npm run typecheck`、`npm run test` 全绿。

## Review Focus
1. **输入框内按快捷键误触发播控**：在搜索框、歌单内筛选框、新建/重命名歌单弹窗或手动 Cookie 输入框中输入空格/方向键/`M`/`L` 时，绝不能触发播放/暂停、切歌或打开歌词页（归属 Task 2 单元测试）。
2. **随机模式连续点「上一首」与队列变动**：在 `shuffle` 模式下连续点「上一首」应精确按已播历史栈回溯，删除历史中某首曲目或切回顺序播放后不得越界或死循环（归属 Task 1 单元测试）。
3. **音频磁盘缓存遇到中断/Range 请求损坏文件**：网络中途断开或 `206` 分片请求绝不能把不完整字节写入正式缓存键，否则后续播放会永久截断报错；必须仅完整响应通过 `.tmp` 原子落盘且按 LRU 严格控容（归属 Task 7 单元测试）。
4. **本地音频文件代理路径穿越防护**：本地曲库注册与代理读取必须拒绝符号链接逃逸或未授权目录路径，避免渲染层凭 IPC 任意读取系统文件（归属 Task 9 单元测试）。
5. **桌面悬浮歌词窗生命周期与鼠标穿透**：主窗口关闭/退出时悬浮歌词窗必须同步销毁不留孤儿进程；开启鼠标穿透锁定后仍可通过主窗口底栏/托盘/热键随时解锁或关闭（归属 Task 6 单元测试）。

---

## 第一阶段（第一优先级）：高频日常交互、真随机队列与搜索升级

### Task 1: 真·Shuffle 洗牌队列、播放历史栈、「下一首播放」与动态托盘

**Files:**
- Modify: `src/shared/ipc-channels.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/main/window/tray-and-shortcuts.ts`
- Modify: `src/main/ipc/register-handlers.ts`
- Modify: `src/main/index.ts`
- Modify: `src/renderer/stores/queue-logic.ts`
- Modify: `src/renderer/stores/player-store.ts`
- Modify: `tests/player-store.test.ts`
- Modify: `tests/storage-and-ipc.test.ts`

**Interfaces:**
- Produces in `queue-logic.ts`:
  - `buildShuffledOrder(length: number, anchorIndex: number, rand?: () => number): number[]`
  - `insertTrackNext(queue: UnifiedTrack[], currentIndex: number, track: UnifiedTrack): { queue: UnifiedTrack[]; currentIndex: number }`
  - `reorderQueue(queue: UnifiedTrack[], currentIndex: number, fromIndex: number, toIndex: number): { queue: UnifiedTrack[]; currentIndex: number }`
- Produces in `player-store.ts`:
  - `playNextInQueue(track: UnifiedTrack): void`
  - `reorderQueueItem(fromIndex: number, toIndex: number): void`
  - `shuffleOrder: number[]`, `playHistory: string[]`（记录已播 `uid` 栈，上限 100）
- Produces in `QianliAPI`:
  - `updateTrayPlaybackState(payload: { title: string; artist: string; isPlaying: boolean; isLiked: boolean } | null): void`
  - `MediaAction` 扩展 `'toggle-like'`

- [ ] **Step 1: 为真·Shuffle、历史回溯、插队下一首与拖拽重排编写失败单测**
  在 `tests/player-store.test.ts` 新增断言：`shuffle` 下遍历完整队列不重复、连续 `prevTrack()` 按已播顺序回溯、删除已播曲目不越界、`insertTrackNext` 正确将曲目插入 `currentIndex + 1`（已存在时移位不重复）、`reorderQueue` 保持当前曲目索引同步。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/player-store.test.ts`
  Expected: FAIL（新导出函数与方法未定义）。
- [ ] **Step 3: 实现洗牌序列、历史栈、插队与重排逻辑**
  在 `src/renderer/stores/queue-logic.ts` 实现 Fisher-Yates 洗牌、`insertTrackNext`、`reorderQueue`；在 `src/renderer/stores/player-store.ts` 接入 `shuffleOrder`/`playHistory`、`playNextInQueue`、`reorderQueueItem`，并在切歌/播放态/喜欢态变更时节流同步托盘状态。
- [ ] **Step 4: 实现动态托盘 Tooltip 与菜单联动**
  在 `src/main/window/tray-and-shortcuts.ts` 暴露 `updateTrayState(tray, payload)`：动态更新 `tray.setToolTip("${title} - ${artist}")` 与上下文菜单（首行显示当前曲名、动态「暂停 / 播放」、「喜欢 / 取消喜欢当前歌曲」）；经 `IPC_CHANNELS.TRAY_UPDATE_STATE` 接入 `register-handlers.ts`、`preload/index.ts` 与 `App.tsx`。
- [ ] **Step 5: 运行全量测试与类型检查**
  Run: `npm run typecheck; npx vitest run tests/player-store.test.ts tests/storage-and-ipc.test.ts`
  Expected: PASS。

---

### Task 2: 完整快捷键体系、全局右键菜单、歌单全量搜歌排序与虚拟化队列抽屉

**Files:**
- Create: `src/renderer/components/TrackContextMenu.tsx`
- Create: `src/renderer/utils/keyboard-shortcuts.ts`
- Modify: `src/renderer/App.tsx`
- Modify: `src/renderer/components/TrackRow.tsx`
- Modify: `src/renderer/components/VirtualTrackList.tsx`
- Modify: `src/renderer/components/PlaylistView.tsx`
- Modify: `src/renderer/components/DailyView.tsx`
- Modify: `src/renderer/components/SearchView.tsx`
- Modify: `src/renderer/components/QueueDrawer.tsx`
- Modify: `src/renderer/components/SettingsModal.tsx`
- Modify: `src/shared/types.ts`（`AppSettings.globalMediaShortcuts?: boolean`）
- Modify: `src/shared/settings.ts`
- Modify: `src/main/window/tray-and-shortcuts.ts`（可选全局热键注册，默认关闭）
- Test: `tests/keyboard-shortcuts.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `playNextInQueue`、`reorderQueueItem`。
- Produces:
  - `isEditableEventTarget(target: EventTarget | null): boolean` 与 `resolveAppShortcutAction(e: KeyboardEvent): AppShortcutAction | null`（`keyboard-shortcuts.ts`）
  - `<TrackContextMenu />`（支持：立即播放、下一首播放、加入队尾、喜欢/取消喜欢、收藏到歌单、查看歌手、查看专辑、复制歌名、复制网易云链接；若在自建歌单内额外支持「从歌单移除」）

- [ ] **Step 1: 为快捷键映射与输入框防误触编写失败单测**
  在 `tests/keyboard-shortcuts.test.ts` 断言：`Space` / `ArrowLeft` / `ArrowRight` / `ArrowUp` / `ArrowDown` / `KeyM` / `KeyL` / `Ctrl+K` / `Escape` 正确映射；当 `target` 为 `INPUT`/`TEXTAREA`/`SELECT`/`isContentEditable` 时除 `Escape` 与 `Ctrl+K` 外全部忽略返回 `null`。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/keyboard-shortcuts.test.ts`
- [ ] **Step 3: 实现快捷键模块与可选全局媒体热键**
  在 `src/renderer/utils/keyboard-shortcuts.ts` 与 `App.tsx` 接入全套应用内快捷键（含 5s 快进/快退、5% 音量增减、静音切换、歌词开关）；在 `SettingsModal`「窗口」Tab 增加「启用后台全局媒体快捷键（默认关闭）」开关并同步到主进程按需注册/注销 `globalShortcut`。
- [ ] **Step 4: 实现 `TrackContextMenu`、升级 `TrackRow` 与所有歌单内搜索排序**
  1. 在 `TrackRow.tsx` 展示红心状态（hover 或已喜欢常显）、收藏按钮及 `onContextMenu` 回调。
  2. 在 `PlaylistView.tsx` 移除 `isLikedPlaylist` 限制，使**全部歌单**均支持歌单内实时搜索与排序（默认 / 歌名 / 歌手 / 时长），搜索时自动后台补全未加载分页。
  3. 在 `QueueDrawer.tsx` 复用虚拟化滚动展示封面与时长，并支持指针拖拽调序调用 `reorderQueueItem`。
- [ ] **Step 5: 验证测试与类型检查**
  Run: `npm run typecheck; npx vitest run tests/keyboard-shortcuts.test.ts tests/library-store.test.ts`
  Expected: PASS。

---

### Task 3: 搜索全面升级（多分类 Tab、分页、热搜、搜索历史与联想建议）

**Files:**
- Modify: `src/shared/types.ts`（新增 `SearchType = 'song' | 'playlist' | 'album' | 'artist'`、`UnifiedArtist`、`UnifiedAlbum`、`SearchPageResult`、`SearchSuggestResult`、`HotSearchItem`）
- Modify: `src/shared/ipc-channels.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/main/providers/netease/netease-mapper.ts`（`mapNeteaseTrack` 补齐 `artistIds?: string[]`、`albumId?: string`；新增 `mapNeteaseArtist`、`mapNeteaseAlbum`）
- Modify: `src/main/providers/netease/netease-provider.ts`（新增 `searchComposite`、`getSearchSuggestions`、`getHotSearches`）
- Modify: `src/main/ipc/register-handlers.ts`
- Modify: `src/renderer/stores/library-store.ts`（搜索 Tab 状态、分页 `loadMoreSearchResults`、本地 `localStorage` 搜索历史上限 12 条、200ms 防抖联想建议）
- Modify: `src/renderer/components/SearchView.tsx`
- Modify: `tests/netease-provider.test.ts`、`tests/netease-mapper.test.ts`、`tests/library-store.test.ts`

**Interfaces:**
- Produces:
  - `UnifiedTrack` 扩展 `artistIds?: string[]; albumId?: string;`
  - `QianliAPI.searchComposite(keyword: string, type: SearchType, limit?: number, offset?: number): Promise<AppResult<SearchPageResult>>`
  - `QianliAPI.getSearchSuggestions(keyword: string): Promise<AppResult<SearchSuggestResult>>`
  - `QianliAPI.getHotSearches(): Promise<AppResult<HotSearchItem[]>>`

- [ ] **Step 1: 为 Mapper 的 `artistIds`/`albumId` 与新搜索端点编写失败单测**
  在 `tests/netease-mapper.test.ts` 与 `tests/netease-provider.test.ts` 断言：`mapNeteaseTrack` 保留 `artistIds` 与 `albumId`；`searchComposite` 正确映射 `cloudsearch` 的 `type=1/10/100/1000` 与 `hasMore`；`getSearchSuggestions` 与 `getHotSearches` 正确清洗空字段。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/netease-mapper.test.ts tests/netease-provider.test.ts`
- [ ] **Step 3: 实现主进程搜索端点与 IPC 校验**
  在 `netease-provider.ts` 对接 `cloudsearch`（分页 + 4 分类）、`search_suggest`、`search_hot_detail`，并在 `register-handlers.ts` 对 `type`/`limit`/`offset`/`keyword` 做严格白名单与边界校验。
- [ ] **Step 4: 升级 `library-store.ts` 与 `SearchView.tsx`**
  空关键词态展示「搜索历史（支持单条删除/清空）」与「热搜榜」；输入态防抖弹出联想建议下拉；结果态提供「单曲 / 歌单 / 专辑 / 歌手」四分类 Tab 与滚动触底分页加载。
- [ ] **Step 5: 验证测试与类型检查**
  Run: `npm run typecheck; npx vitest run tests/netease-mapper.test.ts tests/netease-provider.test.ts tests/library-store.test.ts`
  Expected: PASS。

---

## 第二阶段（第二优先级）：曲库深度浏览、逐字与桌面歌词、磁盘缓存与音频进阶

### Task 4: 歌手页、专辑页、私人 FM、排行榜、网易云云盘与最近播放 / 听歌打卡

**Files:**
- Modify: `src/shared/types.ts`（新增 `ArtistDetailData`、`AlbumDetailData`、`ToplistItem`、`CloudTracksPage`）
- Modify: `src/shared/ipc-channels.ts`、`src/preload/index.ts`、`src/main/ipc/register-handlers.ts`
- Modify: `src/main/providers/netease/netease-provider.ts`（新增 `getArtistDetail`、`getAlbumDetail`、`getPersonalFm`、`trashPersonalFm`、`getToplists`、`getUserCloud`、`getRecentPlayed`、`scrobbleTrack`）
- Modify: `src/renderer/stores/ui-store.ts`（`ActiveView` 扩展 `'artist' | 'album' | 'fm' | 'toplist' | 'cloud' | 'recent'`，导航历史改为路由对象支持带参后退/前进）
- Modify: `src/renderer/stores/library-store.ts`、`src/renderer/stores/player-store.ts`（接入本地最近播放记录上限 100 + 播放满 30s/结束上报 `scrobbleTrack`）
- Create: `src/renderer/components/ArtistView.tsx`
- Create: `src/renderer/components/AlbumView.tsx`
- Create: `src/renderer/components/FmView.tsx`
- Create: `src/renderer/components/ToplistView.tsx`
- Create: `src/renderer/components/CloudView.tsx`
- Create: `src/renderer/components/RecentView.tsx`
- Modify: `src/renderer/components/Sidebar.tsx`、`src/renderer/App.tsx`、`src/renderer/components/TrackContextMenu.tsx`、`src/renderer/components/TrackRow.tsx`
- Modify: `tests/netease-provider.test.ts`、`tests/library-store.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `artistIds`/`albumId`、`UnifiedArtist`/`UnifiedAlbum`。
- Produces:
  - `useLibraryStore`: `openArtist(artistId: string)`, `openAlbum(albumId: string)`, `fetchPersonalFm()`, `trashFmTrack(trackId: string)`, `fetchToplists()`, `fetchUserCloud(offset?: number)`, `fetchRecentPlayed()`
  - `ActiveView`: `'home' | 'daily' | 'fm' | 'toplist' | 'cloud' | 'recent' | 'playlist' | 'artist' | 'album' | 'search'`

- [ ] **Step 1: 为新网易云端点与 `scrobble` 防重上报编写失败单测**
  在 `tests/netease-provider.test.ts` 覆盖 `getArtistDetail`（合并 `artist_detail` + `artist_top_song` + `artist_album`）、`getAlbumDetail`（`album`）、`getPersonalFm`/`trashPersonalFm`、`getToplists`（`toplist_detail`）、`getUserCloud`（`user_cloud` 映射为 `UnifiedTrack`）与 `scrobbleTrack`。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/netease-provider.test.ts`
- [ ] **Step 3: 实现主进程 Provider、IPC 通道与校验**
  在 `netease-provider.ts` 与 `register-handlers.ts` 完成全部只读/打卡端点并校验数字 ID 与登录态。
- [ ] **Step 4: 实现 6 个新视图与侧边栏导航入口**
  - `Sidebar.tsx` 精选分组：发现（主页、每日推荐、私人 FM、排行榜）+ 曲库（我喜欢的音乐、最近播放、音乐云盘、本地音乐入口预留给 Task 9）。
  - `ArtistView`（歌手简介、热门 50 首、专辑卡片网格）、`AlbumView`（专辑封面信息 + 全部曲目）、`FmView`（大封面沉浸私人漫游 + 喜欢 / 垃圾桶跳过 / 下一首，队列剩余 <=2 首自动续拉下一批）、`ToplistView`（官方榜预览前 3 首 + 全球榜网格，点击复用 `selectPlaylist` 打开完整榜单）、`CloudView`（云盘容量条 + 虚拟列表分页）、`RecentView`（结合本地最近播放与网易云 `record_recent_song`）。
  - 点击 `TrackRow`/底栏/歌词页/右键菜单中的歌手名或专辑名可直达 `ArtistView`/`AlbumView`。
- [ ] **Step 5: 验证测试与类型检查**
  Run: `npm run typecheck; npx vitest run tests/netease-provider.test.ts tests/library-store.test.ts`
  Expected: PASS。

---

### Task 5: 真·逐字歌词（`lyric_new` `yrc`）、歌词时间偏移与复制/导出 LRC

**Files:**
- Modify: `src/shared/types.ts`（`LyricWord { startMs: number; durationMs: number; text: string }`；`LyricLine` 扩展 `endMs?: number; words?: LyricWord[];`）
- Modify: `src/shared/lyrics.ts`（新增 `parseYrc`，更新 `parseLrc` 优先使用 `yrc` 并对齐 `tlyric`/`romalrc`，新增 `exportLinesToLrc(lines: LyricLine[]): string`）
- Modify: `src/main/providers/netease/netease-provider.ts`（`getLyrics` 优先调用 `lyric_new` 获取 `yrc.lyric` + `lrc.lyric` + `tlyric.lyric` + `romalrc.lyric`，失败自动回退旧 `lyric` 接口）
- Modify: `src/renderer/stores/player-store.ts`（新增 `lyricOffsetMs: number` 按曲目可调 ±5000ms，步进 500ms，支持重置）
- Modify: `src/renderer/components/ImmersiveLyrics.tsx`、`src/renderer/styles/acrylic.css`（实现基于 `words` 的逐字渐变扫色渲染、右下角增加歌词偏移微调 `-0.5s / 0 / +0.5s` 与复制/导出 LRC 按钮）
- Modify: `tests/lyrics.test.ts`、`tests/netease-provider.test.ts`

**Interfaces:**
- Produces:
  - `parseYrc(raw: string): LyricLine[]`
  - `parseLyricsBundle(payload: { yrc?: string; lrc?: string; tlyric?: string; romalrc?: string }): LyricLine[]`
  - `exportLinesToLrc(lines: LyricLine[]): string`

- [ ] **Step 1: 为 `parseYrc`、`parseLyricsBundle` 与 `exportLinesToLrc` 编写失败单测**
  在 `tests/lyrics.test.ts` 测试标准网易云 YRC 行 `[12000,3200](12000,400,0)你(12400,600,0)好` 正确拆出 `words` 与 `endMs`、JSON 元数据行过滤、`tlyric`/`romalrc` 双指针对齐、`yrc` 为空时无损回退 `lrc`、以及导出标准 `[mm:ss.xx]` LRC 文本。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/lyrics.test.ts`
- [ ] **Step 3: 实现 `yrc` 解析与 `lyric_new` 接入**
  更新 `src/shared/lyrics.ts` 与 `netease-provider.ts:getLyrics`。
- [ ] **Step 4: 在 `ImmersiveLyrics.tsx` 落地逐字扫色与偏移/复制导出**
  当激活行存在 `words` 时，由独立子组件仅对当前激活行订阅 `currentTimeMs` + `lyricOffsetMs`（绝不重新引入全树高频重渲染！），计算逐字填充进度 `background-clip: text` 实现丝滑卡拉 OK 扫色；提供 `-0.5s / +0.5s / 重置` 偏移微调和「复制歌词 / 导出 .lrc」。
- [ ] **Step 5: 验证测试与类型检查**
  Run: `npm run typecheck; npx vitest run tests/lyrics.test.ts tests/netease-provider.test.ts`
  Expected: PASS。

---

### Task 6: 桌面透明悬浮歌词窗口（置顶、鼠标穿透锁定与双向同步）

**Files:**
- Create: `src/main/window/desktop-lyrics-window.ts`
- Create: `src/renderer/components/DesktopLyricsApp.tsx`
- Modify: `src/shared/types.ts`（`DesktopLyricsPayload`、`DesktopLyricsSettings`：`desktopLyricsEnabled`、`desktopLyricsLocked`、`desktopLyricsFontSize`、`desktopLyricsOpacity`、`desktopLyricsBounds`）
- Modify: `src/shared/settings.ts`
- Modify: `src/shared/ipc-channels.ts`、`src/preload/index.ts`、`src/main/ipc/register-handlers.ts`、`src/main/index.ts`
- Modify: `src/main/window/tray-and-shortcuts.ts`（托盘菜单新增「显示/隐藏桌面歌词」「解锁桌面歌词」）
- Modify: `src/renderer/main.tsx`（根据 `window.location.hash === '#/desktop-lyrics'` 挂载 `<DesktopLyricsApp />`）
- Modify: `src/renderer/components/FloatingDock.tsx`（底栏新增「词」按钮一键开关桌面歌词）
- Modify: `src/renderer/components/SettingsModal.tsx`（歌词 Tab 增加桌面歌词开关、锁定、字号与透明度）
- Modify: `src/renderer/stores/player-store.ts`（推送当前激活歌词行/下句/逐字进度/播放态到桌面歌词窗）
- Test: `tests/desktop-lyrics.test.ts`

**Interfaces:**
- Produces in `QianliAPI`:
  - `setDesktopLyricsOpen(open: boolean): Promise<void>`
  - `setDesktopLyricsLocked(locked: boolean): Promise<void>`
  - `pushDesktopLyricsState(payload: DesktopLyricsPayload): void`
  - `onDesktopLyricsState(cb: (payload: DesktopLyricsPayload) => void): () => void`
  - `sendDesktopLyricsCommand(cmd: 'play-pause' | 'prev' | 'next' | 'close' | 'toggle-lock'): void`

- [ ] **Step 1: 为桌面歌词窗口配置、穿透切换与位置持久化编写失败单测**
  在 `tests/desktop-lyrics.test.ts` 验证：窗口启用 `sandbox: true`/`contextIsolation: true`/`transparent: true`/`frame: false`/`alwaysOnTop: true`/`skipTaskbar: true`；`setLocked(true)` 调用 `setIgnoreMouseEvents(true, { forward: true })`；主进程 `will-quit` 时同步销毁悬浮窗；`assertAuthorizedSender` 同时放行主窗与桌面歌词窗的合法帧。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/desktop-lyrics.test.ts`
- [ ] **Step 3: 实现 `desktop-lyrics-window.ts` 与主进程/IPC 路由**
  加载同源 `index.html#/desktop-lyrics`，监听 `moved`/`resized` 防抖保存屏幕边界（校验落在当前可见显示器范围内防丢窗），主进程退出时彻底销毁。
- [ ] **Step 4: 实现 `DesktopLyricsApp.tsx` 与主界面开关联动**
  悬停显示轻量播控条（上一首/播停/下一首/锁定/关闭），非锁定态支持整条拖拽，锁定态隐藏工具条并鼠标穿透；底栏、托盘与设置弹窗同步开关与解锁状态。
- [ ] **Step 5: 验证测试与类型检查**
  Run: `npm run typecheck; npx vitest run tests/desktop-lyrics.test.ts tests/storage-and-ipc.test.ts`
  Expected: PASS。

---

### Task 7: 本地音频 LRU 磁盘缓存 + Web Audio 进阶（10 段 EQ、响度均衡、输出设备、倍速与睡眠定时）

**Files:**
- Create: `src/main/proxy/audio-cache.ts`
- Create: `src/shared/audio-eq.ts`（10 频段 ISO 中心频率 `31/62/125/250/500/1k/2k/4k/8k/16k Hz` 与 6 套预设：关闭/流行/摇滚/人声/重低音/古典）
- Modify: `src/main/proxy/audio-proxy.ts`（集成 `AudioDiskCache`：支持按 `cacheKey` 命中本地完整缓存并原生提供 HTTP `206 Range` 读取；未命中且为非 Range 或全量流时后台原子写入缓存）
- Modify: `src/shared/types.ts`、`src/shared/settings.ts`（新增 `audioCacheMaxMb`、`eqEnabled`、`eqPreset`、`eqBands`、`loudnessNormalization`、`audioOutputDeviceId`、`playbackRate`）
- Modify: `src/shared/ipc-channels.ts`、`src/preload/index.ts`、`src/main/ipc/register-handlers.ts`、`src/main/index.ts`（新增 `CACHE_GET_STATS`、`CACHE_CLEAR`）
- Modify: `src/renderer/audio/audio-engine.ts`（在 `mixBus → compressor → masterGain` 之间串联 10 段 `BiquadFilterNode` 均衡器、`loudnessGain` 响度目标归一化、实时 `playbackRate` 与 `setSinkId(deviceId)` 设备切换）
- Modify: `src/renderer/stores/player-store.ts`（新增 `playbackRate`、`sleepTimerEndAt`、`setSleepTimer(minutes: number | null)`、`setPlaybackRate`、`setAudioOutputDevice`、`setEqConfig`）
- Create: `src/renderer/components/AudioEffectsPopover.tsx`（在底栏/设置中可调 10 段 EQ、倍速、睡眠定时与输出设备）
- Modify: `src/renderer/components/FloatingDock.tsx`、`src/renderer/components/SettingsModal.tsx`
- Test: `tests/audio-cache.test.ts`、`tests/audio-proxy.test.ts`、`tests/player-store.test.ts`

**Interfaces:**
- Produces in `audio-cache.ts`:
  - `class AudioDiskCache { get(key: string): CacheRecord | null; createWriteSession(key: string, contentType: string): CacheWriteSession; getStats(): Promise<{ bytes: number; files: number; maxBytes: number }>; clear(): Promise<void>; setMaxBytes(maxBytes: number): void; }`
- Produces in `audio-engine.ts`:
  - `setEq(enabled: boolean, bandsDb: readonly number[]): void`
  - `setLoudnessNormalization(enabled: boolean): void`
  - `setPlaybackRate(rate: number): void`
  - `setOutputDevice(deviceId: string): Promise<boolean>`

- [ ] **Step 1: 为 `AudioDiskCache`（原子写、中断回滚、LRU 淘汰）与 EQ 参数校验编写失败单测**
  在 `tests/audio-cache.test.ts` 断言：写一半调用 `abort()` 清理 `.tmp` 不污染正式缓存；超过 `maxBytes` 时按最久未访问（atime/mtime）淘汰旧文件；`AudioProxyServer` 命中磁盘缓存后可正确响应 `Range: bytes=10-29` 返回 `206` 且不再请求上游。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/audio-cache.test.ts`
- [ ] **Step 3: 实现 `AudioDiskCache` 并接入 `AudioProxyServer` 与 IPC**
  在 `audio-proxy.ts` 增加 `cacheKey`（`netease:${trackId}:${quality}`），命中直接 `fs.createReadStream` 切片响应 `200/206`；未命中时对 `200 OK` 全量响应边转发边写 `.tmp`，仅在 `stream` 正常 `end` 且长度匹配 `Content-Length` 时 `commit()`，失败/中止则 `abort()` 删除临时文件。
- [ ] **Step 4: 在 `AudioEngine` 与 `player-store` 落地 EQ、响度均衡、设备选择、倍速与睡眠定时**
  - `mixBus → eqNodes[0..9] → loudnessGain → compressor → masterGain → destination`。
  - 响度均衡使用 `AnalyserNode` 滑动窗口估计当前曲目长期 RMS 并平滑调节 `loudnessGain`（钳制在 `-6 dB ~ +4 dB` 防爆音）。
  - `setOutputDevice` 调用 `(el as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId`（含降级检测）。
  - `sleepTimer` 到点自动淡出暂停并 Toast 提示。
- [ ] **Step 5: 接入 `SettingsModal`（音频缓存上限/清理、输出设备、EQ）与 `AudioEffectsPopover`**
  Run: `npm run typecheck; npx vitest run tests/audio-cache.test.ts tests/audio-proxy.test.ts tests/player-store.test.ts`
  Expected: PASS。

---

## 第三阶段（第三优先级）：歌单完整 CRUD、本地音乐库与自动更新/诊断

### Task 8: 歌单完整 CRUD 与用户歌单全量分页

**Files:**
- Modify: `src/shared/ipc-channels.ts`、`src/preload/index.ts`、`src/main/ipc/register-handlers.ts`
- Modify: `src/main/providers/netease/netease-provider.ts`（`getUserPlaylists` 循环分页直至 `more === false`；新增 `createPlaylist`、`renamePlaylist`、`deletePlaylist`、`removeTrackFromPlaylist`、`toggleSubscribePlaylist`）
- Modify: `src/renderer/stores/library-store.ts`（对应 actions + 乐观/刷新同步）
- Create: `src/renderer/components/PlaylistEditorModal.tsx`（新建歌单 / 重命名歌单轻量弹窗）
- Modify: `src/renderer/components/Sidebar.tsx`（「我的歌单」旁新增 `+` 新建按钮）
- Modify: `src/renderer/components/PlaylistView.tsx`（自建歌单支持重命名/删除；外部歌单支持收藏/取消收藏）
- Modify: `src/renderer/components/TrackContextMenu.tsx`（自建歌单内右键支持「从歌单移除」）
- Modify: `tests/netease-provider.test.ts`、`tests/library-store.test.ts`

**Interfaces:**
- Produces in `QianliAPI`:
  - `createPlaylist(name: string, privacy?: boolean): Promise<AppResult<UnifiedPlaylist>>`
  - `renamePlaylist(playlistId: string, name: string): Promise<AppResult<boolean>>`
  - `deletePlaylist(playlistId: string): Promise<AppResult<boolean>>`
  - `removeTrackFromPlaylist(playlistId: string, trackId: string): Promise<AppResult<boolean>>`
  - `toggleSubscribePlaylist(playlistId: string, subscribe: boolean): Promise<AppResult<boolean>>`

- [ ] **Step 1: 为歌单 CRUD 与用户歌单分页编写失败单测**
  在 `tests/netease-provider.test.ts` 与 `tests/library-store.test.ts` 断言：`getUserPlaylists` 自动拉取超过 100 个歌单；`createPlaylist`/`renamePlaylist`/`deletePlaylist`/`removeTrackFromPlaylist`/`toggleSubscribePlaylist` 校验入参并正确调用 `playlist_create` / `playlist_name_update` / `playlist_delete` / `playlist_tracks(op:'del')` / `playlist_subscribe`。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/netease-provider.test.ts tests/library-store.test.ts`
- [ ] **Step 3: 实现主进程接口、IPC 校验与 `library-store` actions**
- [ ] **Step 4: 实现 `PlaylistEditorModal` 并在 `Sidebar`、`PlaylistView`、`TrackContextMenu` 接线**
  删除歌单需二次确认防误删。
- [ ] **Step 5: 验证测试与类型检查**
  Run: `npm run typecheck; npx vitest run tests/netease-provider.test.ts tests/library-store.test.ts tests/storage-and-ipc.test.ts`
  Expected: PASS。

---

### Task 9: 本地音乐库（目录扫描、零原生依赖标签/封面解析与代理播放）

**Files:**
- Create: `src/main/local/audio-tags.ts`（纯 TypeScript 解析 ID3v2.3/2.4 文本帧与 APIC 封面、FLAC Vorbis Comment 与 PICTURE 块、文件名 `歌手 - 歌名` 回退；读取同名 `.lrc` 歌词文件）
- Create: `src/main/local/local-library.ts`（持久化授权扫描目录 `local-library.json`、递归扫描 `.mp3/.flac/.wav/.ogg/.m4a/.aac/.opus`、严格校验路径归属授权目录防路径穿越、`realpath` 校验防符号链接逃逸）
- Modify: `src/main/proxy/audio-proxy.ts`（新增 `registerLocalFile(filePath, contentType)` 与 `registerLocalCover(buffer, mimeType)` 仅服务主进程授权路径，原生支持 `Range` 切片）
- Modify: `src/shared/types.ts`（`ProviderId = 'netease' | 'local'`；`LocalFolderInfo`）
- Modify: `src/shared/ipc-channels.ts`、`src/preload/index.ts`、`src/main/ipc/register-handlers.ts`、`src/main/index.ts`
- Modify: `src/main/storage/state-store.ts`（允许持久化队列中的 `'local'` 曲目但清洗非法路径）
- Create: `src/renderer/components/LocalMusicView.tsx`
- Modify: `src/renderer/stores/ui-store.ts`（`ActiveView` 增加 `'local'`）、`src/renderer/stores/library-store.ts`、`src/renderer/stores/player-store.ts`、`src/renderer/components/Sidebar.tsx`、`src/renderer/App.tsx`
- Test: `tests/local-library.test.ts`

**Interfaces:**
- Produces in `QianliAPI`:
  - `pickLocalMusicFolder(): Promise<AppResult<string | null>>`
  - `getLocalLibrary(): Promise<AppResult<{ folders: string[]; tracks: UnifiedTrack[] }>>`
  - `rescanLocalLibrary(): Promise<AppResult<{ folders: string[]; tracks: UnifiedTrack[] }>>`
  - `removeLocalFolder(folderPath: string): Promise<AppResult<{ folders: string[]; tracks: UnifiedTrack[] }>>`

- [ ] **Step 1: 为 ID3v2/FLAC 解析、同名 `.lrc` 读取与路径穿越拦截编写失败单测**
  在 `tests/local-library.test.ts` 构造最小 ID3v2 与 FLAC 二进制 fixture 测试标题/歌手/专辑/时长提取；测试 `../` 与授权目录外文件被 `LocalLibrary` 坚决拒绝；测试通过 `AudioProxyServer.registerLocalFile` 响应 `Range` 请求返回 `206`。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/local-library.test.ts`
- [ ] **Step 3: 实现 `audio-tags.ts`、`local-library.ts` 与 `AudioProxyServer` 本地文件流支持**
  `TRACK_GET_STREAM` 与 `TRACK_GET_LYRICS` 在 `provider === 'local'` 时路由至 `LocalLibrary`（绝不进入 `NeteaseProvider`）；网易云专属红心/歌单收藏按钮在 `provider === 'local'` 时自动禁用并给出清晰提示。
- [ ] **Step 4: 实现 `LocalMusicView.tsx` 并在侧边栏与主路由接入**
  支持添加多个文件夹、一键重新扫描、移除目录、本地曲库搜索/排序与虚拟化列表播放，完整复用智能过渡、EQ、桌面歌词与沉浸歌词。
- [ ] **Step 5: 验证测试与类型检查**
  Run: `npm run typecheck; npx vitest run tests/local-library.test.ts tests/audio-proxy.test.ts tests/player-store.test.ts`
  Expected: PASS。

---

### Task 10: 诊断日志落盘、自动更新检查、设置「关于与诊断」与全量回归验收

**Files:**
- Create: `src/main/system/logger.ts`（滚动文件日志 `userData/logs/qianli.log`，单文件上限 2MB 保留 3 份，脱敏过滤 `MUSIC_U`/Cookie/Token 字段）
- Create: `src/main/system/updater.ts`（封装 `electron-updater` 检查/下载/安装更新，开发态或未配置 publish feed 时返回明确状态不崩溃）
- Modify: `package.json`（添加 `electron-updater` 依赖与 `publish` 占位配置说明）
- Modify: `src/shared/types.ts`、`src/shared/ipc-channels.ts`、`src/preload/index.ts`、`src/main/ipc/register-handlers.ts`、`src/main/index.ts`
- Modify: `src/renderer/components/SettingsModal.tsx`（新增「存储与诊断 / 关于」Tab：展示版本号、音频缓存占用与一键清空、打开日志目录、检查更新与下载进度条）
- Test: `tests/system-diagnostics.test.ts`

**Interfaces:**
- Produces in `QianliAPI`:
  - `getCacheStats(): Promise<AppResult<{ bytes: number; files: number; maxBytes: number }>>`
  - `clearAudioCache(): Promise<AppResult<boolean>>`
  - `openLogsFolder(): Promise<AppResult<boolean>>`
  - `checkForUpdates(): Promise<AppResult<{ status: 'available' | 'up-to-date' | 'unsupported' | 'error'; currentVersion: string; latestVersion?: string; message?: string }>>`
  - `downloadAndInstallUpdate(): Promise<AppResult<boolean>>`

- [ ] **Step 1: 为日志脱敏滚动写入与更新器降级编写失败单测**
  在 `tests/system-diagnostics.test.ts` 断言：`logger` 自动掩码 `MUSIC_U=...` 与 `/stream/<token>` 防止凭证落盘；超过 2MB 触发日志轮转；非打包态调用 `checkForUpdates` 安全返回 `status: 'unsupported'` 不抛错。
- [ ] **Step 2: 运行单测确认失败**
  Run: `npx vitest run tests/system-diagnostics.test.ts`
- [ ] **Step 3: 实现 `logger.ts`、`updater.ts` 并接入主进程启动/异常日志与 IPC**
  安装 `electron-updater`（`npm install electron-updater`），在 `main/index.ts` 挂载未捕获异常日志落盘。
- [ ] **Step 4: 在 `SettingsModal.tsx` 完成「关于与诊断」Tab 接线**
- [ ] **Step 5: 全量最终验收门禁**
  1. Run: `npm run typecheck` → Expected: 0 errors (`tsconfig.node.json` & `tsconfig.web.json`)
  2. Run: `npm run test` → Expected: 全部测试文件 100% PASS
  3. Run: `npm run build` → Expected: 构建成功且 `out/renderer/index.html` 含生产 CSP Meta
  4. 实机 Electron 烟测（主窗 + 代理 + 零报错退出）并确认 `resources/qianli.ico` 未被改动。
