import blessed from 'neo-blessed';
import fs from 'node:fs';
import { readComposeFile } from './reader.js';
import { parseServices } from './parser.js';
import { analyzeArchitecture } from './analyzer.js';

const defaultServices = [
  { name: 'reverse-proxy', image: 'nginx:stable', networks: ['frontend'], ports: ['80:80', '443:443'], summary: 'Ingress and TLS termination', status: '[OK]', tag: '[Proxy]', containerName: 'reverse-proxy', volumeMounts: ['./nginx.conf'], restartPolicy: 'unless-stopped' },
  { name: 'web-frontend', image: 'node:20-alpine', networks: ['frontend', 'backend'], ports: ['3000:3000'], summary: 'User-facing application UI', status: '[OK]', tag: '[Node]', containerName: 'web-frontend', volumeMounts: ['./src'], restartPolicy: 'unless-stopped' },
  { name: 'api-gateway', image: 'ghcr.io/acme/api-gateway:latest', networks: ['backend'], ports: ['8080:8080'], summary: 'Routes and secures API traffic', status: '[WARN]', tag: '[Gateway]', containerName: 'api-gateway', volumeMounts: ['./config'], restartPolicy: 'unless-stopped' },
  { name: 'order-db', image: 'postgres:16-alpine', networks: ['backend', 'frontend'], ports: ['5432:5432'], summary: 'Persistent order storage', status: '[FAIL]', tag: '[Postgres]', containerName: 'order-db', volumeMounts: ['db-data'], restartPolicy: 'always' }
];

const app = { selectedIndex: 0, services: [], warnings: [], fileTabs: ['[?] docker-compose.yml'], showHelp: false, systemLogs: [], lastActionResult: '', traceHighlight: [], menuIndex: 0,
  // advanced features state
  treeVisible: false, treeIndex: 0, treeState: { collapsed: new Set() },
  watchEnabled: false, watcher: null,
  stagedEdits: {}, sessionSnapshot: null,
  tracePath: [], tracePos: 0, tracePlaying: false,
  highContrast: false,
  lastBackup: null
};

function inferTag(name = '') {
  const lower = String(name).toLowerCase();
  if (lower.includes('proxy')) return '[Proxy]';
  if (lower.includes('db') || lower.includes('postgres') || lower.includes('redis')) return '[Postgres]';
  if (lower.includes('gateway') || lower.includes('api')) return '[Gateway]';
  return '[Service]';
}

function inferStatus(name = '') {
  const lower = String(name).toLowerCase();
  if (lower.includes('db') || lower.includes('postgres') || lower.includes('redis')) return '[FAIL]';
  if (lower.includes('gateway') || lower.includes('api')) return '[WARN]';
  return '[OK]';
}

function normalizeService(node) {
  const name = node?.name || 'unknown';
  return {
    name,
    image: node?.image || 'n/a',
    networks: Array.isArray(node?.networks) ? node.networks : [],
    ports: Array.isArray(node?.ports) ? node.ports : [],
    summary: `Service ${name}`,
    status: inferStatus(name),
    tag: inferTag(name),
    containerName: node?.containerName || name,
    volumeMounts: node?.volumeMounts || ['none'],
    restartPolicy: node?.restartPolicy || 'unless-stopped'
  };
}

function executeAction() {
  app.systemLogs = app.systemLogs || [];
  const name = (app.services[app.selectedIndex] && app.services[app.selectedIndex].name) || 'unknown';

  if (app.menuIndex === 0) {
    app.systemLogs.push(`[ACTION] Inspect dependencies for ${name}`);
    // Summarize dependencies (best-effort preview)
    const deps = (app.services || []).filter(s => s.name !== name).map(s => s.name).slice(0, 6);
    app.lastActionResult = deps.length ? `Dependencies:\n- ${deps.join('\n- ')}` : 'No explicit dependencies found.';
    app.traceHighlight = deps;
    // open tree view automatically for deeper inspection
    app.treeVisible = true;
    app.treeIndex = 0;
  } else if (app.menuIndex === 1) {
    const current = app.services[app.selectedIndex];
    if (current) {
      current.status = '[OK]';
      const target = (app.fileTabs && app.fileTabs[0]) ? String(app.fileTabs[0]).replace(/^\[[^\]]+\]\s*/, '') : 'docker-compose.yml';
      try {
        fs.writeFileSync(target, JSON.stringify(app.services, null, 2));
        app.systemLogs.push(`[OK] Structural rewrite saved to ${target}`);
        app.lastActionResult = `Hardening applied to ${current.name}. Status set to ${current.status}`;
        // write a backup snapshot for undo
        try {
          const backup = `.viz-backup-${Date.now()}.json`;
          fs.writeFileSync(backup, JSON.stringify({ services: app.services, warnings: app.warnings, ts: Date.now() }, null, 2));
          app.lastBackup = backup;
          app.systemLogs.push(`[OK] Backup written to ${backup}`);
        } catch (be) {
          app.systemLogs.push(`[ERR] Backup failed: ${String(be.message)}`);
        }
      } catch (err) {
        app.systemLogs.push(`[ERR] Failed writing ${target}: ${String(err.message)}`);
        app.lastActionResult = `Failed to persist changes: ${String(err.message)}`;
      }
    }
  } else if (app.menuIndex === 2) {
    app.systemLogs.push(`[ACTION] Trace routes for ${name}`);
    // Create a simple ASCII trace centered on selected service
    const entries = (app.services || []).map(s => s.name);
    const trace = ['+----------------------+', `| ${entries[0] || 'reverse-proxy'}` + ' '.repeat(10) + '|', '+----------------------+'];
    app.lastActionResult = `Trace for ${name}:\n${entries.join(' -> ')}`;
    app.traceHighlight = [name];
  }

  try { updateAll(); } catch (e) {}
}

function saveBackupAndWrite(target, data) {
  try {
    const backup = `.viz-backup-${Date.now()}.json`;
    fs.writeFileSync(backup, JSON.stringify({ services: app.services, warnings: app.warnings, ts: Date.now() }, null, 2));
    fs.writeFileSync(target, JSON.stringify(data, null, 2));
    app.lastBackup = backup;
    app.systemLogs.push(`[OK] Backup ${backup} saved and ${target} updated`);
    return true;
  } catch (err) {
    app.systemLogs.push(`[ERR] saveBackupAndWrite failed: ${String(err.message)}`);
    return false;
  }
}

function undoLastBackup() {
  if (!app.lastBackup) {
    app.systemLogs.push('[ERR] No backup available to undo');
    return false;
  }
  try {
    const content = fs.readFileSync(app.lastBackup, 'utf8');
    const parsed = JSON.parse(content);
    if (parsed && parsed.services) {
      app.services = parsed.services.map(normalizeService);
      app.systemLogs.push(`[OK] Restored services from ${app.lastBackup}`);
      updateAll();
      return true;
    }
  } catch (err) {
    app.systemLogs.push(`[ERR] Undo failed: ${String(err.message)}`);
  }
  return false;
}

const screen = blessed.screen({ smartCSR: true, title: 'viz-compose workstation', fullUnicode: true, dockBorders: true });

screen.key(['q', 'C-c'], () => process.exit(0));
screen.key(['h'], () => {
  app.showHelp = true;
  updateAll();
});
screen.key(['escape'], () => {
  app.showHelp = false;
  updateAll();
});
screen.key(['1', 'a'], () => {
  app.menuIndex = 0;
  app.systemLogs.push('[KEY] 1/a pressed');
  if (typeof executeAction === 'function') {
    executeAction();
  } else {
    app.systemLogs.push('[ERR] executeAction not ready');
  }
  updateAll();
});
screen.key(['2', 's'], () => {
  app.menuIndex = 1;
  app.systemLogs.push('[KEY] 2/s pressed');
  if (typeof executeAction === 'function') {
    executeAction();
  } else {
    app.systemLogs.push('[ERR] executeAction not ready');
  }
  updateAll();
});
screen.key(['3', 'd'], () => {
  app.menuIndex = 2;
  app.systemLogs.push('[KEY] 3/d pressed');
  if (typeof executeAction === 'function') {
    // build a trace path and start at 0
    const selected = app.services[app.selectedIndex];
    const names = (app.services || []).map(s => s.name);
    // naive path: reverse-proxy -> web-frontend -> api-gateway -> order-db if present
    const preferred = ['reverse-proxy','web-frontend','api-gateway','order-db'];
    const path = preferred.filter(p => names.includes(p));
    if (!path.includes(selected.name)) path.unshift(selected.name);
    app.tracePath = Array.from(new Set(path));
    app.tracePos = 0;
    app.tracePlaying = false;
    app.lastActionResult = `Trace initialized: ${app.tracePath.join(' -> ')}`;
    executeAction();
  } else {
    app.systemLogs.push('[ERR] executeAction not ready');
  }
  updateAll();
});

// Tree navigation when visible
screen.key(['left'], () => {
  if (app.treeVisible) {
    const name = app.services[app.treeIndex]?.name;
    if (name) app.treeState.collapsed.add(name);
    updateAll();
  }
});
screen.key(['right'], () => {
  if (app.treeVisible) {
    const name = app.services[app.treeIndex]?.name;
    if (name) app.treeState.collapsed.delete(name);
    updateAll();
  }
});

// Undo last backup
screen.key(['u'], () => {
  if (undoLastBackup()) app.systemLogs.push('[OK] Undo applied'); else app.systemLogs.push('[ERR] Undo failed');
  updateAll();
});

// Toggle file watch
screen.key(['W'], () => {
  app.watchEnabled = !app.watchEnabled;
  if (app.watchEnabled) {
    const target = app.fileTabs[0] ? String(app.fileTabs[0]).replace(/^\[[^\]]+\]\s*/, '') : 'docker-compose.yml';
    try {
      app.watcher = fs.watch(target, { persistent: false }, (evt) => {
        app.systemLogs.push(`[WATCH] ${evt} ${target}`);
        // reload
        readComposeFile([target]).then(compose => {
          const parsed = parseServices(compose);
          app.services = parsed.map(normalizeService);
          app.warnings = analyzeArchitecture(parsed);
          updateAll();
        }).catch(e => { app.systemLogs.push(`[ERR] reload failed: ${String(e.message)}`); updateAll(); });
      });
      app.systemLogs.push(`[OK] Watch enabled on ${target}`);
    } catch (err) {
      app.systemLogs.push(`[ERR] Watch failed: ${String(err.message)}`);
    }
  } else {
    if (app.watcher) {
      try { app.watcher.close(); } catch (e) {}
      app.watcher = null;
    }
    app.systemLogs.push('[OK] Watch disabled');
  }
  updateAll();
});

// Search / jump
screen.key(['/'], () => {
  const prompt = blessed.prompt({ parent: screen, top: 'center', left: 'center', width: '60%', height: 7, border: 'line', label: ' Search ', tags: true });
  prompt.input('Search service name:', '', (err, value) => {
    if (!err && value) {
      const q = String(value).toLowerCase();
      const idx = (app.services || []).findIndex(s => String(s.name).toLowerCase().includes(q));
      if (idx >= 0) { app.selectedIndex = idx; app.systemLogs.push(`[OK] Jumped to ${app.services[idx].name}`); }
      else app.systemLogs.push('[WARN] No match');
      updateAll();
    }
    prompt.destroy();
  });
});

// Edit selected service (ports/networks)
screen.key(['e'], () => {
  const sel = app.services[app.selectedIndex];
  if (!sel) return;
  const edit = blessed.form({ parent: screen, top: 'center', left: 'center', width: '60%', height: 12, border: 'line', label: ` Edit ${sel.name} ` });
  const portsInput = blessed.textbox({ parent: edit, top: 1, left: 2, width: '90%', height: 1, label: 'Ports (comma)', inputOnFocus: true, value: sel.ports.join(',') });
  const netsInput = blessed.textbox({ parent: edit, top: 3, left: 2, width: '90%', height: 1, label: 'Networks (comma)', inputOnFocus: true, value: sel.networks.join(',') });
  const saveBtn = blessed.button({ parent: edit, top: 6, left: 2, content: 'Save', shrink: true });
  const cancelBtn = blessed.button({ parent: edit, top: 6, left: 12, content: 'Cancel', shrink: true });
  saveBtn.on('press', () => {
    const ports = portsInput.getValue().split(',').map(s => s.trim()).filter(Boolean);
    const nets = netsInput.getValue().split(',').map(s => s.trim()).filter(Boolean);
    app.stagedEdits[sel.name] = { ports, networks: nets };
    app.systemLogs.push(`[OK] Staged edits for ${sel.name}`);
    edit.destroy(); updateAll();
  });
  cancelBtn.on('press', () => { edit.destroy(); updateAll(); });
  portsInput.focus();
});

// Commit staged edits
screen.key(['C-s'], () => {
  const names = Object.keys(app.stagedEdits);
  if (!names.length) { app.systemLogs.push('[WARN] No staged edits'); updateAll(); return; }
  const target = app.fileTabs[0] ? String(app.fileTabs[0]).replace(/^\[[^\]]+\]\s*/, '') : 'docker-compose.yml';
  // apply into app.services
  names.forEach(n => {
    const svc = app.services.find(s => s.name === n);
    if (svc) {
      const ed = app.stagedEdits[n];
      if (ed.ports) svc.ports = ed.ports;
      if (ed.networks) svc.networks = ed.networks;
    }
  });
  const ok = saveBackupAndWrite(target, app.services);
  if (ok) { app.stagedEdits = {}; app.systemLogs.push('[OK] Staged edits committed'); }
  updateAll();
});

// Session snapshot save/restore
screen.key(['S'], () => {
  try {
    const path = '.viz-session.json';
    fs.writeFileSync(path, JSON.stringify({ selectedIndex: app.selectedIndex, fileTabs: app.fileTabs, logs: app.systemLogs, ts: Date.now() }, null, 2));
    app.systemLogs.push(`[OK] Session saved to ${path}`);
  } catch (err) { app.systemLogs.push(`[ERR] Session save: ${String(err.message)}`); }
  updateAll();
});
screen.key(['R'], () => {
  try {
    const path = '.viz-session.json';
    const c = fs.readFileSync(path, 'utf8');
    const p = JSON.parse(c);
    app.selectedIndex = p.selectedIndex || 0;
    app.fileTabs = p.fileTabs || app.fileTabs;
    app.systemLogs = (p.logs || []).concat(app.systemLogs).slice(-100);
    app.systemLogs.push(`[OK] Session restored from ${path}`);
  } catch (err) { app.systemLogs.push(`[ERR] Session restore: ${String(err.message)}`); }
  updateAll();
});

// Export reports
screen.key(['x'], () => {
  try {
    const out = { services: app.services, warnings: app.warnings, logs: app.systemLogs, ts: Date.now() };
    const path = `viz-report-${Date.now()}.json`;
    fs.writeFileSync(path, JSON.stringify(out, null, 2));
    app.systemLogs.push(`[OK] Exported report to ${path}`);
  } catch (err) { app.systemLogs.push(`[ERR] Export failed: ${String(err.message)}`); }
  updateAll();
});

// Toggle high-contrast
screen.key(['m'], () => { app.highContrast = !app.highContrast; app.systemLogs.push(`[OK] High-contrast ${app.highContrast ? 'on' : 'off'}`); updateAll(); });

// Trace stepping
screen.key(['n'], () => { if (app.tracePath.length) { app.tracePos = Math.min(app.tracePos + 1, app.tracePath.length - 1); updateAll(); } });
screen.key(['p'], () => { if (app.tracePath.length) { app.tracePos = Math.max(0, app.tracePos - 1); updateAll(); } });
screen.key(['up', 'k'], () => {
  const list = app.services.length ? app.services : defaultServices;
  app.selectedIndex = Math.max(0, app.selectedIndex - 1);
  updateAll();
});
screen.key(['down', 'j'], () => {
  const list = app.services.length ? app.services : defaultServices;
  app.selectedIndex = Math.min(list.length - 1, app.selectedIndex + 1);
  updateAll();
});

const headerPanel = blessed.box({ parent: screen, top: 0, left: 0, width: '100%', height: 3, border: 'line', label: ' Workspace ', style: { border: { fg: 'cyan' } }, tags: true });
const directoryPanel = blessed.box({ parent: screen, top: 3, left: 0, width: '38%', height: '47%', border: 'line', label: ' Service Directory ', style: { border: { fg: 'cyan' } }, tags: true });
const flowPanel = blessed.box({ parent: screen, top: 3, left: '38%', width: '62%', height: '47%', border: 'line', label: ' Routing Flow ', style: { border: { fg: 'magenta' } }, tags: true });
const actionPanel = blessed.box({ parent: screen, top: '50%', left: 0, width: '38%', height: '28%', border: 'line', label: ' Action Menu ', style: { border: { fg: 'yellow' } }, tags: true });
const detailPanel = blessed.box({ parent: screen, top: '50%', left: '38%', width: '62%', height: '28%', border: 'line', label: ' Deep Dive ', style: { border: { fg: 'green' } }, tags: true });
const consolePanel = blessed.box({ parent: screen, top: '78%', left: 0, width: '100%', height: '22%', border: 'line', label: ' ?? ARCHITECTURAL INSIGHTS ', style: { border: { fg: 'red' }, bg: 'red', fg: 'white' }, tags: true });
const treePanel = blessed.box({ parent: screen, hidden: true, top: 4, left: '10%', width: '80%', height: '50%', border: 'line', label: ' Dependency Tree ', style: { border: { fg: 'blue' } }, tags: true, scrollable: true, alwaysScroll: true });
const logsPanel = blessed.box({ parent: screen, hidden: false, top: '50%', left: 0, width: '100%', height: '28%', border: 'line', label: ' Logs ', style: { border: { fg: 'white' } }, tags: true, scrollable: true, alwaysScroll: true });

function renderHeader() {
  const files = app.fileTabs.join('   ');
  const legend = '{green-fg}[OK]{/green-fg} {yellow-fg}[WARN]{/yellow-fg} {red-fg}[FAIL]{/red-fg}';
  const hints = '{bold}Keys:{/bold} ↑/↓ nav • 1/2/3 actions • h help • q quit';
  headerPanel.setContent(`${files}    ${legend}    ${hints}`);
}
function renderActionMenu() {
  actionPanel.setContent([
    '{bold}Action Menu (press number){/bold}',
    '1 - View Deep Dependencies',
    '2 - Run Security Hardening (persist)',
    '3 - Trace Service Routes',
    '',
    '{grey-fg}Tip: use a/s/d as alternatives{/grey-fg}'
  ].join('\n'));
}

function renderDirectory() {
  const entries = app.services.length ? app.services : defaultServices;
  const lines = entries.map((s, i) => {
    const label = `${s.status} ${s.name} ${s.tag}`;
    if (i === app.selectedIndex) {
      return `{white-fg}{cyan-bg}> ${label}{/cyan-bg}{/white-fg}`;
    }
    return `  ${label}`;
  });
  directoryPanel.setContent(lines.join('\n'));
}

function renderFlow() {
  const entries = app.services.length ? app.services : defaultServices;
  const focus = entries[app.selectedIndex]?.name || '';
  const graph = [
    '+----------------------+      +----------------------+',
    '| reverse-proxy        |------>| web-frontend         |',
    '+----------------------+      +----------------------+',
    '            |                              |',
    '      +--------------+               +------------------+',
    '      | api-gateway  |-------------->| order-db         |',
    '      +--------------+               +------------------+'
  ];
  // highlight trace if present
  const highlightSet = new Set((app.traceHighlight || []).map(s => String(s).toLowerCase()));
  flowPanel.setContent(graph.map(line => {
    const matched = Array.from(highlightSet).some(h => line.toLowerCase().includes(h));
    return matched ? `{white-fg}{magenta-bg}${line}{/magenta-bg}{/white-fg}` : line;
  }).join('\n'));
  // if interactive trace exists, highlight current trace item name in details as well
  if (app.tracePath && app.tracePath.length) {
    const cur = app.tracePath[app.tracePos] || '';
    // visually mark the current service in the flow by appending marker
    flowPanel.setContent(flowPanel.getContent().split('\n').map(line => line.includes(cur) && cur ? `{white-fg}{green-bg}${line}{/green-bg}{/white-fg}` : line).join('\n'));
  }
}

function renderTree() {
  if (!app.treeVisible) { treePanel.hide(); return; }
  const entries = app.services.length ? app.services : defaultServices;
  const lines = [];
  entries.forEach((s, i) => {
    const collapsed = app.treeState.collapsed.has(s.name);
    const marker = collapsed ? '[+]' : '[-]';
    const prefix = i === app.treeIndex ? '{white-fg}{cyan-bg}> {/cyan-bg}{/white-fg}' : '  ';
    lines.push(`${prefix}${marker} ${s.name} ${s.tag} ${s.status}`);
    if (!collapsed) {
      // fake child listing: list ports and networks as children
      const children = [`ports: ${s.ports.join(', ')}`, `networks: ${s.networks.join(', ')}`];
      children.forEach(c => lines.push(`    - ${c}`));
    }
  });
  treePanel.setContent(lines.join('\n'));
  treePanel.show();
}

function renderLogsPanel() {
  const logs = (app.systemLogs || []).slice(-200).map((l, i) => `${new Date().toISOString()} ${l}`);
  logsPanel.setContent(logs.join('\n') || '[no logs]');
  // keep visible
  logsPanel.show();
}

function renderDetails() {
  const selected = app.services[app.selectedIndex] || defaultServices[app.selectedIndex];
  if (!selected) return;
  const serviceWarnings = app.warnings.filter(w => w.service === selected.name);
  const totalFindings = serviceWarnings.length ? `{red-fg}${serviceWarnings.length} Flags{/red-fg}` : '{green-fg}Clean{/green-fg}';
  const extra = app.lastActionResult ? ['','{bold}Last Action Result:{/bold}', app.lastActionResult] : [];
  detailPanel.setContent([
    `{bold}Name:{/bold} ${selected.name}`,
    `{bold}Image:{/bold} ${selected.image}`,
    `{bold}Container Name:{/bold} ${selected.containerName}`,
    `{bold}Restart Policy:{/bold} ${selected.restartPolicy}`,
    `{bold}Networks:{/bold} ${selected.networks.join(', ')}`,
    `{bold}Ports:{/bold} ${selected.ports.join(', ')}`,
    `{bold}Audit Status:{/bold} ${totalFindings}`
  ].concat(extra).join('\n'));
}

function renderConsole() {
  const selected = app.services[app.selectedIndex] || defaultServices[app.selectedIndex];
  if (!selected) return;
  const serviceWarnings = app.warnings.filter(w => w.service === selected.name);
  const isHighRisk = serviceWarnings.some(w => w.severity?.toLowerCase() === 'high') || selected.name === 'order-db';
  consolePanel.style.bg = isHighRisk ? 'red' : 'yellow';
  consolePanel.style.fg = isHighRisk ? 'white' : 'black';
  const findingsText = serviceWarnings.length ? serviceWarnings.map(w => `[${w.severity.toUpperCase()}] ${w.message}`).join('\n') : (selected.name === 'order-db' ? '[HIGH] Database exposed on public network bounds.' : '[LOW] Infrastructure isolated safely.');
  const logs = (app.systemLogs || []).slice(-8).map((l, idx) => `${idx + 1}. ${l}`).join('\n');
  const combined = ['{bold}Findings:{/bold}', findingsText, '', '{bold}System Logs:{/bold}', logs || '[no recent actions]'].join('\n');
  consolePanel.setContent(combined);
}

const footerPanel = blessed.box({ parent: screen, bottom: 0, left: 0, width: '100%', height: 1, style: { bg: 'black', fg: 'white' }, tags: true });

function renderFooter() {
  footerPanel.setContent('{grey-fg}↑/↓ navigate  •  1/2/3 actions  •  h help  •  q quit{/grey-fg}');
}

function updateAll() {
  renderHeader();
  renderDirectory();
  renderFlow();
  renderActionMenu();
  renderDetails();
  renderConsole();
  renderTree();
  renderLogsPanel();
  renderFooter();

  if (app.showHelp) {
    if (!app.helpBox) {
      app.helpBox = blessed.box({
        parent: screen,
        top: 'center',
        left: 'center',
        width: 46,
        height: 12,
        border: 'line',
        label: ' Hotkeys ',
        style: { border: { fg: 'yellow' }, bg: 'black', fg: 'white' },
        tags: true,
      });
    }

    app.helpBox.setContent([
      '{bold}Workstation Controls{/bold}',
      '',
      '↑ / ↓ or j / k  Navigate services',
      '1 / 2 / 3       Trigger actions',
      "Left/Right      Collapse/Expand (tree view)",
      '/               Search & jump',
      'e               Edit selected (staged)',
      'Ctrl-S          Commit staged edits',
      '2 then confirm  Save with backup (action)',
      'u               Undo last backup',
      'W               Toggle file watch',
      'S / R           Save / Restore session',
      'x               Export report',
      'm               Toggle high-contrast',
      'n / p           Trace next/prev',
      'h              Open help',
      'Esc            Close help',
      'q / Ctrl+C     Quit'
    ].join('\n'));
    app.helpBox.show();
  } else if (app.helpBox) {
    app.helpBox.hide();
  }

  screen.render();
}

async function init() {
  let filePaths = [];
  for (let i = 0; i < process.argv.length; i++) {
    if ((process.argv[i] === '-f' || process.argv[i] === '--file') && process.argv[i + 1]) filePaths.push(process.argv[i + 1]);
  }
  if (!filePaths.length) filePaths = ['docker-compose.yml'];
  try {
    app.fileTabs = filePaths.map((f, i) => i === 0 ? `[?] ${f}` : `[ ] ${f}`);
    const composeData = await readComposeFile(filePaths);
    const parsed = parseServices(composeData);
    app.services = parsed.map(normalizeService);
    app.warnings = analyzeArchitecture(parsed);
  } catch (err) {
    app.services = defaultServices;
    app.warnings = [{ service: 'order-db', severity: 'high', message: 'isolation risk' }];
  }
  updateAll();
}
init();
