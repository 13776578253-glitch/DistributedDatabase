/** Minimal HTTP and polling helpers for console/web. */
import { useEffect, useState } from 'react';

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
  return body as T;
}

export async function postJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
  return body as T;
}

export function usePolling<T>(url: string | undefined, intervalMs: number, revision = 0) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!url) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = new AbortController();

    async function load() {
      try {
        const next = await getJson<T>(url!, AbortSignal.any([stop.signal, AbortSignal.timeout(3000)]));
        if (active) { setData(next); setError(''); }
      } catch (err) {
        if (active && !stop.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (active && intervalMs > 0) timer = setTimeout(load, intervalMs);
      }
    }
    void load();
    return () => { active = false; stop.abort(); clearTimeout(timer); };
  }, [url, intervalMs, revision]);

  return { data, error };
}

const clockFmt = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const formatClock = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? clockFmt.format(new Date(ms)) : iso;
};
