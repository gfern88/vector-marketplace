import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest

spec=importlib.util.spec_from_file_location('dr_workspace',Path(__file__).resolve().parents[1]/'scripts/dr_workspace.py')
dr=importlib.util.module_from_spec(spec);spec.loader.exec_module(dr)

class WorkspaceRecovery(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name);self.source=self.root/'source';self.source.mkdir();self.db=sqlite3.connect(self.source/'vector.sqlite')
        self.db.executescript("""PRAGMA journal_mode=WAL; CREATE TABLE documents(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);CREATE TABLE workspace_revision(singleton INTEGER PRIMARY KEY,revision INTEGER NOT NULL);INSERT INTO workspace_revision VALUES(1,3);CREATE TABLE search_worker_control(singleton INTEGER PRIMARY KEY,paused INTEGER,reason TEXT);INSERT INTO search_worker_control VALUES(1,0,'');CREATE TABLE search_worker_jobs(id TEXT PRIMARY KEY,state TEXT,due_at INTEGER,review TEXT);INSERT INTO search_worker_jobs VALUES('a','running',1,'{\"status\":\"running\"}');INSERT INTO search_worker_jobs VALUES('b','queued',1,NULL);""")
        data={'version':1,'rows':[{'name':'Synthetic','offer':4,'ask':8,'costs':1}], 'listingWork':{'1':{'enabled':True}},'laneEnabled':{'Buying':True,'Selling':True},'nativeState':{'scanning':True,'connected':True,'jobs':[{'state':'running'},{'state':'queued'}],'sales':[{'revenue':8,'cost':5}]}}
        self.db.execute('INSERT INTO documents(key,value) VALUES(?,?)',('workspace',json.dumps(data)));self.db.commit()
    def tearDown(self): self.db.close();self.tmp.cleanup()
    def test_wal_capture_restore_pauses_and_does_not_change_source(self):
        paths=list(self.source.iterdir());before={p.name:(p.stat().st_size,p.stat().st_mtime_ns,p.read_bytes()) for p in paths};snapshot=self.root/'snapshot.sqlite';dr.capture(self.source,snapshot);dr.verify(snapshot)
        self.assertEqual(before,{p.name:(p.stat().st_size,p.stat().st_mtime_ns,p.read_bytes()) for p in paths});self.assertEqual(snapshot.stat().st_mode & 0o777,0o600)
        target=self.root/'restored';target.mkdir();dr.restore(snapshot,target)
        with sqlite3.connect(target/'vector.sqlite') as db:
            self.assertEqual(db.execute('SELECT revision FROM workspace_revision').fetchone()[0],4)
            self.assertEqual(db.execute('SELECT paused FROM search_worker_control').fetchone()[0],1)
            self.assertEqual(db.execute('SELECT state FROM search_worker_jobs ORDER BY id').fetchall(),[('cancelled',),('cancelled',)])
            state=json.loads(db.execute('SELECT value FROM documents').fetchone()[0]);self.assertFalse(state['nativeState']['scanning']);self.assertFalse(state['listingWork']['1']['enabled']);self.assertEqual(state['nativeState']['jobs'][0]['state'],'needs_you')
        with self.assertRaises(ValueError):dr.restore(snapshot,target)
        with self.assertRaises(FileExistsError):dr.capture(self.source,snapshot)
    def test_array_listing_work_is_paused(self):
        data=json.loads(self.db.execute('SELECT value FROM documents').fetchone()[0])
        data['listingWork']=[{'enabled':True}]
        self.db.execute('UPDATE documents SET value=?',(json.dumps(data),));self.db.commit()
        snapshot=self.root/'array.sqlite';dr.capture(self.source,snapshot)
        target=self.root/'target';target.mkdir();dr.restore(snapshot,target)
        with sqlite3.connect(target/'vector.sqlite') as db:
            restored=json.loads(db.execute('SELECT value FROM documents').fetchone()[0])
            self.assertFalse(restored['listingWork'][0]['enabled'])
    def test_rejects_corrupt_and_financial_invalid(self):
        invalid=self.root/'invalid';invalid.write_text('bad')
        with self.assertRaises(sqlite3.DatabaseError):dr.verify(invalid)
        self.db.execute("UPDATE documents SET value=?",(json.dumps({'version':1,'rows':[{'offer':-1}],'nativeState':{}}),));self.db.commit()
        with self.assertRaises(ValueError):dr.capture(self.source,self.root/'bad.sqlite')

if __name__=='__main__':unittest.main()
