const { createHash, randomUUID } = require('node:crypto');
const { CloudFailure } = require('./policy');
const origin = 'https://manadj-owner-sync.murtaza-javaid.workers.dev';

async function login(signal, endpoint = origin) {
  const { BrowserWindow, session } = require('electron');
  const isolated = session.fromPartition('owner-' + randomUUID(), { cache: false });
  const win = new BrowserWindow({ width: 500, height: 720, title: 'manaDJ sign-in',
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  isolated.setPermissionRequestHandler((_wc, _name, done) => done(false));
  try {
    return await new Promise((resolve, reject) => {
      const stop = () => reject(new CloudFailure('cloud_signin_required'));
      signal.addEventListener('abort', stop, { once: true });
      win.once('closed', stop);
      win.webContents.on('did-finish-load', async () => {
        if (win.webContents.getURL() !== endpoint + '/identity') return;
        try {
          const cookies = await isolated.cookies.get({ url: endpoint, name: 'CF_Authorization' });
          if (!cookies.length) return stop();
          resolve('CF_Authorization=' + cookies[0].value);
        } catch { stop(); }
      });
      win.loadURL(endpoint + '/identity').catch(stop);
    });
  } finally {
    if (!win.isDestroyed()) win.destroy();
    await isolated.clearStorageData();
  }
}

async function publishMusic(handle, signal, signIn = login, send = fetch) {
  if (!handle || handle.exited || !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(handle.url)
      || !/^[a-f0-9]{48}$/.test(handle.token)) throw new CloudFailure('cloud_managed_backend_required');
  const cookie = await signIn(signal);
  async function local(route) {
    const r = await send(new URL('/api/_shell/cloud/' + route,handle.url),{ method:'POST',redirect:'error',signal,
      headers:{'x-manadj-shell-token':handle.token} });
    if(!r.ok) throw new CloudFailure('cloud_prepare_failed');
    return r;
  }
  async function remote(route,body,extra={}) {
    const r = await send(origin + route,{ method:body?'PUT':'GET',redirect:'error',signal,body,
      headers:{cookie,'x-manadj-sync':'desktop-v1',...extra} });
    if(!r.ok) throw new CloudFailure(r.status===412?'cloud_review_expired':'cloud_auth_rejected');
    return r;
  }
  const prior=await remote('/catalog.json');
  const etag=prior.headers.get('etag');
  if(!etag) throw new CloudFailure('cloud_auth_rejected');
  const known=new Set((await prior.json()).tracks.map(t=>t.audio_rev));
  const catalog=await (await local('catalog')).json();
  const additions=new Map();
  for(const track of catalog.tracks) {
    if(!/^[a-f0-9]{64}$/.test(track.audio_rev)) throw new CloudFailure('cloud_prepare_failed');
    if(!known.has(track.audio_rev)) additions.set(track.audio_rev,track.filesize_bytes);
  }
  const raw=JSON.stringify(catalog);
  if(!catalog.tracks.length || additions.size>40 || [...additions.values()].some(n=>n>95*1024*1024)
    || Buffer.byteLength(raw)>8*1024*1024) throw new CloudFailure('cloud_snapshot_limit');
  for(const [sha,size] of additions) {
    const data=Buffer.from(await (await local('audio/'+sha)).arrayBuffer());
    if(data.length!==size || createHash('sha256').update(data).digest('hex')!==sha)
      throw new CloudFailure('cloud_frozen_source_invalid');
    await remote('/audio/'+sha,data);
  }
  await remote('/catalog.json',raw,{'if-match':etag,'content-type':'application/json'});
  return { tracks:catalog.tracks.length, uploaded:additions.size };
}
module.exports={publishMusic,login};
