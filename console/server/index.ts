/**
 * Single-process entrypoint for the optional teaching console.
 * Attaches to (or starts) the Raft Compose project, builds console/web in
 * memory via Vite, and serves same-origin HTTP/SSE observation endpoints.
 */
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { configuredTargets, configuredVolumes, readComposeConfig } from '../../scripts/compose.ts';
import { docker, labNodeIds, membershipLab, nodeIds } from '../../scripts/docker.ts';
import { clusterReader, executeTeachingAction, parseTeachingAction } from './cluster.ts';
import type { NodeTarget } from './cluster.ts';
import { liveEvents } from './events.ts';
import { evidenceReader } from './evidence.ts';
import { createJobRunner, parseJobAction } from './jobs.ts';
import { transactionReader } from './transaction.ts';

const consoleDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRoot = resolve(consoleDir, '..');
process.chdir(repoRoot);

const host = '127.0.0.1';
const port = Number(process.env.CONSOLE_PORT ?? 5173);
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function attachOrStartCluster(): { targets: NodeTarget[]; project?: string; mode: string; warning?: string } {
  let targets: NodeTarget[] = labNodeIds.map(nodeId => ({ nodeId }));
  let project: string | undefined;
  try {
    const config = readComposeConfig();
    project = config.name;
    targets = configuredTargets(config, labNodeIds);
    if (docker(['compose', 'ps', '--all', '--quiet', ...labNodeIds], () => {})) {
      return { targets, project, mode: 'attached' };
    }
    for (const volume of configuredVolumes(config, labNodeIds)) docker(['volume', 'create', volume], () => {});
    docker(['compose', 'build', '--provenance=false', nodeIds[0]]);
    docker(['compose', 'up', '--detach', '--no-build', '--no-recreate', '--wait', '--wait-timeout', '60', ...labNodeIds]);
    return { targets, project, mode: 'initialized' };
  } catch (error) {
    return { targets, project, mode: 'degraded', warning: error instanceof Error ? error.message : String(error) };
  }
}

const assets = new Map<string, { type: string; body: string | Buffer }>();
const bundle = await build({ configFile: resolve(consoleDir, 'vite.config.ts'), build: { write: false } });
for (const out of Array.isArray(bundle) ? bundle : [bundle]) {
  if (!('output' in out)) continue;
  for (const asset of out.output) {
    const type = mime[extname(asset.fileName)] ?? 'application/octet-stream';
    const body = asset.type === 'chunk' ? asset.code : asset.source;
    assets.set(asset.fileName === 'index.html' ? '/' : `/${asset.fileName}`,
      { type, body: typeof body === 'string' ? body : Buffer.from(body) });
  }
}

const server = createServer({ requestTimeout: 10000 });
server.listen(port, host);
await once(server, 'listening');

const cluster = attachOrStartCluster();
const events = liveEvents(cluster.targets.map(t => t.nodeId), { membershipLab, cwd: repoRoot });
const evidence = evidenceReader(resolve(repoRoot, 'evidence'));
const jobs = createJobRunner(repoRoot);
const readTransaction = transactionReader(undefined, repoRoot);
const readCluster = clusterReader(cluster.targets, {
  project: cluster.project, startupWarning: cluster.warning, readRpc: events.recentRpc,
});

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    .end(JSON.stringify(data));
}

async function readJson(req: AsyncIterable<Buffer | string>): Promise<unknown> {
  let body = '';
  for await (const chunk of req) body += chunk;
  return JSON.parse(body || 'null');
}

server.on('request', async (req, res) => {
  const path = req.url?.split('?', 1)[0] ?? '/';
  try {
    if (req.method === 'POST' && path === '/api/action') {
      const action = parseTeachingAction(await readJson(req));
      if (!action) return json(res, 400, { error: '无效的 KV 操作参数' });
      const result = await executeTeachingAction(action, {
        targets: cluster.targets, readStatuses: readCluster, publish: e => events.publish(e),
      });
      return json(res, result.ok ? 200 : 503, result);
    }
    if (req.method === 'POST' && path === '/api/jobs') {
      const action = parseJobAction(await readJson(req));
      if (!action) return json(res, 400, { error: '不支持的实验或节点操作' });
      return json(res, 202, jobs.start(action));
    }
    if (req.method !== 'GET') return res.writeHead(405).end();

    if (path === '/api/cluster') return json(res, 200, await readCluster());
    if (path === '/api/jobs') return json(res, 200, { project: cluster.project, busy: jobs.busy(), jobs: jobs.list() });
    if (path === '/api/events/stream') {
      const cursor = req.headers['last-event-id'];
      events.subscribe(res, typeof cursor === 'string' ? cursor : undefined);
      return;
    }
    const txn = /^\/api\/transaction\/(status|wal|recovery|as-of)$/.exec(path)?.[1];
    if (txn === 'status' || txn === 'wal' || txn === 'recovery' || txn === 'as-of') {
      const sample = await readTransaction(txn, new URLSearchParams(req.url?.slice(path.length + 1)));
      return json(res, sample.status, sample.data);
    }
    if (path === '/api/runs') return json(res, 200, await evidence.list());
    const run = /^\/api\/runs\/([^/]+)\/([^/]+)(?:\/files\/([^/]+))?$/.exec(path);
    if (run) {
      const [, experimentId, runId, name] = run;
      if (name) {
        const target = await evidence.file(experimentId, runId, name);
        if (!target) return json(res, 404, { error: 'Evidence 文件不存在' });
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        createReadStream(target.path).pipe(res);
        return;
      }
      const detail = await evidence.detail(experimentId, runId);
      return detail ? json(res, 200, detail) : json(res, 404, { error: '实验记录不存在' });
    }
    const asset = assets.get(path);
    if (asset) return res.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-cache' }).end(asset.body);
    res.writeHead(404).end();
  } catch (error) {
    json(res, 400, { error: error instanceof Error ? error.message : String(error) });
  }
});

const shutdown = () => { events.close(); server.close(() => process.exit(0)); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
if (cluster.warning) console.warn(`Compose: ${cluster.warning}`);
console.log(`MiniDB Teaching Console (${cluster.mode}): http://${host}:${port}`);
