import { deviceLogin } from './device-login.mjs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const commands = {
  codex: {
    status: ['login', 'status'],
    logout: ['logout'],
    prompt: [
      'exec',
      '--ignore-user-config',
      '--ignore-rules',
      '--disable',
      'shell_tool',
      '--disable',
      'unified_exec',
      '--sandbox',
      'read-only',
      '--ephemeral',
      '--skip-git-repo-check',
      '-',
    ],
  },
  claude: {
    status: ['auth', 'status'],
    logout: ['auth', 'logout'],
    prompt: [
      '-p',
      '--output-format',
      'text',
      '--tools',
      '',
      '--no-session-persistence',
      '--strict-mcp-config',
      '--setting-sources',
      '',
    ],
  },
};

function run(binary, argv, input, key) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, argv, {
      cwd: '/tmp',
      env: key
        ? { ...process.env, ANTHROPIC_API_KEY: key, CLAUDE_CONFIG_DIR: '/tmp/claude-api' }
        : process.env,
      detached: true,
      stdio: ['pipe', input ? 'pipe' : 'ignore', 'ignore'],
    });
    let output = '',
      failed = false;
    function cancel() {
      failed = true;
      if (child.pid)
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {}
    }
    const timer = setTimeout(cancel, input ? 90000 : 6000);
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.stdout?.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
      if (output.length > 100000) cancel();
    });
    child.on('error', () => {
      clearTimeout(timer);
      reject(Error('CLI unavailable'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (failed || code !== 0) return reject(Error('CLI failed'));
      resolve(output.trim());
    });
  });
}

export function cliHandler(execute = run, device = deviceLogin()) {
  let busy = false;
  return async ({ action, provider, prompt, id, claudeKey }) => {
    if (busy) throw Error('Busy');
    busy = true;
    try {
      const connected = async (p) =>
        execute(p, commands[p].status).then(
          () => true,
          () => false,
        );
      if (action === 'status') {
        const [codex, claude] = await Promise.all([connected('codex'), connected('claude')]);
        return { codex, claude };
      }
      if (provider !== 'codex' && provider !== 'claude') throw Error('Invalid CLI');
      if (provider === 'codex') {
        if (action === 'deviceStart') {
          if (await connected(provider)) throw Error('Already signed in');
          return await device.begin();
        }
        if (action === 'deviceCheck' || action === 'deviceCancel')
          return device.check(id, action === 'deviceCancel');
        if (action === 'logout') device.cancel();
        if (device.pending) throw Error('Sign-in pending');
      }
      const key = provider === 'claude' && typeof claudeKey === 'string' ? claudeKey : '';
      if (action === 'logout') {
        await execute(provider, commands[provider].logout);
        return { ok: true };
      }
      if (
        action !== 'prompt' ||
        typeof prompt !== 'string' ||
        !prompt.trim() ||
        Buffer.byteLength(prompt) > 16000 ||
        (!key && !(await connected(provider)))
      )
        throw Error('Invalid prompt or no session');
      const text = await execute(provider, commands[provider].prompt, prompt, key);
      if (!text) throw Error('No reply');
      return { text: key ? text.replaceAll(key, '[redacted]') : text };
    } finally {
      busy = false;
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const dir of ['/sessions/codex', '/sessions/claude'])
    await mkdir(dir, { recursive: true, mode: 0o700 });
  const invoke = cliHandler();
  createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') return res.end('ok');
    if (
      req.method !== 'POST' ||
      req.url !== '/' ||
      req.headers['content-type'] !== 'application/json' ||
      !(Number(req.headers['content-length']) <= 32768)
    )
      return res.writeHead(400).end();
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const result = await invoke(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    } catch {
      res.writeHead(400).end();
    }
  }).listen(4100, '0.0.0.0');
}
