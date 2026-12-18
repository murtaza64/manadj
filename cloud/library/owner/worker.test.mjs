import {test} from "node:test"
import assert from "node:assert/strict"
import worker from "./worker.mjs"
test("no owner Access context denies reads and writes",async()=>{
 for(const method of ["GET","PUT"]) assert.equal((await worker.fetch(new Request("https://test/catalog.json",{method}),{},{})).status,403)
})
if(process.env.OWNER_EMAIL) test("owner publication requires matching revision and staged audio",async()=>{
 const ctx={access:{getIdentity:async()=>({email:process.env.OWNER_EMAIL})}}
 const sha="a".repeat(64)
 const body=JSON.stringify({version:1,tracks:[{id:1,audio_rev:sha,filesize_bytes:5}]})
 let ready=false,committed=false
 const env={AUDIO:{get:async()=>({httpEtag:'"a"',json:async()=>({tracks:[]})})},SYNC:{get:async()=>null,head:async()=>ready,put:async()=>committed=true}}
 const put=(etag)=>worker.fetch(new Request("https://test/catalog.json",{method:"PUT",headers:{"if-match":etag,"content-length":String(body.length),"x-manadj-sync":"desktop-v1"},body}),env,ctx)
 assert.equal((await put('"x"')).status,412)
 assert.equal((await put('"a"')).status,409)
 assert.equal(committed,false)
 ready=true
 assert.equal((await put('"a"')).status,200)
 assert.equal(committed,true)
})
if(process.env.COPY_PATH && process.env.OWNER_EMAIL) test("recipient preview uses frozen tracks, never owner writes",async()=>{
 const fs=await import("node:fs")
 const bytes=fs.readFileSync(process.env.COPY_PATH+"/catalog.json")
 const {digest}=await import("../copy/worker.mjs")
 const env={BASE:await digest(bytes),AUDIO:{get:async()=>new Response(bytes)},SYNC:{}}
 const ctx={access:{getIdentity:async()=>({email:process.env.OWNER_EMAIL})}}
 const call=(path,method="GET")=>worker.fetch(new Request("https://test/preview/"+path,{method}),env,ctx)
 assert.match(await (await call("")).text(),/src="\/preview\/download.js"/)
 assert.match(await (await call("")).text(),/earth\.murtaza\.manadj\.preview:/)
 assert.match(await (await call("download.js")).text(),/fetch\("\/preview"\+path/)
 assert.equal((await call("catalog.json","PUT")).status,405)
 assert.equal((await (await call("catalog.json")).json()).tracks.length,1270)
})
