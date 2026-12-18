import CryptoKit
import ManadjCore
import SwiftUI
import UniformTypeIdentifiers

/// This directory never enters the desktop sync repository or its edit journal.
struct LibraryCopy: Sendable {
  let root: URL
  private var catalog: URL { root.appendingPathComponent("catalog.json") }
  private func audio(_ key: String) throws -> URL {
    guard key.utf8.count == 64,
      key.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else {
      throw AppFailure("Invalid track fingerprint")
    }
    return root.appendingPathComponent("audio").appendingPathComponent(key)
  }

  // Portable desktop catalogs number hot cues 1…8. The engine uses 0…7.
  static func nativeCatalog(_ data: Data) throws -> Data {
    guard var obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          obj["native_slots"] == nil, obj["generated_at"] != nil,
          var tracks = obj["tracks"] as? [[String: Any]] else { return data }
    for i in tracks.indices {
      var cues = tracks[i]["hot_cues"] as? [[String: Any]] ?? []
      for j in cues.indices {
        if let n = cues[j]["slot"] as? Int { cues[j]["slot"] = n - 1 }
      }
      tracks[i]["hot_cues"] = cues
    }
    obj["native_slots"] = true
    obj["tracks"] = tracks
    return try JSONSerialization.data(withJSONObject: obj)
  }

  func read() throws -> Snapshot {
    let size = try catalog.resourceValues(forKeys: [
      .fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey,
    ])
    guard size.isRegularFile == true, size.isSymbolicLink != true,
      (size.fileSize ?? Int.max) <= 32 * 1024 * 1024
    else { throw AppFailure("Invalid catalog") }
    return try SnapshotJson.parse(String(decoding: Self.nativeCatalog(Data(contentsOf: catalog)), as: UTF8.self))
  }

  func file(_ track: LibraryTrack) throws -> URL {
    let ext = (track.fileName as NSString).pathExtension.lowercased()
    guard ["mp3", "wav", "m4a", "flac", "aif", "aiff", "aac", "ogg"].contains(ext) else {
      throw AppFailure("Unsupported audio type")
    }
    return try audio(track.audioRev ?? "").appendingPathExtension(ext)
  }

  static func verify(_ dest: URL, track: LibraryTrack) throws {
    let handle = try FileHandle(forReadingFrom: dest)
    defer { try? handle.close() }
    var hash = SHA256()
    while let bytes = try handle.read(upToCount: 1024 * 1024), !bytes.isEmpty {
      hash.update(data: bytes)
    }
    guard hash.finalize().map({ String(format: "%02x", $0) }).joined() == track.audioRev else {
      throw AppFailure("Track \(track.id) failed verification")
    }
  }

  func install(from folder: URL) throws -> Snapshot {
    let access = folder.startAccessingSecurityScopedResource()
    defer { if access { folder.stopAccessingSecurityScopedResource() } }
    let fm = FileManager.default
    guard !fm.fileExists(atPath: root.path) else {
      throw AppFailure("Your copy already exists. Your edits were kept.")
    }
    let source = LibraryCopy(root: folder)
    let stage = LibraryCopy(
      root: root.deletingLastPathComponent().appendingPathComponent(UUID().uuidString))
    try fm.createDirectory(
      at: stage.root.appendingPathComponent("audio"), withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: stage.root) }
    _ = try source.read()
    try fm.copyItem(at: source.catalog, to: stage.catalog)
    let snapshot = try stage.read()
    guard !snapshot.tracks.isEmpty,
      try source.root.appendingPathComponent("audio").resourceValues(forKeys: [.isSymbolicLinkKey])
        .isSymbolicLink != true
    else { throw AppFailure("No audio folder") }
    for track in snapshot.tracks {
      try Task.checkCancellation()
      let dest = try stage.file(track)
      if fm.fileExists(atPath: dest.path) { continue }
      let raw = try source.audio(track.audioRev ?? "")
      let info = try raw.resourceValues(forKeys: [
        .isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey,
      ])
      guard info.isRegularFile == true, info.isSymbolicLink != true,
        let size = info.fileSize, size > 0, Int64(size) == track.fileSizeBytes
      else { throw AppFailure("Missing or incomplete track \(track.id)") }
      try fm.copyItem(at: raw, to: dest)
      try Self.verify(dest, track: track)
    }
    try Task.checkCancellation()
    try fm.moveItem(at: stage.root, to: root)
    return snapshot
  }

  func save(id: Int, cue: Double?, tags: Set<Int>, slots: [Int: Double]) throws -> Snapshot {
    let data = try Self.nativeCatalog(Data(contentsOf: catalog))
    guard var obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
      var tracks = obj["tracks"] as? [[String: Any]],
      let i = tracks.firstIndex(where: { $0["id"] as? Int == id })
    else { throw AppFailure("Track unavailable") }
    let duration = tracks[i]["duration_secs"] as? Double ?? .infinity
    guard slots.keys.allSatisfy({ (0..<8).contains($0) }),
      (Array(slots.values) + [cue].compactMap { $0 }).allSatisfy({
        $0.isFinite && $0 >= 0 && $0 <= duration
      })
    else { throw AppFailure("Check cue times in seconds") }
    let original = tracks[i]["hot_cues"] as? [[String: Any]] ?? []
    var cues = original.filter { !(0..<8).contains($0["slot"] as? Int ?? -1) }
    for slot in slots.keys.sorted() {
      var row = original.first { $0["slot"] as? Int == slot } ?? ["slot": slot]
      row["time"] = slots[slot]
      cues.append(row)
    }
    tracks[i]["hot_cues"] = cues
    tracks[i]["main_cue"] = cue
    tracks[i]["tag_ids"] = tags.sorted()
    obj["tracks"] = tracks
    let updated = try JSONSerialization.data(withJSONObject: obj)
    let snapshot = try SnapshotJson.parse(String(decoding: updated, as: UTF8.self))
    try updated.write(to: catalog, options: .atomic)
    return snapshot
  }
}

struct CopyBrowser: View {
  @EnvironmentObject private var model: AppModel
  @Environment(\.dismiss) private var dismiss
  var account: MusicAccount = .recipient
  var welcome = false
  var onLoaded: () -> Void = {}
  private var store: LibraryCopy { account == .owner ? model.ownerLibrary : model.libraryCopy }
  @State private var snapshot: Snapshot?
  @State private var restoring = true

  @State private var login = false
  @State private var choosing = false
  @State private var job: Task<Void, Never>?
  @State private var progress = ""
  @State private var message = ""
  private var busy: Bool { !progress.isEmpty }
  private var recipient: Bool { account == .recipient }
  private func enter(_ result: Snapshot) {
    model.activateMusic(account, result)
    dismiss()
    onLoaded()
  }
  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 12) {
        Text("manaDJ").font(Ink.font(20, bold: true)).foregroundStyle(Ink.accent)
        Text(recipient ? "REROLL / LIBRARY" : "CLOUD / LIBRARY").font(Ink.font(12, bold: true))
          .foregroundStyle(Ink.muted)
        Spacer()
        Button("DECKS") { dismiss() }.font(Ink.font(13, bold: true)).foregroundStyle(Ink.warning)
          .frame(minHeight: 44)
          .accessibilityIdentifier("copy-close")
      }.padding(.horizontal, 14).background(Ink.panel).disabled(busy)
      Rectangle().fill(Ink.edge).frame(height: 1)
      if busy {
        HStack {
          ProgressView().controlSize(.small)
          Text(progress).font(Ink.font(13)).lineLimit(2)
          Spacer()
          if job != nil {
            Button("CANCEL") { job?.cancel() }.foregroundStyle(Ink.warning).frame(minHeight: 44)
          }
        }.padding(.horizontal, 14).frame(minHeight: 44).background(Ink.crust)
      }
      if !message.isEmpty {
        Button {
          message = ""
        } label: {
          HStack {
            Text(message).multilineTextAlignment(.leading)
            Spacer()
            Image(systemName: "xmark")
          }
          .padding(.horizontal, 14).frame(minHeight: 44)
        }.foregroundStyle(Ink.warning)
      }
      if restoring {
        Spacer()
        ProgressView()
        Spacer()

      } else { invitation.disabled(busy) }
    }
    .background(Ink.base.ignoresSafeArea()).foregroundStyle(Ink.text).font(Ink.font())
    .buttonStyle(.plain).tint(Ink.accent).preferredColorScheme(.dark)
    .interactiveDismissDisabled(busy)
    .task {

      let disk = store
      if FileManager.default.fileExists(
        atPath: disk.root.appendingPathComponent("catalog.json").path)
      {
        do { snapshot = try await Task.detached { try disk.read() }.value } catch {
          message = error.localizedDescription
        }
      }

      restoring = false
    }
    .fileImporter(isPresented: $choosing, allowedContentTypes: [.folder]) { result in
      guard case .success(let folder) = result else { return }
      let disk = store
      perform("Checking the folder…") {
        enter(try await Task.detached { try disk.install(from: folder) }.value)
      }
    }

    .sheet(isPresented: $login) {
      VStack(spacing: 0) {
        HStack {
          Text("manaDJ / SIGN IN").foregroundStyle(Ink.accent)
          Spacer()
          Button("CANCEL") {
            login = false
          }.frame(minHeight: 44)
        }.padding(.horizontal, 14).font(Ink.font(14, bold: true))
        MusicLogin(account: account, complete: signedIn)
      }.background(Ink.base)
    }
  }
  private var invitation: some View {
    GeometryReader { geo in
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          Spacer(minLength: 12)
          if recipient && welcome {
            Text("Welcome,").foregroundStyle(Ink.muted).font(Ink.font(28, bold: true))
            Text("DJ HANZO").font(Ink.font(64, bold: true)).lineLimit(1).minimumScaleFactor(0.6)
              .foregroundStyle(Ink.text).padding(.top, -18).accessibilityIdentifier("hanzo-title")
            Text("You got me into raving. Now pick one tune you’d drag me across the floor for.")
              .font(Ink.font(19))
            Text("— DJ REROLL").foregroundStyle(Ink.accent).font(Ink.font(15, bold: true))
          } else {
            Text(recipient ? "REROLL’s library" : "Your cloud library").font(
              Ink.font(30, bold: true))
          }
          Spacer(minLength: 8)
          if recipient {
            Text("1,270 TRACKS   /   858 DnB").font(Ink.font(13, bold: true)).foregroundStyle(
              Ink.play)
            Text("Tap BROWSE on the decks to start with DnB. Tracks download as you load them.")
              .foregroundStyle(Ink.muted)
          } else {
            Text("Sign in to get the library you published from Desktop.").foregroundStyle(
              Ink.muted)
          }
          Button {
            if recipient, let snapshot { enter(snapshot) } else { login = true }
          } label: {
            HStack {
              Text(recipient ? "Borrow REROLL's Library" : "Sync my library").font(
                Ink.font(18, bold: true))
              Spacer()
              Image(systemName: "arrow.right")
            }.padding(.horizontal, 6).frame(minHeight: 52)
          }.buttonStyle(FlatButtonStyle(active: true)).accessibilityIdentifier("borrow-reroll")
          if snapshot == nil {
            Text(
              MusicAccount.preview && recipient
                ? "Preview · Use your owner email for the PIN."
                : "Enter your email, then the PIN sent to your inbox."
            ).font(Ink.font(13)).foregroundStyle(Ink.muted)
            if recipient && !welcome {
              Button("Open a folder from Files") { choosing = true }.foregroundStyle(Ink.accent)
                .frame(minHeight: 44)
            }
          }
        }.padding(24).frame(minHeight: geo.size.height, alignment: .leading)
      }
    }
  }

  private func perform(_ title: String, _ operation: @escaping @MainActor () async throws -> Void) {
    message = ""
    progress = title
    job = Task { @MainActor in
      defer {
        job = nil
        progress = ""
      }
      do { try await operation() } catch {
        if !Task.isCancelled { message = error.localizedDescription }
      }
    }
  }
  private func signedIn(_ token: String?) {
    login = false
    guard let token else {
      message = "Couldn’t sign in. Please try again."
      return
    }
    perform("Opening library…") {
      let client = MusicTransfer(account: account, store: store)
      let result = try await client.connect(token)
      try Task.checkCancellation()
      model.musicSessions[account] = client
      enter(result)
    }
  }
}

struct CopyEditor: View {
  @Environment(\.dismiss) private var dismiss
  let track: LibraryTrack
  let tags: [LibraryTag]
  let store: LibraryCopy
  let updated: (Snapshot) -> Void
  @State private var selected: Set<Int> = []
  @State private var times = Array(repeating: "", count: 9)
  @State private var error = ""
  @State private var saving = false
  var body: some View {
    NavigationStack {
      List {
        if !error.isEmpty { Text(error).foregroundStyle(Ink.warning) }
        Section("Seconds · clear to remove") {
          ForEach(0..<9) { i in
            HStack {
              Rectangle().fill(i == 0 ? Ink.cue : Ink.cues[i - 1]).frame(width: 4, height: 24)
              Text(i == 0 ? "Main cue" : "Hot cue \(i)")
              TextField("Unset", text: $times[i]).keyboardType(.decimalPad).multilineTextAlignment(
                .trailing)
            }
          }
        }
        .listRowBackground(Ink.panel)
        Section("Tags") {
          ForEach(tags, id: \.id) { tag in
            Button {
              if !selected.insert(tag.id).inserted { selected.remove(tag.id) }
            } label: {
              Label(
                tag.name,
                systemImage: selected.contains(tag.id) ? "checkmark.circle.fill" : "circle")
            }
          }
        }
        .listRowBackground(Ink.panel)
      }.listStyle(.plain).scrollContentBackground(.hidden).background(Ink.base).font(Ink.font())
        .foregroundStyle(Ink.text).navigationTitle(track.title).navigationBarTitleDisplayMode(
          .inline
        )
        .onAppear {
          selected = Set(track.tagIds)
          if let cue = track.mainCue { times[0] = String(cue) }
          for c in track.hotCues where (0..<8).contains(c.slot) {
            times[c.slot + 1] = String(c.time)
          }
        }
        .toolbar {
          Button("Cancel") { dismiss() }.disabled(saving)
          Button("Save") {
            var values = [Int: Double]()
            for (i, value) in times.enumerated() where !value.isEmpty {
              guard let t = Double(value.replacingOccurrences(of: ",", with: ".")) else {
                error = "Enter seconds"
                return
              }
              values[i - 1] = t
            }
            let main = values.removeValue(forKey: -1)
            let slots = values
            let ids = selected
            let id = track.id
            let copy = store
            saving = true
            Task {
              defer { saving = false }
              do {
                let result = try await Task.detached {
                  try copy.save(id: id, cue: main, tags: ids, slots: slots)
                }.value
                updated(result)
                dismiss()
              } catch { self.error = error.localizedDescription }
            }
          }.disabled(saving)
        }.interactiveDismissDisabled(saving)
    }
  }
}

/// Let the real transport and browser advance the tutorial.
struct HanzoCoach: View {
  @EnvironmentObject private var model: AppModel
  let browsing: Bool
  let desktop: () -> Void
  let skip: () -> Void
  @State private var played = false
  private var deck: Int { model.loadTarget }
  private var ready: Bool { model.decks[deck].track != nil && model.decks[deck].engine.ready }
  private var instruction: String {
    if played { return "Bring your library to your laptop." }
    if browsing { return "Tap a title to load deck " + Ink.deckName(deck) + "." }
    if model.decks[deck].loading { return "Saving this track to your phone…" }
    if ready { return "Press PLAY on deck " + Ink.deckName(deck) + "." }
    return "Tap BROWSE to pick a DnB track."
  }
  var body: some View {
    HStack(spacing: 8) {
      Rectangle().fill(Ink.accent).frame(width: 3)
      if model.decks[deck].loading { ProgressView().controlSize(.small).tint(Ink.accent) }
      VStack(alignment: .leading, spacing: 3) {
        Text(played ? "03 / DESKTOP" : ready && !browsing ? "02 / PLAY" : "01 / FIRST TRACK")
          .font(Ink.font(11, bold: true)).foregroundStyle(Ink.accent)
        Text(instruction).font(Ink.font(14, bold: true)).foregroundStyle(Ink.text)
          .minimumScaleFactor(0.8).lineLimit(2)
        if model.decks[deck].loading, let value = model.decks[deck].transferProgress {
          ProgressView(value: value).tint(Ink.accent).accessibilityLabel("Track download")
        }
      }
      Spacer(minLength: 0)
      Button(played ? "SET UP" : "Desktop", action: desktop)
        .buttonStyle(FlatButtonStyle(active: played)).accessibilityIdentifier("hanzo-desktop")
      Button(action: skip) { Image(systemName: "xmark").frame(width: 44, height: 44) }
        .foregroundStyle(Ink.muted).accessibilityLabel("Skip tutorial")
    }
    .frame(maxWidth: 460).frame(height: 56).background(Ink.panel)
    .overlay(Rectangle().stroke(Ink.edge))
    .onChange(of: model.decks[deck].engine.playing, initial: true) { _, playing in
      if playing && ready { played = true }
    }
  }
}

struct HanzoDesktopGuide: View {
  @Environment(\.dismiss) private var dismiss
  @AppStorage("hanzo.tour.complete.v1") private var done = false
  @State private var copied = false
  private let install = URL(string: "https://manadj.murtaza.earth/install")!
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        Text("manaDJ   /   DJ HANZO").foregroundStyle(Ink.accent).font(Ink.font(14, bold: true))
        Text("Desktop sync").font(Ink.font(34, bold: true))
        step("01   Install on your laptop", MusicAccount.preview
          ? "Open Test as HANZO on your Mac for this rehearsal. The public installer below is an earlier build."
          : "The public Desktop installer is an earlier build. Keep playing on iPhone until the invite-enabled Desktop build is available.")
        Button {
          UIPasteboard.general.string = install.absoluteString
          copied = true
        } label: {
          HStack {
            Text("manadj.murtaza.earth/install").minimumScaleFactor(0.75).lineLimit(1)
            Spacer()
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
          }
        }.buttonStyle(FlatButtonStyle()).accessibilityLabel(copied ? "Link copied" : "Copy Desktop install link")
        step("02   In the Desktop beta", "On first launch, choose I have a library invite if prompted. Select Borrow REROLL’s Library. Use the same email and a fresh PIN. Keep Desktop open and allow 16 GB.")
        step("03   Add your own music", "When setup opens, review your rekordbox tracks and choose Import or Skip. You can return in Settings → Setup.")
        Text("Both devices start with the same tracks. New imports and cue edits stay on the device where you made them.")
          .foregroundStyle(Ink.muted)
        Button { done = true; dismiss() } label: {
          Text("Back to manaDJ").frame(maxWidth: .infinity)
        }.buttonStyle(FlatButtonStyle(active: true)).accessibilityIdentifier("hanzo-finish")
        Text("Reopen from Browse → ••• → Set up Desktop.").font(Ink.font(13)).foregroundStyle(Ink.muted)
      }.padding(22)
    }.background(Ink.base).preferredColorScheme(.dark).font(Ink.font(16)).foregroundStyle(Ink.text)
  }
  private func step(_ name: String, _ detail: String) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(name).foregroundStyle(Ink.accent).font(Ink.font(17, bold: true))
      Text(detail).fixedSize(horizontal: false, vertical: true)
    }
  }
}
