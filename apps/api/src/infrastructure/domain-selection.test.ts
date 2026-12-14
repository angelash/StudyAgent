import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { InMemoryStoreService, type InMemoryUserAccount } from './in-memory-store.service';

const account=(id:string): InMemoryUserAccount=>({
  id,principal:id+'@example.test',displayName:id,passwordHash:'fixture',role:'parent',status:'active',
});

describe('scoped reads against a committed SQLite snapshot',()=>{
  it('clones only the first match but still detects edits to the whole selector',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'study-select-'));
    vi.stubEnv('STUDY_STORAGE','sqlite');
    vi.stubEnv('STUDY_DATA_DIR',dir);
    vi.stubEnv('NODE_ENV','development');
    const store=new InMemoryStoreService();
    try {
      await store.onModuleInit();
      await store.onApplicationBootstrap();
      await store.transaction(()=>store.append('users',account('b'),account('a'),account('c')));
      const before=store.storageDiagnostics!.recordsCloned;
      await store.transaction(()=>{
        const first=store.find('users',{status:'active'})!;
        expect(first.id).toBe('b');
        expect(store.storageDiagnostics!.recordsCloned-before).toBe(1);
        first.status='disabled';
        expect(store.find('users',{status:'active'})?.id).toBe('a');
        store.append('users',account('d'));
        expect(store.select('users',{id:['a','b','b','d']}).map(row=>row.id)).toEqual(['b','a','d']);
        expect(store.select('users',{status:'disabled'})).toEqual([first]);
      });
      await store.requestContext(()=>expect(store.find('users',{status:'disabled'})?.id).toBe('b'));
      let proceed!:()=>void, started!:()=>void;
      const waiting=new Promise<void>(resolve=>{proceed=resolve;});
      const reading=new Promise<void>(resolve=>{started=resolve;});
      const delayed=store.transaction(async()=>{
        const first=store.find('users',{status:'active'})!;
        started();
        await waiting;
        first.displayName='must not persist';
      });
      await reading;
      try {
        await store.transaction(()=>{store.find('users',{id:'d'})!.status='disabled';});
      } finally { proceed(); }
      await expect(delayed).rejects.toThrow('数据已更新');
      await store.requestContext(()=>expect(store.find('users',{id:'a'})?.displayName).toBe('a'));
    } finally {
      await store.onModuleDestroy();
      vi.unstubAllEnvs();
      rmSync(dir,{recursive:true,force:true});
    }
  });
});
