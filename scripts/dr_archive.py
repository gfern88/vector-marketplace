"""Linux recovery archives. Only age ciphertext is written during packing.

The encrypted stream is an 8-byte big-endian manifest length, UTF-8 JSON,
then uncompressed regular-file contents in manifest order. The final EOF and
age exit status are mandatory: no partial decryption is a successful restore.
"""

import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
from contextlib import contextmanager

_CHUNK = 1024 * 1024
_MAX_MANIFEST = 16 * _CHUNK
_WORKSPACE = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.sqlite')
_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
_CREATE = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW


@contextmanager
def _directory(path, parent=None):
    """Pin each component, including the parent of a new destination."""
    fd = os.open(path.anchor or '.', _DIRECTORY, dir_fd=parent)
    try:
        for component in path.parts[1 if path.anchor else 0:]:
            child = os.open(component, _DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


@contextmanager
def _regular(parent, name):
    if not stat.S_ISREG(os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode):
        raise ValueError('Expected a regular file')
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError('Expected a regular file with a single link')
        yield stream


def _transfer(source, size, destination=None):
    digest = hashlib.sha256()
    while size:
        chunk = source.read(min(_CHUNK, size))
        if not chunk:
            raise ValueError('Truncated recovery data')
        if destination is not None:
            destination.write(chunk)
        digest.update(chunk)
        size -= len(chunk)
    return digest.hexdigest()


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('Duplicate manifest field')
    return obj


def _validate(manifest):
    if (type(manifest) is not dict or set(manifest) != {'version', 'files'}
            or type(manifest['version']) is not int or manifest['version'] != 1
            or type(manifest['files']) is not list):
        raise ValueError('Unsupported recovery manifest')
    seen = set()
    for entry in manifest['files']:
        if type(entry) is not dict or set(entry) != {'path', 'size', 'sha256'}:
            raise ValueError('Invalid file record')
        path = entry['path']
        if (type(path) is not str or path in seen
                or not (path == 'control.dump' or
                        (path.startswith('workspaces/') and _WORKSPACE.fullmatch(path[11:])))
                or type(entry['size']) is not int or not 0 <= entry['size'] < 2**63
                or type(entry['sha256']) is not str or not re.fullmatch('[a-f0-9]{64}', entry['sha256'])):
            raise ValueError('Invalid file metadata or duplicate path')
        seen.add(path)
    if 'control.dump' not in seen:
        raise ValueError('Missing control dump')
    return manifest


@contextmanager
def _age(args, **options):
    # Never echo CLI diagnostics, identity material or input bytes.
    with subprocess.Popen(['age', *args], stderr=subprocess.DEVNULL, **options) as proc:
        try:
            yield proc
            if proc.wait():
                raise ValueError('age failed to process recovery archive')
        except BaseException:
            if proc.poll() is None:
                proc.kill()
            raise


def _files(root, workspaces):
    if set(os.listdir(root)) != {'control.dump', 'workspaces'}:
        raise ValueError('Unexpected recovery source layout')
    files = {'control.dump': (root, 'control.dump')}
    for name in sorted(os.listdir(workspaces)):
        if not _WORKSPACE.fullmatch(name):
            raise ValueError('Unexpected workspace file')
        files['workspaces/' + name] = (workspaces, name)
    return files


def pack(source: Path, output: Path, recipient: str) -> dict:
    """Publish a new encrypted file after a successful two-pass snapshot."""
    if not re.fullmatch('age1[0-9a-z]{58}', recipient):
        raise ValueError('Expected a native age recipient')
    with (_directory(source) as root, _directory(Path('workspaces'), root) as workspaces,
          _directory(output.parent) as parent):
        files = _files(root, workspaces)
        entries = []
        for path, location in files.items():
            with _regular(*location) as src:
                size = os.fstat(src.fileno()).st_size
                entries.append({'path': path, 'size': size, 'sha256': _transfer(src, size)})
        manifest = _validate({'version': 1, 'files': entries})
        header = json.dumps(manifest, separators=(',', ':')).encode()
        if len(header) > _MAX_MANIFEST:
            raise ValueError('Manifest exceeds size limit')
        temp = '.recovery-' + secrets.token_hex(16)
        fd = os.open(temp, _CREATE, 0o600, dir_fd=parent)
        try:
            with os.fdopen(fd, 'wb') as encrypted:
                with _age(['-r', recipient], stdin=subprocess.PIPE, stdout=encrypted) as proc:
                    with proc.stdin as stream:
                        stream.write(len(header).to_bytes(8, 'big'))
                        stream.write(header)
                        for record in entries:
                            with _regular(*files[record['path']]) as src:
                                digest = _transfer(src, record['size'], stream)
                                if src.read(1) or digest != record['sha256']:
                                    raise ValueError('Source changed while packing')
                        if _files(root, workspaces) != files:
                            raise ValueError('Source layout changed while packing')
                os.fsync(fd)
            # Atomic no-replace publication, including when output is a dangling link.
            os.link(temp, output.name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        finally:
            os.unlink(temp, dir_fd=parent)
        os.fsync(parent)
        return manifest


def _restore(stream, root, workspaces):
    prefix = stream.read(8)
    length = int.from_bytes(prefix, 'big')
    if len(prefix) != 8 or not 0 < length <= _MAX_MANIFEST:
        raise ValueError('Invalid recovery header')
    header = stream.read(length)
    if len(header) != length:
        raise ValueError('Incomplete recovery header')
    try:
        manifest = _validate(json.loads(header.decode('utf-8'), object_pairs_hook=_unique))
    except (ValueError, RecursionError):
        raise ValueError('Invalid recovery manifest') from None
    for record in manifest['files']:
        name = record['path']
        parent = root if name == 'control.dump' else workspaces
        fd = os.open(Path(name).name, _CREATE, 0o600, dir_fd=parent)
        with os.fdopen(fd, 'wb') as dest:
            if _transfer(stream, record['size'], dest) != record['sha256']:
                raise ValueError('Recovery checksum mismatch')
            dest.flush()
            os.fsync(fd)
    if stream.read(1):
        raise ValueError('Unexpected trailing recovery data')
    return manifest


def unpack(archive: Path, target: Path, identity: Path) -> dict:
    """Restore into an exclusively created private directory or remove it."""
    with (_directory(archive.parent) as archives, _regular(archives, archive.name) as encrypted,
          _directory(identity.parent) as keys, _regular(keys, identity.name) as key,
          _directory(target.parent) as parent):
        os.mkdir(target.name, mode=0o700, dir_fd=parent)
        try:
            with _directory(Path(target.name), parent) as root:
                os.mkdir('workspaces', mode=0o700, dir_fd=root)
                with (_directory(Path('workspaces'), root) as workspaces,
                      _age(['-d', '-i', f'/proc/self/fd/{key.fileno()}'],
                           stdin=encrypted, stdout=subprocess.PIPE, pass_fds=(key.fileno(),)) as proc):
                    manifest = _restore(proc.stdout, root, workspaces)
                    os.fsync(workspaces)
                os.fsync(root)
            os.fsync(parent)
            return manifest
        except BaseException:
            shutil.rmtree(target.name, dir_fd=parent)
            raise
