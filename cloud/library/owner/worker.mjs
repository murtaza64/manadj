import {authorized,reply,serveCopy} from "../copy/worker.mjs"

const current="owner-sync/v1/catalog.json"
const audioKey=sha=>"owner-sync/v1/audio/"+sha
const fingerprint=/^[a-f0-9]{64}$/
async function catalog(env) {
  return await env.SYNC.get(current) ?? await env.AUDIO.get("copies/"+env.BASE+"/catalog.json")
}
async function known(env) {
  const doc=await (await catalog(env)).json()
  return new Set(doc.tracks.map(t=>t.audio_rev))
}
export default {
  async fetch(req,env,ctx) {
    if(!await authorized(ctx,"ae68271a959618a65911ad4e20d7531777dbfbb336abfe255d95ccf45b3cb260")) return reply("Access required",403)
    const path=new URL(req.url).pathname
    if(path==="/preview" || path.startsWith("/preview/"))
      return serveCopy(req,{AUDIO:env.AUDIO,CATALOG:env.BASE},"/preview")
    const sha=/^\/audio\/([0-9a-f]{64})$/.exec(path)?.[1]
    if(req.method==="GET") {
      if(path==="/"||path==="/identity") return reply("manaDJ-owner")
      if(path==="/catalog.json") {
        const obj=await catalog(env)
        const res=reply(obj.body,200,"application/json")
        res.headers.set("ETag",obj.httpEtag)
        return res
      }
      if(sha && (await known(env)).has(sha)) {
        const obj=await env.SYNC.get(audioKey(sha)) ?? await env.AUDIO.get("original-audio/sha256/"+sha) ?? await env.AUDIO.get("copies/"+env.BASE+"/"+sha)
        if(obj) return reply(obj.body,200,"application/octet-stream")
      }
      return reply("Unavailable",404)
    }
    if(req.method!=="PUT" || req.headers.get("x-manadj-sync")!=="desktop-v1" ||
       req.headers.get("sec-fetch-site")==="cross-site") return reply("Forbidden",403)
    const length=Number(req.headers.get("content-length"))
    if(!(length>0) || length>(sha?95:8)*1024*1024) return reply("Check file size",413)
    if(sha) {
      await env.SYNC.put(audioKey(sha),req.body,{sha256:sha})
      return reply("Stored")
    }
    if(path!=="/catalog.json") return reply("Unavailable",404)
    const raw=await req.text()
    const doc=JSON.parse(raw)
    if(doc.version!==1 || !Array.isArray(doc.tracks) || !doc.tracks.length ||
      !doc.tracks.every(t=>fingerprint.test(t.audio_rev)&&Number.isSafeInteger(t.id)&&t.filesize_bytes>0)) return reply("Invalid catalog",400)
    const prior=await env.SYNC.get(current)
    const old=prior ?? await env.AUDIO.get("copies/"+env.BASE+"/catalog.json")
    if(old.httpEtag!==req.headers.get("if-match")) return reply("Refresh before publishing",412)
    const present=new Set((await old.json()).tracks.map(t=>t.audio_rev))
    const added=[...new Set(doc.tracks.map(t=>t.audio_rev).filter(k=>!present.has(k)))]
    if(added.length>40) return reply("Too many new files for this sync",413)
    for(const key of added) if(!await env.SYNC.head(audioKey(key))) return reply("Missing audio",409)
    const committed=await env.SYNC.put(current,raw,{onlyIf:prior?{etagMatches:prior.etag}:{etagDoesNotMatch:"*"}})
    return committed?reply("Published"):reply("Cloud revision changed",412)
  }
}
