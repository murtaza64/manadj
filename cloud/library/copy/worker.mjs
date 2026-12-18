import {welcome} from "./welcome.mjs"
// The recipient gets a fixed snapshot. There is no bucket list, write or arbitrary key endpoint.
export async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), v=>v.toString(16).padStart(2,"0")).join("")
}
export async function authorized(ctx, expected) {
  try {
    const email = (await ctx.access?.getIdentity())?.email
    return !!email && await digest(new TextEncoder().encode(email.trim().toLowerCase())) === expected
  } catch { return false }
}
export function reply(body,status=200,type="text/plain") {
  return new Response(body,{status,headers:{"Content-Type":type,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"}})
}
let cached
async function manifest(env) {
  if (cached?.id===env.CATALOG) return cached
  const raw=await (await env.AUDIO.get("copies/"+env.CATALOG+"/catalog.json")).arrayBuffer()
  if(await digest(raw)!==env.CATALOG) throw Error("Catalog mismatch")
  const tracks=JSON.parse(new TextDecoder().decode(raw)).tracks
  const allowed=new Set(tracks.map(t=>t.audio_rev))
  cached={id:env.CATALOG,raw,allowed}
  return cached
}
export default {
  async fetch(req,env,ctx) {
    if(!await authorized(ctx,"a880dd6c0c25022554d73d031cf29e48726a07d46b41d6dd91a0712d70b6acc0")) return reply("Access required",403)
    return serveCopy(req,env)
  }
}
export async function serveCopy(req,env,base="") {
    if(req.method!=="GET") return reply("Read only",405)
    const path=new URL(req.url).pathname.slice(base.length)
    if(path==="/"||!path) return reply(welcome(base),200,"text/html; charset=utf-8")
    if(path==="/download.js") return reply(client.replaceAll("@BASE@",base),200,"application/javascript")
    if(path==="/identity") return reply("manaDJ-copy")
    if(path==="/catalog.json") return reply((await manifest(env)).raw.slice(0),200,"application/json")
    const sha=/^\/audio\/([0-9a-f]{64})$/.exec(path)?.[1]
    if(!sha || !(await manifest(env)).allowed.has(sha)) return reply("Not found",404)
    const file=await env.AUDIO.get("original-audio/sha256/"+sha) ?? await env.AUDIO.get("copies/"+env.CATALOG+"/"+sha)
    return file ? reply(file.body,200,"application/octet-stream") : reply("Audio unavailable",404)
}
const client = `
const button=document.getElementById("start"),statusLine=document.getElementById("status")
async function get(path) {
  const res=await fetch("@BASE@"+path,{redirect:"error"})
  if(!res.ok) throw Error("Download failed")
  return res.arrayBuffer()
}
async function save(handle,data){
  const stream=await handle.createWritable()
  await stream.write(data)
  await stream.close()
}
async function valid(bytes,sha){
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("")===sha
}
button.onclick=async()=>{
  if(!window.showDirectoryPicker){statusLine.textContent="Use desktop Chrome or Edge to save a folder.";return}
  button.disabled=true
  try {
    const parent=await showDirectoryPicker({mode:"readwrite"})
    const dir=await parent.getDirectoryHandle("manaDJ-copy-99a6bca1",{create:true})
    const audio=await dir.getDirectoryHandle("audio",{create:true})
    const raw=await get("/catalog.json")
    const keys=[...new Set(JSON.parse(new TextDecoder().decode(raw)).tracks.map(t=>t.audio_rev))]
    let done=0
    for(const sha of keys) {
      statusLine.textContent="Verified "+done+" of "+keys.length+" audio files"
      const target=await audio.getFileHandle(sha,{create:true})
      const file=await target.getFile()
      if(!file.size || !await valid(await file.arrayBuffer(),sha)){
        const bytes=await get("/audio/"+sha)
        if(!await valid(bytes,sha)) throw Error("Incomplete download")
        await save(target,bytes)
      }
      done++
    }
    const file=await dir.getFileHandle("catalog.json",{create:true})
    if((await file.getFile()).size===0) await save(file,raw)
    statusLine.textContent="Complete. Open the copy folder in manaDJ."
  } catch(e){ statusLine.textContent=e.name==="AbortError"?"Canceled":"Paused. Check storage and sign in again to resume." }
  finally{ button.disabled=false }
}`
