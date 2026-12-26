import { hasProviderCapability, ONLINE_PROVIDERS, PROVIDER_META } from '@shared/providers';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Loader2, Lock, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { OnlineProviderId, UnifiedPlaylist } from '@shared/types';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePresence } from '@renderer/utils/use-presence';

export type PlaylistEditorMode = 'create' | 'rename' | 'delete';

export interface PlaylistEditorModalProps {
  open: boolean;
  provider?: OnlineProviderId;
  mode: PlaylistEditorMode;
  playlist?: UnifiedPlaylist | null;
  onClose: () => void;
  onSuccess?: (created?: UnifiedPlaylist) => void;
}

const MODAL_CLOSE_MS = 210;
const MAX_PLAYLIST_NAME_LEN = 80;

export function PlaylistEditorModal({
  open,
  mode,
  playlist = null,
  provider = ONLINE_PROVIDERS[0],
  onClose,
  onSuccess
}: PlaylistEditorModalProps) {
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const renamePlaylist = useLibraryStore((s) => s.renamePlaylist);
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist);

  const [name, setName] = useState('');
  const [privacy, setPrivacy] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const { rendered, visible } = usePresence(open, MODAL_CLOSE_MS);

  // 打开弹窗时初始化表单状态并聚焦输入框（删除模式聚焦弹窗容器以便直接 Enter 确认或 Esc 取消）
  useEffect(() => {
    if (!open) return;
    setSubmitting(false);
    if (mode === 'rename') {
      setName(playlist?.name ?? '');
      setPrivacy(false);
    } else if (mode === 'create') {
      setName('');
      setPrivacy(false);
    }
    const raf = window.requestAnimationFrame(() => {
      if (mode === 'create' || mode === 'rename') {
        inputRef.current?.focus();
        if (mode === 'rename') {
          inputRef.current?.select();
        }
      } else {
        dialogRef.current?.focus();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, mode, playlist?.uid, playlist?.name, provider]);

  // 捕获阶段拦截 Escape 阻止冒泡至 App 全局播控/浮层关闭快捷键
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        if (!submitting) {
          onClose();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, submitting, onClose]);

  const target = mode === 'create' ? provider : (playlist?.provider ?? provider);
  if (!rendered || !hasProviderCapability(target, 'library.playlistCrud')) return null;

  const isLikedProtected = (mode === 'rename' || mode === 'delete') && Boolean(playlist?.isLiked);
  const trimmedName = name.trim();
  const canSubmit =
    !submitting &&
    !isLikedProtected &&
    (mode === 'delete'
      ? Boolean(playlist)
      : trimmedName.length > 0 && trimmedName.length <= MAX_PLAYLIST_NAME_LEN && (mode === 'create' || Boolean(playlist)));

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      if (mode === 'create') {
        const created = await createPlaylist(trimmedName, privacy, target);
        if (created) {
          onSuccess?.(created);
          onClose();
        }
      } else if (mode === 'rename' && playlist) {
        const ok = await renamePlaylist(playlist.id, trimmedName, target);
        if (ok) {
          onSuccess?.();
          onClose();
        }
      } else if (mode === 'delete' && playlist) {
        const ok = await deletePlaylist(playlist.id, target);
        if (ok) {
          onSuccess?.();
          onClose();
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const stateAttr = visible ? 'open' : 'closed';
  const titleText =
    mode === 'create' ? '新建歌单' : mode === 'rename' ? '重命名歌单' : '删除歌单';
  const submitLabel =
    mode === 'create' ? '创建歌单' : mode === 'rename' ? '保存名称' : '确认删除';

  const modalContent = (
    <div
      data-state={stateAttr}
      className="qianli-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={titleText}
        data-state={stateAttr}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            if (!submitting) onClose();
            return;
          }
          if (
            mode === 'delete' &&
            e.key === 'Enter' &&
            !e.repeat &&
            !(e.target instanceof HTMLButtonElement)
          ) {
            e.preventDefault();
            e.stopPropagation();
            void handleSubmit();
          }
        }}
        className="qianli-modal-panel w-full max-w-[400px] max-h-[calc(100vh-32px)] flex flex-col rounded-2xl overflow-hidden backdrop-blur-2xl outline-none"
        style={{
          background: 'var(--modal-bg)',
          border: '1px solid var(--dock-border)',
          boxShadow: 'var(--shadow-dock)'
        }}
      >
        {/* 头部标题栏 */}
        <div
          className="px-5 pt-4 pb-3 shrink-0 flex items-center justify-between gap-2"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            {mode === 'create' ? (
              <Plus className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
            ) : mode === 'rename' ? (
              <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-500" />
            )}
            <span className="text-[13.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {titleText}
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!submitting) onClose();
            }}
            disabled={submitting}
            aria-label="关闭弹窗"
            className="qianli-press-icon qianli-ripple w-7 h-7 rounded-lg flex items-center justify-center acrylic-hover disabled:opacity-40 cursor-pointer shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 表单主体 */}
        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4 overflow-y-auto thin-scroll">
          {mode === 'delete' ? (
            <div
              className="p-3.5 rounded-xl space-y-1.5"
              style={{
                background: 'rgba(244, 63, 94, 0.08)',
                border: '1px solid rgba(244, 63, 94, 0.24)'
              }}
            >
              <p className="text-[13px] font-medium leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                确定要删除歌单「{playlist?.name ?? ''}」吗？
              </p>
              <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                此操作将同步删除{PROVIDER_META[target].name}中的该歌单，且删除后无法恢复。
              </p>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="playlist-editor-name"
                    className="text-[12px] font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    歌单名称
                  </label>
                  <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {trimmedName.length} / {MAX_PLAYLIST_NAME_LEN}
                  </span>
                </div>
                <input
                  id="playlist-editor-name"
                  ref={inputRef}
                  type="text"
                  value={name}
                  maxLength={MAX_PLAYLIST_NAME_LEN}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!submitting) onClose();
                    }
                  }}
                  placeholder={mode === 'create' ? '输入新歌单名称…' : '输入新的歌单名称…'}
                  className="w-full h-10 px-3.5 rounded-xl text-[13px] outline-none transition-colors"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)',
                    color: 'var(--text-primary)'
                  }}
                />
              </div>

              {mode === 'create' && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={privacy}
                  data-btn="row"
                  data-switch-card="true"
                  onClick={() => setPrivacy((prev) => !prev)}
                  className="w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-3 text-left cursor-pointer"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Lock className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                        设为隐私歌单
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        仅自己可见，不会在主页公开展示
                      </div>
                    </div>
                  </div>
                  <span
                    aria-hidden="true"
                    className="w-[36px] h-[20px] rounded-full p-[2px] transition-colors shrink-0 flex items-center"
                    style={{
                      background: privacy ? 'var(--am-accent)' : 'var(--surface-2)',
                      boxShadow: privacy
                        ? 'inset 0 1px 1px rgba(0, 0, 0, 0.14)'
                        : 'inset 0 0 0 1px var(--border-subtle)'
                    }}
                  >
                    <span
                      className="qianli-switch-thumb w-[16px] h-[16px] rounded-full"
                      style={{
                        background: '#ffffff',
                        boxShadow: '0 1px 3px rgba(0, 0, 0, 0.28)'
                      }}
                    />
                  </span>
                </button>
              )}
            </div>
          )}

          {/* 底部按钮区 */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium acrylic-hover disabled:opacity-40 cursor-pointer"
              style={{
                background: 'var(--surface-1)',
                border: '1px solid var(--divider)',
                color: 'var(--text-secondary)'
              }}
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              data-btn="primary"
              data-tone={mode === 'delete' ? 'danger' : undefined}
              data-ripple="accent"
              className={`qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-40 cursor-pointer ${
                mode === 'delete' ? 'bg-rose-500 text-white' : ''
              }`}
              style={
                mode === 'delete'
                  ? undefined
                  : {
                      background: 'var(--accent-btn-bg)',
                      color: 'var(--accent-btn-text)'
                    }
              }
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : mode === 'delete' ? (
                <Trash2 className="w-3.5 h-3.5" />
              ) : null}
              <span>{submitting ? '处理中…' : submitLabel}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}
