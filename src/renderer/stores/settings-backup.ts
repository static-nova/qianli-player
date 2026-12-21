import { getProviderDescriptor, isOnlineProviderId } from '@shared/providers';
import { sanitizeAppSettings } from '@shared/settings';
import { parseAudioQuality } from '@shared/audio-quality';
import { useUiStore } from './ui-store';
import { usePlayerStore } from './player-store';
import { loadLabels, readPlaylistOrder, saveLabels, savePlaylistOrder, type PlaylistLabels } from './playlist-order';

function scoped(scope: string) {
  return scope.startsWith('user:') ? 'netease:' + scope : scope;
}

function accountScopes(input: string | string[]) {
  return (Array.isArray(input) ? input : [input]).filter(Boolean).map(scoped);
}

export function createBackup(scope: string | string[]) {
  const settings = sanitizeAppSettings(useUiStore.getState().settings);
  // 不携带设备标识、凭证、播放历史和本地曲库路径。
  settings.audioOutputDeviceId = '';
  return {
    type: 'qianli-preferences', version: 2, settings,
    quality: usePlayerStore.getState().audioQuality,
    sidebars: accountScopes(scope).map(scope => ({ scope, order: readPlaylistOrder(scope), labels: loadLabels(scope) }))
  };
}

export function parseBackup(text: string) {
  const raw = JSON.parse(text);
  const quality = parseAudioQuality(raw?.quality);
  if (raw?.type !== 'qianli-preferences' || ![1, 2].includes(raw.version) || !quality ||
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
  return { settings: sanitizeAppSettings(raw.settings), quality,
    sidebars, sidebar: sidebars[0] ?? null };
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
  const prevQuality = usePlayerStore.getState().audioQuality;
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
    audioOutputDeviceId: prevSettings.audioOutputDeviceId
  });
  const failedItems = [...uiRes.failedItems];
  usePlayerStore.setState({ audioQuality: data.quality });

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
    usePlayerStore.setState({ audioQuality: prevQuality });
    await useUiStore.getState().updateSettingsAsync(prevSettings);
    useUiStore.setState({ theme: prevTheme });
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
