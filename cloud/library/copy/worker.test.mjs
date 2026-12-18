import test from "node:test"
import assert from "node:assert/strict"
import worker,{digest} from "./worker.mjs"
import {readFileSync} from "node:fs"
test("denies forged requests before R2, rejects other identities and writes",async()=>{
  const req=new Request("https://test/catalog.json",{headers:{"CF-Access-Authenticated-User-Email":"arbitrary@example.org"}})
  for(const ctx of [{},{access:{getIdentity:async()=>({email:"someone@example.org"})}}]) assert.equal((await worker.fetch(req,{},ctx)).status,403)
})
if(process.env.COPY_PATH) test("real frozen snapshot membership and download",async()=>{
  const folder=process.env.COPY_PATH
  const raw=readFileSync(folder+"/catalog.json")
  const env={CATALOG:await digest(raw),AUDIO:{async get(key){
    if(key.endsWith("catalog.json"))return new Response(raw)
    return new Response(readFileSync(folder+"/audio/"+key.split("/").pop()))
  }}}
  const ctx={access:{getIdentity:async()=>({email:process.env.COPY_USER})}}
  const call=(path,method="GET")=>worker.fetch(new Request("https://test"+path,{method}),env,ctx)
  const c=await (await call("/catalog.json")).json()
  assert.equal(c.tracks.length,1270)
  assert.equal((await call("/audio/"+"0".repeat(64))).status,404)
  assert.equal((await call("/catalog.json","PUT")).status,405)
  const sha=c.tracks[0].audio_rev
  assert.equal(await digest(await (await call("/audio/"+sha)).arrayBuffer()),sha)
  new Function(await (await call("/download.js")).text())
})
