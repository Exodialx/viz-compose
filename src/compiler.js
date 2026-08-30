import { toMermaidSafeId } from './parser.js';

function escapeMermaidLabel(input) {
  return String(input).replace(/"/g, '&quot;');
}

function normalizePublicPort(portValue) {
  const raw = String(portValue ?? '').trim();

  if (!raw) {
    return null;
  }

  if (raw.includes(':')) {
    const segments = raw.split(':');
    const hostPort = segments[segments.length - 2];
    return hostPort && /^\d+$/.test(hostPort) ? hostPort : null;
  }

  if (/^\d+$/.test(raw)) {
    return raw;
  }

  return null;
}

function buildNodeLabel(node) {
  const serviceName = node?.name ?? 'service';
  const imageValue = typeof node?.image === 'string' && node.image.trim() ? node.image.trim() : null;
  const containerValue = typeof node?.containerName === 'string' && node.containerName.trim() ? node.containerName.trim() : null;
  const buildValue = node?.build ? '🔨 Source Build' : null;

  const intro = `<b>${escapeMermaidLabel(serviceName)}</b>`;
  const media = buildValue ? `<small>${buildValue}</small>` : `<small>📦 ${escapeMermaidLabel(imageValue || 'image:unknown')}</small>`;
  const container = containerValue ? `<br><small>🧱 ${escapeMermaidLabel(containerValue)}</small>` : '';

  return `${intro}<br>${media}${container}`;
}

export function compileMermaid(nodes, warnings = []) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return 'flowchart TD';
  }

  const lines = ['flowchart TD'];
  const renderedNodes = new Set();
  const flaggedServiceIds = new Set();

  for (const warning of warnings) {
    if (warning && warning.service) {
      flaggedServiceIds.add(toMermaidSafeId(warning.service));
    }
  }

  const uniqueNetworks = [...new Set(nodes.flatMap((node) => node.networks ?? []))];

  for (const networkName of uniqueNetworks) {
    const networkId = toMermaidSafeId(networkName);
    const networkServices = nodes.filter((node) => (node.networks ?? [])[0] === networkName);

    lines.push(`  subgraph ${networkId} ["${escapeMermaidLabel(networkName)} Network"]`);

    for (const service of networkServices) {
      const serviceId = toMermaidSafeId(service.id ?? service.name ?? 'service');
      lines.push(`    ${serviceId}["${buildNodeLabel(service)}"]`);
      renderedNodes.add(serviceId);
    }

    lines.push('  end');
  }

  for (const node of nodes) {
    const serviceId = toMermaidSafeId(node.id ?? node.name ?? 'service');
    const networks = node.networks ?? [];

    if (!networks.length || !renderedNodes.has(serviceId)) {
      lines.push(`  ${serviceId}["${buildNodeLabel(node)}"]`);
      renderedNodes.add(serviceId);
    }

    for (const dependencyName of node.dependencies ?? []) {
      const dependencyId = toMermaidSafeId(dependencyName);
      lines.push(`  ${serviceId} --> ${dependencyId}`);
      renderedNodes.add(dependencyId);
    }

    const secondaryNetworks = networks.slice(1);
    for (const secondaryNetwork of secondaryNetworks) {
      const secondaryId = `${toMermaidSafeId(node.name)}_${toMermaidSafeId(secondaryNetwork)}_network`;
      lines.push(`  ${secondaryId}["${escapeMermaidLabel(secondaryNetwork)} Network"]`);
      lines.push(`  ${serviceId} -.->|secondary network| ${secondaryId}`);
      renderedNodes.add(secondaryId);
    }

    const publicPorts = (node.ports ?? [])
      .map((portValue) => normalizePublicPort(portValue))
      .filter(Boolean);

    if (publicPorts.length > 0) {
      const gatewayId = `${toMermaidSafeId(node.name)}_internet`;
      lines.push(`  ${gatewayId}["🌐 Public"]`);

      for (const port of publicPorts) {
        lines.push(`  ${gatewayId} -->|port ${port}| ${serviceId}`);
      }
    }
  }

  for (const flaggedService of flaggedServiceIds) {
    lines.push(`  style ${flaggedService} fill:#ffdddd,stroke:#ff5555,stroke-width:2px;`);
  }

  return lines.join('\n');
}
