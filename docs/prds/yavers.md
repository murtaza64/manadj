# Private music libraries and nearby borrowing

Port: now (Desktop and iOS receive the same independent tester library and Desktop can also publish the owner catalog).
Port: never (the camera, ShareLink and TestFlight pilot target iOS only).

Yavers is an external TestFlight group. Group membership grants no music access.
Each deployed Worker has a separate Cloudflare Access application restricted to
one verified email. Neither app receives Cloudflare account credentials.
The owner and recipient URLs are fixed in CloudMusic.swift.

## Owner sync

In managed Desktop, open Settings → Library → Cloud sync → Sync to my iPhone.
Enter the owner email and PIN in the isolated login window. Keep the app open.
Desktop hashes all active local audio before it stages changed files. Only
the managed shell can ask the local backend for that catalog and audio.
The owner Worker commits a new catalog with an ETag condition after staging.
A conflict requires another sync. The current pilot accepts up to 40 new audio
objects per update, 95 MiB each and an 8 MiB catalog. Removed audio may remain
in storage. No automated deletion or background polling runs.

On iPhone open Browse → Bring your library → Sync my cloud library, then sign
in. With a populated local library use the library actions menu. Repeat the
sync after a desktop change. Loading a deck downloads and checks that track.
The phone caches tracks on load. This is manual, one-way
sync. A downloaded file remains on the phone after sign-out. Desktop edits
do not change the fixed recipient copy.

## Private copy

Borrow is an invitation action. The tester gets ordinary tracks without a
loan timer. On iPhone the first-run coach follows Browse, track load and
Play. Browse → Library actions → Set up Desktop reopens the instructions.

On an empty managed Desktop choose I have a library invite. Download into
the personal data root and validate the frozen catalog and every audio hash
before committing a new collection. Continue through normal setup starting
with rekordbox. Desktop imports and edits are local. The phone starts from
the same frozen copy and does not upload edits or pull Desktop additions.

Use Open a private library copy or earth.murtaza.manadj.ios://copy. The first
sign-in fetches a frozen catalog. Subsequent sign-ins preserve the local copy.
Changes under Cues & tags apply on the next deck load. Edits stay on this
device. Importing a folder requires an empty copy slot. A second import is
refused. Desktop Chrome and Edge can save the private folder for transfer
through Files. Only the catalog and its content-addressed audio belong in the
folder. Keep local source paths, private staging files and account details out.

To revoke, disable the recipient allow policy and revoke active Access sessions.
Keep the Worker protected. Revocation stops future authenticated downloads.
Previously saved music and local edits remain with the recipient.

## Nearby and sharing

Two iPhones on one Wi-Fi can exchange one selected track per code. Choose
Nearby sharing in the library actions menu, then select an eligible local track. Scan from the empty library. A code carries an ephemeral key and
Bonjour name. The transfer is limited to 64 MiB. A loan can be loaded for
seven days. The cache may be cleared early. Expired files are removed when
Nearby opens. Audio already decoded on a deck can finish playing.
Physical-device camera, LAN permission, transfer and interruption checks
remain necessary. The time limit is an app rule and depends on device time.

Share a tune opens the link composer. Tell DJ REROLL opens a separate share
sheet. Review an annotated screenshot through Feedback → Review. No automatic
recipient selection or messages.

## Recipient preview

The owner’s Access application serves /preview/ through the same frozen-copy
handler. It only accepts GET. A separate Debug app signed with RECIPIENT_PREVIEW
opens this route with the owner email and saves trial edits in its own container.
The regular TestFlight build uses the recipient Access application. No owner
session is exchanged with a recipient. The preview tests a real download and
local edit but cannot establish that a specific recipient has received a PIN.
