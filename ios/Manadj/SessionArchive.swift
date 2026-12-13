import Foundation
import CryptoKit
import ManadjCore

struct ReplayDocument: Codable, Sendable {
    struct Asset: Codable, Sendable {
        var title: String
        var file: String
        var revision: String
        var size: Int64?
    }
    var source: String
    var title: String
    var events: [MixEvent]
    var assets: [Int: Asset] = [:]
    var desktop: String?
    var incomplete = false

    func timeline(edit: TransitionEdit? = nil) throws -> MixTimeline {
        try MixTimeline(events: edit?.applying(to: events) ?? events, names: assets.mapValues(\.title))
    }
    static func local(_ row: JournalSession) throws -> Self {
        let decoder = JSONDecoder()
        return try ReplayDocument(source: row.uuid.uuidString, title: row.startedAt.formatted(),
            events: row.chunks.flatMap { try decoder.decode([MixEvent].self, from: $0.events) },
            incomplete: row.incomplete)
    }
}

struct SavedBlend: Codable, Sendable, Identifiable {
    var edit: TransitionEdit
    var document: ReplayDocument
    var id: UUID { edit.id }
}

/// An origin namespaces remote IDs. Never use a phone snapshot to resolve a
/// different desktop's track numbers, or trust server-provided local paths.
actor SessionArchive {
    let root: URL
    init(root: URL) { self.root = root }
    private var folder: URL { root.appendingPathComponent("history") }
    private func cache(_ origin: String, _ key: String) -> URL {
        let hash = SHA256.hash(data: Data((origin + "\n" + key).utf8)).map { String(format: "%02x", $0) }.joined()
        return folder.appendingPathComponent("desktop/" + hash + ".json")
    }
    func headers(_ connection: DesktopConnection, cached: Bool = false) async throws -> [SessionHeader] {
        let url = cache(connection.baseURL.absoluteString, "index")
        if cached { return try JSONDecoder().decode([SessionHeader].self, from: Data(contentsOf: url)) }
        let data = try await SyncClient(connection).sessionHistory()
        let rows = try JSONDecoder().decode([SessionHeader].self, from: data)
        guard Set(rows.map(\.uuid)).count == rows.count else { throw SyncError("Duplicate desktop session identifiers") }
        try SessionEventJournal.durableWrite(data, url)
        return rows
    }
    func desktop(_ row: SessionHeader, _ connection: DesktopConnection) async throws -> ReplayDocument {
        let origin = connection.baseURL.absoluteString
        let url = cache(origin, "session/" + row.uuid)
        let decoder = JSONDecoder()
        if row.ended_at != nil, let data = try? Data(contentsOf: url),
           let doc = try? decoder.decode(ReplayDocument.self, from: data), doc.desktop == origin, doc.source == row.uuid { return doc }
        struct Detail: Decodable {
            let uuid: String
            let events: [MixEvent]
            let replay_generation: String?
        }
        let client = SyncClient(connection)
        let data = try await client.sessionHistory(id: row.uuid)
        let detail = try decoder.decode(Detail.self, from: data)
        guard detail.uuid == row.uuid, detail.replay_generation == nil else { throw SyncError("Session identity changed") }
        let tracks = Set(detail.events.compactMap { $0.kind == "load" ? $0.trackId : nil })
        let text = try await client.snapshotText()
        let snapshot = try SnapshotJson.parse(text)
        let store = try LibraryStore(root: root.appendingPathComponent("library"))
        var assets = [Int: ReplayDocument.Asset]()
        for track in snapshot.tracks where tracks.contains(track.id) {
            guard let file = store.audioFile(track), let rev = track.audioRev else { continue }
            assets[track.id] = .init(title: track.title, file: "library/audio/" + file.deletingLastPathComponent().lastPathComponent + "/" + file.lastPathComponent, revision: rev, size: track.fileSizeBytes)
        }
        var events = detail.events
        for i in events.indices {
            events[i].file = nil
            events[i].title = nil
            if events[i].kind == "localFX" { events[i].fx = nil }
        }
        let doc = ReplayDocument(source: row.uuid, title: row.date?.formatted() ?? row.started_at,
                                 events: events, assets: assets, desktop: origin)
        _ = try doc.timeline()
        if row.ended_at != nil { try SessionEventJournal.durableWrite(JSONEncoder().encode(doc), url) }
        return doc
    }
    func audio(_ deck: MixDeck, document: ReplayDocument, connection: DesktopConnection?) async throws -> URL {
        guard let id = deck.track else { throw SyncError("Empty deck") }
        let asset = document.assets[id]
        let path = document.desktop == nil ? deck.file : asset?.file
        guard let path, path.hasPrefix("library/audio/") || path.hasPrefix("imports/"),
              !path.split(separator: "/").contains("..") else { throw SyncError("Track \(id) has no available audio reference") }
        let url = root.appendingPathComponent(path)
        let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        if values?.isRegularFile == true, let size = values?.fileSize, size > 0,
           (asset?.size ?? 0) <= 0 || Int64(size) == asset?.size { return url }
        guard let asset, let connection, connection.baseURL.absoluteString == document.desktop else {
            throw SyncError("Audio unavailable for \(deck.title ?? asset?.title ?? "track \(id)"). Reconnect to its original library.")
        }
        try await SyncClient(connection).downloadAudio(id, to: url, expectedBytes: asset.size, expectedRevision: asset.revision)
        return url
    }

    private var transitions: URL { folder.appendingPathComponent("transitions") }
    func save(_ edit: TransitionEdit, document: ReplayDocument) throws {
        guard edit.source == document.source, edit.start >= 0, edit.end > edit.start,
              edit.end <= document.events.last?.t ?? 0, !edit.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              (0..<4).contains(edit.inDeck), (0..<4).contains(edit.outDeck), edit.inDeck != edit.outDeck else {
            throw SyncError("Choose two decks, a name and a valid range.")
        }
        // Keep a standalone record of the source events and original edits.
        // Saving cannot alter the captured log or the desktop library.
        let url = transitions.appendingPathComponent(edit.id.uuidString + ".json")
        try SessionEventJournal.durableWrite(JSONEncoder().encode(SavedBlend(edit: edit, document: document)), url)
    }
    func saved() throws -> [SavedBlend] {
        guard FileManager.default.fileExists(atPath: transitions.path) else { return [] }
        let files = try FileManager.default.contentsOfDirectory(at: transitions, includingPropertiesForKeys: nil)
        return try files.filter { $0.pathExtension == "json" }.map {
            try JSONDecoder().decode(SavedBlend.self, from: Data(contentsOf: $0))
        }.sorted { $0.edit.name.localizedStandardCompare($1.edit.name) == .orderedAscending }
    }
}
