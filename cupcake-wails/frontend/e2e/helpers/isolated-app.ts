import { ChildProcess, execFileSync, execSync, spawn } from 'child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

const MACOS = process.platform === 'darwin';

export interface IsolatedApp {
  configHome: string;
  dataDir: string;
  display: number;
  stop: () => void;
  pid: () => number | undefined;
  quit: (timeoutMs: number) => Promise<boolean>;
}

/** Whether the process with this id still exists, zombies included. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The processes on this computer that have exited but were never reaped, with their parents. */
export function zombies(): { pid: number; ppid: number; command: string }[] {
  return execFileSync('ps', ['-axo', 'pid=,ppid=,stat=,comm='])
    .toString()
    .split('\n')
    .map(line => line.trim().split(/\s+/))
    .filter(fields => fields.length >= 4 && fields[2].startsWith('Z'))
    .map(([pid, ppid, , ...command]) => ({ pid: Number(pid), ppid: Number(ppid), command: command.join(' ') }));
}

/** The processes started by pid, and everything they started in turn. */
export function descendants(pid: number): number[] {
  let children: number[] = [];
  try {
    children = execFileSync('pgrep', ['-P', String(pid)]).toString().trim().split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
  return children.flatMap(child => [child, ...descendants(child)]);
}

function commandOf(pid: number): string {
  try {
    return execFileSync('ps', ['-o', 'args=', '-p', String(pid)]).toString().trim();
  } catch {
    return '';
  }
}

/** Ask the app to quit the way the system does at log out, and wait for it to finish on its own. */
export async function quitGracefully(pid: number | undefined, timeoutMs: number): Promise<boolean> {
  if (!pid) {
    return false;
  }
  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!alive(pid) || zombies().some(zombie => zombie.pid === pid)) {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}

/** The name of the app's data folder inside XDG_CONFIG_HOME, from the app binary's name. */
export function dataFolderName(binary: string): string {
  return binary.includes('vanilla') ? 'cupcake-vanilla' : 'cupcake';
}

/** The app's data folder for a scratch home: XDG_CONFIG_HOME/<name> on Linux, ~/Library/Application Support/<name> on macOS. */
export function appDataDir(configHome: string, binary: string): string {
  return MACOS
    ? join(configHome, 'Library', 'Application Support', dataFolderName(binary))
    : join(configHome, dataFolderName(binary));
}

/**
 * Prepare a scratch data folder in which the app finds an installed native backend: a copy of the backend
 * source without requirements.txt, so nothing is installed, run by an existing Python environment.
 */
export function provisionBackend(configHome: string, binary: string, backendSource: string, python: string): string {
  const dataDir = appDataDir(configHome, binary);
  const backendDir = join(dataDir, 'backend');
  rmSync(configHome, { recursive: true, force: true });
  mkdirSync(backendDir, { recursive: true });
  execSync(
    `git -C "${backendSource}" ls-files -z -c -o --exclude-standard | grep -zvE '\\.(sdrf|tsv|xlsx|psql|sqlite3|gz|bin)$|^media/|^packages/|^sdk/' | tar -C "${backendSource}" --null -T - -cf - | tar -C "${backendDir}" -xf -`,
    { stdio: 'inherit', shell: '/bin/bash' },
  );
  rmSync(join(backendDir, 'requirements.txt'), { force: true });
  writeFileSync(
    join(dataDir, 'python-config.json'),
    JSON.stringify({ pythonPath: python, venvPath: python, distributionType: 'native', backendSource: 'git' }, null, 2),
  );
  return dataDir;
}

/** Start the app in its own process namespace on a virtual screen; stop() ends it and everything it started. */
export function launchIsolated(binary: string, configHome: string, display: number, decoyTag = ''): IsolatedApp {
  if (MACOS) {
    return launchWithScratchHome(binary, configHome, display, decoyTag);
  }
  const script = join(__dirname, '..', 'ui', 'launch-isolated.sh');
  chmodSync(script, 0o755);
  const child: ChildProcess = spawn(script, [], {
    env: { ...process.env, WAILS_APP_BINARY: binary, APP_CONFIG_HOME: configHome, APP_DISPLAY: String(display), DECOY_TAG: decoyTag },
    stdio: ['ignore', 'ignore', 'ignore'],
    detached: true,
  });
  const stop = () => {
    const unsharePid = child.pid;
    if (!unsharePid) {
      return;
    }
    try {
      const init = execFileSync('pgrep', ['-P', String(unsharePid)]).toString().trim().split('\n')[0];
      if (init) {
        process.kill(Number(init), 'SIGKILL');
      }
    } catch {
      return;
    }
    for (let attempt = 0; attempt < 50 && existsSync(`/proc/${unsharePid}`); attempt++) {
      execSync('sleep 0.1');
    }
  };
  const pid = () => (child.pid ? descendants(child.pid).find(candidate => commandOf(candidate).startsWith(binary)) : undefined);
  return { configHome, dataDir: appDataDir(configHome, binary), display, stop, pid, quit: timeoutMs => quitGracefully(pid(), timeoutMs) };
}

/**
 * Start the app on macOS with a scratch HOME, so its data folder is inside configHome; stop() ends the app and
 * every process it started, and leaves the decoys to the end of the run.
 */
function launchWithScratchHome(binary: string, configHome: string, display: number, decoyTag: string): IsolatedApp {
  mkdirSync(configHome, { recursive: true });
  const decoys: ChildProcess[] = decoyTag
    ? [
        `python -m rqworker default high low ${decoyTag}`,
        `valkey-server *:6390 ${decoyTag}`,
        `python.exe uvicorn cupcake_vanilla.asgi_wails ${decoyTag}`,
      ].map(name => spawn('/bin/bash', ['-c', `exec -a "${name}" sleep 3600`], { stdio: 'ignore', detached: true }))
    : [];
  const output = openSync(join(configHome, 'app-output.log'), 'a');
  const child = spawn(binary, [], {
    env: { ...process.env, HOME: configHome, XDG_CONFIG_HOME: join(configHome, '.config') },
    stdio: ['ignore', output, output],
    detached: true,
  });
  closeSync(output);
  const stop = () => {
    const pid = child.pid;
    if (!pid) {
      return;
    }
    const tree = descendants(pid);
    for (const target of [pid, ...tree]) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        continue;
      }
    }
    for (let attempt = 0; attempt < 50 && [pid, ...tree].some(alive); attempt++) {
      execSync('sleep 0.1');
    }
    for (const decoy of decoys) {
      if (decoy.pid) {
        try {
          process.kill(decoy.pid, 'SIGKILL');
        } catch {
          continue;
        }
      }
    }
  };
  const pid = () => child.pid;
  return { configHome, dataDir: appDataDir(configHome, binary), display, stop, pid, quit: timeoutMs => quitGracefully(pid(), timeoutMs) };
}

/** The full command line of a running process, or an empty string. */
export function commandLine(pid: number): string {
  return commandOf(pid);
}

/** The TCP ports a process listens on. */
export function listeningPorts(pid: number): number[] {
  try {
    if (MACOS) {
      return execFileSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'])
        .toString()
        .split('\n')
        .filter(line => line.startsWith('n'))
        .map(line => Number(line.split(':').pop()));
    }
    return execFileSync('ss', ['-Hltnp'])
      .toString()
      .split('\n')
      .filter(line => line.includes(`pid=${pid},`))
      .map(line => Number(line.trim().split(/\s+/)[3].split(':').pop()));
  } catch {
    return [];
  }
}

/** Whether a process whose command line contains text is running on this computer. */
export function processRunning(text: string): boolean {
  try {
    execFileSync('pgrep', ['-f', text]);
    return true;
  } catch {
    return false;
  }
}

/** The local addresses on which TCP ports are listening on this computer. */
export function listeningAddresses(): Set<string> {
  if (MACOS) {
    let output = '';
    try {
      output = execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fn']).toString();
    } catch {
      return new Set();
    }
    return new Set(
      output
        .split('\n')
        .filter(line => line.startsWith('n'))
        .map(line => line.slice(1).replace(/^\*:/, '0.0.0.0:')),
    );
  }
  const output = execFileSync('ss', ['-Hltn']).toString();
  return new Set(output.split('\n').filter(Boolean).map(line => line.trim().split(/\s+/)[3]));
}
