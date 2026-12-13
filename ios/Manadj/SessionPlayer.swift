import Foundation
import SwiftUI
import ManadjCore
import ManadjAudio
import CEngine

/// Independent audition graph. The render frame, never a UI timer, determines
/// event time. A track replacement is a buffering boundary for its decoder.
@MainActor final class SessionPlayer: ObservableObject {
    @Published var position = 0.0
    @Published private(set) var running = false
    @Published private(set) var buffering = false
    @Published var problem: String?
    private var task: Task<Void, Never>?
    private var voice: NativeAudio?
    private var epoch = UUID()
    func pause() {
        epoch = UUID()
        task?.cancel()
        task = nil
        voice?.endReplay()
        voice = nil
        running = false
        buffering = false
    }
    func play(_ doc: ReplayDocument, timeline: MixTimeline, end: Double, model: AppModel, archive: SessionArchive) {
        pause()
        problem = nil
        guard !model.liveListening && !model.recording && !model.decks.contains(where: { $0.loading }) else {
            problem = "Finish live listening, recording or track loading before replay."
            return
        }
        guard !model.decks.indices.contains(where: { i in
            guard let d = model.audio?.state(i) else { return false }
            return d.playing || d.preview
        }) else {
            problem = "Pause the live decks before replay. Your loaded tracks will stay in place."
            return
        }
        let id = epoch
        running = true
        task = Task { [weak self] in
            guard let self else { return }
            do {
                let audio = try NativeAudio()
                voice = audio
                audio.onInterruption = { [weak self] reason in self?.pause(); self?.problem = reason }
                var loaded = [Int: URL]()
                let limit = min(end, timeline.duration)
                var start = max(0, position)
                while start < limit {
                    try Task.checkCancellation()
                    var (state, index) = timeline.cursor(start)
                    let boundary = timeline.events[index...].first(where: { $0.kind == "load" })?.t ?? limit
                    let stop = min(boundary, limit)
                    buffering = true
                    var available = Set<Int>()
                    for i in 0..<4 where state.decks[i].track != nil {
                        // A muted, unused deck must not block replay of other tracks.
                        let audible = timeline.spans.contains { $0.deck == i && $0.end > start && $0.start < stop }
                        if !audible && !state.audible(i) { continue }
                        let url = try await archive.audio(state.decks[i], document: doc, connection: model.syncConnection)
                        try Task.checkCancellation()
                        available.insert(i)
                        if loaded[i] != url {
                            _ = try await audio.load(url, deck: i)
                            loaded[i] = url
                            try Task.checkCancellation()
                        }
                    }
                    try audio.start()
                    try Task.checkCancellation()
                    buffering = false
                    let zero = audio.renderedFrames + 4800
                    func frame(_ t: Double) -> UInt64 { zero + UInt64(max(0, (t - start) * 48000).rounded()) }
                    for i in 0..<4 {
                        let deck = state.decks[i]
                        try audio.schedule(zero, MDJPause, i)
                        // A skipped deck may still hold an older decode. Never launch it.
                        guard available.contains(i) else { continue }
                        try audio.schedule(zero, MDJPitch, i, deck.pitch)
                        try audio.schedule(zero, MDJBend, i, deck.bend)
                        try audio.schedule(zero, MDJFader, i, state.volume(i))
                        try audio.schedule(zero, MDJTrim, i, deck.trim)
                        for k in 0..<3 { try audio.schedule(zero, MDJEq, i, deck.eq[k], slot: k) }
                        try audio.scheduleFilter(zero, i, deck.filter)
                        if deck.track != nil {
                            try transport(audio, zero, i, deck, start)
                        }
                    }
                    try effect(audio, zero, state.fx)
                    var stopQueued = false
                    while true {
                        try Task.checkCancellation()
                        guard audio.running else { throw SyncError("Audio route changed. Select Play to resume.") }
                        let now = start + (Double(audio.renderedFrames) - Double(zero)) / 48000
                        let horizon = min(stop, now + 0.35)
                        while index < timeline.events.count {
                            let event = timeline.events[index]
                            guard event.t < stop && event.t <= horizon else { break }
                            state.apply(event)
                            if event.index.map(available.contains) ?? true {
                                try schedule(audio, frame(event.t), event, state)
                            }
                            index += 1
                        }
                        if !stopQueued && horizon >= stop {
                            for i in 0..<4 { try audio.schedule(frame(stop), MDJPause, i) }
                            stopQueued = true
                        }
                        position = max(start, min(stop, now))
                        if now >= stop { break }
                        try await Task.sleep(for: .milliseconds(25))
                    }
                    start = stop
                }
            } catch is CancellationError {
            } catch {
                if epoch == id { problem = error.localizedDescription }
            }
            if epoch == id { pause() }
        }
    }
    private func transport(_ audio: NativeAudio, _ frame: UInt64, _ i: Int, _ deck: MixDeck, _ t: Double) throws {
        try audio.scheduleRegion(frame, i, deck.loop?.start ?? -1, deck.loop?.end ?? 0, deck.head(t))
        try audio.schedule(frame, deck.running ? MDJPlay : MDJPause, i)
    }
    private func effect(_ audio: NativeAudio, _ frame: UInt64, _ values: [Double]?) throws {
        let v = values ?? [0,4,0,0,1]
        guard v.count == 5, (0...5).contains(v[0]), (0...4).contains(v[1]), (0.001...64).contains(v[4]) else { return }
        try audio.scheduleFX(frame, Int(v[0]), Int(v[1]), v[2] > 0, min(1,max(-1,v[3])), v[4])
    }
    private func schedule(_ audio: NativeAudio, _ frame: UInt64, _ e: MixEvent, _ state: MixState) throws {
        if e.kind == "beatFx" || e.kind == "localFX" { try effect(audio, frame, state.fx); return }
        if e.kind == "tenure" || e.control?.hasPrefix("crossfader") == true {
            for i in 0..<4 { try audio.schedule(frame, MDJFader, i, state.volume(i)) }
            return
        }
        guard let i = e.index else { return }
        let d = state.decks[i]
        switch e.kind {
        case "transport", "loop": try transport(audio, frame, i, d, e.t)
        case "pitch": try audio.schedule(frame, MDJPitch, i, d.pitch)
        case "bend": try audio.schedule(frame, MDJBend, i, d.bend)
        case "control":
            switch e.control {
            case "fader": try audio.schedule(frame, MDJFader, i, state.volume(i))
            case "trim": try audio.schedule(frame, MDJTrim, i, d.trim)
            case "filter": try audio.scheduleFilter(frame, i, d.filter)
            default:
                if let k = ["eqLow","eqMid","eqHigh"].firstIndex(of: e.control ?? "") {
                    try audio.schedule(frame, MDJEq, i, d.eq[k], slot: k)
                }
            }
        default: break
        }
    }
}
