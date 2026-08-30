function matchesDatabaseService(name) {
  const lowercase = String(name ?? '').toLowerCase();
  return /(db|database|postgres|mysql|redis)/.test(lowercase);
}

function isWebLikeService(name) {
  const lowercase = String(name ?? '').toLowerCase();
  return /(api|web|gateway|frontend|nginx|app|proxy)/.test(lowercase);
}

function findCycle(nodeMap, nodeName, visiting, visited, path) {
  if (visiting.has(nodeName)) {
    return [...path.slice(path.indexOf(nodeName)), nodeName];
  }

  if (visited.has(nodeName)) {
    return null;
  }

  visiting.add(nodeName);
  path.push(nodeName);

  const deps = nodeMap.get(nodeName) ?? [];
  for (const dependency of deps) {
    const cycle = findCycle(nodeMap, dependency, visiting, visited, path);
    if (cycle) {
      return cycle;
    }
  }

  path.pop();
  visiting.delete(nodeName);
  visited.add(nodeName);

  return null;
}

export function analyzeArchitecture(nodes) {
  const warnings = [];
  const serviceList = Array.isArray(nodes) ? nodes : [];
  const serviceMap = new Map();

  for (const node of serviceList) {
    const name = node?.name ?? '';
    serviceMap.set(name, Array.isArray(node?.dependencies) ? node.dependencies : []);
  }

  const visited = new Set();
  const visiting = new Set();
  const path = [];

  for (const nodeName of serviceMap.keys()) {
    const cycle = findCycle(serviceMap, nodeName, visiting, visited, path);
    if (cycle && cycle.length > 1) {
      warnings.push({
        type: 'circular_dependency',
        severity: 'high',
        service: nodeName,
        message: `Circular dependency detected: ${cycle.join(' -> ')}`,
      });
    }
  }

  for (const node of serviceList) {
    const serviceName = node?.name ?? '';
    const networks = Array.isArray(node?.networks) ? node.networks : [];
    const ports = Array.isArray(node?.ports) ? node.ports : [];
    const hasExplicitNetworks = node?.hasExplicitNetworks === true;

    const isDatabaseLike = matchesDatabaseService(serviceName);
    const isExposed = ports.some((port) => {
      const raw = String(port ?? '').trim();
      return raw.includes(':') || /^\d+$/.test(raw);
    });
    const isOnFrontend = networks.some((network) => String(network).toLowerCase() === 'frontend');

    if ((isDatabaseLike && isOnFrontend) || (isDatabaseLike && isExposed)) {
      warnings.push({
        type: 'network_isolation',
        severity: 'high',
        service: serviceName,
        message: `Database-like service "${serviceName}" is exposed on the frontend network or public ports, which violates isolation best practices.`,
      });
    }

    if (
      isDatabaseLike &&
      !hasExplicitNetworks &&
      serviceList.some((candidate) => isWebLikeService(candidate?.name))
    ) {
      warnings.push({
        type: 'implicit_network_leak',
        severity: 'medium',
        service: serviceName,
        message: `Database-like service "${serviceName}" is using Docker's default network without an explicit network definition, creating an implicit network leak in a mixed web/database topology.`,
      });
    }
  }

  const allServiceNames = new Set(serviceList.map((node) => node?.name).filter(Boolean));

  for (const node of serviceList) {
    const missingDeps = (Array.isArray(node?.dependencies) ? node.dependencies : []).filter(
      (dependency) => !allServiceNames.has(dependency)
    );

    for (const dependency of missingDeps) {
      warnings.push({
        type: 'dead_dependency',
        severity: 'medium',
        service: node?.name,
        message: `Service "${node?.name}" depends on "${dependency}", but no matching service exists in the services root block.`,
      });
    }
  }

  return warnings;
}
