import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';

// Only expose the official device prompt, never a login URL or diagnostic supplied by a child process.
export function readDevicePrompt(output) {
  const text = stripVTControlCharacters(output);
  if (!/^\s*https:\/\/auth\.openai\.com\/codex\/device\s*$/m.test(text)) return;
  return text.match(/one-time code[^\n]*\n[ \t]*([A-Z0-9]{3,8}-?[A-Z0-9]{3,8})[ \t]*\r?\n/i)?.[1];
}

export function deviceLogin(launch = spawn) {
  let active;
  function cancel(session) {
    if (session?.state !== 'pending') return;
    session.state = 'cancelled';
    session.child.kill('SIGKILL');
  }
  return {
    get pending() {
      return active?.state === 'pending';
    },
    async begin() {
      // A reload loses the one-time code. Starting over invalidates the prior attempt.
      if (this.pending) cancel(active);
      const child = launch('codex', ['login', '--device-auth'], {
        cwd: '/tmp',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const session = (active = { child, id: randomUUID(), state: 'pending' });
      return new Promise((resolve, reject) => {
        let buffer = '',
          sent = false;
        const timeout = setTimeout(() => cancel(session), 20000);
        const expiry = setTimeout(() => cancel(session), 15 * 60 * 1000);
        function read(chunk) {
          if (sent || session.state !== 'pending') return;
          buffer += chunk;
          if (buffer.length > 8192) return cancel(session);
          const code = readDevicePrompt(buffer);
          if (!code) return;
          clearTimeout(timeout);
          sent = true;
          buffer = '';
          resolve({ id: session.id, code });
        }
        child.stdout.setEncoding('utf8').on('data', read);
        child.stderr.setEncoding('utf8').on('data', read);
        function complete(code) {
          clearTimeout(timeout);
          clearTimeout(expiry);
          if (session.state === 'pending') session.state = code === 0 && sent ? 'connected' : 'failed';
          if (!sent) reject(Error('Could not start device login'));
        }
        child.once('error', () => complete(1));
        child.once('close', complete);
      });
    },
    check(id, stop) {
      if (!active || active.id !== id) return { state: 'expired' };
      if (stop) cancel(active);
      return { state: active.state };
    },
    cancel() {
      cancel(active);
    },
  };
}
