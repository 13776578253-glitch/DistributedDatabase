/** Discovers the standalone transaction container port and proxies read-only APIs. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const paths = {
  status: '/txn/status',
  wal: '/internal/txn/wal',
  recovery: '/internal/txn/recovery',
  'as-of': '/txn/as-of',
} as const;

export function transactionReader(project = process.env.CONSOLE_TXN_PROJECT ?? 'minidb-txn', cwd = process.cwd()) {
  async function address() {
    const { stdout } = await exec(
      'docker', ['compose', '-f', 'compose.transaction.yaml', '-p', project, 'port', 'transaction', '8080'],
      { cwd, encoding: 'utf8', timeout: 1800, windowsHide: true },
    );
    const host = stdout.trim();
    if (!/^127\.0\.0\.1:\d+$/.test(host)) throw new Error('Invalid transaction listener');
    return `http://${host}`;
  }

  let discovery: Promise<string> | undefined;
  return async (query: keyof typeof paths, params = new URLSearchParams()) => {
    const key = params.get('key');
    const lsn = params.get('lsn');
    if (query === 'as-of' && (!key || !lsn || !/^\d+$/.test(lsn))) {
      return { status: 400, data: { error: '请输入有效的键和非负整数 LSN' } };
    }
    try {
      discovery ??= address().finally(() => { discovery = undefined; });
      const url = new URL(paths[query], await discovery);
      if (query === 'as-of') url.search = new URLSearchParams({ key: key!, lsn: lsn! }).toString();
      const res = await fetch(url, { signal: AbortSignal.timeout(1800) });
      if (!res.ok) {
        await res.body?.cancel();
        return {
          status: query === 'as-of' && res.status === 400 ? 400 : 502,
          data: { error: query === 'as-of' && res.status === 400 ? 'LSN 超出 WAL 范围' : `事务服务返回 HTTP ${res.status}` },
        };
      }
      return { status: 200, data: await res.json() };
    } catch {
      return { status: 503, data: { error: `事务服务未启动或不可达 · ${project}` } };
    }
  };
}
