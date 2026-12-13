#if canImport(AVFoundation) && os(iOS)
import CEngine
import Foundation
import ManadjCore

/// One reader for the callback queue. Decode tokens are registered before
/// Prepare. The file is relative to this app's root so it survives an update.
final class LocalHistoryRecorder: @unchecked Sendable {
    struct Source: Sendable {
        let id: Int
        let file: String
        let title: String
    }
    private let lock = NSLock()
    private var sources: [UInt64: Source] = [:]
    private var boundary: UInt64 = 0
    private var suspended = false
    private let root: URL
    let journal: SessionEventJournal
    init(root: URL, journal: SessionEventJournal) {
        self.root = root
        self.journal = journal
    }
    func register(token: UInt64, url: URL, track: Int?, title: String?) {
        let prefix = root.standardizedFileURL.path + "/"
        let path = url.standardizedFileURL.path
        guard path.hasPrefix(prefix) else { return }
        let source = Source(id: track ?? Int(token), file: String(path.dropFirst(prefix.count)),
                            title: title ?? url.deletingPathExtension().lastPathComponent)
        lock.withLock { sources[token] = source }
    }
    func breakSession(suspended: Bool) {
        lock.withLock { self.suspended = suspended; boundary &+= 1 }
    }
    func consume(_ engine: EngineHandle) async throws {
        var epoch: UInt64 = 0
        var runtime = SessionCaptureRuntime(journal: journal, libraryIdentity: "iphone", local: true)
        do {
            while !Task.isCancelled && !engine.isCancelled {
                let (generation, paused) = lock.withLock { (boundary, suspended) }
                if generation != epoch {
                    try await runtime.stop(at: Date(), incomplete: false)
                    runtime = SessionCaptureRuntime(journal: journal, libraryIdentity: "iphone", local: true)
                    epoch = generation
                }
                var batch = [AppliedSessionSegment]()
                for _ in 0..<128 {
                    var snapshot = MDJCaptureSnapshot()
                    let status = mdj_capture_pop(engine.raw, &snapshot)
                    if status == 0 { break }
                    guard status == 1 else { throw CaptureDrainError.gap }
                    if paused { continue }
                    let map = lock.withLock { sources }
                    var segment = try SessionCaptureAdapter.convert(snapshot, local: true) { _, load in map[load]?.id }
                    for i in segment.decks.indices {
                        let source = map[segment.decks[i].load]
                        segment.decks[i].localFile = source?.file
                        segment.decks[i].title = source?.title
                    }
                    batch.append(segment)
                }
                let now = Date()
                for segment in batch { try await runtime.observe(segment, wallTime: now) }
                try await Task.sleep(for: .milliseconds(20))
            }
            try await runtime.stop(at: Date(), incomplete: false)
        } catch is CancellationError {
            try await runtime.stop(at: Date(), incomplete: false)
        } catch {
            try? await runtime.stop(at: Date(), incomplete: true)
            throw error
        }
    }
}
#endif
