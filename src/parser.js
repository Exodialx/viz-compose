function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function toMermaidSafeId(value) {
  const text = String(value ?? 'service').trim();
  const normalized = text.replace(/[^A-Za-z0-9_]/g, '_');
  const safe = normalized.replace(/^_+|_+$/g, '');

  return safe || 'service';
}

export function resolveEnvironmentValue(value) {
  if (typeof value !== 'string') {
    return value;
  }

  return value.replace(/\$\{\s*([A-Za-z0-9_]+)(?::-([^}]*))?\s*\}/g, (_, variableName, fallbackValue) => {
    const envValue = process.env[variableName];

    if (envValue !== undefined && envValue !== null) {
      return String(envValue);
    }

    if (fallbackValue !== undefined) {
      return String(fallbackValue);
    }

    return '';
  });
}

export function resolveEnvironmentVariables(inputValue) {
  if (Array.isArray(inputValue)) {
    return inputValue.map((item) => resolveEnvironmentVariables(item));
  }

  if (isPlainObject(inputValue)) {
    const resolvedObject = {};

    for (const [key, value] of Object.entries(inputValue)) {
      resolvedObject[key] = resolveEnvironmentVariables(value);
    }

    return resolvedObject;
  }

  if (typeof inputValue === 'string') {
    return resolveEnvironmentValue(inputValue);
  }

  return inputValue;
}

export function extractDependsOn(rawDependsOn) {
  if (!rawDependsOn) {
    return [];
  }

  if (Array.isArray(rawDependsOn)) {
    return [...new Set(rawDependsOn.filter(Boolean).map(String))];
  }

  if (typeof rawDependsOn === 'object') {
    return [...new Set(Object.keys(rawDependsOn).filter(Boolean))];
  }

  return [];
}

export function extractNetworks(rawNetworks) {
  if (!rawNetworks) {
    return [];
  }

  if (Array.isArray(rawNetworks)) {
    return [...new Set(rawNetworks.filter(Boolean).map(String))];
  }

  if (typeof rawNetworks === 'object') {
    return [...new Set(Object.keys(rawNetworks).filter(Boolean))];
  }

  return [];
}

export function extractProfiles(rawProfiles) {
  if (!rawProfiles) {
    return [];
  }

  if (Array.isArray(rawProfiles)) {
    return [...new Set(rawProfiles.filter(Boolean).map(String))];
  }

  if (typeof rawProfiles === 'string') {
    return [rawProfiles.trim()].filter(Boolean);
  }

  if (typeof rawProfiles === 'object') {
    return [...new Set(Object.keys(rawProfiles).filter(Boolean))];
  }

  return [];
}

export function extractPorts(rawPorts) {
  if (!rawPorts) {
    return [];
  }

  if (Array.isArray(rawPorts)) {
    return rawPorts
      .map((portValue) => {
        if (portValue === null || portValue === undefined) {
          return '';
        }

        if (typeof portValue === 'object') {
          const target = portValue.target ?? portValue.container ?? portValue.containerPort;
          const published = portValue.published ?? portValue.host ?? portValue.host_port;

          if (published !== undefined && target !== undefined) {
            return `${String(published)}:${String(target)}`;
          }

          if (target !== undefined) {
            return String(target);
          }

          return '';
        }

        return String(portValue).trim();
      })
      .filter(Boolean);
  }

  if (typeof rawPorts === 'string') {
    return [rawPorts.trim()].filter(Boolean);
  }

  return [];
}

export function parseServices(composeData, options = {}) {
  if (!composeData || typeof composeData !== 'object' || !composeData.services) {
    throw new Error('Missing required services root block.');
  }

  const resolvedCompose = resolveEnvironmentVariables(composeData);
  const activeProfile = options.activeProfile ?? null;
  const serviceEntries = Object.entries(resolvedCompose.services ?? {});

  return serviceEntries
    .map(([serviceName, serviceConfig]) => {
      const config = serviceConfig && typeof serviceConfig === 'object' ? serviceConfig : {};
      const profiles = extractProfiles(config.profiles);
      const shouldInclude = profiles.length === 0 || (activeProfile ? profiles.includes(activeProfile) : false);

      if (!shouldInclude) {
        return null;
      }

      return {
        name: serviceName,
        id: toMermaidSafeId(serviceName),
        dependencies: extractDependsOn(config.depends_on),
        networks: extractNetworks(config.networks),
        ports: extractPorts(config.ports),
        profiles,
        image: typeof config.image === 'string' ? config.image.trim() : '',
        containerName: typeof config.container_name === 'string' ? config.container_name.trim() : '',
        build: config.build !== undefined && config.build !== null,
        hasExplicitNetworks: config.networks !== undefined && config.networks !== null,
      };
    })
    .filter(Boolean);
}
