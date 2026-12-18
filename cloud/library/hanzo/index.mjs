// No credentials, invite tokens or incoming parameters cross the redirect.
export default {
  fetch(request) {
    const url = new URL(request.url)
    if (url.host !== "murtaza.earth" || !/^\/hanzo\/?$/.test(url.pathname)) return new Response(null,{status:404})
    if (!["HEAD","GET"].includes(request.method)) return new Response(null,{status:405})
    return new Response(null, {status:302, headers:{
      Location:"https://manadj-copy.murtaza-javaid.workers.dev/",
      "Cache-Control":"no-store",
      "Referrer-Policy":"no-referrer",
      "X-Robots-Tag":"noindex, nofollow"
    }})
  }
}
