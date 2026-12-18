import SwiftUI
import AVFoundation
import UIKit
import CEngine
import ManadjAudio
import ManadjCore

/// A/B share a session tempo. Only a load, join or fader move changes pitch.
struct DeckTempoSync {
    private(set) var members = 3
    private(set) var locked = 0
    private(set) var limited = 0
    private var tempo: Double?
    private var ratios = [1.0, 1.0]
    func enabled(_ deck: Int) -> Bool { members & (1 << deck) != 0 }
    mutating func toggle(_ deck: Int) {
        members ^= 1 << deck
        if members == 0 { tempo = nil }
    }
    mutating func update(_ states: [MDJDeck], fader: (deck: Int, pitch: Double)? = nil) -> [Int: Double] {
        let ready = [0, 1].filter { enabled($0) && states[$0].ready && states[$0].bpm.isFinite && states[$0].bpm > 0 }
        locked = 0
        limited = 0
        guard let first = ready.first(where: { states[$0].playing }) ?? ready.first else {
            tempo = nil
            return [:]
        }
        if let fader, ready.contains(fader.deck) {
            tempo = states[fader.deck].bpm * (1 + fader.pitch / 100) / ratios[fader.deck]
        }
        let target = tempo ?? states[first].bpm * (1 + Double(states[first].pitch) / 100)
        tempo = target
        var pitches = [Int: Double]()
        for deck in ready {
            let base = states[deck].bpm
            func pitch(_ ratio: Double) -> Double { (target * ratio / base - 1) * 100 }
            if fader == nil {
                ratios[deck] = [1.0, 2, 0.5].min { abs(pitch($0)) < abs(pitch($1)) } ?? 1
            }
            let requested = pitch(ratios[deck])
            if abs(requested) <= 8.000001 { locked |= 1 << deck }
            else { limited |= 1 << deck }
            pitches[deck] = min(8, max(-8, requested))
        }
        return pitches
    }
}

struct DeckViewState {
    var title = "No track loaded"
    var artist = "LOAD FROM LIBRARY OR FILES"
    var track: LibraryTrack?
    var duration: Double = 0
    var waveform: PreviewWaveform?
    var waveformNotice: String?
    var engine = MDJDeck()
    var transferProgress: Double?
    var pendingTrack: LibraryTrack?
    var loading = false {
        didSet { if !loading { pendingTrack = nil } }
    }
}

@MainActor final class DeckPositionReadout: ObservableObject {
    @Published private(set) var position = 0.0
    func update(_ value: Double) {
        if Int(position * 10) != Int(value * 10) { position = value }
    }
}

@MainActor final class AppModel: ObservableObject {
    #if DEBUG
    var browserOpenStarted: Double?
    #endif
    private var deckSnapshots = (0..<4).map { _ in DeckViewState() }
    // User edits/load changes still invalidate controls. Engine polling updates
    // storage directly, publishing controls only for non-position changes.
    var decks: [DeckViewState] {
        get { deckSnapshots }
        set { objectWillChange.send(); deckSnapshots = newValue }
    }
    let positionReadouts = (0..<4).map { _ in DeckPositionReadout() }
    @Published var libraryVersion = 0
    @Published var snapshot: Snapshot? { didSet { libraryVersion += 1 } }
    @Published var downloaded: Set<Int> = []
    @Published var syncProgress: LibrarySyncProgress?
    let syncWake = SyncWakeScope()
    @Published var busy = false
    @Published var status = "Offline library"
    @Published var error: String?
    private var origin = UserDefaults.standard.string(forKey: "desktop.origin") ?? "http://"
    @Published var recording = false
    @Published var recordings: [URL] = []
    @Published var loadTarget = 0
    @Published var crossfade = 0.0
    @Published var quantize = UserDefaults.standard.bool(forKey: "timing.quantize") {
        didSet { UserDefaults.standard.set(quantize, forKey: "timing.quantize") }
    }
    /// Heard timing is on unless the user turned it off (headphone/Bluetooth routes add audible delay).
    @Published var heardTiming = UserDefaults.standard.object(forKey: "timing.heard") as? Bool ?? true {
        didSet { UserDefaults.standard.set(heardTiming, forKey: "timing.heard") }
    }
    @Published private(set) var customDelay: Double?
    private var delayKey: String? {
        AVAudioSession.sharedInstance().currentRoute.outputs.first.map { "heard.ms." + $0.uid }
    }
    var delayMS: Double { customDelay ?? ((audio?.reportedLatency ?? 0) * 1000).rounded() }
    func calibrate(_ ms: Double?) {
        if let key = delayKey { UserDefaults.standard.set(ms, forKey: key) }
        applyTiming()
    }
    func applyTiming() {
        customDelay = delayKey.flatMap { UserDefaults.standard.object(forKey: $0) as? Double }
        audio?.latencyOverride = customDelay.map { $0 / 1000 }
        guard !liveListening else { return }
        audio?.send(MDJHeardLatency, value: delayMS / 1000)
        let mode: Double = heardTiming ? (quantize ? 2 : 3) : (quantize ? 1 : 0)
        set(MDJQuantize, 0, mode)
    }
    @Published var waveTouchLock = false
    @Published var waveSeconds = 12.0
    @Published var splitOutput = false
    @Published var cueMix = 0.0
    private(set) var audio: NativeAudio?
    private var repository: LibraryRepository?
    @Published private(set) var pairingDesktop: URL?
    @Published private var connection: DesktopConnection?
    private var task: Task<Void, Never>?
    private var deckLoads: [Task<Void, Never>?] = Array(repeating: nil, count: 4)
    private var deckLoadIDs: [UUID] = (0..<4).map { _ in UUID() }
    private var clock: Task<Void, Never>?
    @Published var liveListening = false { didSet { if oldValue && !liveListening { audio?.splitHistory() } } }
    @Published var liveStatus = "Local live prototype"
    @Published var liveRoundTrip = 0.0
    @Published var liveDrift = 0.0
    private var liveTask: Task<Void, Never>?
    private var liveReceived = 0.0
    private var liveWatchdogPaused = false
    private var liveStream = ""
    private var liveSequence = -1
    private var engineErrors: Set<UInt64> = []
    private var captureDrainTask: Task<Void, Never>?
    private var cloudSyncStorage: CloudSyncController?
    var cloudSync: CloudSyncController {
        if let controller = cloudSyncStorage { return controller }
        let controller = CloudSyncController(root: root.appendingPathComponent("continuous-sync"))
        controller.projectionChanged = { [weak self, weak controller] in
            Task { @MainActor in
                guard let self, let controller, let repository = self.repository, let base = await repository.cachedSnapshot() else { return }
                do { self.snapshot = try controller.project(base) }
                catch { self.error = error.localizedDescription }
            }
        }
        controller.captureStart = { [weak self, weak controller] in
            guard CloudLibraryOAuth.enabled, let self, let audio = self.audio, let (journal, identity) = controller?.captureJournal() else { throw NativeReplicaError.invalid }
            if !audio.sessionCaptureIsPrepared { try audio.prepareSessionCapture(journal: journal, libraryIdentity: identity) }
            try audio.armPreparedSessionCapture()
            self.captureDrainTask = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await self?.audio?.drainPreparedSessionCapture(); try await Task.sleep(for: .milliseconds(50)) }
                    catch { self?.cloudSyncStorage?.stop(); self?.error = "Session evidence capture stopped"; break }
                }
            }
        }
        controller.captureStop = { [weak self] incomplete in
            self?.captureDrainTask?.cancel(); self?.captureDrainTask = nil
            await self?.audio?.stopSessionCapture(incomplete: incomplete)?.value
        }
        cloudSyncStorage = controller
        return controller
    }

    func stopCloudSyncForBackground() { cloudSyncStorage?.stop(incomplete: true) }

    func configureCloudSync(from url: URL) {
        Task {
            let access = url.startAccessingSecurityScopedResource(); defer { if access { url.stopAccessingSecurityScopedResource() } }
            do {
                guard let repository, let base = await repository.cachedSnapshot() else { throw NativeReplicaError.unresolvedBinding }
                let store = await repository.store
                try await cloudSync.configure(Data(contentsOf: url), snapshot: base, store: store)
                snapshot = try cloudSync.project(base)
            } catch { self.error = "Private sync configuration rejected: " + error.localizedDescription }
        }
    }

    let root: URL
    lazy var sessionArchive = SessionArchive(root: root)
    @Published private(set) var historyJournal: SessionEventJournal?
    @Published var historyError: String?
    func startHistory() {
        guard historyJournal == nil, let audio else { return }
        do {
            let journal = try SessionEventJournal(file: root.appendingPathComponent("history/index.json"))
            audio.onCaptureFailure = { [weak self] reason in self?.historyError = reason }
            try audio.enableLocalHistory(root: root, journal: journal)
            historyJournal = journal
        } catch { historyError = error.localizedDescription }
    }
    private let deviceId: String

    init(storageRoot: URL? = nil) {
        #if DEBUG
        if let storageRoot { root = storageRoot }
        else if ProcessInfo.processInfo.arguments.contains("--hanzo-fixture") {
            root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            let dir = root.appendingPathComponent("my-copy")
            let hash = String(repeating: "a", count: 64)
            let text = #"{"version":1,"tag_categories":[{"id":1,"name":"Genre"}],"tags":[{"id":1,"name":"DnB","category_id":1}],"playlists":[],"tracks":[{"id":1,"file_name":"pulse.wav","title":"HANZO pulse","tag_ids":[1],"audio_rev":"\#(hash)"}]}"#
            try? FileManager.default.createDirectory(at: dir.appendingPathComponent("audio"), withIntermediateDirectories: true)
            try? Data(text.utf8).write(to: dir.appendingPathComponent("catalog.json"))
            if let file = Bundle.main.url(forResource: "synthetic-A", withExtension: "wav") {
                try? FileManager.default.copyItem(at: file, to: dir.appendingPathComponent("audio/" + hash + ".wav"))
            }
        }
        else if MusicAccount.preview {
            root = URL.applicationSupportDirectory.appendingPathComponent("recipient-preview", isDirectory: true)
        }
        else if ProcessInfo.processInfo.arguments.contains("--performance-ui-fixture") {
            root = Self.makePerformanceUIFixture() ?? FileManager.default.temporaryDirectory.appendingPathComponent("fixture-failed-" + UUID().uuidString)
        }
        else if ProcessInfo.processInfo.arguments.contains("--usb-ui-fixture") || ProcessInfo.processInfo.arguments.contains("--sync-progress-ui-fixture") {
            root = FileManager.default.temporaryDirectory.appendingPathComponent("usb-app-fixture-" + UUID().uuidString)
        }
        else if ProcessInfo.processInfo.arguments.contains("--library-ui-fixture") {
            root = Self.makeLibraryUIFixture() ?? FileManager.default.temporaryDirectory.appendingPathComponent("fixture-failed-" + UUID().uuidString)
        } else { root = URL.applicationSupportDirectory.appendingPathComponent("manadj", isDirectory: true) }
        #else
        root = storageRoot ?? URL.applicationSupportDirectory.appendingPathComponent("manadj", isDirectory: true)
        #endif
        let existing = UserDefaults.standard.string(forKey: "device.id")
        deviceId = existing ?? UUID().uuidString
        if existing == nil { UserDefaults.standard.set(deviceId, forKey: "device.id") }
        do { try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true) } catch { self.error = error.localizedDescription }
        do { audio = try NativeAudio() } catch { audio = nil; self.error = error.localizedDescription }
        applyTiming()
        if storageRoot == nil && !ProcessInfo.processInfo.arguments.contains(where: { $0.hasPrefix("--") && $0.contains("fixture") }) {
            startHistory()
        }
        audio?.onInterruption = { [weak self] message in
            self?.stopLocalLive()
            self?.status = message
            self?.recording = false
            self?.refreshRecordings()
        }
        clock = Task { [weak self] in
            while !Task.isCancelled {
                self?.poll()
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
        Task {
            if let name = try? String(contentsOf: musicMarker, encoding: .utf8) {
                let disk = name == "owner" ? ownerLibrary : libraryCopy
                if let value = try? await Task.detached(operation: { try disk.read() }).value, activeMusic == nil {
                    activateMusic(name == "owner" ? .owner : .recipient, value)
                }
            }
            await openCache()
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("--local-live-ui-fixture") { await installLocalLiveUIFixture() }
            if ProcessInfo.processInfo.arguments.contains("--history-ui-fixture") && ProcessInfo.processInfo.arguments.contains("--performance-ui-fixture") {
                do {
                    let journal = try SessionEventJournal(file: root.appendingPathComponent("history/index.json"))
                    let id = UUID()
                    let moves = try Self.fixtureMix(root)
                    try await journal.open(uuid: id, libraryIdentity: "fixture", startedAt: Date().addingTimeInterval(-15), context: JSONEncoder().encode(moves))
                    try await journal.close(uuid: id, endedAt: Date())
                    historyJournal = journal
                } catch { historyError = error.localizedDescription }
            }
            #endif
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("--performance-ui-fixture") { await installPerformanceFixture() }
            #endif
        }
        refreshRecordings()
    }
    deinit { clock?.cancel(); task?.cancel(); liveTask?.cancel(); for load in deckLoads { load?.cancel() } }
    private func openCache() async {
        do {
            let repo = try LibraryRepository(root: root.appendingPathComponent("library"))
            repository = repo
            snapshot = await repo.cachedSnapshot()
            downloaded = await repo.downloadedIds()
            let provisioning = root.appendingPathComponent("continuous-sync/public-provisioning.json")
            if FileManager.default.fileExists(atPath: provisioning.path), let base = snapshot {
                do {
                    let properties = try provisioning.resourceValues(forKeys: [.fileSizeKey, .isSymbolicLinkKey])
                    guard properties.isSymbolicLink != true, let size = properties.fileSize, size <= 64 * 1024 else { throw NativeReplicaError.invalid }
                    let store = await repo.store
                    try await cloudSync.configure(Data(contentsOf: provisioning), snapshot: base, store: store)
                    snapshot = try cloudSync.project(base)
                } catch { self.error = "Saved private sync configuration needs review: " + error.localizedDescription }
            }
            if !ProcessInfo.processInfo.arguments.contains("--library-ui-fixture"), !ProcessInfo.processInfo.arguments.contains("--performance-ui-fixture"), !ProcessInfo.processInfo.arguments.contains("--usb-ui-fixture"), !ProcessInfo.processInfo.arguments.contains("--sync-progress-ui-fixture"), let url = URL(string: origin), let token = PairingKeychain.token(for: origin) {
                let byCode = token.hasPrefix("lan-code:")
                connection = try DesktopConnection(url: url, pairCode: byCode ? String(token.dropFirst(9)) : nil,
                    deviceToken: byCode ? nil : token, deviceId: deviceId, deviceName: UIDevice.current.name)
            }
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("--sync-progress-ui-fixture") {
                connection = try DesktopConnection(url: URL(string: "http://studio.local:48127")!)
                busy = true
                syncProgress = .init(phase: .audio, completed: 3, total: 10)
                status = "Synthetic progress fixture · not a real transfer"
                return
            }
            #endif
            if let warning = await repo.recoveryWarning { error = warning }
            status = snapshot.map { "\($0.tracks.count) tracks cached · offline ready" } ?? "Pair with your desktop to sync your library"
        } catch { self.error = "Offline cache: \(error.localizedDescription)" }
    }
    private(set) var tempoSync = DeckTempoSync()
    private var syncSuspended = false
    func toggleTempoSync(_ deck: Int) {
        guard !liveListening else { return }
        tempoSync.toggle(deck)
        applyTempo(decks, fader: nil)
        noteFeedbackAction("tempo-sync", deck: deck)
    }
    private func applyTempo(_ snapshots: [DeckViewState], fader: (deck: Int, pitch: Double)?) {
        let old = tempoSync
        let pitches = tempoSync.update(snapshots.prefix(2).map(\.engine), fader: fader)
        for (index, pitch) in pitches {
            audio?.send(MDJPitch, deck: index, value: pitch)
        }
        if let fader, pitches[fader.deck] == nil {
            audio?.send(MDJPitch, deck: fader.deck, value: fader.pitch)
        }
        if fader == nil || old.locked != tempoSync.locked || old.limited != tempoSync.limited {
            objectWillChange.send()
            audio?.send(MDJSetSyncMembers, value: Double(tempoSync.members), slot: tempoSync.locked)
        }
    }
    func poll() {
        guard let audio else { return }
        if liveListening && !liveWatchdogPaused && ProcessInfo.processInfo.systemUptime - liveReceived > 1 {
            liveWatchdogPaused = true
            for index in 0..<4 { audio.send(MDJPause, deck: index) }
            liveStatus = "Waiting for fresh desktop state · paused"
        }
        var updated = decks
        for index in 0..<4 {
            updated[index].engine = audio.state(index)
            let state = updated[index].engine
            if !updated[index].loading, state.status & 3 == 3, engineErrors.insert(state.load).inserted {
                error = "Deck \(Ink.deckName(index)) audio decoding failed. Reload this track."
            }
        }
        // Wave views read the engine on their own display clock. Publish the
        // slower control snapshot only when visible values actually changed.
        if liveListening {
            if !syncSuspended { audio.send(MDJSetSyncMembers); syncSuspended = true }
        } else if syncSuspended || (0..<2).contains(where: { index in
            let before = decks[index].engine, after = updated[index].engine
            return before.load != after.load || before.ready != after.ready || before.bpm != after.bpm
        }) {
            syncSuspended = false
            applyTempo(updated, fader: nil)
        }
        applyEngineSnapshots(updated)
        if recording && audio.recordingState != 1 {
            recording = false
            if audio.recordingState == 4 { error = "Recording stopped with error \(audio.recordingError). The partial file was not marked saved." }
            refreshRecordings()
        }
    }
    func applyEngineSnapshots(_ updated: [DeckViewState]) {
        precondition(updated.count == deckSnapshots.count)
        var controlsChanged = zip(deckSnapshots, updated).contains { !Self.sameControlState($0.engine, $1.engine) }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--performance-ui-fixture"),
           ProcessInfo.processInfo.arguments.contains("--probe-whole-position-publication") {
            controlsChanged = controlsChanged || zip(deckSnapshots, updated).contains { Int($0.engine.position * 10) != Int($1.engine.position * 10) }
        }
        #endif
        if controlsChanged { objectWillChange.send() }
        // Snapshot consumers (feedback, actions and later redraws) always read
        // current positions. Only observation is scoped, never engine data.
        deckSnapshots = updated
        for index in updated.indices { positionReadouts[index].update(updated[index].engine.position) }
    }
    private static func sameControlState(_ a: MDJDeck, _ b: MDJDeck) -> Bool {
        guard a.load == b.load, a.transport == b.transport, a.status == b.status,
              a.target == b.target, a.cue == b.cue,
              a.bpm == b.bpm, a.anchor == b.anchor, a.loopStart == b.loopStart, a.loopEnd == b.loopEnd,
              a.loopBeats == b.loopBeats, Int(a.decodedSeconds) == Int(b.decodedSeconds),
              a.fader == b.fader, a.trim == b.trim, a.pitch == b.pitch, a.bend == b.bend, a.filter == b.filter,
              a.eq.0 == b.eq.0, a.eq.1 == b.eq.1, a.eq.2 == b.eq.2,
              a.playing == b.playing, a.preview == b.preview, a.previewSlot == b.previewSlot,
              a.ready == b.ready, a.fullyDecoded == b.fullyDecoded, a.keyLock == b.keyLock,
              a.keyLockActive == b.keyLockActive, a.pfl == b.pfl, a.loopActive == b.loopActive else { return false }
        var ac = a.hotCues, bc = b.hotCues
        return withUnsafeBytes(of: &ac) { aa in withUnsafeBytes(of: &bc) { bb in aa.elementsEqual(bb) } }
    }
    /// Explicit own-device takeover. Never starts from a remote message.
    #if DEBUG
    func useLocalLiveTestConnection(_ candidate: DesktopConnection) { connection = candidate }
    private func installLocalLiveUIFixture() async {
        do {
            guard let descriptor = Bundle.main.url(forResource: "lan-fixture", withExtension: "json"),
                  let fields = try JSONSerialization.jsonObject(with: Data(contentsOf: descriptor)) as? [String: Any],
                  let origin = fields["origin"] as? String, let url = URL(string: origin) else {
                throw AppFailure("Synthetic LAN descriptor missing")
            }
            let client = SyncClient(try DesktopConnection(url: url))
            let ticket = try await client.requestPairing(deviceId: UUID().uuidString, deviceName: "Synthetic UI listener")
            for _ in 0..<50 {
                if let token = try await client.pollPairing(ticket).token {
                    connection = try DesktopConnection(url: url, deviceToken: token)
                    startLocalLive(); return
                }
                try await Task.sleep(for: .milliseconds(100))
            }
            throw AppFailure("Synthetic pairing did not finish")
        } catch { liveStatus = error.localizedDescription }
    }
    #endif
    func startLocalLive() {
        guard !liveListening, !recording, !busy, !decks.contains(where: { $0.loading }), let connection, let repository, audio != nil else {
            error = "Pair first and finish other work/recording before listening."; return
        }
        audio?.splitHistory(suspended: true)
        liveListening = true; liveStatus = "Connecting · phone decks paused"
        liveReceived = 0; liveWatchdogPaused = false; liveStream = ""; liveSequence = -1
        for index in 0..<4 { audio?.send(MDJPause, deck: index); audio?.send(MDJSeek, deck: index, value: audio?.state(index).position ?? 0); audio?.send(MDJPfl, deck: index, value: 0) }
        audio?.beatFX(effect: 0, target: 0, on: false, depth: 0, beats: 1)
        audio?.splitOutput(false)
        liveTask = Task { [weak self] in
            guard let self else { return }
            let client = SyncClient(connection)
            do {
                // Refresh from this exact paired origin before resolving bare IDs.
                let refreshed = try await repository.sync(connection)
                try Task.checkCancellation()
                self.snapshot = refreshed
                while !Task.isCancelled && self.liveListening {
                    let (envelope, sent) = try await self.pollLocalLiveState { try await client.liveState() }
                    try Task.checkCancellation()
                    let received = ProcessInfo.processInfo.systemUptime
                    let rtt = received - sent
                    self.liveRoundTrip = rtt
                    if try self.deferLocalLiveForRoundTrip(rtt) {
                        try await Task.sleep(for: .milliseconds(100)); continue
                    }
                    guard envelope.state == "live", let anchor = envelope.anchor else {
                        self.pauseLocalLive("Desktop is not live · paused")
                        try await Task.sleep(for: .milliseconds(200)); continue
                    }
                    guard anchor.unsupported.isEmpty else {
                        self.pauseLocalLive("Unsupported: " + anchor.unsupported.joined(separator: ", "))
                        try await Task.sleep(for: .milliseconds(200)); continue
                    }
                    if anchor.streamId != self.liveStream {
                        self.pauseLocalLive("New desktop stream · preparing")
                        self.liveStream = anchor.streamId; self.liveSequence = -1
                    }
                    guard anchor.seq > self.liveSequence else {
                        // Duplicate source samples do not refresh the freshness watchdog.
                        try await Task.sleep(for: .milliseconds(100)); continue
                    }
                    self.liveSequence = anchor.seq
                    guard envelope.age + rtt / 2 <= 1 else {
                        self.pauseLocalLive("Waiting for fresh desktop state · paused")
                        try await Task.sleep(for: .milliseconds(100)); continue
                    }
                    self.liveReceived = received - envelope.age - rtt / 2; self.liveWatchdogPaused = false
                    try await self.applyLocalLive(anchor, age: envelope.age, rtt: rtt, received: received, repository: repository, connection: connection)
                    try await Task.sleep(for: .milliseconds(200))
                }
            } catch is CancellationError { }
            catch {
                // URLSession cancellation can arrive as URLError, not CancellationError.
                // A stopped/replaced listener must never overwrite STOP or pause its successor.
                guard !Task.isCancelled else { return }
                self.pauseLocalLive(error.localizedDescription)
                self.liveListening = false
            }
        }
    }
    // Only recover transport failures from the live-state GET. Authentication,
    // parsing, track preparation and other permanent failures still end the task.
    func pollLocalLiveState(_ fetch: () async throws -> LiveEnvelope) async throws -> (LiveEnvelope, Double) {
        while true {
            try Task.checkCancellation()
            guard liveListening else { throw CancellationError() }
            do {
                let sent = ProcessInfo.processInfo.systemUptime
                let envelope = try await fetch()
                try Task.checkCancellation()
                guard liveListening else { throw CancellationError() }
                return (envelope, sent)
            } catch {
                try Task.checkCancellation()
                guard liveListening else { throw CancellationError() }
                guard let transport = error as? URLError,
                      transport.code == .timedOut || transport.code == .networkConnectionLost else { throw error }
                pauseLocalLive("Connection interrupted · waiting for fresh desktop state · paused")
                try await Task.sleep(for: .milliseconds(500))
            }
        }
    }
    // Slow measurements are not safe sounding frames, but do not end the
    // listener. Do not advance sequence or freshness until a fresh poll arrives.
    func deferLocalLiveForRoundTrip(_ rtt: Double) throws -> Bool {
        guard rtt.isFinite, rtt >= 0 else { throw SyncError("Invalid live round-trip measurement") }
        guard rtt <= 1 else {
            pauseLocalLive("Waiting for fresh desktop state · paused")
            return true
        }
        return false
    }
    private func pauseLocalLive(_ reason: String) {
        liveWatchdogPaused = true
        for index in 0..<4 { audio?.send(MDJPause, deck: index) }
        liveStatus = reason
    }
    func stopLocalLive() {
        liveTask?.cancel(); liveTask = nil
        pauseLocalLive("Stopped · phone decks paused")
        liveListening = false
        applyTiming()
    }
    private func applyLocalLive(_ anchor: LiveAnchor, age: Double, rtt: Double, received: Double,
                                repository: LibraryRepository, connection: DesktopConnection) async throws {
        guard let audio else { throw AppFailure("Audio unavailable") }
        // Validate the entire frame before allowing any channel to sound.
        for row in anchor.decks { _ = try row.target(age: age, roundTrip: rtt) }
        for index in 0..<4 {
            let row = anchor.decks[index]
            guard let id = row.trackId else { audio.send(MDJPause, deck: index); decks[index].track = nil; decks[index].title = "No track loaded"; continue }
            guard let track = snapshot?.tracks.first(where: { $0.id == id }), track.audioRev == row.audioRev, row.audioRev != nil else {
                throw AppFailure("Track changed or not in synced Library. Stop, sync, then listen again.")
            }
            if decks[index].track?.id != id || decks[index].track?.audioRev != row.audioRev || !audio.state(index).ready {
                pauseLocalLive("Preparing audio")
                liveStatus = "Preparing deck \(Ink.deckName(index)) audio · silent until ready"
                let file = try await repository.audio(track, connection: connection)
                try Task.checkCancellation()
                let duration = try await audio.load(file, deck: index, libraryTrackID: track.id, title: track.title)
                try Task.checkCancellation()
                decks[index].track = track; decks[index].title = track.title
                decks[index].artist = track.artist ?? ""; decks[index].duration = duration
                let preview = await repository.preview(track)
                try Task.checkCancellation()
                decks[index].waveform = preview
                // Fetch a fresh anchor after download/decode, never extrapolate old state.
                liveStatus = "Audio ready · waiting for fresh anchor"
                return
            }
        }
        for index in 0..<4 {
            let row = anchor.decks[index]
            if row.trackId != nil && row.keyLock && abs(row.pitch) > 0.001 && !audio.state(index).fullyDecoded {
                throw AppFailure("Long-file key lock is not supported by this prototype.")
            }
        }
        try Task.checkCancellation()
        let elapsed = ProcessInfo.processInfo.systemUptime - received
        guard liveListening, elapsed <= 1 else { throw AppFailure("Live preparation took too long. Playback paused.") }
        audio.send(MDJCrossfade, value: 0)
        var maxDrift = 0.0
        for index in 0..<4 {
            let row = anchor.decks[index]
            guard row.trackId != nil else { continue }
            let target = try row.target(age: age, roundTrip: rtt, elapsed: elapsed)
            let current = audio.state(index)
            guard target <= decks[index].duration else { audio.send(MDJPause, deck: index); continue }
            audio.send(MDJQuantize, deck: index, value: 0)
            audio.send(MDJKeyLock, deck: index, value: row.keyLock ? 1 : 0)
            audio.send(MDJPitch, deck: index, value: row.pitch)
            audio.send(MDJBend, deck: index, value: row.bend)
            audio.send(MDJFader, deck: index, value: row.fader)
            audio.send(MDJTrim, deck: index, value: row.trim)
            for (band, value) in [row.low, row.mid, row.high].enumerated() { audio.send(MDJEq, deck: index, value: value, slot: band) }
            audio.filter(index, position: row.filter)
            let drift = abs(current.position - target); maxDrift = max(maxDrift, drift)
            if drift > 0.15 || current.playing != row.playing { audio.send(MDJSeek, deck: index, value: target) }
            audio.send(row.playing ? MDJPlay : MDJPause, deck: index)
        }
        try audio.start()
        liveDrift = maxDrift
        liveStatus = "Listening · sampled state prototype"
    }

    func pair(desktop: URL, code: String) {
        guard !busy, let normalized = LANPairing.normalized(code) else { return }
        task?.cancel()
        busy = true
        pairingDesktop = desktop
        status = "Checking pairing code…"
        task = Task {
            defer { pairingDesktop = nil; busy = false }
            do {
                let candidate = try DesktopConnection(url: desktop, pairCode: normalized,
                    deviceId: deviceId, deviceName: UIDevice.current.name)
                // The existing listener authenticates even an empty preview request.
                // Don't replace an existing pairing or library on a failed attempt.
                _ = try await SyncClient(candidate).previews([])
                try Task.checkCancellation()
                let previous = pairedOrigin
                let name = candidate.baseURL.absoluteString
                try PairingKeychain.save("lan-code:" + normalized, origin: name)
                connection = candidate
                origin = name
                UserDefaults.standard.set(name, forKey: "desktop.origin")
                if let previous, previous != name { try? PairingKeychain.save(nil, origin: previous) }
                status = "Paired. Ready to sync."
            } catch is CancellationError { status = "Pairing cancelled" }
            catch {
                status = "Pairing failed"
                self.error = (error as? SyncError)?.status == 401
                    ? "Check the pairing code in Phone sync on the selected desktop."
                    : error.localizedDescription
            }
        }
    }
    /// #598: approve-on-desktop pairing. The desktop shows a prompt with the same
    /// match code; approving it hands this phone a device token (stored like a code).
    func requestPairing(desktop: URL) {
        guard !busy else { return }
        task?.cancel()
        busy = true
        pairingDesktop = desktop
        status = "Asking the desktop…"
        task = Task {
            defer { pairingDesktop = nil; busy = false }
            do {
                let ask = try DesktopConnection(url: desktop, deviceId: deviceId, deviceName: UIDevice.current.name)
                let client = SyncClient(ask)
                let ticket = try await client.requestPairing(deviceId: deviceId, deviceName: UIDevice.current.name)
                status = "Approve on the desktop · match \(ticket.matchCode)"
                let deadline = Date().addingTimeInterval(Double(ticket.expiresSeconds))
                while Date() < deadline {
                    try await Task.sleep(for: .seconds(1))
                    let answer = try await client.pollPairing(ticket)
                    if let token = answer.token {
                        let candidate = try DesktopConnection(url: desktop, deviceToken: token, deviceId: deviceId, deviceName: UIDevice.current.name)
                        let previous = pairedOrigin
                        let name = candidate.baseURL.absoluteString
                        try PairingKeychain.save(token, origin: name)
                        connection = candidate
                        origin = name
                        UserDefaults.standard.set(name, forKey: "desktop.origin")
                        if let previous, previous != name { try? PairingKeychain.save(nil, origin: previous) }
                        status = "Paired by approval. Ready to sync."
                        return
                    }
                    if answer.status == "denied" { status = "Pairing denied on the desktop"; return }
                }
                status = "Pairing request expired. Ask again."
            } catch is CancellationError { status = "Pairing cancelled" }
            catch {
                status = "Pairing failed"
                self.error = (error as? SyncError)?.status == 404
                    ? "This desktop doesn't offer approve-on-desktop pairing. Use the LAN code."
                    : error.localizedDescription
            }
        }
    }
    /// True when this phone holds a device token, which live feedback requires.
    var pairedByApproval: Bool { connection?.deviceToken?.isEmpty == false }
    /// #598: the recent actions and deck state that give a live phrase its context.
    func liveFeedbackContext(seconds: Double = 20) -> (actions: [[String: Any]], decks: [[String: Any]]) {
        let now = Date().timeIntervalSince1970
        let actions = feedbackActions.filter { now - ($0["at"] as? Double ?? 0) <= seconds }
        let deckInfo: [[String: Any]] = decks.indices.compactMap { index in
            let deck = self.decks[index]
            guard let track = deck.track else { return nil }
            return ["deck": index, "track_id": track.id, "title": track.title, "playing": deck.engine.playing]
        }
        return (actions, deckInfo)
    }
    func sendLiveFeedback(kind: String, text: String = "", session: String) async throws {
        guard let connection, connection.deviceToken?.isEmpty == false else {
            throw AppFailure("Live feedback needs approve-on-desktop pairing. Settings → pair with ASK.")
        }
        let context = liveFeedbackContext()
        let payload: [String: Any] = ["kind": kind, "text": text, "session": session,
            "time": ISO8601DateFormatter().string(from: Date()), "actions": context.actions, "decks": context.decks]
        try await SyncClient(connection).liveFeedback(payload)
    }
    func sync(allAudio: Bool = false) {
        guard !busy else { return }
        guard let repository, let connection else { error = "Pair this iPhone with the desktop first"; return }
        task?.cancel(); busy = true; status = allAudio ? "Syncing library and all audio…" : "Syncing library and waveforms…"
        task = Task {
            defer { busy = false; syncProgress = nil }
            do {
                snapshot = try await syncWake.duringTransfer {
                    try await repository.sync(connection, allAudio: allAudio) { [weak self] progress in
                        await self?.setSyncProgress(progress)
                    }
                }
                downloaded = await repository.downloadedIds()
                status = "\(snapshot?.tracks.count ?? 0) tracks synced · \(downloaded.count) downloaded"
            } catch is CancellationError {
                snapshot = await repository.cachedSnapshot()
                downloaded = await repository.downloadedIds()
                status = "Sync cancelled. Complete cached files kept. Retry when ready."
            }
            catch {
                // A snapshot may have landed before a preview failed. Show that truth, with the error.
                snapshot = await repository.cachedSnapshot()
                downloaded = await repository.downloadedIds()
                self.error = error.localizedDescription
                status = "Sync incomplete. Complete cached files kept. Retry when ready."
            }
        }
    }
    private func setSyncProgress(_ progress: LibrarySyncProgress) { syncProgress = progress }
    func preview(_ track: LibraryTrack) async -> PreviewWaveform? { await repository?.preview(track) }
    func cancelWork() { task?.cancel() }
    var pairedOrigin: String? { connection?.baseURL.absoluteString }
    var syncConnection: DesktopConnection? { connection }
    private(set) var feedbackActions: [[String: Any]] = []
    func noteFeedbackAction(_ action: String, deck: Int? = nil, value: Double? = nil, slot: Int? = nil) {
        let now = Date().timeIntervalSince1970
        var event: [String: Any] = ["at": now, "action": action]
        if let deck { event["deck"] = deck }
        if let value, value.isFinite { event["value"] = value }
        if let slot { event["slot"] = slot }
        if let last = feedbackActions.last, last["action"] as? String == action, last["deck"] as? Int == deck,
           let at = last["at"] as? Double, now - at < 0.1 { feedbackActions.removeLast() }
        feedbackActions.append(event)
        feedbackActions = Array(feedbackActions.filter { now - ($0["at"] as? Double ?? 0) <= 180 }.suffix(1024))
    }
    var feedbackQueueRoot: URL { root.appendingPathComponent("feedback-queue", isDirectory: true) }
    func forgetDesktop() {
        stopLocalLive()
        task?.cancel()
        do { if let pairedOrigin { try PairingKeychain.save(nil, origin: pairedOrigin) }; connection = nil; status = "Desktop forgotten on this iPhone. Offline tracks kept." }
        catch { self.error = error.localizedDescription }
    }
    /// Acceptance means the request was queued, not that asynchronous decoding succeeded.
    /// Refused requests keep the browser and its search focus in place.
    @discardableResult func load(_ track: LibraryTrack, deck: Int) -> Bool {
        noteFeedbackAction("load-request", deck: deck, value: Double(track.id))
        guard !liveListening else { error = "Stop local live before loading tracks"; return false }
        guard decks.indices.contains(deck) else { error = "Choose a valid deck"; return false }
        guard let repository else { error = "The offline library is still opening. Try again shortly."; return false }
        guard let audio else { error = "The audio engine is unavailable. Reopen manaDJ and try again."; return false }
        guard track.audioRev != nil else { error = "Track has no downloadable audio revision. Sync the desktop library again."; return false }
        let account = activeMusic
        let disk = account == .owner ? ownerLibrary : libraryCopy
        let client = account.flatMap { musicSessions[$0] }
        if account != nil && !musicDownloaded.contains(track.id) && client == nil {
            pendingMusic = (track, deck)
            musicLogin = true
            return true
        }
        guard account != nil || downloaded.contains(track.id) || connection != nil else {
            error = "This track is not downloaded. Connect to the desktop first."
            return false
        }
        let previousLoad = audio.state(deck).load
        deckLoads[deck]?.cancel()
        let loadID = UUID(); deckLoadIDs[deck] = loadID
        decks[deck].pendingTrack = track
        decks[deck].loading = true
        let source = connection
        deckLoads[deck] = Task {
            defer { if deckLoadIDs[deck] == loadID { decks[deck].loading = false; deckLoads[deck] = nil } }
            do {
                let url: URL
                if let account {
                    let transfer = client ?? MusicTransfer(account: account, store: disk)
                    decks[deck].transferProgress = nil
                    do {
                        url = try await transfer.fetch(track) { [weak self] fraction in
                            Task { @MainActor in
                                guard let self, self.deckLoadIDs[deck] == loadID, self.decks[deck].loading else { return }
                                if fraction - (self.decks[deck].transferProgress ?? -1) >= 0.01 || fraction == 1 {
                                    self.decks[deck].transferProgress = fraction
                                }
                            }
                        }
                    }
                    catch MusicFailure.expired {
                        guard activeMusic == account, deckLoadIDs[deck] == loadID else { return }
                        musicSessions[account] = nil
                        pendingMusic = (track, deck)
                        musicLogin = true
                        return
                    }
                    guard activeMusic == account else { return }
                    musicDownloaded.insert(track.id)
                } else { url = try await repository.audio(track, connection: connection) }
                try Task.checkCancellation()
                guard deckLoadIDs[deck] == loadID else { return }
                if account == nil && !downloaded.contains(track.id) { downloaded.insert(track.id) }
                let duration = try await audio.load(url, deck: deck, libraryTrackID: account == nil ? track.id : nil, title: track.title)
                try Task.checkCancellation()
                guard deckLoadIDs[deck] == loadID else { return }
                let grid = track.grid
                audio.grid(deck, bpm: grid?.tempoChanges.first?.bpm ?? track.bpm ?? 0, anchor: grid?.anchorTime ?? 0)
                if let cue = track.mainCue { audio.send(MDJCueSetAt, deck: deck, value: cue) }
                for cue in track.hotCues {
                    if let pad = cue.padIndex { audio.send(MDJHotCueSetAt, deck: deck, value: cue.time, slot: pad) }
                }
                decks[deck].title = track.title
                decks[deck].artist = track.artist ?? "Unknown artist"
                decks[deck].track = track
                decks[deck].duration = duration // Decoded audio is the authoritative timeline, not stale catalog metadata.
                decks[deck].waveform = nil
                decks[deck].waveformNotice = "Loading full waveform"
                // Audio readiness and its haptic do not wait on remote detail.
                decks[deck].loading = false
                noteFeedbackAction("load-ready", deck: deck, value: Double(track.id))
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                do {
                    let detail: PreviewWaveform
                    if account == nil, let cached = await repository.store.detail(track) {
                        detail = cached
                    } else {
                        decks[deck].waveformNotice = "Drawing waveform…"
                        detail = try await LocalDeckWave.generate(url, duration: duration)
                    }
                    try Task.checkCancellation()
                    guard deckLoadIDs[deck] == loadID else { return }
                    decks[deck].waveform = detail
                    decks[deck].waveformNotice = nil
                } catch {
                    guard !Task.isCancelled, deckLoadIDs[deck] == loadID else { return }
                    decks[deck].waveformNotice = "Waveform unavailable. Sync with desktop to retry."
                }
                // Never magnify the 256-bin browser preview into a performance lane.
                let ids = await repository.downloadedIds()
                guard deckLoadIDs[deck] == loadID else { return }
                downloaded = ids
            } catch {
                guard !Task.isCancelled, deckLoadIDs[deck] == loadID else { return }
                noteFeedbackAction("load-failed", deck: deck, value: Double(track.id))
                let reason: String
                if error is URLError, !downloaded.contains(track.id) {
                    reason = "Desktop unreachable. Open Sync → Search and pair using the Mac’s hostname, or filter by On Phone."
                } else { reason = error.localizedDescription }
                loadFailed(AppFailure("Deck \(Ink.deckName(deck)) · \(track.title)\n\(reason)"), deck: deck, previousLoad: previousLoad)
            }
        }
        return true
    }
    func lendingFile(_ track: LibraryTrack) async throws -> URL {
        guard downloaded.contains(track.id), let repository else { throw AppFailure("Download this track first.") }
        return try await repository.audio(track, connection: nil)
    }

    @Published var activeMusic: MusicAccount?
    @Published var musicSnapshot: Snapshot? { didSet { libraryVersion += 1 } }
    @Published var musicDownloaded: Set<Int> = []
    @Published var musicLogin = false
    var pendingMusic: (LibraryTrack, Int)?
    @Published var desktopGuide = false
    var startDnB = false
    var browserSnapshot: Snapshot? { musicSnapshot ?? snapshot }
    var browserDownloaded: Set<Int> { activeMusic == nil ? downloaded : musicDownloaded }
    private var musicMarker: URL { root.appendingPathComponent("active-music") }
    func activateMusic(_ account: MusicAccount?, _ value: Snapshot?) {
        let disk = account == .owner ? ownerLibrary : libraryCopy
        let files = Set((try? FileManager.default.contentsOfDirectory(atPath: disk.root.appendingPathComponent("audio").path)) ?? [])
        musicDownloaded = Set((value?.tracks ?? []).compactMap { track -> Int? in
            guard let name = try? disk.file(track).lastPathComponent, files.contains(name) else { return nil }
            return track.id
        })
        activeMusic = account
        musicSnapshot = value
        startDnB = account == .recipient
        if let account {
            try? Data((account == .owner ? "owner" : "recipient").utf8).write(to: musicMarker, options: .atomic)
        } else { try? FileManager.default.removeItem(at: musicMarker) }
    }
    func resumeMusic(_ token: String?) {
        musicLogin = false
        guard let account = activeMusic, let (track, deck) = pendingMusic else { return }
        pendingMusic = nil
        guard let token else { return }
        Task {
            do {
                let client = MusicTransfer(account: account, store: account == .owner ? ownerLibrary : libraryCopy)
                let value = try await client.connect(token)
                guard activeMusic == account, let current = value.tracks.first(where: { $0.id == track.id && $0.audioRev == track.audioRev }) else { throw AppFailure("Library changed. Browse again.") }
                musicSessions[account] = client
                musicSnapshot = value
                load(current, deck: deck)
            } catch { self.error = error.localizedDescription }
        }
    }
    var musicSessions: [MusicAccount: MusicTransfer] = [:]
    var ownerLibrary: LibraryCopy { LibraryCopy(root: root.appendingPathComponent("owner-music")) }
    var libraryCopy: LibraryCopy { LibraryCopy(root: root.appendingPathComponent("my-copy")) }

    func importFile(_ url: URL, deck: Int, title: String? = nil, artist: String? = nil, localTrack: LibraryTrack? = nil, borrowed: Bool = false) {
        guard !liveListening, decks.indices.contains(deck), let audio else { return }
        let previousLoad = audio.state(deck).load
        deckLoads[deck]?.cancel()
        let loadID = UUID(); deckLoadIDs[deck] = loadID
        decks[deck].pendingTrack = nil
        decks[deck].loading = true
        deckLoads[deck] = Task {
            defer { if deckLoadIDs[deck] == loadID { decks[deck].loading = false; deckLoads[deck] = nil } }
            do {
                // Keep imports app-owned so iCloud/File Provider grants are not needed on every load.
                let copied = try await Task.detached(priority: .userInitiated) { [root] in
                    if localTrack != nil || borrowed { return url }
                    let access = url.startAccessingSecurityScopedResource()
                    defer { if access { url.stopAccessingSecurityScopedResource() } }
                    let folder = root.appendingPathComponent("imports/\(UUID().uuidString)")
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    let target = folder.appendingPathComponent(url.lastPathComponent)
                    try FileManager.default.copyItem(at: url, to: target)
                    return target
                }.value
                try Task.checkCancellation()
                guard deckLoadIDs[deck] == loadID else { return }
                let duration = try await audio.load(copied, deck: deck, title: title)
                try Task.checkCancellation()
                guard deckLoadIDs[deck] == loadID else { return }
                if let track = localTrack {
                    audio.grid(deck, bpm: track.grid?.tempoChanges.first?.bpm ?? track.bpm ?? 0, anchor: track.grid?.anchorTime ?? 0)
                    if let cue = track.mainCue { audio.send(MDJCueSetAt, deck: deck, value: cue) }
                    for c in track.hotCues where (0..<8).contains(c.slot) { audio.send(MDJHotCueSetAt, deck: deck, value: c.time, slot: c.slot) }
                }
                decks[deck].title = title ?? url.deletingPathExtension().lastPathComponent
                decks[deck].artist = artist ?? "Imported from Files · no saved grid"
                decks[deck].track = nil
                decks[deck].duration = duration
                decks[deck].waveform = nil
                decks[deck].waveformNotice = nil
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } catch {
                guard !Task.isCancelled, deckLoadIDs[deck] == loadID else { return }
                loadFailed(error, deck: deck, previousLoad: previousLoad)
            }
        }
    }
    private func loadFailed(_ failure: Error, deck: Int, previousLoad: UInt64) {
        if let audio, audio.state(deck).load != previousLoad {
            engineErrors.insert(audio.state(deck).load)
            decks[deck] = DeckViewState()
            decks[deck].title = "Load failed"
        }
        error = failure.localizedDescription
    }
    func play(_ deck: Int) {
        guard let audio else { return }
        let wasPlaying = audio.state(deck).playing
        noteFeedbackAction(wasPlaying ? "pause" : "play", deck: deck)
        do { try audio.start(); audio.send(wasPlaying ? MDJPause : MDJPlay, deck: deck) }
        catch { self.error = error.localizedDescription }
    }
    func set(_ op: MDJOp, _ deck: Int, _ value: Double, slot: Int = 0) {
        let operations = ["play", "pause", "cue-down", "cue-up", "hotcue-down", "hotcue-up", "hotcue-set", "hotcue-clear", "seek", "fader", "trim", "crossfade", "pitch", "bend", "pfl", "cue-mix", "eq", "beat-jump", "loop-toggle", "loop-resize", "loop-preset", "quantize", "cue-set-at", "hotcue-set-at", "key-lock", "heard-latency"]
        let index = Int(op.rawValue)
        noteFeedbackAction(operations.indices.contains(index) ? operations[index] : "mix-op-" + String(index), deck: deck, value: value, slot: slot)
        do {
            if op == MDJCueDown || op == MDJHotCueDown { try audio?.start() }
            if op == MDJPitch && tempoSync.enabled(deck) && !liveListening {
                applyTempo(decks, fader: (deck, value))
            } else {
                audio?.send(op, deck: deck, value: value, slot: slot)
            }
        } catch { self.error = error.localizedDescription }
    }
    func filter(_ deck: Int, position: Double) {
        noteFeedbackAction("filter", deck: deck, value: position)
        audio?.filter(deck, position: position)
    }
    func toggleRecording() {
        noteFeedbackAction(recording ? "master-record-stop" : "master-record-start")
        guard let audio else { return }
        if recording { audio.stopRecording(); recording = false; refreshRecordings(); return }
        do {
            let folder = root.appendingPathComponent("recordings")
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let name = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "-")
            try audio.record(to: folder.appendingPathComponent("manadj-\(name)-\(UUID().uuidString.prefix(6)).wav"))
            recording = true
        } catch { self.error = error.localizedDescription }
    }
    func refreshRecordings() {
        recordings = ((try? FileManager.default.contentsOfDirectory(at: root.appendingPathComponent("recordings"), includingPropertiesForKeys: nil)) ?? []).filter { $0.pathExtension == "wav" }.sorted { $0.lastPathComponent > $1.lastPathComponent }
    }
}

/// Only active foreground library transfers suppress automatic display sleep.
/// Manual lock/backgrounding is not background-transfer support.
@MainActor final class SyncWakeScope {
    private var users = 0
    private var saved: Bool?
    private var active = true
    private let read: () -> Bool
    private let write: (Bool) -> Void
    init(read: @escaping () -> Bool = { UIApplication.shared.isIdleTimerDisabled },
         write: @escaping (Bool) -> Void = { UIApplication.shared.isIdleTimerDisabled = $0 }) {
        self.read = read; self.write = write
    }
    func setActive(_ value: Bool) { active = value; update() }
    private func update() {
        if active && users > 0 {
            if saved == nil { saved = read(); write(true) }
        } else if let previous = saved { saved = nil; write(previous) }
    }
    func duringTransfer<T>(_ body: @MainActor () async throws -> T) async rethrows -> T {
        users += 1; update()
        defer { users -= 1; update() }
        return try await body()
    }
}
