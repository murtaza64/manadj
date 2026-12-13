# iPhone Sessions

Tap the clock beside Settings. Pause live decks before auditioning. Playback uses its own engine and leaves live track assignments intact.

* **iPhone** starts a session with the first master-audible deck. History stores deck actions and references to local audio. It uses no microphone, creates no master audio copy and uploads nothing. Pause all decks to finish manually, or allow ten quiet minutes. Pull down to refresh a session in progress. A force quit can lose the most recent batch. Recovered sessions are marked incomplete.
* **Desktop** uses the existing pairing and the authenticated device sync endpoints. Opening an entry fetches its event log and resolves track IDs using the paired desktop snapshot. Play downloads needed revisions. Ended logs are cached by desktop origin and session ID. Retain the original pairing and downloaded audio for offline use. Peer and group history are outside this path.
* **Saved** holds local transition edits. They do not change desktop transitions. Saved edits include the original event log, so multiple saves from a long set may consume significant storage. Keep the audio files.

## Review a handover

Play A alone, bring in B for several seconds, then cut A and leave B audible. Pause B. Open Sessions, finish the current session and choose the newest entry. The four colored lanes show master audibility. Drag the playhead to seek. Select a handover or mark a blend yourself.

The detector requires one second of lead, at least 0.4 seconds of overlap and a second of surviving incoming audio. It suggests handovers without automatically adding them to Saved. Fast cuts, brief dropouts and multi-deck mixes can need a manual selection.

Trim the range, select a deck and fader or EQ band, then set a value at the playhead. Edits replace the recorded changes for that control within the selection. Values are held until the next point. Restore lane clears its changes. Compare with Audition original, name the transition and save. Open Saved to revise it.

## Limits and verification

The local journal currently caps each store at 512 sessions, 8 MiB of event bytes, 64 MiB on disk and 8192 files. Capture reports a gap or storage failure and preserves existing logs. There is no automatic pruning. Use a short workshop session before relying on long sets. Local Live and replay are excluded. Local capture uses a separate journal from the disabled cloud test integration.

The replay clock uses the 48 kHz engine. New loads may buffer and pause the performance clock. Source audio availability, unsupported scratch movement, stem isolation, key lock, and effect history at seek points can affect fidelity. Use the original recording for an exact master. Desktop detail responses are limited to 32 MiB. The simulator exercises synthetic audio, including an authenticated loopback listener. Physical-device latency and long-session behavior need testing.

## Headphone timing

Use the sliders beside QUANT. Snap to beat and Heard timing are independent. Heard timing uses the active audio output estimate unless an adjustment was saved for that route. Reset with Use device estimate. This affects hot cues, loop placement and launches. Waveform display and guided calibration still need device validation.
