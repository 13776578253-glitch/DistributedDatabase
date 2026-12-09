/** Read-only viewer for completed experiment Evidence directories. */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { experimentIds } from '../../src/contracts/history.ts';
import type { ExperimentId, ExperimentResult, RunDetail, RunSummary } from '../shared/types.ts';
import { parseEvidenceLine } from './events.ts';

const allowedFiles = ['command.txt', 'metadata.json', 'events.jsonl', 'raw.log', 'result.json', 'probe.mjs'];
const runPattern = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z--[0-9a-f]{8}$/;
const isExperiment = (value: string): value is ExperimentId => (experimentIds as readonly string[]).includes(value);

export function evidenceReader(root = 'evidence') {
  async function resolveFile(experimentId: string, runId: string, name: string) {
    if (!isExperiment(experimentId) || !runPattern.test(runId) || !allowedFiles.includes(name)) return;
    const target = join(root, experimentId, runId, name);
    const info = await stat(target).catch(() => undefined);
    if (info?.isFile()) return { path: target, size: info.size };
  }

  async function readText(experimentId: string, runId: string, name: string) {
    const file = await resolveFile(experimentId, runId, name);
    if (!file || file.size > 2 * 1024 * 1024) return;
    return readFile(file.path, 'utf8');
  }

  async function readResult(experimentId: ExperimentId, runId: string): Promise<ExperimentResult | undefined> {
    try {
      const text = await readText(experimentId, runId, 'result.json');
      if (!text) return;
      const value = JSON.parse(text) as ExperimentResult;
      if (value?.experimentId !== experimentId || value.runId !== runId) return;
      return value;
    } catch { return; }
  }

  return {
    file: resolveFile,
    async list(): Promise<RunSummary[]> {
      const runs: RunSummary[] = [];
      for (const experimentId of experimentIds) {
        const entries = await readdir(join(root, experimentId), { withFileTypes: true }).catch(() => []);
        const ids = entries.filter(e => e.isDirectory() && runPattern.test(e.name))
          .map(e => e.name).sort().reverse().slice(0, 60);
        for (const runId of ids) {
          const res = await readResult(experimentId, runId);
          if (res) runs.push({ experimentId, runId, startedAt: res.startedAt, status: res.status });
        }
      }
      return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    },
    async detail(experimentId: string, runId: string): Promise<RunDetail | undefined> {
      if (!isExperiment(experimentId)) return;
      const result = await readResult(experimentId, runId);
      if (!result) return;
      const [lines, metaText, ...present] = await Promise.all([
        readText(experimentId, runId, 'events.jsonl'),
        readText(experimentId, runId, 'metadata.json'),
        ...allowedFiles.map(async name => await resolveFile(experimentId, runId, name) ? name : undefined),
      ]);
      let metadata: unknown = null;
      try { if (metaText) metadata = JSON.parse(metaText); } catch { /* 原始文件仍可读 */ }
      let invalidLines = 0;
      const events = (lines ?? '').split(/\r?\n/).flatMap((line, idx) => {
        if (!line.trim()) return [];
        const event = parseEvidenceLine(line, idx + 1);
        if (event) return [event];
        invalidLines++;
        return [];
      });
      return { result, metadata, events, invalidLines, files: present.filter((n): n is string => Boolean(n)) };
    },
  };
}
