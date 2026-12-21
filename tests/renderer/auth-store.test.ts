import { expect, it, vi } from 'vitest';
import { useAuthStore } from '../../src/renderer/stores/auth-store';

it('认证 IPC 整体失败时保留账号并标记离线', async () => {
  vi.stubGlobal('window', { qianliAPI: { getAllAuthStatus: async () => ({ ok: false }) } });
  try {
    useAuthStore.getState().updateStatus({provider:'netease',loggedIn:true});
    await useAuthStore.getState().refreshAll();
    expect(useAuthStore.getState().statuses.netease).toMatchObject({loggedIn:true,offline:true});
  } finally { vi.unstubAllGlobals(); }
});

it('一个平台更新不丢弃另一个平台尚在回传的登录状态', async () => {
  vi.stubGlobal('window', {qianliAPI:{getAllAuthStatus: async () => ({ok:true,data:{
    qq:{provider:'qq',loggedIn:true,sessionRevision:2},netease:{provider:'netease',loggedIn:false,sessionRevision:1}
  }})}});
  try {
    const pending = useAuthStore.getState().refreshAll();
    useAuthStore.getState().updateStatus({provider:'netease',loggedIn:true,sessionRevision:3});
    await pending;
    useAuthStore.getState().updateStatus({provider:'qq',loggedIn:false,sessionRevision:1});
    expect(useAuthStore.getState().statuses).toMatchObject({qq:{loggedIn:true},netease:{loggedIn:true}});
  } finally { vi.unstubAllGlobals(); }
});

it('canAcceptStatus 和 updateStatus 拒绝 superseded 或过期 sessionRevision 并返回布尔结果', () => {
  expect(useAuthStore.getState().updateStatus({ provider: 'qq', loggedIn: true, sessionRevision: 10 })).toBe(true);
  expect(useAuthStore.getState().canAcceptStatus({ provider: 'qq', loggedIn: false, superseded: true, sessionRevision: 11 })).toBe(false);
  expect(useAuthStore.getState().updateStatus({ provider: 'qq', loggedIn: false, sessionRevision: 9 })).toBe(false);
  expect(useAuthStore.getState().canAcceptStatus({ provider: 'qq', loggedIn: true, sessionRevision: 10 })).toBe(true);
  expect(useAuthStore.getState().updateStatus({ provider: 'qq', loggedIn: true, sessionRevision: 11 })).toBe(true);
});
