const {createHash,randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {CloudFailure}=require('./policy');
const {login}=require('./music');
const hash=data=>createHash('sha256').update(data).digest('hex');
const catalogHash='99a6bca1b48e9afa38fbc0186eff67d2ac96cf2c548a10e9a646f28be4b587ff';

async function stage(folder, get, progress, signal) {
  const raw=await get('catalog.json');
  if(hash(raw)!==catalogHash) throw new CloudFailure('cloud_frozen_source_invalid');
  const {tracks}=JSON.parse(raw);
  await fs.mkdir(folder,{recursive:true});
  progress(0,tracks.length);
  let done=0;
  const queue=tracks.values();
  async function worker() {
    for(const t of queue) {
      signal.throwIfAborted();
      const dest=path.join(folder,t.file_name);
      const saved=await fs.readFile(dest).catch(e=>{if(e.code!=='ENOENT')throw e;});
      if(!saved || hash(saved)!==t.audio_rev) {
        const bytes=await get('audio/'+t.audio_rev);
        if(hash(bytes)!==t.audio_rev) throw new CloudFailure('cloud_frozen_source_invalid');
        const temp=dest+'.'+randomUUID();
        await fs.writeFile(temp,bytes,{flag:'wx'});
        await fs.rename(temp,dest);
      }
      progress(++done,tracks.length);
    }
  }
  const results=await Promise.allSettled(Array.from({length:3},worker));
  for(const r of results) if(r.status==='rejected') throw r.reason;
  await fs.writeFile(path.join(folder,'catalog.json'),raw);
}

async function receive(handle,root,preview,signal,progress) {
  if(!root || !handle || handle.exited || !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(handle.url)
      || !/^[a-f0-9]{48}$/.test(handle.token)) throw new CloudFailure('cloud_managed_backend_required');
  const origin=preview?'https://manadj-owner-sync.murtaza-javaid.workers.dev/preview':'https://manadj-copy.murtaza-javaid.workers.dev';
  const cookie=await login(signal,origin);
  progress(0,0);
  async function get(route) {
    const r=await fetch(origin+'/'+route,{headers:{cookie},redirect:'error',signal});
    if(!r.ok)throw new CloudFailure('cloud_auth_rejected');
    return Buffer.from(await r.arrayBuffer());
  }
  await stage(path.join(root,'data','reroll'),get,progress,signal);
  const r=await fetch(new URL('/api/_shell/cloud/guest',handle.url),{method:'POST',redirect:'error',signal,
    headers:{'x-manadj-shell-token':handle.token}});
  if(!r.ok)throw new CloudFailure('cloud_prepare_failed');
  return r.json();
}
module.exports={receive,stage};
