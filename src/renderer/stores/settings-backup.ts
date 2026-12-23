import { getProviderDescriptor, isOnlineProviderId } from '@shared/providers';
import { sanitizeActiveProvider, sanitizeAppSettings } from '@shared/settings';
import {
  clampQualityForProvider,
  parseAudioQuality,
  sanitizeProviderQualities
} from '@shared/audio-quality';
import type { AudioQuality, OnlineProviderId } from '@shared/types';
import { useUiStore } from './ui-store';
import { switchActiveProvider } from './provider-switch';
import { usePlayerStore } from './player-store';
import { loadLabels, readPlaylistOrder, saveLabels, savePlaylistOrder, type PlaylistLabels } from './playlist-order';

function scoped(scope: string) {
  return scope.startsWith('user:') ? 'netease:' + scope : scope;
}

function accountScopes(input: string | string[]) {
  return (Array.isArray(input) ? input : [input]).filter(Boolean).map(scoped);
}

export function createBackup(scope: string | string[]) {
  const ui = useUiStore.getState();
  const player = usePlayerStore.getState();
  const settings = sanitizeAppSettings(ui.settings);
  // 不携带设备标识、凭证、播放历史和本地曲库路径。
  settings.audioOutputDeviceId = '';
  const qualities: Record<OnlineProviderId, AudioQuality> = {
    netease: clampQualityForProvider('netease', player.audioQualityByProvider?.netease ?? player.audioQuality),
    qq: clampQualityForProvider('qq', player.audioQualityByProvider?.qq ?? 'hires')
  };
  return {
    type: 'qianli-preferences', version: 3, settings,
    activeProvider: ui.activeProvider,
    quality: qualities[ui.activeProvider] ?? player.audioQuality,
    qualities,
    audioQualityByProvider: qualities,
    sidebars: accountScopes(scope).map(scope => ({ scope, order: readPlaylistOrder(scope), labels: loadLabels(scope) }))
  };
}

export function parseBackup(text: string) {
  const raw = JSON.parse(text);
  const quality = parseAudioQuality(raw?.quality);
  if (raw?.type !== 'qianli-preferences' || ![1, 2, 3].includes(raw.version) || !quality ||
      !raw.settings || typeof raw.settings !== 'object' || Array.isArray(raw.settings) ||
      !['light','dark','system'].includes(raw.settings.themePreference)) throw Error('无效的浅璃设置备份');
  const entries: unknown = raw.version === 1 ? (raw.sidebar === null ? [] : [raw.sidebar]) : raw.sidebars;
  if (!Array.isArray(entries)) throw Error('无效的歌单布局');
  const seen = new Set<string>();
  const sidebars = entries.map(data => {
    if (typeof data?.scope !== 'string') throw Error('账号标识无效');
    const scope = scoped(data.scope);
    const provider = scope.split(':')[0];
    if (!isOnlineProviderId(provider) || !/^[a-z]+:user:[^:\s]{1,128}$/.test(scope) || seen.has(provider)) {
      throw Error('账号标识无效');
    }
    seen.add(provider);
    const validId = (id: unknown) => typeof id === 'string' && id.startsWith(provider + ':') &&
      getProviderDescriptor(provider).idPatterns.playlist.test(id.slice(provider.length + 1));
    const labels: PlaylistLabels = {};
    if (!Array.isArray(data.order) || !data.order.every(validId) ||
        !data.labels || typeof data.labels !== 'object' || Array.isArray(data.labels)) throw Error('歌单数据无效');
    for (const [id, value] of Object.entries(data.labels)) {
      if (!validId(id) || !value || typeof value !== 'object' ||
          !('group' in value) || typeof value.group !== 'string' ||
          !('pinned' in value) || typeof value.pinned !== 'boolean') throw Error('歌单分组无效');
      labels[id] = { group: value.group.slice(0,24), pinned: value.pinned };
    }
    return { scope, order: data.order as string[], labels };
  });
  for (const prefs of [raw.qualities, raw.audioQualityByProvider]) {
    if (prefs !== undefined && (!prefs || typeof prefs !== 'object' || Array.isArray(prefs) ||
        Object.entries(prefs).some(([key, value]) => !isOnlineProviderId(key) || !parseAudioQuality(value)))) {
      throw Error('无效的平台音质设置');
    }
  }
  const parsedQualities = {
    ...sanitizeProviderQualities(raw.qualities),
    ...sanitizeProviderQualities(raw.audioQualityByProvider)
  };
  const activeProvider: OnlineProviderId = isOnlineProviderId(raw.activeProvider)
    ? raw.activeProvider
    : sanitizeActiveProvider(raw.settings.activeProvider);
  const qualities: Record<OnlineProviderId, AudioQuality> = {
    netease: parsedQualities.netease ?? quality,
    qq: parsedQualities.qq ?? clampQualityForProvider('qq', quality)
  };
  const settings = sanitizeAppSettings({ ...raw.settings, activeProvider });
  return {
    settings,
    activeProvider,
    quality: qualities[activeProvider] ?? quality,
    qualities,
    audioQualityByProvider: qualities,
    sidebars,
    sidebar: sidebars[0] ?? null
  };
}

export interface RestoreBackupResult {
  ok: boolean;
  rolledBack: boolean;
  failedItems: string[];
  message: string;
}

export async function restoreBackup(
  data: ReturnType<typeof parseBackup>,
  scope: string | string[]
): Promise<RestoreBackupResult> {
  const uiBefore = useUiStore.getState();
  const prevSettings = { ...uiBefore.settings, eqBands: [...uiBefore.settings.eqBands] };
  const prevTheme = uiBefore.theme;
  const prevActiveProvider = uiBefore.activeProvider;
  const prevExplicitActiveProvider = uiBefore.hasExplicitActiveProvider;
  const playerBefore = usePlayerStore.getState();
  const prevQuality = playerBefore.audioQuality;
  const prevQualities = { ...playerBefore.audioQualityByProvider };
  const scopes = accountScopes(scope);
  const layouts = data.sidebars.filter(layout => scopes.includes(layout.scope));
  const previous = layouts.map(({scope}) => ({scope, order: readPlaylistOrder(scope), labels: loadLabels(scope)}));

  const restoreSidebar = () => {
    for (const layout of previous) {
      savePlaylistOrder(layout.scope, layout.order);
      saveLabels(layout.scope, layout.labels);
    }
    if (previous.length) window.dispatchEvent(new Event('qianli-sidebar-restore'));
  };

  for (const layout of layouts) {
    if (!savePlaylistOrder(layout.scope, layout.order) || !saveLabels(layout.scope, layout.labels)) {
      restoreSidebar();
      return { ok: false, rolledBack: true, failedItems: ['歌单布局'], message: '无法恢复歌单布局，请检查本机存储空间' };
    }
  }
  if (layouts.length) window.dispatchEvent(new Event('qianli-sidebar-restore'));

  const uiRes = await useUiStore.getState().updateSettingsAsync({
    ...data.settings,
    activeProvider: data.activeProvider,
    audioOutputDeviceId: prevSettings.audioOutputDeviceId
  });
  const failedItems = [...uiRes.failedItems];
  useUiStore.getState().setActiveProvider(data.activeProvider, true);
  usePlayerStore.setState({
    audioQualityByProvider: { ...data.qualities },
    audioQuality: data.qualities[data.activeProvider] ?? data.quality
  });

  if (
    prevSettings.audioCacheMaxMb !== data.settings.audioCacheMaxMb &&
    typeof window !== 'undefined' &&
    typeof window.qianliAPI?.setAudioCacheMaxMb === 'function'
  ) {
    try {
      const cacheRes = await window.qianliAPI.setAudioCacheMaxMb(data.settings.audioCacheMaxMb);
      if (!cacheRes?.ok) {
        failedItems.push('缓存空间上限');
      }
    } catch {
      failedItems.push('缓存空间上限');
    }
  }

  const persisted = await usePlayerStore.getState().persistNow();
  if (!persisted) {
    restoreSidebar();
    usePlayerStore.setState({ audioQuality: prevQuality, audioQualityByProvider: prevQualities });
    await useUiStore.getState().updateSettingsAsync(prevSettings);
    useUiStore.setState({
      theme: prevTheme,
      activeProvider: prevActiveProvider,
      hasExplicitActiveProvider: prevExplicitActiveProvider
    });
    if (
      prevSettings.audioCacheMaxMb !== data.settings.audioCacheMaxMb &&
      typeof window !== 'undefined' &&
      typeof window.qianliAPI?.setAudioCacheMaxMb === 'function'
    ) {
      await window.qianliAPI.setAudioCacheMaxMb(prevSettings.audioCacheMaxMb).catch(() => {});
    }
    usePlayerStore.getState().cancelScheduledPersist();
    return {
      ok: false,
      rolledBack: true,
      failedItems: ['本地配置保存'],
      message: '保存配置失败，已回滚更改，请检查磁盘空间后重试'
    };
  }

  // 等存档成功后再切换曲库、导航和搜索，避免回滚时丢失原分区的页面。
  if (data.activeProvider !== prevActiveProvider) {
    switchActiveProvider(data.activeProvider, { silent: true });
  }

  if (failedItems.length > 0) {
    // 系统设置部分未生效时重新落盘真实状态，避免内存/重启不一致
    await usePlayerStore.getState().persistNow();
    return {
      ok: false,
      rolledBack: false,
      failedItems,
      message: `部分设置未生效（${failedItems.join('、')}），请重试`
    };
  }

  return {
    ok: true,
    rolledBack: false,
    failedItems: [],
    message: '设置已应用，默认音质下次加载歌曲时生效'
  };
}
