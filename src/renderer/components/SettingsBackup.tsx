import { ONLINE_PROVIDERS } from '@shared/providers';
import { Download, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createBackup, parseBackup, restoreBackup } from '../stores/settings-backup';
import { useAuthStore } from '../stores/auth-store';
import { useUiStore } from '../stores/ui-store';

export function SettingsBackup() {
  const statuses = useAuthStore(s => s.statuses);
  const scope = ONLINE_PROVIDERS.flatMap(p => {
    const account = statuses[p];
    return account.loggedIn && account.accountId ? [p + ':user:' + account.accountId] : [];
  });
  const input = useRef<HTMLInputElement>(null);
  const revokeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastUrlRef = useRef<string | null>(null);
  const [pending, setPending] = useState<ReturnType<typeof parseBackup>>();
  const [isRestoring, setIsRestoring] = useState(false);
  const toast = useUiStore(s => s.showToast);

  useEffect(() => () => {
    if (revokeTimerRef.current) clearTimeout(revokeTimerRef.current);
    if (lastUrlRef.current) URL.revokeObjectURL(lastUrlRef.current);
  }, []);

  function download() {
    if (revokeTimerRef.current) clearTimeout(revokeTimerRef.current);
    if (lastUrlRef.current) URL.revokeObjectURL(lastUrlRef.current);
    const file = new Blob([JSON.stringify(createBackup(scope), null, 2)], { type:'application/json' });
    const url = URL.createObjectURL(file);
    lastUrlRef.current = url;
    const link = document.createElement('a');
    link.href = url;
    link.download = '浅璃设置-' + new Date().toISOString().slice(0,10) + '.json';
    link.click();
    revokeTimerRef.current = setTimeout(() => {
      URL.revokeObjectURL(url);
      if (lastUrlRef.current === url) lastUrlRef.current = null;
      revokeTimerRef.current = null;
    }, 2000);
  }

  return (
    <section>
      <div className="qianli-settings-heading">
        <h3 className="font-semibold">设置备份与恢复</h3>
      </div>
      <div className="qianli-settings-card">
        <div className="qianli-settings-row flex flex-wrap items-center justify-between gap-3">
          <p className="qianli-settings-row-desc min-w-0 flex-1 basis-64">
            包含主题、播放偏好、音效、歌词、快捷键和当前账号的歌单布局。不会导出登录凭证或音乐文件。
          </p>
          <div className="flex items-center gap-2">
            <button className="qianli-settings-action qianli-press" onClick={download}>
              <Download className="size-4" aria-hidden="true" />
              导出设置
            </button>
            <button className="qianli-settings-action qianli-press" onClick={() => input.current?.click()}>
              <Upload className="size-4" aria-hidden="true" />
              导入备份
            </button>
            <input
              hidden
              ref={input}
              type="file"
              accept=".json"
              onChange={async e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setPending(undefined);
                try {
                  if (file.size > 2 * 1024 * 1024) throw Error();
                  setPending(parseBackup(await file.text()));
                } catch { toast('无法读取，请选择 2 MB 以内的浅璃设置备份'); }
              }}
            />
          </div>
        </div>
        {pending && (
          <div className="qianli-settings-row flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 basis-64 text-[13px] leading-relaxed">
              将覆盖当前偏好，包括开机启动（{pending.settings.launchAtLogin ? '开' : '关'}）。
              {pending.sidebars.some(s => scope.includes(s.scope)) ? '将同步恢复匹配账号的歌单布局。' : '保留当前歌单布局。'}
            </p>
            <div className="flex gap-2">
              <button
                className="qianli-settings-action qianli-press"
                disabled={isRestoring}
                onClick={() => setPending(undefined)}
              >
                取消
              </button>
              <button
                className="qianli-settings-action qianli-press am-btn-primary"
                disabled={isRestoring}
                onClick={() => {
                  if (isRestoring) return;
                  setIsRestoring(true);
                  void restoreBackup(pending, scope)
                    .then((res) => {
                      if (res.ok) {
                        setPending(undefined);
                      }
                      toast(res.message);
                    })
                    .catch(() => {
                      toast('无法恢复，请检查本机存储空间');
                    })
                    .finally(() => {
                      setIsRestoring(false);
                    });
                }}
              >
                {isRestoring ? '应用中...' : '确认恢复'}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
