"""Offline archive tests using throwaway age identities and synthetic bytes."""
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import dr_archive as dr

WORKSPACE = '12345678-abcd-4000-8000-123456789abc.sqlite'


def make_key(path):
    subprocess.run(['age-keygen', '-o', path], check=True, stderr=subprocess.DEVNULL)
    return subprocess.check_output(['age-keygen', '-y', path], text=True).strip()


class RecoveryArchive(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)
        self.key = self.base / 'identity'
        self.recipient = make_key(self.key)
        self.source = self.base / 'source'
        self.workspaces = self.source / 'workspaces'
        self.workspaces.mkdir(parents=True)
        self.control = self.source / 'control.dump'
        self.control.write_bytes(b'synthetic private control data')
        self.archive = self.base / 'backup.age'
        self.target = self.base / 'restored'

    def pack(self):
        return dr.pack(self.source, self.archive, self.recipient)

    def rejected(self, key=None):
        with self.assertRaises((ValueError, OSError)):
            dr.unpack(self.archive, self.target, key or self.key)
        self.assertFalse(os.path.lexists(self.target))

    def encrypt_fixture(self, header, payload):
        if not isinstance(header, bytes):
            header = json.dumps(header).encode()
        with self.archive.open('wb') as out:
            subprocess.run(['age', '-r', self.recipient], check=True, stdout=out,
                           input=len(header).to_bytes(8, 'big') + header + payload)

    def test_round_trip_and_modes(self):
        data = os.urandom(2 * dr._CHUNK + 17)
        (self.workspaces / WORKSPACE).write_bytes(data)
        manifest = self.pack()
        self.assertEqual(manifest['version'], 1)
        self.assertEqual(manifest['files'][1], {
            'path': 'workspaces/' + WORKSPACE, 'size': len(data),
            'sha256': hashlib.sha256(data).hexdigest(),
        })
        self.assertNotIn(self.control.read_bytes(), self.archive.read_bytes())
        self.assertEqual(dr.unpack(self.archive, self.target, self.key), manifest)
        self.assertEqual((self.target / 'control.dump').read_bytes(), self.control.read_bytes())
        self.assertEqual((self.target / 'workspaces' / WORKSPACE).read_bytes(), data)
        for path in [self.archive, self.target, *self.target.rglob('*')]:
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o700 if path.is_dir() else 0o600)

    def test_empty_workspace_and_no_overwrite(self):
        self.pack()
        original = self.archive.read_bytes()
        with self.assertRaises(FileExistsError):
            self.pack()
        self.assertEqual(self.archive.read_bytes(), original)
        self.assertEqual(list(self.base.glob('.recovery-*')), [])
        dr.unpack(self.archive, self.target, self.key)
        self.assertEqual(list((self.target / 'workspaces').iterdir()), [])
        with self.assertRaises(FileExistsError):
            dr.unpack(self.archive, self.target, self.key)
        self.assertEqual((self.target / 'control.dump').read_bytes(), self.control.read_bytes())

    def test_rejected_nonregular_or_extra_inputs(self):
        path = self.workspaces / WORKSPACE
        for create in (lambda: path.symlink_to(self.control), lambda: os.mkfifo(path),
                       lambda: os.link(self.control, path), lambda: path.mkdir()):
            create()
            with self.assertRaises((OSError, ValueError)):
                self.pack()
            self.assertFalse(self.archive.exists())
            path.rmdir() if path.is_dir() else path.unlink()
        for name in ['unexpected', 'workspaces/bad.sqlite', 'workspaces/' + WORKSPACE + '-wal']:
            extra = self.source / name
            extra.touch()
            with self.assertRaises(ValueError):
                self.pack()
            extra.unlink()
        self.workspaces.rmdir()
        self.workspaces.symlink_to(self.base)
        with self.assertRaises(OSError):
            self.pack()

    def test_links_in_destination_and_identity(self):
        self.archive.symlink_to(self.base / 'absent')
        with self.assertRaises(FileExistsError):
            self.pack()
        self.assertFalse((self.base / 'absent').exists())
        self.archive.unlink()
        self.pack()
        alias = self.base / 'alias'
        alias.symlink_to(self.key)
        self.rejected(alias)
        self.target.symlink_to(self.source)
        with self.assertRaises(FileExistsError):
            dr.unpack(self.archive, self.target, self.key)
        self.assertTrue(self.target.is_symlink())

    def test_tamper_truncation_and_wrong_key(self):
        self.control.write_bytes(os.urandom(140000))
        self.pack()
        other = self.base / 'another-identity'
        make_key(other)
        self.rejected(other)
        data = self.archive.read_bytes()
        for damaged in [data[:-1], data[:-1] + bytes([data[-1] ^ 1]), data + b'trailing']:
            self.archive.write_bytes(damaged)
            self.rejected()

    def test_invalid_authenticated_payloads(self):
        record = {'path':'control.dump', 'size': 1, 'sha256':hashlib.sha256(b'x').hexdigest()}
        for changes in [{'size':True}, {'size':-1}, {'size':2}, {'sha256':'0'*64},
                        {'type':'symlink'}, {'path':'../escape'}, {'path':'/control.dump'},
                        {'path':'workspaces/../control.dump'}, {'path':'workspaces/' + WORKSPACE + '/..'}]:
            self.encrypt_fixture({'version':1, 'files':[record, {**record, **changes}] if 'path' in changes
                                 else [{**record, **changes}]}, b'xx' if 'path' in changes else b'x')
            self.rejected()
        for header in [{'version':2, 'files':[record]}, {'version':1, 'files':[]},
                       {'version':1, 'files':[record,record]}, b'{"version":1,"version":1,"files":[]}']:
            self.encrypt_fixture(header, b'xx')
            self.rejected()
        self.encrypt_fixture({'version':1, 'files':[record]}, b'x-extra')
        self.rejected()
        self.assertFalse((self.base / 'escape').exists())

    def test_source_changes_cleanup(self):
        transfer = dr._transfer
        def change_after_hash(source, size, destination=None):
            digest = transfer(source, size, destination)
            if destination is None:
                self.control.write_bytes(b'changed after manifest')
            return digest
        with patch.object(dr, '_transfer', change_after_hash):
            with self.assertRaises(ValueError):
                self.pack()
        self.assertFalse(self.archive.exists())
        self.assertEqual(list(self.base.glob('.recovery-*')), [])


if __name__ == '__main__':
    unittest.main()
