/** Reads Compose configuration for core Raft scripts without console dependencies. */
import { docker, nodeIds } from './docker.ts';

export interface ComposeConfig {
  name: string;
  services: Record<string, {
    image?: string;
    ports?: { target: number; published: string; host_ip: string; protocol: string }[];
    volumes?: { type: string; source: string; target: string }[];
  }>;
  volumes: Record<string, { name: string; external?: boolean }>;
}

export function readComposeConfig(runDocker = docker): ComposeConfig {
  const config = JSON.parse(runDocker(['compose', 'config', '--format', 'json'], () => {}, 3000)) as ComposeConfig;
  if (typeof config.name !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(config.name)) {
    throw new Error('Invalid Compose project name');
  }
  return config;
}

export function configuredTargets(config: ComposeConfig, members = nodeIds) {
  return members.map(nodeId => {
    const ports = config.services[nodeId]?.ports?.filter(port =>
      port.target === 8080 && port.host_ip === '127.0.0.1' && port.protocol === 'tcp') ?? [];
    const port = Number(ports[0]?.published);
    if (ports.length !== 1 || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`${nodeId} requires one published loopback port for TCP 8080`);
    }
    return { nodeId, address: `http://127.0.0.1:${port}` };
  });
}

export function configuredVolumes(config: ComposeConfig, members = nodeIds) {
  const volumes = members.map(nodeId => {
    const mount = config.services[nodeId]?.volumes?.find(volume =>
      volume.type === 'volume' && volume.target === '/data');
    const volume = mount && config.volumes[mount.source];
    if (!volume?.external || typeof volume.name !== 'string' || !/^[a-z0-9][a-z0-9_.-]*$/i.test(volume.name)) {
      throw new Error(`${nodeId} requires an external /data volume`);
    }
    return volume.name;
  });
  if (new Set(volumes).size !== members.length) throw new Error('Raft members require separate data volumes');
  return volumes;
}
