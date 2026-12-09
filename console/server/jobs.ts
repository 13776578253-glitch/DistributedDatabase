/**
 * Single-slot in-memory job runner for the console. Directly spawns the core
 * CLI experiment script (scripts/experiment.ts) or docker compose restart.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { runnableExperiments } from '../../src/contracts/history.ts';
import { labNodeIds, membershipLab } from '../../scripts/docker.ts';
import type { ConsoleJob, ConsoleJobAction } from '../shared/types.ts';

export function parseJobAction(input: unknown): ConsoleJobAction | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const raw = input as Record<string, unknown>;
  if (raw.kind === 'experiment' && (runnableExperiments as readonly string[]).includes(String(raw.experimentId))) {
    return { kind: 'experiment', experimentId: raw.experimentId as (typeof runnableExperiments)[number] };
  }
  if (raw.kind === 'restart-node' && typeof raw.nodeId === 'string' && labNodeIds.includes(raw.nodeId)) {
    return { kind: 'restart-node', nodeId: raw.nodeId };
  }
}

export function createJobRunner(cwd = process.cwd()) {
  const history: ConsoleJob[] = [];
  let active: ConsoleJob | undefined;

  function start(action: ConsoleJobAction): ConsoleJob {
    if (active) throw new Error('已有实验或重启任务正在执行，请等待完成');
    if (membershipLab && action.kind === 'experiment') throw new Error('网页实验调度适用于五节点环境');

    const job: ConsoleJob = {
      id: randomUUID(), action, status: 'running', startedAt: new Date().toISOString(),
    };
    active = job;
    history.unshift(job);
    if (history.length > 10) history.pop();

    const [cmd, args] = action.kind === 'experiment'
      ? [process.execPath, ['scripts/experiment.ts', action.experimentId]]
      : ['docker', ['compose', 'restart', action.nodeId]];
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    child.stderr.on('data', chunk => { output += String(chunk); });
    child.on('error', error => {
      job.status = 'failed';
      job.error = error.message;
      if (active === job) active = undefined;
    });
    child.on('close', code => {
      if (action.kind === 'experiment') {
        const match = /(R0[123]|E[12])\s+(PASS|FAIL|INCONCLUSIVE)\s+evidence[\\/](?:R0[123]|E[12])[\\/](\S+)/.exec(output);
        if (match) {
          job.verdict = match[2] as ConsoleJob['verdict'];
          job.runId = match[3];
        }
      }
      job.status = code === 0 && job.verdict !== 'FAIL' ? 'succeeded' : 'failed';
      if (job.status === 'failed' && !job.error) {
        job.error = output.trim().split(/\r?\n/).at(-1) || `进程退出码 ${code}`;
      }
      if (active === job) active = undefined;
    });
    return job;
  }

  return {
    list: () => history,
    busy: () => Boolean(active),
    start,
  };
}
