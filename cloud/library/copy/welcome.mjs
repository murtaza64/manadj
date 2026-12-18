import {qr} from "./qr.mjs"

export function welcome(base) {
  const preview = base === "/preview"
  const scheme = preview ? "earth.murtaza.manadj.preview" : "earth.murtaza.manadj.ios"
  const name = preview ? "Alex Preview" : "manaDJ"
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Welcome, DJ HANZO · manaDJ</title>
<style>
:root{color-scheme:dark;--blue:#4a9eff;--text:#cdd6f4;--sub:#a6adc8;--edge:#313136;--green:#00e676}
*{box-sizing:border-box}body{margin:0;background:black;color:var(--text);font:17px/1.45 "Ubuntu Mono",Menlo,Consolas,monospace}
main{max-width:960px;margin:auto;padding:0 32px}header,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:20px 0;letter-spacing:.05em;font-size:12px;color:var(--sub)}
header{border-bottom:1px solid var(--edge)}header strong{font-size:22px;color:var(--blue);letter-spacing:-.06em}
article{display:grid;grid-template-columns:1.2fr 1fr;gap:8%;align-items:center;padding:9vh 0}
h1{font-size:clamp(44px,7vw,76px);line-height:1;letter-spacing:-.065em;margin:0 0 24px}
h1 span{display:block;font-size:.54em;letter-spacing:-.03em;color:var(--sub);margin-bottom:8px}
p{max-width:38ch;margin:14px 0}small{color:var(--sub);display:block;font-size:14px}
b{color:var(--blue)}.stats{color:var(--green);font-size:14px;padding-top:20px}
h2{font-size:21px;margin:0 0 14px}aside{padding:24px;background:#080a0c;border:1px solid var(--edge);border-top:3px solid var(--blue)}
svg{width:min(100%,205px);display:block;margin:0 auto 18px}
button,a{display:block;width:100%;background:transparent;font-size:16px;line-height:1.3;font-family:inherit;font-weight:700;color:var(--blue);text-decoration:none;text-align:center;border:1px solid var(--blue);padding:16px 10px;cursor:pointer}
a,button:hover{background:var(--blue);color:black}a:focus-visible,button:focus-visible,summary:focus-visible{outline:2px solid white;outline-offset:3px}
a{margin:16px 0}summary{color:var(--blue);font-size:14px;cursor:pointer;padding:16px 0}details{border-top:1px solid var(--edge)}
details p{max-width:66ch;color:var(--sub);font-size:14px}output{color:var(--green);display:block;margin:12px 0}
.phone{display:none}footer{border-top:1px solid var(--edge)}
@media(max-width:740px),(pointer:coarse) and (max-height:500px){
main{max-width:540px;padding:0 20px}header{padding:14px 0}article{display:block;padding:32px 0 22px}
h1{font-size:clamp(42px,12vw,58px);margin-bottom:14px}aside{padding:15px;margin-top:22px}.phone{display:block}.laptop{display:none}
.stats{padding-top:4px}aside p{font-size:15px}body{font-size:16px}header strong{font-size:19px}}
</style></head><body><main>
<header><strong>manaDJ</strong><span>REROLL / PRIVATE LIBRARY</span></header>
<article><section><h1><span>Welcome,</span> DJ HANZO</h1>
<p>You got me into raving. Now pick one tune you’d drag me across the floor for.</p>
<b>— DJ REROLL</b>
<p class="stats">1,270 TRACKS &nbsp; / &nbsp; 858 DnB</p>
<small>Tap Borrow REROLL’s Library in manaDJ. Sign in with your email and the PIN from your inbox. Your tracks stay available throughout the test.</small>
<div class="laptop">
${preview ? '<p>Open <b>Test as HANZO</b> on your Mac. Use your owner email. The public installer is an earlier build.</p>' : '<a href="https://manadj.murtaza.earth/install">Desktop downloads ↗</a><small>The public Desktop build doesn’t include this invitation yet. Start on iPhone.</small>'}
<p>In the invite-enabled Desktop beta, choose <b>I have a library invite</b> if prompted. Allow 16 GB. Setup will guide you through adding your rekordbox tracks.</p>
</div>
<small class="phone">On the decks, tap BROWSE, pick a DnB track and press PLAY.</small>
</section><aside>
<div class="laptop"><h2>Continue on iPhone</h2>
${preview ? qr.preview : qr.guest}
<small>Scan with your iPhone camera. Use the same email to open this invitation on your phone.</small></div>
<div class="phone"><h2>Borrow REROLL's Library</h2>
${preview ? '<p>Open Alex Preview on your iPhone Air. Use your owner email to test the invitation.</p>' : '<p>Use Apple’s TestFlight invite to install manaDJ build 8 or later. Then return here and tap Open manaDJ.</p>'}
<a href="${scheme}://copy">Open ${name} ↗</a></div>

</aside></article>
<details class="phone"><summary>Already installed but the link won’t open?</summary>
<p>Open the link in Safari. ${preview ? 'Or launch Alex Preview from the Home Screen.' : 'Or open manaDJ and tap Browse → Bring your library → Open a private library copy. If your library already has tracks, choose REROLL’s library from the ••• menu.'}</p></details>
<details class="phone"><summary>Set up Desktop and sync</summary>
<p>${preview ? 'Use Test as HANZO on your Mac for this rehearsal.' : 'The public installer at manadj.murtaza.earth/install predates library invites. When you have the Desktop beta, choose I have a library invite.'} Use the same email on both devices. Allow 16 GB. After the download, setup offers rekordbox import. Edits and new imports stay local to each device.</p></details>
<details class="laptop"><summary>Optional offline backup</summary>
<p>Optional · Allow 16 GB. In desktop Chrome or Edge, select a parent folder and keep this tab open. Choose the same parent folder to resume. No laptop is needed for the iPhone app.</p>
<button id="start">Save my copy</button><output id="status" aria-live="polite"></output></details>
<footer><span>DJ REROLL × DJ HANZO</span><span>DnB / 001</span></footer>
</main><script src="${base}/download.js"></script></body></html>`
}
