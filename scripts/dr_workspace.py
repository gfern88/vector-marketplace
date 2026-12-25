"""Offline SQLite workspace capture and recovery. Call only in maintenance mode."""
from __future__ import annotations
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import tempfile
from urllib.parse import quote

_REQUIRED = {'documents': {'key', 'value', 'updated'}, 'workspace_revision': {'singleton', 'revision'}}
_MAX_SAFE = 9007199254740991


def _regular(path: Path) -> None:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f'Not a regular file: {path.name}')


def _ro(path: Path, immutable: bool = False) -> sqlite3.Connection:
    _regular(path)
    return sqlite3.connect('file:' + quote(str(path.resolve()), safe='/') + '?mode=ro' + ('&immutable=1' if immutable else ''), uri=True)


def _financial_number(value: object, field: str) -> None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0 or value > _MAX_SAFE:
        raise ValueError('Invalid financial value: ' + field)


def _validate(db: sqlite3.Connection) -> None:
    if db.execute("SELECT 1 FROM sqlite_master WHERE type IN ('trigger','view') LIMIT 1").fetchone():
        raise ValueError('Unexpected executable schema')
    if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
        raise ValueError('SQLite integrity check failed')
    if db.execute('PRAGMA foreign_key_check').fetchone() is not None:
        raise ValueError('SQLite foreign key check failed')
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    for name, required in _REQUIRED.items():
        if name not in tables or not required.issubset({r[1] for r in db.execute('PRAGMA table_info(' + name + ')')}):
            raise ValueError('Missing workspace schema: ' + name)
    revisions = db.execute('SELECT singleton,revision FROM workspace_revision').fetchall()
    if len(revisions) != 1 or revisions[0][0] != 1 or type(revisions[0][1]) is not int or not 0 <= revisions[0][1] < _MAX_SAFE:
        raise ValueError('Invalid workspace revision')
    worker = {'search_worker_control': {'singleton', 'paused', 'reason'}, 'search_worker_jobs': {'id', 'state', 'due_at'}}
    for name, required in worker.items():
        if name in tables and not required.issubset({r[1] for r in db.execute('PRAGMA table_info(' + name + ')')}):
            raise ValueError('Invalid worker schema: ' + name)
    row = db.execute("SELECT value FROM documents WHERE key='workspace'").fetchone()
    if row is None or not row[0]:
        return
    try:
        data = json.loads(row[0], parse_constant=lambda _: (_ for _ in ()).throw(ValueError('Non-finite JSON')))
    except (TypeError, ValueError) as exc:
        raise ValueError('Invalid workspace JSON') from exc
    if not isinstance(data, dict) or data.get('version') != 1 or not isinstance(data.get('rows'), list) or not isinstance(data.get('nativeState'), dict):
        raise ValueError('Invalid workspace document schema')
    for item in data['rows']:
        if not isinstance(item, dict):
            raise ValueError('Invalid inventory record')
        for key in ('offer', 'ask', 'resale', 'costs', 'minimum'):
            if key in item and item[key] is not None:
                _financial_number(item[key], key)
        if isinstance(item.get('travel'), dict):
            for key in ('shareCents', 'tripCents'):
                if item['travel'].get(key) is not None:
                    value = item['travel'][key]
                    if type(value) is not int:
                        raise ValueError('Invalid travel cents')
                    _financial_number(value, key)
    state = data['nativeState']
    for sale in state.get('sales', []):
        if not isinstance(sale, dict):
            raise ValueError('Invalid sale')
        for key in ('revenue', 'cost'):
            _financial_number(sale.get(key), key)
    expenses = state.get('travelExpenses', {})
    if not isinstance(expenses, dict):
        raise ValueError('Invalid travel expenses')
    for value in expenses.values():
        if type(value) is not int:
            raise ValueError('Invalid travel expense')
        _financial_number(value, 'travel expense')


def verify(path: Path) -> None:
    path = Path(path)
    if any(Path(str(path) + suffix).exists() or Path(str(path) + suffix).is_symlink() for suffix in ('-wal', '-shm', '-journal')):
        raise ValueError('Snapshot must be a standalone SQLite file')
    db = _ro(path, immutable=True)
    try:
        _validate(db)
    finally:
        db.close()


def _sync_dir(directory: Path) -> None:
    fd = os.open(directory, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def capture(source: Path, output: Path) -> None:
    source, output = Path(source), Path(output)
    if not source.is_dir() or source.is_symlink():
        raise ValueError('Source must be a workspace directory')
    if output.parent.resolve() == source.resolve():
        raise ValueError('Snapshot must be outside the workspace')
    files = [source / 'vector.sqlite', source / 'vector.sqlite-wal', source / 'vector.sqlite-shm']
    _regular(files[0])
    with tempfile.TemporaryDirectory(prefix='vector-capture-') as work:
        temp = Path(work)
        for path in files:
            if not path.exists() and not path.is_symlink():
                continue
            _regular(path)
            before = path.stat()
            fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
            with os.fdopen(fd, 'rb') as inp, (temp / path.name).open('xb') as out:
                if not stat.S_ISREG(os.fstat(inp.fileno()).st_mode):
                    raise ValueError('Source is not a regular file')
                shutil.copyfileobj(inp, out)
            after = path.stat()
            if (before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
                raise RuntimeError('Workspace changed during capture; stop it before retrying')
        db = _ro(temp / 'vector.sqlite')
        try:
            _validate(db)
            fd, name = tempfile.mkstemp(prefix='.snapshot-', dir=output.parent)
            os.fchmod(fd, 0o600)
            os.close(fd)
            staged = Path(name)
            try:
                dest = sqlite3.connect(staged)
                try:
                    db.backup(dest)
                finally:
                    dest.close()
                verify(staged)
                with staged.open('rb') as f:
                    os.fsync(f.fileno())
                os.link(staged, output, follow_symlinks=False)
                _sync_dir(output.parent)
            finally:
                staged.unlink(missing_ok=True)
        finally:
            db.close()


def restore(source: Path, target: Path) -> None:
    source, target = Path(source), Path(target)
    verify(source)
    if not target.is_dir() or target.is_symlink() or any(target.iterdir()):
        raise ValueError('Restore target must be an empty directory')
    os.chmod(target, 0o700)
    fd, name = tempfile.mkstemp(prefix='.restore-', dir=target)
    os.fchmod(fd, 0o600)
    os.close(fd)
    temp = Path(name)
    try:
        src = _ro(source, immutable=True)
        dst = sqlite3.connect(temp)
        try:
            src.backup(dst)
            tables = {r[0] for r in dst.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            with dst:
                dst.execute('CREATE TABLE IF NOT EXISTS search_worker_control (singleton INTEGER PRIMARY KEY CHECK(singleton=1), paused INTEGER NOT NULL, reason TEXT NOT NULL)')
                dst.execute("INSERT INTO search_worker_control VALUES(1,1,'manual') ON CONFLICT(singleton) DO UPDATE SET paused=1,reason='manual'")
                if 'search_schedules' in tables:
                    dst.execute("UPDATE search_schedules SET enabled=0")
                if 'search_worker_jobs' in tables:
                    dst.execute("UPDATE search_worker_jobs SET state='cancelled' WHERE state IN ('queued','running')")
                    columns = {r[1] for r in dst.execute('PRAGMA table_info(search_worker_jobs)')}
                    if 'review' in columns:
                        for job_id, review in dst.execute('SELECT id,review FROM search_worker_jobs WHERE review IS NOT NULL').fetchall():
                            try:
                                item=json.loads(review)
                            except (ValueError, TypeError):
                                raise ValueError('Invalid worker review')
                            if isinstance(item,dict) and item.get('status') in ('pending','running'):
                                dst.execute('UPDATE search_worker_jobs SET review=? WHERE id=?', (json.dumps({'status':'paused','reason':'dispatch_uncertain'}),job_id))
                row=dst.execute("SELECT value FROM documents WHERE key='workspace'").fetchone()
                if row and row[0]:
                    data = json.loads(row[0])
                    state = data['nativeState']
                    state['scanning'] = False
                    state['connected'] = False
                    for job in state.get('jobs',[]):
                        if isinstance(job,dict) and job.get('state') in ('queued','running'):
                            job['state'] = 'needs_you'
                            job['note'] = 'Restored after backup. Review before retrying.'
                    listing_work=data.get('listingWork',{})
                    if not isinstance(listing_work,(dict,list)):
                        raise ValueError('Invalid listing work')
                    for work in (listing_work.values() if isinstance(listing_work,dict) else listing_work):
                        if isinstance(work,dict):
                            work['enabled']=False
                    if isinstance(data.get('laneEnabled'),dict):
                        data['laneEnabled'].update(Buying=False,Selling=False)
                    dst.execute("UPDATE documents SET value=? WHERE key='workspace'",(json.dumps(data,allow_nan=False,separators=(',',':')),))
                dst.execute('UPDATE workspace_revision SET revision=revision+1 WHERE singleton=1')
            _validate(dst)
        finally:
            dst.close()
            src.close()
        with temp.open('rb') as f:
            os.fsync(f.fileno())
        os.link(temp,target/'vector.sqlite',follow_symlinks=False)
        _sync_dir(target)
    finally:
        temp.unlink(missing_ok=True)
