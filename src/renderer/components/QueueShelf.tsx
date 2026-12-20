import { useState } from 'react';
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
  return <section className="px-4 py-2 text-xs border-b border-[var(--divider)]">
    <div className="flex justify-between text-[var(--am-accent-text)]">
      <button onClick={() => keys ? setKeys(undefined) : void refresh()}>{keys ? '收起常用队列' : '常用队列'}</button>
      {previous && <button onClick={() => restore(previous)}>恢复上一队列</button>}
    </div>
    {keys && <div className="space-y-2 mt-2 max-h-40 overflow-y-auto thin-scroll">
      <form className="flex gap-2" onSubmit={async e => {
        e.preventDefault();
        const title = name.trim();
        const snapshot = queueSnapshot(usePlayerStore.getState());
        if (!snapshot.queue.length) return toast('当前队列为空');
        if (!title || keys.includes(title)) return toast('请输入未使用的队列名');
        try {
          await access(store => store.add(snapshot, title));
          setName('');
          await refresh();
        } catch { error(); }
      }}>
        <input className="flex-1 min-w-0 px-2 h-7 rounded-lg bg-[var(--surface-1)]" placeholder="队列名称" maxLength={40}
          value={name} onChange={e => setName(e.target.value)}/>
        <button>保存完整队列</button>
      </form>
      {keys.map(key => <div key={key} className="flex gap-2">
        <button className="truncate flex-1 text-left" title="恢复并暂停" onClick={async () => {
          try {
            const saved = await access<QueueSnapshot>(store => store.get(key));
            restore(saved);
            setKeys(undefined);
          } catch { error(); }
        }}>{key}</button>
        <button onClick={async () => {
          if (remove !== key) return setRemove(key);
          try { await access(store => store.delete(key)); setRemove(''); await refresh(); }
          catch { error(); }
        }}>{remove === key ? '确认删除' : '删除'}</button>
        {remove === key && <button onClick={() => setRemove('')}>取消</button>}
      </div>)}
    </div>}
  </section>;
}
