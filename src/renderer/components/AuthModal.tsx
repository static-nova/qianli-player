import { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Loader2,
  LogOut,
  QrCode,
  RefreshCw,
  X
} from 'lucide-react';
import type { ProviderId, QrLoginSession } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { useUiStore } from '@renderer/stores/ui-store';

export function AuthModal() {
  const authModalProvider = useUiStore((s) => s.authModalProvider);
  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const closeAuthModal = useUiStore((s) => s.closeAuthModal);
  const showToast = useUiStore((s) => s.showToast);

  const statuses = useAuthStore((s) => s.statuses);
  const updateStatus = useAuthStore((s) => s.updateStatus);
  const logout = useAuthStore((s) => s.logout);
  const fetchPlaylists = useLibraryStore((s) => s.fetchPlaylists);

  // 网易云扫码状态
  const [qrSession, setQrSession] = useState<QrLoginSession | null>(null);
  const [qrState, setQrState] = useState<'idle' | 'loading' | 'waiting' | 'scanned' | 'expired' | 'error'>('idle');
  const [qrError, setQrError] = useState<string>('');
  const [qrReloadSeq, setQrReloadSeq] = useState(0);
  const [forceNeteaseQr, setForceNeteaseQr] = useState(false);

  // 汽水官方窗口状态
  const [qishuiOpening, setQishuiOpening] = useState(false);

  // 手动 Cookie 兜底
  const [showManualCookie, setShowManualCookie] = useState(false);
  const [cookieInput, setCookieInput] = useState('');
  const [submittingCookie, setSubmittingCookie] = useState(false);

  const isNeteaseHealthy = statuses.netease.loggedIn && !statuses.netease.expired;
  const isQishuiHealthy = statuses.qishui.loggedIn && !statuses.qishui.expired;
  const shouldRunNeteaseQr =
    authModalProvider === 'netease' && (!isNeteaseHealthy || forceNeteaseQr);

  // 切换 Tab 或关闭弹窗时重置临时表单状态
  useEffect(() => {
    setShowManualCookie(false);
    setCookieInput('');
    setQrError('');
    if (authModalProvider !== 'netease') {
      setForceNeteaseQr(false);
    }
  }, [authModalProvider]);

  // 网易云二维码生成 + 2s 轮询（卸载/切换/关闭时严格清理定时器）
  useEffect(() => {
    if (!shouldRunNeteaseQr) {
      setQrSession(null);
      setQrState('idle');
      return;
    }

    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;

    const startAndPoll = async () => {
      setQrState('loading');
      setQrError('');
      setQrSession(null);

      try {
        const startRes = await window.qianliAPI.startNeteaseQrLogin();
        if (cancelled) return;
        if (!startRes.ok || !startRes.data) {
          setQrState('error');
          setQrError(startRes.error?.message ?? '获取二维码失败，请重试');
          return;
        }

        const session = startRes.data;
        setQrSession(session);
        setQrState('waiting');

        const pollOnce = async () => {
          if (cancelled) return;
          try {
            const pollRes = await window.qianliAPI.pollNeteaseQrLogin(session.key);
            if (cancelled) return;

            if (!pollRes.ok || !pollRes.data) {
              pollTimer = setTimeout(() => void pollOnce(), 2000);
              return;
            }

            const { status, authStatus } = pollRes.data;
            if (status === 'expired') {
              setQrState('expired');
              return;
            }
            if (status === 'scanned') {
              setQrState('scanned');
              pollTimer = setTimeout(() => void pollOnce(), 2000);
              return;
            }
            if (status === 'confirmed') {
              if (authStatus) {
                updateStatus(authStatus);
              }
              void fetchPlaylists('netease');
              showToast('网易云音乐登录成功');
              setForceNeteaseQr(false);
              closeAuthModal();
              return;
            }
            setQrState('waiting');
            pollTimer = setTimeout(() => void pollOnce(), 2000);
          } catch {
            if (!cancelled) {
              pollTimer = setTimeout(() => void pollOnce(), 2000);
            }
          }
        };

        pollTimer = setTimeout(() => void pollOnce(), 2000);
      } catch {
        if (!cancelled) {
          setQrState('error');
          setQrError('无法连接网易云登录服务');
        }
      }
    };

    void startAndPoll();

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [shouldRunNeteaseQr, qrReloadSeq, updateStatus, fetchPlaylists, showToast, closeAuthModal]);

  if (!authModalProvider) return null;

  const activeProvider: ProviderId = authModalProvider;
  const activeStatus = statuses[activeProvider];
  const isHealthy = activeProvider === 'netease' ? isNeteaseHealthy : isQishuiHealthy;

  const handleOpenQishuiLogin = async () => {
    setQishuiOpening(true);
    try {
      const res = await window.qianliAPI.openQishuiLoginWindow();
      if (res.ok && res.data) {
        updateStatus(res.data);
        if (res.data.loggedIn) {
          void fetchPlaylists('qishui');
          showToast('汽水音乐授权登录成功');
          closeAuthModal();
        } else {
          showToast('登录窗口已关闭，未检测到有效会话');
        }
      } else {
        showToast(res.error?.message ?? '汽水音乐登录失败');
      }
    } catch {
      showToast('打开汽水音乐登录窗口失败');
    } finally {
      setQishuiOpening(false);
    }
  };

  const handleSubmitCookie = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = cookieInput.trim();
    if (!trimmed) return;
    setSubmittingCookie(true);
    try {
      const res = await window.qianliAPI.setManualCookie(activeProvider, trimmed);
      if (res.ok && res.data?.loggedIn) {
        updateStatus(res.data);
        void fetchPlaylists(activeProvider);
        showToast(`${activeProvider === 'netease' ? '网易云音乐' : '汽水音乐'} Cookie 验证成功`);
        setCookieInput('');
        closeAuthModal();
      } else {
        showToast(res.error?.message ?? 'Cookie 无效或已失效，请检查后重试');
      }
    } catch {
      showToast('保存 Cookie 失败');
    } finally {
      setSubmittingCookie(false);
    }
  };

  const handleLogout = async () => {
    await logout(activeProvider);
    setForceNeteaseQr(false);
    showToast(`已退出${activeProvider === 'netease' ? '网易云音乐' : '汽水音乐'}账号`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4 animate-fade-soft"
      onClick={closeAuthModal}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="账号连接与授权"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[430px] rounded-2xl overflow-hidden backdrop-blur-2xl"
        style={{
          background: 'var(--modal-bg)',
          border: '1px solid var(--dock-border)',
          boxShadow: 'var(--shadow-dock)'
        }}
      >
        {/* 顶部标签切换与关闭 */}
        <div
          className="px-5 pt-4 pb-3 flex items-center justify-between"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div className="flex items-center gap-1.5 p-1 rounded-xl" style={{ background: 'var(--surface-1)' }}>
            <button
              type="button"
              onClick={() => openAuthModal('netease')}
              className="h-7 px-3 rounded-lg text-[12.5px] font-medium transition-colors cursor-pointer"
              style={{
                background: activeProvider === 'netease' ? 'var(--pill-active-bg)' : 'transparent',
                color: activeProvider === 'netease' ? 'var(--pill-active-text)' : 'var(--text-secondary)'
              }}
            >
              网易云音乐
            </button>
            <button
              type="button"
              onClick={() => openAuthModal('qishui')}
              className="h-7 px-3 rounded-lg text-[12.5px] font-medium transition-colors cursor-pointer"
              style={{
                background: activeProvider === 'qishui' ? 'var(--pill-active-bg)' : 'transparent',
                color: activeProvider === 'qishui' ? 'var(--pill-active-text)' : 'var(--text-secondary)'
              }}
            >
              汽水音乐
            </button>
          </div>

          <button
            type="button"
            onClick={closeAuthModal}
            aria-label="关闭弹窗"
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-white/10 transition-colors cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 主体内容 */}
        <div className="p-5 space-y-4">
          {/* 已连接账号卡片 */}
          {isHealthy && (
            <div
              className="p-3.5 rounded-xl flex items-center justify-between gap-3"
              style={{
                background: 'var(--surface-1)',
                border: '1px solid var(--divider)'
              }}
            >
              <div className="flex items-center gap-3 min-w-0">
                {activeStatus.avatarUrl ? (
                  <img
                    src={activeStatus.avatarUrl}
                    alt={activeStatus.nickname ?? '用户头像'}
                    className="w-10 h-10 rounded-full object-cover shrink-0"
                  />
                ) : (
                  <div
                    className="w-10 h-10 rounded-full flex items-center justify-center text-[13px] font-semibold shrink-0"
                    style={{
                      background:
                        activeProvider === 'netease'
                          ? 'var(--badge-netease-bg)'
                          : 'var(--badge-qishui-bg)',
                      color:
                        activeProvider === 'netease'
                          ? 'var(--badge-netease-text)'
                          : 'var(--badge-qishui-text)'
                    }}
                  >
                    {activeProvider === 'netease' ? '云' : '汽'}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {activeStatus.nickname || '已登录账号'}
                    </span>
                    <span className="inline-flex items-center gap-0.5 text-[10.5px] text-emerald-400">
                      <Check className="w-3 h-3" />
                      已连接
                    </span>
                  </div>
                  <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    {activeStatus.vipLabel ? `${activeStatus.vipLabel} · ` : ''}凭证已加密保存在本机
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleLogout()}
                className="h-8 px-2.5 rounded-lg text-[12px] inline-flex items-center gap-1 transition-colors hover:bg-rose-500/15 hover:text-rose-400 shrink-0 cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>退出</span>
              </button>
            </div>
          )}

          {/* 网易云实时二维码登录 */}
          {activeProvider === 'netease' && (
            <div className="space-y-3">
              {isNeteaseHealthy && !forceNeteaseQr ? (
                <button
                  type="button"
                  onClick={() => setForceNeteaseQr(true)}
                  className="w-full h-9 rounded-xl text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  style={{
                    background: 'var(--surface-2)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  <QrCode className="w-4 h-4" />
                  <span>切换账号 / 重新扫码</span>
                </button>
              ) : (
                <div className="flex flex-col items-center text-center py-1">
                  <div className="relative w-[176px] h-[176px] rounded-2xl bg-white p-2.5 flex items-center justify-center shadow-md overflow-hidden">
                    {qrState === 'loading' ? (
                      <Loader2 className="w-7 h-7 animate-spin text-slate-500" />
                    ) : qrSession?.qrImageDataUrl ? (
                      <img
                        src={qrSession.qrImageDataUrl}
                        alt="网易云音乐扫码登录二维码"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="text-[12px] text-slate-500 px-2">
                        {qrError || '二维码加载失败'}
                      </div>
                    )}

                    {(qrState === 'expired' || qrState === 'error') && (
                      <div className="absolute inset-0 bg-slate-900/75 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2 text-white">
                        <span className="text-[12px] font-medium">
                          {qrState === 'expired' ? '二维码已过期' : '加载失败'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setQrReloadSeq((n) => n + 1)}
                          className="h-7 px-3 rounded-lg bg-white text-slate-900 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>刷新二维码</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <p className="text-[12.5px] mt-3 font-medium" style={{ color: 'var(--text-primary)' }}>
                    {qrState === 'scanned'
                      ? '已扫码，请在网易云音乐 App 上确认'
                      : qrState === 'expired'
                        ? '请点击上方刷新按钮重新获取二维码'
                        : '请使用手机「网易云音乐」扫码登录'}
                  </p>
                  <p className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
                    登录凭证通过 Windows safeStorage 加密保存，不接触明文密码
                  </p>
                </div>
              )}
            </div>
          )}

          {/* 汽水音乐官方隔离窗口登录 */}
          {activeProvider === 'qishui' && (
            <div className="space-y-3">
              <div
                className="p-4 rounded-xl space-y-3"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  将在独立隔离会话（<code className="text-[11.5px]">persist:qishui</code>）中打开汽水音乐官方网页完成授权；登录成功后窗口会自动关闭并同步歌单。
                </p>

                <button
                  type="button"
                  disabled={qishuiOpening}
                  onClick={() => void handleOpenQishuiLogin()}
                  className="w-full h-10 rounded-xl text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-opacity hover:opacity-90 disabled:opacity-60 cursor-pointer"
                  style={{
                    background: 'var(--accent-btn-bg)',
                    color: 'var(--accent-btn-text)'
                  }}
                >
                  {qishuiOpening ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>等待官方窗口完成授权…</span>
                    </>
                  ) : (
                    <>
                      <ExternalLink className="w-4 h-4" />
                      <span>{isQishuiHealthy ? '重新打开官方登录窗口' : '打开汽水音乐官方登录窗口'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* 可折叠手动 Cookie 兜底表单 */}
          <div style={{ borderTop: '1px solid var(--divider)' }} className="pt-3">
            <button
              type="button"
              onClick={() => setShowManualCookie((v) => !v)}
              className="w-full flex items-center justify-between text-[12px] py-1 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <span className="inline-flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5" />
                <span>手动粘贴 Cookie 兜底导入</span>
              </span>
              {showManualCookie ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>

            {showManualCookie && (
              <form onSubmit={(e) => void handleSubmitCookie(e)} className="mt-2.5 space-y-2.5 animate-fade-soft">
                <textarea
                  rows={3}
                  value={cookieInput}
                  onChange={(e) => setCookieInput(e.target.value)}
                  placeholder={
                    activeProvider === 'netease'
                      ? '粘贴包含 MUSIC_U=... 的网易云 Cookie 字符串'
                      : '粘贴从汽水音乐网页复制的完整 Cookie 字符串'
                  }
                  className="w-full rounded-xl p-2.5 text-[12px] outline-none resize-none"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)',
                    color: 'var(--text-primary)'
                  }}
                />
                <button
                  type="submit"
                  disabled={submittingCookie || !cookieInput.trim()}
                  className="w-full h-8 rounded-xl text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-opacity hover:opacity-90 disabled:opacity-40 cursor-pointer"
                  style={{
                    background: 'var(--surface-2)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  {submittingCookie && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>验证并加密保存 Cookie</span>
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
