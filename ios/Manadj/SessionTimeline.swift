import Foundation
import ManadjCore

struct SessionHeader: Codable, Identifiable, Sendable {
    var uuid: String
    var started_at: String
    var ended_at: String?
    var take_count: Int?
    var origin: String?
    var id: String { uuid }
    var date: Date? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = started_at.contains("T") && !started_at.contains("Z") && !started_at.dropFirst(10).contains(where: { $0 == "+" || $0 == "-" }) ? started_at + "Z" : started_at
        return parser.date(from: date) ?? ISO8601DateFormatter().date(from: date)
    }
}

struct MixEvent: Codable, Sendable {
    struct Region: Codable, Equatable, Sendable { let start: Double; let end: Double }
    var t: Double
    var kind: String
    var channel: String?
    var trackId: Int?
    var title: String?
    var file: String?
    var action: String?
    var playhead: Double?
    var region: Region?
    var control: String?
    var value: Double?
    var holder: String?
    var edge: String?
    var fx: [Double]?
    var selected: String?
    var target: String?
    var on: Bool?
    var depth: Double?
    var beats: Double?
    var index: Int? { Self.labels.firstIndex(of: channel ?? "") }
    static let labels = ["A", "B", "C", "D"]
}

struct MixDeck: Sendable {
    var track: Int?
    var file: String?
    var title: String?
    var playing = false, preview = false, scratching = false
    var position = 0.0, at = 0.0, pitch = 0.0, bend = 0.0
    var fader = 1.0, trim = 0.5, filter = 0.0
    var eq = [0.5, 0.5, 0.5]
    var assignment: Double
    var loop: MixEvent.Region?
    var running: Bool { (playing || preview) && !scratching && track != nil }
    func head(_ time: Double) -> Double {
        let result = position + (running ? max(0, time - at) * (1 + pitch / 100) * (1 + bend / 100) : 0)
        if let loop, position >= loop.start, position < loop.end, result >= loop.end {
            return loop.start + (result - loop.start).truncatingRemainder(dividingBy: loop.end - loop.start)
        }
        return result
    }
}

struct MixState: Sendable {
    var decks = (0..<4).map { MixDeck(assignment: $0.isMultiple(of: 2) ? -1 : 1) }
    var cross = 0.0, enabled = true, gap = false
    var fx: [Double]?
    func volume(_ i: Int) -> Double {
        guard !gap else { return 0 }
        let d = decks[i]
        let gain = enabled ? min(1, max(0, 1 + cross * d.assignment)) : 1
        return min(1, max(0, d.fader)) * sqrt(gain)
    }
    func audible(_ i: Int) -> Bool {
        let d = decks[i]
        guard d.running, abs(d.filter) < 0.97, d.eq.contains(where: { $0 > 0.05 }), d.trim > 0 else { return false }
        let v = volume(i)
        return v * v * pow(10, (-6 + (d.trim - 0.5) * 24) / 20) >= 0.05
    }
    mutating func apply(_ event: MixEvent) {
        let v = event.value ?? 0
        if event.kind == "tenure" { gap = event.edge == "start" && event.holder != "shared"; return }
        if event.kind == "localFX" { fx = event.fx; return }
        if event.kind == "beatFx" {
            let ids = ["echo","lowcutecho","reverb","flanger","trans","roll"]
            let key = (event.selected ?? "").lowercased().filter(\.isLetter)
            if let effect = ids.firstIndex(of: key) {
                fx = [Double(effect), Double(MixEvent.labels.firstIndex(of: event.target ?? "") ?? 4),
                      event.on == true ? 1 : 0, event.depth ?? -1, event.beats ?? 1]
            } else { fx = nil }
            return
        }
        if event.control == "crossfader" { cross = v; return }
        if event.control == "crossfaderEnabled" { enabled = v != 0; return }
        guard let i = event.index else { return }
        var d = decks[i]
        switch event.kind {
        case "load":
            d.track = event.trackId; d.title = event.title; d.file = event.file
            d.position = 0; d.at = event.t; d.loop = nil; d.preview = false; d.scratching = false
        case "transport":
            d.position = event.playhead ?? d.head(event.t); d.at = event.t
            switch event.action {
            case "play": d.playing = true
            case "pause", "cue": d.playing = false
            case "previewStart": d.preview = true
            case "previewEnd": d.preview = false
            case "scratchBegin": d.scratching = true
            case "scratchEnd": d.scratching = false
            default: break
            }
        case "loop":
            d.position = event.playhead ?? d.head(event.t); d.at = event.t
            d.loop = event.region.flatMap { $0.end > $0.start && $0.start >= 0 ? $0 : nil }
        case "pitch", "bend":
            d.position = d.head(event.t); d.at = event.t
            if event.kind == "pitch" { d.pitch = v } else { d.bend = v }
        case "control":
            switch event.control {
            case "fader": d.fader = v
            case "trim": d.trim = v
            case "filter": d.filter = v
            case "eqLow": d.eq[0] = v
            case "eqMid": d.eq[1] = v
            case "eqHigh": d.eq[2] = v
            case "crossfaderAssignment": d.assignment = min(1,max(-1,v))
            default: break
            }
        default: break
        }
        decks[i] = d
    }
}

struct AudibleSpan: Sendable, Identifiable {
    let id: Int
    let deck: Int
    let track: Int
    let title: String
    var start: Double
    var end: Double
}
struct Blend: Sendable, Identifiable {
    let outgoing: AudibleSpan
    let incoming: AudibleSpan
    var id: Int { incoming.id }
    var start: Double { incoming.start }
    var end: Double { outgoing.end }
    var name: String { outgoing.title + " → " + incoming.title }
}
struct MixTimeline: Sendable {
    let events: [MixEvent]
    let duration: Double
    let spans: [AudibleSpan]
    let blends: [Blend]
    let approximate: Bool
    private let checkpoints: [MixState]

    init(events: [MixEvent], names: [Int: String] = [:]) throws {
        guard let last = events.last, last.t.isFinite, last.t >= 0, last.t <= 7 * 86400 else { throw SyncError("No playable session data") }
        self.events = events
        duration = last.t
        var state = MixState(), marks = [MixState](), intervals = [AudibleSpan]()
        var open = [Int:Int](), previous = 0.0
        var unsupported = false
        for (n,e) in events.enumerated() {
            guard e.t >= previous, e.t.isFinite, abs(e.value ?? 0) <= 10000, abs(e.playhead ?? 0) <= 1e8 else { throw SyncError("Invalid session event") }
            if n.isMultiple(of: 256) { marks.append(state) }
            previous = e.t
            state.apply(e)
            if e.action == "scratchBegin" || e.control?.hasPrefix("stem") == true && e.value == 0 || e.kind == "beatFxSettings" { unsupported = true }
            if n + 1 < events.count && events[n+1].t == e.t { continue }
            for i in 0..<4 {
                let d = state.decks[i]
                let current = state.audible(i) ? d.track : nil
                if let k = open[i], intervals[k].track != current {
                    intervals[k].end = e.t; open[i] = nil
                }
                if let track = current, open[i] == nil {
                    open[i] = intervals.count
                    intervals.append(AudibleSpan(id: intervals.count, deck: i, track: track,
                        title: d.title ?? names[track] ?? "Track \(track)", start: e.t, end: last.t))
                }
            }
        }
        spans = intervals.filter { $0.end > $0.start }
        checkpoints = marks
        approximate = unsupported
        // A handover needs a prior lead, an overlap and a surviving incoming
        // track. A momentary preview that returns to the lead is not a swap.
        var leads = [AudibleSpan](), result = [Blend]()
        for incoming in spans {
            leads.removeAll { $0.end <= incoming.start }
            if let out = leads.filter({ $0.deck != incoming.deck && $0.track != incoming.track &&
                incoming.start - $0.start >= 1 && $0.end - incoming.start >= 0.4 &&
                incoming.end - $0.end >= 1 }).max(by: { $0.end < $1.end }) {
                result.append(Blend(outgoing: out, incoming: incoming))
            }
            leads.append(incoming)
        }
        blends = result
    }
    func cursor(_ t: Double) -> (MixState, Int) {
        var low = 0, high = events.count
        while low < high {
            let mid = (low + high) / 2
            if events[mid].t <= t { low = mid + 1 } else { high = mid }
        }
        let block = min(low / 256, checkpoints.count - 1)
        var state = checkpoints[block]
        for i in (block * 256)..<low { state.apply(events[i]) }
        return (state, low)
    }
}

struct TransitionEdit: Codable, Identifiable, Sendable {
    var id = UUID()
    var source: String
    var name: String
    var start: Double
    var end: Double
    var outDeck: Int
    var inDeck: Int
    var moves: [MixEvent] = []
    func applying(to events: [MixEvent]) -> [MixEvent] {
        guard !moves.isEmpty else { return events }
        // Replace only the explicitly edited lanes inside the chosen window.
        let active = moves.filter { $0.t >= start && $0.t < end }
        let edited = Set(active.map { ($0.channel ?? "") + "/" + ($0.control ?? "") })
        let filtered = events.filter { e in
            e.t < start || e.t >= end || e.kind != "control" || !edited.contains((e.channel ?? "") + "/" + (e.control ?? ""))
        }
        return (filtered + active).sorted { $0.t < $1.t }
    }
}
