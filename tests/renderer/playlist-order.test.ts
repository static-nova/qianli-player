import { afterEach, expect, it, vi } from 'vitest';
import { applyPlaylistOrder, movePlaylist, readPlaylistOrder, savePlaylistOrder } from '@renderer/stores/playlist-order';

const ids = ['a', 'b', 'c', 'd'];
afterEach(() => vi.unstubAllGlobals());

it('支持向上、向下及首尾插入，不修改原列表', () => {
  expect(movePlaylist(ids, 'c', 'a', 'before')).toEqual(['c', 'a', 'b', 'd']);
  expect(movePlaylist(ids, 'a', 'd', 'after')).toEqual(['b', 'c', 'd', 'a']);
  expect(movePlaylist(ids, 'b', 'd', 'before')).toEqual(['a', 'c', 'b', 'd']);
  expect(movePlaylist(ids, 'd', 'a', 'after')).toEqual(['a', 'd', 'b', 'c']);
  expect(ids).toEqual(['a', 'b', 'c', 'd']);
});

it('忽略刷新时已删除的拖动项、目标项和无效移动', () => {
  expect(movePlaylist(ids, 'gone', 'a', 'after')).toBe(ids);
  expect(movePlaylist(ids, 'a', 'gone', 'after')).toBe(ids);
  expect(movePlaylist(ids, 'a', 'a', 'before')).toBe(ids);
  expect(movePlaylist(ids, 'b', 'a', 'after')).toBe(ids);
});

it('按标识保留顺序，采用新名称，忽略已删除项和重复项，新歌单排在末尾', () => {
  const fresh = [{ uid: 'z' }, { uid: 'a' }, { uid: 'b', name: '新名称' }];
  expect(applyPlaylistOrder(fresh, ['b', 'gone', 'b', 'a'])).toEqual([fresh[2], fresh[1], fresh[0]]);
  expect(applyPlaylistOrder(fresh, [])).toEqual(fresh);
});

it('跨会话读取、账号隔离、恢复默认和存储不可用', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key)
  });
  expect(savePlaylistOrder('netease:1', ids)).toBe(true);
  expect(readPlaylistOrder('netease:1')).toEqual(ids);
  expect(readPlaylistOrder('netease:2')).toEqual([]);
  savePlaylistOrder('netease:1', []);
  expect(data.size).toBe(0);
  vi.stubGlobal('localStorage', { getItem: () => '{' });
  expect(readPlaylistOrder('netease:1')).toEqual([]);
  expect(savePlaylistOrder('netease:1', ids)).toBe(false);
});

it('仅网易云迁移旧作用域，重置后不再恢复旧顺序', () => {
  const data = new Map<string,string>();
  vi.stubGlobal('localStorage', {
    getItem:(key:string) => data.get(key) ?? null,
    setItem:(key:string,value:string) => data.set(key,value),
    removeItem:(key:string) => data.delete(key)
  });
  savePlaylistOrder('user:42',['netease:21']);
  expect(readPlaylistOrder('qq:user:42')).toEqual([]);
  expect(readPlaylistOrder('netease:user:42')).toEqual(['netease:21']);
  savePlaylistOrder('netease:user:42',[]);
  expect(readPlaylistOrder('netease:user:42')).toEqual([]);
});
