import { sanitizeAppSettings } from '@shared/settings';
import { parseAudioQuality } from '@shared/audio-quality';
import { useUiStore } from './ui-store';
import { usePlayerStore } from './player-store';
import { loadLabels, readPlaylistOrder, saveLabels, savePlaylistOrder, type PlaylistLabels } from './playlist-order';

export function createBackup(scope: string) {
  const settings = sanitizeAppSettings(useUiStore.getState().settings);
  // 不携带设备标识、凭证、播放历史和本地曲库路径。
  settings.audioOutputDeviceId = '';
  return {
    type: 'qianli-preferences', version: 1, settings,
    quality: usePlayerStore.getState().audioQuality,
    sidebar: scope ? { scope, order: readPlaylistOrder(scope), labels: loadLabels(scope) } : null
  };
}

export function parseBackup(text: string) {
  const raw = JSON.parse(text);
  const quality = parseAudioQuality(raw?.quality);
  if (raw?.type !== 'qianli-preferences' || raw.version !== 1 || !quality ||
      !raw.settings || typeof raw.settings !== 'object' || Array.isArray(raw.settings) ||
      !['light','dark','system'].includes(raw.settings.themePreference)) throw Error('无效的浅璃设置备份');
  const data = raw.sidebar;
  const labels: PlaylistLabels = {};
  const validId = (id: unknown) => typeof id === 'string' && /^netease:\d+$/.test(id);
  if (data !== null) {
    if (!data || typeof data.scope !== 'string' || !Array.isArray(data.order) ||
        !data.order.every(validId) || !data.labels || typeof data.labels !== 'object') throw Error('歌单数据无效');
    for (const [id, value] of Object.entries(data.labels)) {
      if (!validId(id) || !value || typeof value !== 'object' ||
          !('group' in value) || typeof value.group !== 'string' ||
          !('pinned' in value) || typeof value.pinned !== 'boolean') throw Error('歌单分组无效');
      labels[id] = { group: value.group.slice(0,24), pinned: value.pinned };
    }
  }
  return { settings: sanitizeAppSettings(raw.settings), quality,
    sidebar: data ? {scope: String(data.scope), order: data.order as string[], labels} : null };
}

export function restoreBackup(data: ReturnType<typeof parseBackup>, scope: string) {
  if (scope && data.sidebar?.scope === scope) {
    const previous = readPlaylistOrder(scope);
    if (!savePlaylistOrder(scope, data.sidebar.order)) throw Error('歌单保存失败');
    if (!saveLabels(scope, data.sidebar.labels)) {
      savePlaylistOrder(scope, previous);
      throw Error('分组保存失败');
    }
    window.dispatchEvent(new Event('qianli-sidebar-restore'));
  }
  const ui = useUiStore.getState();
  ui.updateSettings({ ...data.settings, audioOutputDeviceId: ui.settings.audioOutputDeviceId });
  usePlayerStore.setState({audioQuality: data.quality});
  usePlayerStore.getState().flushPersist();
}
