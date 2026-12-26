import { useState } from 'react';
import { Bookmark, ChevronDown, RotateCcw, Trash2 } from 'lucide-react';
import { queueSnapshot, usePlayerStore, type QueueSnapshot } from '../stores/player-store';
import { useUiStore } from '../stores/ui-store';

function access<T>(operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('qianli-queue-shelf', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('queues');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('queues', 'readwrite');
        tx.onabort = () => reject(tx.error);
        const request = operation(tx.objectStore('queues'));
        tx.oncomplete = () => resolve(request.result);
      } catch (err) {
        reject(err);
      } finally {
        db.close();
      }
    };
  });
}

export function QueueShelf() {
  const previous = usePlayerStore(s => s.previousQueue);
  const restore = usePlayerStore(s => s.restoreQueue);
  const toast = useUiStore(s => s.showToast);
  const [keys, setKeys] = useState<string[]>();
  const [name, setName] = useState('');
  const [remove, setRemove] = useState('');
  const error = () => toast('无法读写常用队列，请检查本地存储');
  async function refresh() {
    try { setKeys((await access(store => store.getAllKeys())).map(String)); }
    catch { error(); }
  }
  return (
    <section
      className="px-3.5 py-2 text-xs shrink-0"
      style={{ borderBottom: '1px solid var(--divider)' }}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => (keys ? setKeys(undefined) : void refresh())}
          className="qianli-press qianli-ripple h-[26px] px-2 rounded-[8px] text-[11.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover cursor-pointer"
          style={{
            background: keys ? 'var(--surface-2)' : 'transparent',
            color: keys ? 'var(--text-primary)' : 'var(--text-secondary)'
          }}
        >
          <Bookmark className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--am-accent-text)' }} aria-hidden="true" />
          <span>{keys ? '收起常用队列' : '常用队列'}</span>
          <ChevronDown
            className={`w-3 h-3 shrink-0 transition-transform duration-200 ${keys ? 'rotate-180' : ''}`}
            style={{ color: 'var(--text-muted)' }}
            aria-hidden="true"
          />
        </button>
        {previous && (
          <button
            type="button"
            onClick={() => restore(previous)}
            className="qianli-press qianli-ripple h-[26px] px-2.5 rounded-[8px] text-[11px] font-medium inline-flex items-center gap-1 acrylic-hover cursor-pointer"
            style={{
              background: 'var(--surface-1)',
              border: '1px solid var(--divider)',
              color: 'var(--am-accent-text)'
            }}
          >
            <RotateCcw className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>恢复上一队列</span>
          </button>
        )}
      </div>
      {keys && (
        <div className="space-y-2 mt-2 max-h-40 overflow-y-auto thin-scroll pr-0.5">
          <form
            className="flex items-center gap-1.5"
            onSubmit={async (e) => {
              e.preventDefault();
              const title = name.trim();
              const snapshot = queueSnapshot(usePlayerStore.getState());
              if (!snapshot.queue.length) return toast('当前队列为空');
              if (!title || keys.includes(title)) return toast('请输入未使用的队列名');
              try {
                await access((store) => store.add(snapshot, title));
                setName('');
                await refresh();
              } catch {
                error();
              }
            }}
          >
            <div
              className="am-search-field flex-1 min-w-0 h-7 px-2.5 rounded-[8px] flex items-center"
              style={{
                background: 'var(--surface-1)',
                border: '1px solid var(--divider)'
              }}
            >
              <input
                className="w-full min-w-0 bg-transparent text-[11.5px] outline-none placeholder:opacity-55"
                style={{ color: 'var(--text-primary)' }}
                placeholder="队列名称"
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <button
              type="submit"
              className="qianli-press qianli-ripple h-7 px-2.5 rounded-[8px] text-[11px] font-medium shrink-0 acrylic-hover cursor-pointer"
              style={{
                background: 'var(--am-accent-soft)',
                border: '1px solid var(--am-accent-border)',
                color: 'var(--am-accent-text)'
              }}
            >
              保存完整队列
            </button>
          </form>
          {keys.length === 0 ? (
            <p className="px-2 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              暂无已保存的常用队列
            </p>
          ) : (
            <div className="space-y-0.5">
              {keys.map((key) => (
                <div
                  key={key}
                  className="h-7 px-2 rounded-[8px] flex items-center gap-1.5 transition-colors hover:bg-[var(--surface-1)]"
                >
                  <button
                    type="button"
                    data-btn="ghost"
                    className="truncate flex-1 min-w-0 text-left text-[11.5px] font-medium cursor-pointer"
                    style={{ color: 'var(--text-primary)' }}
                    title="恢复并暂停"
                    onClick={async () => {
                      try {
                        const saved = await access<QueueSnapshot>((store) => store.get(key));
                        restore(saved);
                        setKeys(undefined);
                      } catch {
                        error();
                      }
                    }}
                  >
                    {key}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (remove !== key) return setRemove(key);
                      try {
                        await access((store) => store.delete(key));
                        setRemove('');
                        await refresh();
                      } catch {
                        error();
                      }
                    }}
                    data-btn="secondary"
                    data-tone="danger"
                    className={`qianli-press h-[22px] px-2 rounded-[6px] text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer ${
                      remove === key
                        ? 'bg-rose-500/18 text-rose-500 hover:bg-rose-500/25'
                        : 'acrylic-hover text-[var(--text-muted)] hover:text-rose-500'
                    }`}
                  >
                    {remove !== key && <Trash2 className="w-3 h-3 shrink-0" aria-hidden="true" />}
                    <span>{remove === key ? '确认删除' : '删除'}</span>
                  </button>
                  {remove === key && (
                    <button
                      type="button"
                      onClick={() => setRemove('')}
                      className="qianli-press h-[22px] px-2 rounded-[6px] text-[11px] font-medium shrink-0 acrylic-hover cursor-pointer"
                      style={{
                        background: 'var(--surface-2)',
                        color: 'var(--text-secondary)'
                      }}
                    >
                      取消
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
