#!/usr/bin/env python3
"""Offline platform backup and fresh-project recovery. See RECOVERY.md."""
import argparse
import fcntl
import hashlib
import hmac
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile

import dr_archive
from dr_postgres import Postgres
import dr_workspace

HERE = Path(__file__).resolve().parent
IMAGE = 'python:3.13-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7'
UUID = r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'
# The database travels on stdin/stdout. Neither Docker logs nor host bind mounts
# carry a copy. The helper has no network, Docker socket or application secrets.
CAPTURE = """
import sys
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp)/'snapshot.sqlite'
    capture(Path('/data'), path)
    with path.open('rb') as src:
        shutil.copyfileobj(src, sys.stdout.buffer)
"""
RESTORE = """
import sys
target = Path('/data')
if any(target.iterdir()):
    raise RuntimeError('Target is not empty')
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp)/'snapshot.sqlite'
    with path.open('xb') as out:
        shutil.copyfileobj(sys.stdin.buffer, out)
    restore(path, target)
    os.chown(target/'vector.sqlite', 1000, 1000)
    os.chown(target, 1000, 1000)
"""


def docker(*args, **kwargs):
    kwargs.setdefault('stdout', subprocess.PIPE)
    result = subprocess.run(['docker', *args], check=True, **kwargs)
    return (result.stdout or b'').decode().strip()


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def database(project):
    # Include stopped containers. A stopped gateway can otherwise be restarted
    # by the daemon in the middle of a recovery.
    rows = docker('ps', '-a', '--no-trunc', '--filter', 'label=com.docker.compose.project',
                  '--format', '{{.ID}} {{.State}} {{.Label "com.docker.compose.project"}} {{.Label "com.docker.compose.service"}}')
    found = []
    for row in rows.splitlines():
        parts = row.split()
        if len(parts) < 3:
            continue
        namespace = parts[2]
        if namespace == project or re.fullmatch(project + '-[a-f0-9]{32}', namespace):
            if parts[1:] != ['running', project, 'postgres']:
                raise RuntimeError('Quiesce all project services except PostgreSQL first.')
            found.append(parts[0])
    if len(found) != 1:
        raise RuntimeError('Expected exactly one running maintenance database for this project.')
    return Postgres(['docker', 'exec', '-i', found[0]])


def volume_ids(project, *, fresh=False):
    names = docker('volume', 'ls', '--filter', 'name=^' + project + '-', '--format', '{{.Name}}')
    ids = []
    for name in names.splitlines():
        match = re.fullmatch(project + '-(' + UUID + ')-(data|cli|bridge|chromium)', name)
        if not match:
            continue
        if fresh:
            raise RuntimeError('The recovery project already contains workspace volumes.')
        if match[2] == 'data':
            labels = docker('volume', 'inspect', '--format',
                            '{{index .Labels "com.docker.compose.project"}} {{index .Labels "com.docker.compose.volume"}}', name)
            if labels != project + '-' + match[1].replace('-', '') + ' workspace-data':
                raise RuntimeError('Unexpected workspace volume ownership.')
            ids.append(match[1])
            if docker('ps', '-aq', '--filter', 'volume=' + name):
                raise RuntimeError('A workspace data volume is still attached.')
    return sorted(ids)


def transfer(project, member, path, *, restoring):
    volume = f'{project}-{member}-data'
    args = ['run', '--rm', '-i', '--network=none', '--log-driver=none',
            '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=32']
    mount = f'type=volume,src={volume},dst=/data,volume-nocopy'
    if restoring:
        nonce = secrets.token_hex(16)
        namespace = project + '-' + member.replace('-', '')
        docker('volume', 'create', '--label', 'com.docker.compose.project=' + namespace,
               '--label', 'com.docker.compose.volume=workspace-data',
               '--label', 'vector.restore=' + nonce, volume)
        if docker('volume', 'inspect', '--format', '{{index .Labels "vector.restore"}}', volume) != nonce:
            raise RuntimeError('Restore lost the exclusive volume claim.')
        args += ['--cap-add=CHOWN', '--user=0:0']
    else:
        args += ['--user=1000:1000']
        mount += ',readonly'
    code = (HERE / 'dr_workspace.py').read_text() + '\n' + (RESTORE if restoring else CAPTURE)
    args += ['--mount', mount, '--entrypoint', 'python3', IMAGE, '-IB', '-c', code]
    if restoring:
        with path.open('rb') as source:
            docker(*args, stdin=source)
    else:
        with path.open('xb') as out:
            docker(*args, stdout=out, stdin=subprocess.DEVNULL)
        dr_workspace.verify(path)


MAGIC = b'VECTOR-DR1'


def key_check(base, nonce):
    value = os.environ.get('VECTOR_CONNECTION_KEY') or (base / 'connection-key').read_text().rstrip('\n')
    if not re.fullmatch('[0-9a-fA-F]{64}', value):
        raise ValueError('A valid platform connection key is required.')
    return hmac.digest(bytes.fromhex(value), MAGIC + nonce, 'sha256')


def backup(project, root, output, recipient, base):
    db = database(project)
    members = db.inventory()
    if volume_ids(project) != members:
        raise RuntimeError('Member and data-volume inventories differ. Reconcile before backup.')
    (root / 'workspaces').mkdir(parents=True)
    nonce = secrets.token_bytes(32)
    tag = key_check(base, nonce)
    raw = root.parent / 'raw.dump'
    db.dump(raw)
    with (root / 'control.dump').open('xb') as out, raw.open('rb') as src:
        out.write(MAGIC + nonce + tag)
        shutil.copyfileobj(src, out)
    raw.unlink()
    for member in members:
        transfer(project, member, root / 'workspaces' / (member + '.sqlite'), restoring=False)
    if database(project).inventory() != members or volume_ids(project) != members:
        raise RuntimeError('Project changed during backup.')
    dr_archive.pack(root, output, recipient)
    print(f'Encrypted {len(members)} workspaces plus control database. Record this digest separately.')
    print('SHA256', digest(output))


def recover(args, root, marker):
    # Encryption recipients are public. Require a digest from an independent,
    # trusted log before passing any restored SQL to PostgreSQL.
    if args.archive.is_symlink() or not args.archive.is_file():
        raise ValueError('A regular encrypted archive file is required.')
    private = root.parent / 'input.age'
    with args.archive.open('rb') as src, private.open('xb') as dst:
        shutil.copyfileobj(src, dst)
    if not re.fullmatch('[a-f0-9]{64}', args.sha256) or digest(private) != args.sha256:
        raise ValueError('Archive digest mismatch.')
    dr_archive.unpack(private, root, args.identity)
    raw = root.parent / 'raw.dump'
    with (root / 'control.dump').open('rb') as src:
        if src.read(len(MAGIC)) != MAGIC:
            raise ValueError('Unsupported recovery format.')
        nonce, tag = src.read(32), src.read(32)
        if src.peek(5)[:5] != b'PGDMP':
            raise ValueError('Missing PostgreSQL custom dump.')
        if args.action == 'restore':
            if not hmac.compare_digest(tag, key_check(marker.parent, nonce)):
                raise ValueError('The platform connection key does not match this backup.')
            with raw.open('xb') as out:
                shutil.copyfileobj(src, out)
    snapshots = sorted((root / 'workspaces').iterdir())
    for path in snapshots:
        dr_workspace.verify(path)
    members = [p.stem for p in snapshots]
    if args.action == 'verify':
        print(f'Archive and {len(members)} SQLite snapshots verified. Rehearse a restore to check PostgreSQL.')
        return
    db = database(args.project)
    db.assert_empty()
    volume_ids(args.project, fresh=True)
    with marker.open('x') as pending:
        pending.write('Incomplete restore. Do not launch this project. See RECOVERY.md.\n')
        pending.flush()
        os.fsync(pending.fileno())
    for path in snapshots:
        transfer(args.project, path.stem, path, restoring=True)
    if volume_ids(args.project) != members:
        raise RuntimeError('Unexpected workspace inventory after restore.')
    db = database(args.project)
    db.restore(raw, members)
    if db.inventory() != members:
        raise RuntimeError('Restored membership mismatch.')
    marker.unlink()
    print(f'Restored {len(members)} stopped workspaces. Review the recovery checklist before starting.')


def main():
    if sys.version_info < (3, 11):
        raise RuntimeError('Recovery requires Python 3.11 or later.')
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_subparsers(dest='action', required=True)
    pack = action.add_parser('backup')
    pack.add_argument('--recipient', required=True)
    verify = action.add_parser('verify')
    for command in (pack, verify, action.add_parser('restore')):
        command.add_argument('archive', type=Path)
        if command is not verify:
            command.add_argument('--project', required=True)
        if command is not pack:
            command.add_argument('--identity', type=Path, required=True)
            command.add_argument('--sha256', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    project = getattr(args, 'project', 'archive-verification')
    if not re.fullmatch('[a-z0-9][a-z0-9-]{0,11}', project) and args.action != 'verify':
        raise ValueError('Invalid project name.')
    base = Path(os.environ.get('XDG_STATE_HOME') or Path.home() / '.local/state') / 'vector' / project
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    marker = base / 'recovery-incomplete'
    with (base / 'maintenance.lock').open('a') as lock, tempfile.TemporaryDirectory() as tmp:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if marker.exists():
            raise RuntimeError('Incomplete restore. Use a clean recovery project.')
        root = Path(tmp) / 'bundle'
        if args.action == 'backup':
            backup(project, root, args.archive, args.recipient, base)
        else:
            recover(args, root, marker)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, OSError, subprocess.CalledProcessError) as error:
        message = str(error) if isinstance(error, (RuntimeError, ValueError)) else type(error).__name__
        sys.exit('Recovery stopped: ' + message)
