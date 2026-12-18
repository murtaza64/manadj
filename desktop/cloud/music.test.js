const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {publishMusic}=require('./music');
const handle={token:'f'.repeat(48),url:'http://127.0.0.1:19000'};
const sha=createHash('sha256').update('abc').digest('hex');
const signal=new AbortController().signal;
test('cloud and managed credentials stay separate and only new audio precedes commit',async()=>{
 const routes=[];
 const result=await publishMusic(handle,signal,async()=>'cookie',async (url,options)=>{
   const {origin,pathname}=new URL(url);
   routes.push(pathname);
   if(origin===handle.url){
     assert.equal(options.headers.cookie,undefined);
     assert.equal(options.headers['x-manadj-shell-token'],handle.token);
     return pathname.endsWith('catalog')?Response.json({tracks:[{audio_rev:sha,filesize_bytes:3},{audio_rev:'1'.repeat(64)}]}):new Response('abc');
   }
   assert.equal(options.headers.cookie,'cookie');
   assert.equal(options.headers['x-manadj-shell-token'],undefined);
   assert.equal(options.redirect,'error');
   if(options.method==='GET')return Response.json({tracks:[{audio_rev:'1'.repeat(64)}]},{headers:{etag:'"initial"'}});
   if(pathname==='/catalog.json')assert.equal(options.headers['if-match'],'"initial"');
   return new Response('OK');
 });
 assert.deepEqual(routes,['/catalog.json','/api/_shell/cloud/catalog','/api/_shell/cloud/audio/'+sha,'/audio/'+sha,'/catalog.json']);
 assert.deepEqual(result,{tracks:2,uploaded:1});
});
test('does not upload a changed file or accept a remote shell',async()=>{
 await assert.rejects(publishMusic({...handle,url:'https://example.org'},signal),/cloud_managed_backend_required/);
 let writes=0;
 await assert.rejects(publishMusic(handle,signal,async()=>'cookie',async(url,options)=>{
   if(options.method==='PUT')writes++;
   if(options.method==='GET')return Response.json({tracks:[]},{headers:{etag:'"a"'}});
   return String(url).endsWith('catalog')?Response.json({tracks:[{audio_rev:sha,filesize_bytes:3}]}):new Response('bad');
 }));
 assert.equal(writes,0);
});
