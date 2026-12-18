import SwiftUI
import UIKit
import ManadjCore

struct LibraryBrowser: View {
    @EnvironmentObject var model: AppModel
    @State private var desktopSetup = false
    @State private var ownerOpen = false
    @State private var setupOwner = false
    @State private var setupCopy = false
    @State private var editingCopy: LibraryTrack?
    @State private var copyOpen = false
    @State private var nearby = false
    private var empty: Bool { model.browserSnapshot?.tracks.isEmpty ?? true }
    var onExchange: () -> Void = {}
    var onClose: () -> Void = {}
    var onDrawerPull: (CGFloat) -> Void = { _ in }
    var onDrawerRelease: (CGFloat, CGFloat) -> Void = { _, _ in }
    var onLoad: (LibraryTrack) -> Bool
    let visibleDeckIndices: [Int]
    var initialRows: [LibraryTrack] = []
    @FocusState private var searchFocused: Bool
    @State private var restoreSearchAfterError = false
    @State private var keyboardOpen = false
    @State private var search = ""
    @State private var source: BrowserSource = .collection
    private var playlist: Int? { if case let .playlist(id) = source { return id }; return nil }
    @State private var sort: SortColumn = .dateAdded
    @State private var downloadedOnly = false
    @State private var tags: Set<Int> = []
    @State private var filtersOpen = false
    @State private var bpmCenter: Double? = nil
    @State private var energy = 0
    @State private var followEnabled = false
    // Browse state survives closing the drawer and relaunching (#600): source, Follow and the top visible row.
    @AppStorage("browse.source") private var savedSource = "collection"
    @AppStorage("browse.follow") private var savedFollow = false
    @AppStorage("browse.top") private var savedTop = ""
    @State private var topRow: LibraryTrack.ID?
    @State private var restored = false
    @State private var scrollRestorePending = true
    @State private var tagsOpen = false
    @State private var tagMatch: TagMatch = .any
    @State private var playlistMenu = false
    @State private var playlistSearch = ""
    @State private var categoryMenu = false
    @State private var followMatches: [Int: [Int]] = [:]
    private var visibleFollowDecks: [BrowseFollowPolicy.Deck] {
        visibleDeckIndices.filter { model.decks.indices.contains($0) }.map {
            BrowseFollowPolicy.Deck(index: $0, trackId: model.decks[$0].track?.id, playing: model.decks[$0].engine.playing)
        }
    }
    private var referenceDecks: [BrowseFollowPolicy.Deck] { BrowseFollowPolicy.references(visibleFollowDecks) }
    private var followKey: String { followEnabled ? referenceDecks.map { "\($0.index):\($0.trackId ?? -1)" }.joined(separator: ",") + ":\(BrowseFollowPolicy.isPracticePause(visibleFollowDecks))" : "off" }
    @State private var selectedTrack: Int? = nil
    @State private var filteredRows: [LibraryTrack]?
    private var rows: [LibraryTrack] { filteredRows ?? initialRows }
    @State private var followLabels: [Int: String] = [:]
    @State private var filtering = false
    @State private var firstRowTiming = "awaiting first row"
    @State private var panDiagnostic = "probe=not-reported"
    private var taskId: String {
        "\(model.libraryVersion)|\(model.browserDownloaded.count)|\(search)|\(source.key)|\(sort.rawValue)|\(downloadedOnly)|\(tags.sorted())|\(bpmCenter ?? -1)|\(energy)|\(tagMatch == .all)|\(followKey)"
    }
    var body: some View {
        VStack(spacing: 0) {
            if !playlistMenu && !empty {
            VStack(spacing: 2) {
                HStack(spacing: 8) {
                    Button("← A") { model.loadTarget = 0 }.foregroundStyle(Ink.decks[0]).frame(minWidth: 44, minHeight: 44)
                    Menu {
                        if model.activeMusic == .recipient {
                            Button("Set up Desktop") { model.desktopGuide = true }
                        }
                        if model.activeMusic != nil {
                            Button("Use local library") { model.activateMusic(nil, nil); navigate(.collection) }
                        }
                        if model.activeMusic != .recipient {
                            Button("My cloud library") { ownerOpen = true }
                            Button("REROLL’s library") { copyOpen = true }
                        }
                        Button("Share a tune", action: onExchange)
                        Button("Nearby sharing") { nearby = true }
                    } label: { Image(systemName: "ellipsis.circle").frame(width: 44, height: 44) }.accessibilityLabel("Library actions")
                    Text("SWIPE A TRACK TO LOAD").font(Ink.font(9, bold: true)).foregroundStyle(Ink.muted).lineLimit(1).minimumScaleFactor(0.7)
                    Spacer(minLength: 0)
                    Button("B →") { model.loadTarget = 1 }.foregroundStyle(Ink.decks[1]).frame(minWidth: 44, minHeight: 44)
                    Button("BROWSE", action: onClose).accessibilityIdentifier("browser-close").buttonStyle(LibraryChipStyle(active: true)).frame(width: 66, height: 44)
                }
                // Match Android Library.kt: compact search capsule plus a separate FILTER key.
                // Keep a 44pt interaction row without inheriting the oversized system body font.
                HStack(spacing: 4) {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass").font(.system(size: 14)).foregroundStyle(Ink.muted)
                        TextField("Search title, artist, file", text: $search)
                            .font(Ink.font(14)).foregroundStyle(Ink.text)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .submitLabel(.search).focused($searchFocused)
                            .accessibilityLabel("Search title, artist, file")
                        if !search.isEmpty {
                            Button { search = ""; searchFocused = true } label: {
                                Image(systemName: "xmark").font(.system(size: 12)).frame(width: 44, height: 44)
                            }.accessibilityLabel("Clear search")
                        }
                    }.padding(.leading, 12).frame(height: 38)
                        .background(Ink.crust, in: Capsule())
                        .overlay(Capsule().stroke(Ink.edge, lineWidth: 1))
                    Button { filtersOpen.toggle(); searchFocused = false } label: {
                        Text("FILTER ⋮").font(Ink.font(12, bold: true)).frame(width: 76, height: 38)
                            .background(filtersOpen ? Ink.accent.opacity(0.16) : Ink.crust, in: Capsule())
                            .overlay(Capsule().stroke(Ink.accent, lineWidth: 1))
                            .frame(height: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                        .foregroundStyle(filtersOpen || !tags.isEmpty || bpmCenter != nil || energy > 0 ? Ink.accent : Ink.muted)
                        .accessibilityLabel("Library filters").accessibilityValue(filtersOpen ? "Expanded" : "Collapsed")
                }.frame(height: 44)

                if !keyboardOpen {
                    HStack(spacing: 6) {
                        Button { playlistMenu = true; searchFocused = false } label: {
                            HStack(spacing: 4) { Text(playlist.map { id in model.browserSnapshot?.playlists.first { $0.id == id }?.name ?? "Playlists" } ?? "Playlists").lineLimit(1); Image(systemName: "chevron.right").font(.system(size: 8)) }
                        }.buttonStyle(LibraryChipStyle(active: playlist != nil)).accessibilityIdentifier("browse-playlists")
                        Button { followEnabled.toggle() } label: { Text("FOLLOW").lineLimit(1) }
                            .buttonStyle(LibraryChipStyle(active: followEnabled)).accessibilityValue(followEnabled ? "On" : "Off").accessibilityIdentifier("browse-follow")
                        Button { tagsOpen.toggle() } label: { Text(tags.isEmpty ? "TAGS" : "TAGS \(tags.count)") }
                            .buttonStyle(LibraryChipStyle(active: tagsOpen || !tags.isEmpty)).accessibilityIdentifier("browse-tags")
                        // Sort sits beside the filters, not inside them; Play order only in a playlist.
                        Menu {
                            ForEach(SortColumn.allCases.filter { $0 != .playOrder || playlist != nil }, id: \.rawValue) { c in
                                Button { sort = c } label: { if sort == c { Label(sortLabel(c), systemImage: "checkmark") } else { Text(sortLabel(c)) } }
                            }
                        } label: { Text(sortLabel(sort).uppercased()).lineLimit(1) }
                            .buttonStyle(LibraryChipStyle(active: playlist != nil ? sort != .playOrder : sort != .dateAdded)).accessibilityLabel("Sort").accessibilityIdentifier("browse-sort")
                        Spacer(minLength: 0)
                        Button { model.sync() } label: { Image(systemName: "arrow.triangle.2.circlepath").frame(width: 44, height: 44) }.disabled(model.busy).accessibilityLabel("Sync library")
                    }.frame(height: 44)
                    if tagsOpen {
                        HStack(spacing: 5) {
                            TagMatchSwitch(mode: $tagMatch)
                            Button { categoryMenu = true } label: { Image(systemName: "folder").frame(width: 44, height: 44) }
                                .accessibilityLabel("Browse tag categories").accessibilityIdentifier("browse-tag-categories")
                            ScrollView(.horizontal, showsIndicators: true) {
                                HStack(spacing: 5) {
                                    ForEach(model.browserSnapshot?.tags ?? [], id: \.id) { tag in
                                        Button { if tags.contains(tag.id) { tags.remove(tag.id) } else { tags.insert(tag.id) } } label: {
                                            TagBadge(tag: tag, active: tags.contains(tag.id))
                                                .frame(minHeight: 44).contentShape(Rectangle())
                                        }.buttonStyle(.plain).accessibilityLabel("Filter tag " + tag.name).accessibilityValue(tags.contains(tag.id) ? "Selected" : "Not selected")
                                    }
                                }
                            }.accessibilityLabel("Tags, scroll horizontally")
                            Button("Clear") { tags = [] }.font(Ink.font(10)).frame(minWidth: 44, minHeight: 44).disabled(tags.isEmpty).accessibilityLabel("Clear tag selections")
                        }
                    }
                    if filtersOpen {
                        ScrollView(.horizontal, showsIndicators: true) {
                            HStack(spacing: 6) {
                                Button("ON PHONE") { downloadedOnly.toggle() }.buttonStyle(LibraryChipStyle(active: downloadedOnly))
                                Button(bpmCenter.map { String(format: "BPM %.0f ±6", $0) } ?? "BPM ≈ SELECTED") {
                                    if bpmCenter != nil { bpmCenter = nil } else { bpmCenter = model.browserSnapshot?.tracks.first { $0.id == selectedTrack }?.bpm }
                                }.buttonStyle(LibraryChipStyle(active: bpmCenter != nil)).accessibilityLabel("BPM filter")
                                    .disabled(bpmCenter == nil && model.browserSnapshot?.tracks.first { $0.id == selectedTrack }?.bpm == nil)
                                Menu(energy == 0 ? "ENERGY" : "ENERGY \(energy)") { Button("Any energy") { energy = 0 }; ForEach(1...5, id: \.self) { n in Button("Energy \(n)") { energy = n } } }.buttonStyle(LibraryChipStyle(active: energy > 0))
                                Button("RESET") { tags = []; bpmCenter = nil; energy = 0 }.buttonStyle(LibraryChipStyle()).accessibilityLabel("Reset library filters")
                            }.frame(minHeight: 44)
                        }
                    }
                }
                HStack {
                    Text("\(rows.count) \(rows.count == 1 ? "track" : "tracks") · \(model.browserDownloaded.count) downloaded")
                        .accessibilityIdentifier("browse-count")
                    if followEnabled { Text("Follow " + referenceDecks.map { Ink.deckName($0.index) }.joined(separator: "+")) }
                    if case let .tag(id) = source { Button((model.browserSnapshot?.tags.first { $0.id == id }?.name ?? "Tag") + " ×") { navigate(.collection) }.accessibilityLabel("Clear browsed tag") }
                    Spacer()
                    if filtering || model.busy { ProgressView().controlSize(.small) }
                }.font(Ink.font(11)).foregroundStyle(Ink.muted)
            }.padding(.horizontal, 8).padding(.vertical, 4).background(Ink.panel)
            }
            if empty {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            Text("Get music").font(.title2.bold())
                            Spacer()
                            Button("Close", action: onClose).frame(minHeight: 44).accessibilityIdentifier("browser-close")
                        }
                        Button { desktopSetup = true } label: {
                            Label("Bring your library", systemImage: "desktopcomputer").frame(maxWidth: .infinity, minHeight: 44)
                        }.buttonStyle(.borderedProminent).tint(Ink.accent).foregroundStyle(Ink.base).accessibilityIdentifier("bring-library")
                        Text("Add tracks on desktop, sync your collection or open a private copy.").foregroundStyle(Ink.muted)
                        Button { nearby = true } label: {
                            Label("Scan QR code to link", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity, minHeight: 44)
                        }.buttonStyle(.bordered).accessibilityIdentifier("nearby-open")
                        Text("Borrow tracks from a friend on the same Wi-Fi.").foregroundStyle(Ink.muted)
                    }.padding()
                }
            } else if playlistMenu {
                playlistPicker
            } else if rows.isEmpty && !filtering {
                ContentUnavailableView.search(text: search)
            } else {
                ScrollView { LazyVStack(spacing: 0) { ForEach(rows) { track in
                    // Android Library.kt SwipeToLoad: drag left → A, right → B,
                    // short travel or intentional flick commits on release, no full swipe.
                    SwipeToLoad(
                        loadA: { model.loadTarget = 0; if onLoad(track) { searchFocused = false } },
                        loadB: { model.loadTarget = 1; if onLoad(track) { searchFocused = false } },
                        // #597: a single tap selects; loading is swipe or the long-press menu.
                        tap: {
                            selectedTrack = selectedTrack == track.id ? nil : track.id
                            model.noteFeedbackAction("browse-select", value: Double(track.id))
                        },
                        background: selectedTrack == track.id ? Ink.accent.opacity(0.08) : Ink.base
                    ) {
                        HStack(spacing: 2) {
                            Button {
                                selectedTrack = selectedTrack == track.id ? nil : track.id
                            } label: {
                                Image(systemName: selectedTrack == track.id ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(selectedTrack == track.id ? Ink.accent : Ink.muted)
                                    .frame(width: 44, height: 44)
                            }.buttonStyle(.plain)
                                .accessibilityLabel("Select " + track.title)
                                .accessibilityValue(selectedTrack == track.id ? "Selected" : "Not selected")
                            LibraryRow(track: track, downloaded: model.browserDownloaded.contains(track.id), evidence: followLabels[track.id], selectedTags: tags, matchedDecks: followMatches[track.id] ?? []).environmentObject(model)
                        }
                    }
                    .onAppear {
                        #if DEBUG
                        if let began = model.browserOpenStarted {
                            firstRowTiming = String(format: "nativeTapToRowAppearMs=%.3f rows=%d", (ProcessInfo.processInfo.systemUptime - began) * 1000, rows.count)
                            model.browserOpenStarted = nil
                        }
                        #endif
                    }
                    .padding(.leading, 2).padding(.trailing, 8)
                    .overlay(alignment: .bottom) { Rectangle().fill(Ink.edge).frame(height: 0.5) }
                    .contextMenu { if model.activeMusic == .recipient { Button("Cues & tags") { editingCopy = track } }; if let bpm = track.bpm { Button("Match BPM ±6") { bpmCenter = bpm; filtersOpen = true } }; ForEach(0..<4) { index in Button("Load deck \(Ink.deckName(index))") { if model.load(track, deck: index) { searchFocused = false } } } }
                } }.scrollTargetLayout() }.scrollPosition(id: $topRow, anchor: .top).scrollDismissesKeyboard(.interactively)
                    .overlay(alignment: .topLeading) {
                        BrowserTopPull(changed: onDrawerPull, ended: onDrawerRelease, diagnostic: { panDiagnostic = $0 })
                            .frame(width: 1, height: 1).allowsHitTesting(false)
                    }
                    .accessibilityIdentifier("library-track-list")
                    .accessibilityValue(firstRowTiming + " " + panDiagnostic)
                }
            }
            .background(Ink.base)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardOpen = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardOpen = false }
            .task(id: taskId) {
                if model.startDnB, let tag = model.browserSnapshot?.tags.first(where: { $0.name == "DnB" }) {
                    model.startDnB = false
                    navigate(.tag(tag.id))
                }
                await filter()
            }
            .sheet(isPresented: $model.desktopGuide) { HanzoDesktopGuide() }
            .sheet(item: $editingCopy) { track in
                CopyEditor(track: track, tags: model.browserSnapshot?.tags ?? [], store: model.libraryCopy) { model.musicSnapshot = $0 }
            }
            .sheet(isPresented: $nearby) { NearbyView(scanImmediately: empty) }
            .sheet(isPresented: $ownerOpen) { CopyBrowser(account: .owner, onLoaded: { desktopSetup = false; onClose() }) }
            .sheet(isPresented: $copyOpen) { CopyBrowser(onLoaded: { desktopSetup = false; onClose() }) }
            .sheet(isPresented: $desktopSetup) {
                NavigationStack {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            Text("On desktop, add audio files or import your existing collection. Open Settings → Library → Phone sync and turn it on.")
                            Text("Join the same trusted Wi-Fi, choose your desktop and enter its code. Tap Sync after pairing. Desktop sync traffic is unencrypted.").foregroundStyle(Ink.muted)
                            LANPairing(allowChange: true)
                            Text(model.status).font(.caption)
                            Divider()
                            Button("Sync my cloud library") { setupOwner = true }.sheet(isPresented: $setupOwner) { CopyBrowser(account: .owner, onLoaded: { desktopSetup = false; onClose() }) }
                            Button("Open a private library copy") { setupCopy = true }.sheet(isPresented: $setupCopy) { CopyBrowser(onLoaded: { desktopSetup = false; onClose() }) }.accessibilityIdentifier("open-copy")
                            NavigationLink("Share a tune") { TuneExchange() }.frame(minHeight: 44)
                        }.padding()
                    }.navigationTitle("Bring your library").navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button("Done") { desktopSetup = false } }
                }
            }
            .onAppear {
                guard !restored else { return }
                restored = true
                // Restore through navigate so a playlist opens in Play order, as when picked by hand.
                if let saved = BrowserSource(key: savedSource), saved != source { navigate(saved) }
                followEnabled = savedFollow
            }
            .onChange(of: source) { _, value in if restored { savedSource = value.key } }
            .onChange(of: followEnabled) { _, value in if restored { savedFollow = value } }
            .onChange(of: topRow) { _, id in if let id, !scrollRestorePending { savedTop = source.key + "|" + String(describing: id) } }
            .sheet(isPresented: $categoryMenu) { categoryPicker }
            .onChange(of: model.error) { _, error in
                if error == nil && restoreSearchAfterError {
                    restoreSearchAfterError = false
                    // SwiftUI dismisses the alert asynchronously. A focus write while it is
                    // still the first responder is dropped on regular iPhone16/iOS18.5.
                    searchFocused = false
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(350))
                        guard model.error == nil else { return }
                        searchFocused = true
                    }
                }
            }
        }
        private var categoryPicker: some View {
            NavigationStack {
                List {
                    Button("All tracks") { navigate(.collection); categoryMenu = false }.accessibilityIdentifier("category-all-tracks")
                    ForEach(model.browserSnapshot?.categories ?? [], id: \.id) { category in
                        NavigationLink(category.name) {
                            List((model.browserSnapshot?.tags ?? []).filter { $0.categoryId == category.id }, id: \.id) { tag in
                                Button { navigate(.tag(tag.id)); categoryMenu = false } label: {
                                    HStack { TagBadge(tag: tag, active: tags.contains(tag.id)); Spacer(); Text("\(model.browserSnapshot?.tracks.filter { $0.tagIds.contains(tag.id) }.count ?? 0)").foregroundStyle(Ink.muted) }.frame(minHeight: 44)
                                }.accessibilityIdentifier("category-tag-\(tag.id)")
                            }.navigationTitle(category.name)
                        }.accessibilityIdentifier("tag-category-\(category.id)")
                    }
                }.navigationTitle("Tag categories")
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { categoryMenu = false } } }
            }
        }
        private var playlistPicker: some View {
            VStack(spacing: 0) {
                HStack {
                    Button { playlistMenu = false } label: { Label("Browse", systemImage: "chevron.left") }.frame(minHeight: 44).accessibilityLabel("Back to Browse")
                    Spacer(); Text("PLAYLISTS").font(Ink.font(12, bold: true)); Spacer()
                }.padding(.horizontal, 8)
                TextField("Search playlists", text: $playlistSearch).font(Ink.font(13)).textInputAutocapitalization(.never).autocorrectionDisabled().padding(10).background(Ink.crust).padding(.horizontal, 8)
                List {
                    Button("All tracks") { navigate(.collection); playlistMenu = false }.listRowBackground(Ink.base).accessibilityIdentifier("source-collection")
                    ForEach((model.browserSnapshot?.playlists ?? []).filter { playlistSearch.isEmpty || $0.name.localizedCaseInsensitiveContains(playlistSearch) }.sorted { $0.displayOrder < $1.displayOrder }) { playlist in
                        Button { navigate(.playlist(playlist.id)); playlistMenu = false } label: {
                            // Denser rows with the playlist's own color (#600).
                            HStack(spacing: 8) {
                                RoundedRectangle(cornerRadius: 2).fill(parseHexColor(playlist.color).map { Color(hex: Int($0)) } ?? Ink.edge).frame(width: 4, height: 22)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(playlist.name).lineLimit(1)
                                    if let dates = playlistDates(playlist) { Text(dates).font(Ink.font(10)).foregroundStyle(Ink.muted).lineLimit(1) }
                                }
                                Spacer(minLength: 6)
                                Text("\(playlist.trackIds.count)").foregroundStyle(Ink.muted); Image(systemName: "chevron.right").font(.system(size: 10)).foregroundStyle(Ink.muted)
                            }.font(Ink.font(13)).frame(minHeight: 38)
                        }.listRowBackground(Ink.base).listRowInsets(EdgeInsets(top: 0, leading: 10, bottom: 0, trailing: 12)).accessibilityIdentifier("source-playlist-\(playlist.id)").accessibilityValue("\(playlist.trackIds.count) tracks")
                    }
                }.listStyle(.plain).scrollContentBackground(.hidden)
            }.background(Ink.base)
        }
        /// "2 Nov · upd 6 Nov" (year shown when not this year); nil when the desktop sent no dates.
        private func playlistDates(_ p: Playlist) -> String? {
            func day(_ iso: String?) -> Date? {
                guard let iso else { return nil }
                // Python isoformat: optional microseconds (ISO8601DateFormatter wants none or 3 digits).
                var text = iso.replacingOccurrences(of: #"\.\d+"#, with: "", options: .regularExpression)
                if !(text.hasSuffix("Z") || text.dropFirst(10).contains("+") || text.dropFirst(10).contains("-")) { text += "Z" }
                return ISO8601DateFormatter().date(from: text)
            }
            func text(_ d: Date) -> String {
                let sameYear = Calendar.current.isDate(d, equalTo: Date(), toGranularity: .year)
                return d.formatted(sameYear ? .dateTime.day().month(.abbreviated) : .dateTime.day().month(.abbreviated).year())
            }
            let created = day(p.createdAt), updated = day(p.updatedAt)
            switch (created, updated) {
            case let (c?, u?) where !Calendar.current.isDate(c, inSameDayAs: u): return text(c) + " · upd " + text(u)
            case let (c?, _): return text(c)
            case let (nil, u?): return "upd " + text(u)
            default: return nil
            }
        }
        private func sortLabel(_ c: SortColumn) -> String {
            switch c {
            case .playOrder: return "Order"
            case .dateAdded: return "Added"
            default: return c.rawValue.capitalized
            }
        }
        private func navigate(_ node: BrowserSource) {
            source = node
            selectedTrack = nil
            searchFocused = false
            if case .playlist = node { sort = .playOrder }
            else if sort == .playOrder { sort = .dateAdded }
        }
        private func filter() async {
            guard let snapshot = model.browserSnapshot else { filteredRows = []; return }
            // Workspace already prepared this exact query off the main thread.
            // Reuse it when opening or returning to the unfiltered collection.
            if !initialRows.isEmpty && source == .collection && search.isEmpty && sort == .dateAdded
                && !downloadedOnly && tags.isEmpty && bpmCenter == nil && energy == 0 && !followEnabled {
                filteredRows = nil
                followLabels = [:]
                followMatches = [:]
                filtering = false
                return
            }
            filtering = true
            var q = LibraryQuery()
            q.search = search; q.playlistId = playlist; q.sort = sort; q.descending = sort == .dateAdded
            q.downloadedOnly = downloadedOnly; q.tagIds = tags
            q.bpmCenter = bpmCenter; q.bpmTolerance = 6
            q.energy = energy > 0 ? energy...energy : nil
            let scope = source
            let sourceTag: Int? = { if case let .tag(id) = scope { return id }; return nil }()
            q.tagMatch = tagMatch
            let offline = model.browserDownloaded
            let references = followEnabled ? BrowseFollowPolicy.trackIds(referenceDecks) : []
            let shouldFollow = followEnabled
            let decks = referenceDecks
            let paused = BrowseFollowPolicy.isPracticePause(visibleFollowDecks)
            let query = q
            let result = await Task.detached(priority: .userInitiated) { () -> ([LibraryTrack], [Int: String], [Int: [Int]]) in
                let library = Library(snapshot, downloaded: { offline.contains($0.id) })
                if shouldFollow {
                    var params = snapshot.performance.follow
                    params.sharedMatchBonus = paused ? 2 : 0
                    let ranked = library.follow(references, params: params, within: query)
                    let matches = Dictionary(uniqueKeysWithValues: ranked.map { row in
                        let ids = Set(row.referenceMatches.map(\.referenceId))
                        return (row.id, decks.filter { $0.trackId.map(ids.contains) ?? false }.map(\.index))
                    })
                    return (ranked.map(\.track).filter { sourceTag.map($0.tagIds.contains) ?? true }, Dictionary(uniqueKeysWithValues: ranked.map { ($0.id, $0.label) }), matches)
                }
                let request = BrowserQueryRequest(query: query, downloadedIds: offline, referenceId: nil,
                    sourceIsContainer: scope.isContainer, sourceTagId: sourceTag)
                let plain = request.evaluate(snapshot)
                return (plain.rows, plain.followLabels, [:])
            }.value
            guard !Task.isCancelled else { return }
            filteredRows = result.0; followLabels = result.1; followMatches = result.2; filtering = false
            if scrollRestorePending && restored && (source.key == savedSource || BrowserSource(key: savedSource) == nil) {
                scrollRestorePending = false
                let parts = savedTop.split(separator: "|", maxSplits: 1).map(String.init)
                if parts.count == 2, parts[0] == source.key, let row = result.0.first(where: { String(describing: $0.id) == parts[1] }) {
                    topRow = row.id
                }
            }
        }
    }

    private struct LibraryChipStyle: ButtonStyle {
        var active = false
        func makeBody(configuration: Configuration) -> some View {
            configuration.label.font(Ink.font(10, bold: true)).lineLimit(1).padding(.horizontal, 8).frame(height: 28)
                .foregroundStyle(active ? Ink.accent : Ink.muted)
                .background(active || configuration.isPressed ? Ink.accent.opacity(0.13) : Ink.crust, in: Capsule())
                .overlay(Capsule().stroke(active ? Ink.accent : Ink.muted.opacity(0.65), lineWidth: 1))
                .frame(minHeight: 44).contentShape(Rectangle())
        }
    }

    private struct LibraryRow: View {
        @EnvironmentObject var model: AppModel
        let track: LibraryTrack
        let downloaded: Bool
        let evidence: String?
        let selectedTags: Set<Int>
        let matchedDecks: [Int]
        @State private var waveform: PreviewWaveform?
        @State private var previewChecked = false
        var body: some View {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .top, spacing: 10) {
                    VStack(spacing: 2) {
                        Text(track.bpm.map { String(format: "%.1f", $0) } ?? "--").foregroundStyle(Ink.decks[1])
                        Text(track.keyOpenKey ?? "--").foregroundStyle(Ink.play)
                    }.font(Ink.font(12, bold: true)).frame(width: 48)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(track.title).font(Ink.font(13, bold: true)).foregroundStyle(Ink.text).lineLimit(1)
                        Text(track.artist?.isEmpty == false ? track.artist! : "Unknown artist").font(Ink.font(11)).foregroundStyle(Ink.muted).lineLimit(1)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    HStack(spacing: 2) { ForEach(matchedDecks, id: \.self) { deck in Text(Ink.deckName(deck)).font(Ink.font(9, bold: true)).foregroundStyle(Ink.decks[deck]) } }
                    if !downloaded {
                        if model.decks.contains(where: { $0.pendingTrack?.id == track.id }) {
                            ProgressView().controlSize(.small).tint(Ink.accent).accessibilityLabel("Downloading")
                        } else {
                            Image(systemName: "arrow.down.circle").font(.system(size: 15))
                                .foregroundStyle(Ink.muted).accessibilityLabel("Download required")
                        }
                    }
                }
                HStack(spacing: 6) {
                    if let waveform, !waveform.peaks.isEmpty {
                        LibraryPreviewWave(waveform: waveform, track: track, styleJSON: model.browserSnapshot?.settings["manadj.waveformStyles"]?.json, revision: model.libraryVersion)
                            .accessibilityIdentifier("library-row-preview-\(track.id)")
                    } else {
                        Text(model.activeMusic != nil ? (downloaded ? "ON PHONE" : "LOAD TO SAVE") : track.previewRev == nil ? "No preview on desktop" : (previewChecked ? "Preview unavailable locally" : "Loading preview…"))
                            .font(Ink.font(8)).foregroundStyle(Ink.muted)
                            .frame(width: 110, height: 19)
                            .accessibilityIdentifier("library-row-preview-status-\(track.id)")
                    }
                    TrackTagRail(track: track, allTags: model.browserSnapshot?.tags ?? [], selected: selectedTags)
                    Spacer(minLength: 0)
                    Text(track.durationSecs.map(Ink.clock) ?? "--:--").font(Ink.font(9)).foregroundStyle(Ink.muted)
                }
                if let evidence, evidence != "Compatible" { Text(evidence).font(Ink.font(10)).foregroundStyle(Ink.accent) }
            }.padding(.vertical, 2).frame(minHeight: 44)
            .task(id: "\(track.id)-\(track.previewRev ?? "none")-\(model.libraryVersion)") { previewChecked = false; waveform = await model.preview(track); previewChecked = true }
        }
    }

    private enum BrowserSource: Equatable, Sendable {
        case root, collection, playlists, playlist(Int), tags, category(Int), tag(Int)
        var isContainer: Bool {
            switch self { case .root, .playlists, .tags, .category: return true; default: return false }
        }
        init?(key: String) {
            let parts = key.split(separator: "-", maxSplits: 1).map(String.init)
            switch (parts.first ?? "", parts.count > 1 ? Int(parts[1]) : nil) {
            case ("root", nil): self = .root
            case ("collection", nil): self = .collection
            case ("playlists", nil): self = .playlists
            case ("tags", nil): self = .tags
            case ("playlist", let id?): self = .playlist(id)
            case ("category", let id?): self = .category(id)
            case ("tag", let id?): self = .tag(id)
            default: return nil
            }
        }
        var key: String {
            switch self {
            case .root: return "root"
            case .collection: return "collection"
            case .playlists: return "playlists"
            case let .playlist(id): return "playlist-\(id)"
            case .tags: return "tags"
            case let .category(id): return "category-\(id)"
            case let .tag(id): return "tag-\(id)"
            }
        }
    }

private struct TagBadge: View {
    let tag: LibraryTag
    var active: Bool
    private var selectedText: Color {
        guard let value = parseHexColor(tag.color) else { return .black }
        let r = Double((value >> 16) & 255) / 255, g = Double((value >> 8) & 255) / 255, b = Double(value & 255) / 255
        return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.52 ? .black : .white
    }
    private var color: Color {
        guard let value = parseHexColor(tag.color) else { return Ink.accent }
        return Color(red: Double((value >> 16) & 255) / 255, green: Double((value >> 8) & 255) / 255, blue: Double(value & 255) / 255)
    }
    var body: some View {
        Text(tag.name).font(Ink.font(9, bold: active)).lineLimit(1)
            .foregroundStyle(active ? selectedText : color.opacity(0.9))
            .padding(.horizontal, 4).padding(.vertical, 2)
            .background(active ? color : color.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(color.opacity(active ? 1 : 0.35), lineWidth: 0.5))
    }
}

private struct TagMatchSwitch: View {
    @Binding var mode: TagMatch
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    var body: some View {
        Button { withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) { mode = mode == .any ? .all : .any } } label: {
            ZStack(alignment: mode == .any ? .leading : .trailing) {
                Capsule().fill(Ink.crust)
                lens.frame(width: 43, height: 26).padding(2)
                HStack(spacing: 0) { Text("ANY").frame(maxWidth: .infinity); Text("ALL").frame(maxWidth: .infinity) }
                    .font(Ink.font(10, bold: true)).foregroundStyle(Ink.text)
            }.frame(width: 92, height: 30).overlay(Capsule().stroke(Ink.edge))
                .frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel("Tag matching").accessibilityValue(mode == .any ? "Any selected tag" : "All selected tags")
            .accessibilityHint("Double tap to switch matching mode").accessibilityIdentifier("tag-match-mode")
    }
    @ViewBuilder private var lens: some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *), !reduceTransparency {
            Capsule().fill(Ink.accent.opacity(0.18)).glassEffect(.regular.tint(Ink.accent.opacity(0.2)).interactive(), in: Capsule())
        } else { Capsule().fill(Ink.accent.opacity(reduceTransparency ? 0.7 : 0.35)) }
        #else
        Capsule().fill(Ink.accent.opacity(reduceTransparency ? 0.7 : 0.35))
        #endif
    }
}

private struct TrackTagRail: View {
    let track: LibraryTrack
    let allTags: [LibraryTag]
    let selected: Set<Int>
    @State private var expanded = false
    private var tags: [LibraryTag] {
        let values = track.tagIds.compactMap { id in allTags.first { $0.id == id } }
        return values.enumerated().sorted {
            let a = selected.contains($0.element.id), b = selected.contains($1.element.id)
            return a == b ? $0.offset < $1.offset : a
        }.map(\.element)
    }
    var body: some View {
        GeometryReader { geometry in
            // Reserve measured scaled line heights so tags never spill into another row.
            let visible = visibleTags(width: geometry.size.width)
            let hidden = tags.count - visible.count
            HStack(alignment: .top, spacing: 3) {
                VStack(alignment: .leading, spacing: 1) {
                    ForEach(Array(lines(visible, width: max(0, geometry.size.width - (hidden > 0 ? disclosureWidth + 3 : 0))).enumerated()), id: \.offset) { _, row in
                        HStack(spacing: 3) { ForEach(row, id: \.id) { tag in TagBadge(tag: tag, active: selected.contains(tag.id)) } }
                    }
                }
                if hidden > 0 { Button("+\(hidden)") { expanded = true }.font(Ink.font(9)).frame(width: disclosureWidth, height: 44).offset(y: min(0, (railHeight - 44) / 2)).accessibilityLabel("Show all \(tags.count) tags").accessibilityIdentifier("track-tags-\(track.id)") }
            }
        }.frame(minWidth: 0, maxWidth: .infinity).frame(height: railHeight)
            .sheet(isPresented: $expanded) {
                NavigationStack { List(tags, id: \.id) { tag in TagBadge(tag: tag, active: selected.contains(tag.id)).frame(minHeight: 32) }
                    .navigationTitle("Track tags").toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { expanded = false } } } }
                    .presentationDetents([.medium, .large])
            }
    }
    private var railHeight: CGFloat {
        let base = UIFont(name: "UbuntuMono-Regular", size: 9) ?? .monospacedSystemFont(ofSize: 9, weight: .regular)
        let font = UIFontMetrics(forTextStyle: .body).scaledFont(for: base)
        return 2 * ceil(font.lineHeight + 4) + 1
    }
    private var disclosureWidth: CGFloat {
        let base = UIFont(name: "UbuntuMono-Regular", size: 9) ?? .monospacedSystemFont(ofSize: 9, weight: .regular)
        let font = UIFontMetrics(forTextStyle: .body).scaledFont(for: base)
        return max(44, ceil(("+\(tags.count)" as NSString).size(withAttributes: [.font: font]).width) + 8)
    }
    private func width(_ tag: LibraryTag) -> CGFloat {
        let name = selected.contains(tag.id) ? "UbuntuMono-Bold" : "UbuntuMono-Regular"
        let base = UIFont(name: name, size: 9) ?? UIFont.monospacedSystemFont(ofSize: 9, weight: .regular)
        let font = UIFontMetrics(forTextStyle: .body).scaledFont(for: base)
        return ceil((tag.name as NSString).size(withAttributes: [.font: font]).width) + 8
    }
    private func lines(_ values: [LibraryTag], width limit: CGFloat) -> [[LibraryTag]] {
        var result: [[LibraryTag]] = [[]]; var used: CGFloat = 0
        for tag in values {
            let size = width(tag)
            if !result[result.count - 1].isEmpty && used + 3 + size > limit { result.append([]); used = 0 }
            result[result.count - 1].append(tag); used += (used == 0 ? 0 : 3) + size
        }
        return result
    }
    private func visibleTags(width available: CGFloat) -> [LibraryTag] {
        if lines(tags, width: available).count <= 2 && tags.allSatisfy({ width($0) <= available }) { return tags }
        var result: [LibraryTag] = []
        for tag in tags {
            guard width(tag) <= max(0, available - disclosureWidth - 3), lines(result + [tag], width: max(0, available - disclosureWidth - 3)).count <= 2 else { break }
            result.append(tag)
        }
        return result
    }
}

/// A chat exchange. No account, library, clipboard read or upload required.
struct TuneExchange: View {
    @Environment(\.dismiss) private var dismiss
    @State private var link = ""
    @State private var note = ""
    @State private var feedback = ""

    private var track: String? {
        let value = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.contains(where: { $0.isWhitespace }),
              let url = URL(string: value), url.scheme?.lowercased() == "https",
              let host = url.host, host.contains("."), url.user == nil, url.password == nil,
              !url.path.isEmpty, url.path != "/" else { return nil }
        return value
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Text("One tune each.").font(.largeTitle.bold())
                    Text("Which drum & bass tune would get you straight back on the dance floor? Send it to a friend and ask for one back.")
                    TextField("Paste a public track link", text: $link)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityIdentifier("yavers-link")
                    if !link.isEmpty && track == nil {
                        Text("Use a full https:// link to a track.").foregroundStyle(Ink.warning)
                    }
                    TextField("What should I listen for? Try a timestamp.", text: $note, axis: .vertical)
                    if let track {
                        let message = ["My DnB pick", track, note.trimmingCharacters(in: .whitespacesAndNewlines), "Your turn. What would you play next?"].filter { !$0.isEmpty }.joined(separator: "\n")
                        Text(message).font(.callout).textSelection(.enabled)
                            .padding().frame(maxWidth: .infinity, alignment: .leading).background(Ink.panel)
                        ShareLink(item: message) {
                            Label("Share my pick", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 44)
                        }.buttonStyle(.borderedProminent).tint(Ink.accent).foregroundStyle(Ink.base)
                        .accessibilityIdentifier("yavers-share")
                    }
                    Divider()
                    Text("Tell DJ REROLL").font(.title2.bold())
                    Text("What would make you send a second tune? Choose Murt’s chat to share just this note.")
                    TextField("Your feedback", text: $feedback, axis: .vertical)
                        .accessibilityIdentifier("yavers-note")
                    ShareLink(item: feedback.trimmingCharacters(in: .whitespacesAndNewlines)) {
                        Label("Tell DJ REROLL", systemImage: "bubble.left").frame(minHeight: 44)
                    }.disabled(feedback.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("yavers-tell")
                }.textFieldStyle(.roundedBorder).padding()
            }.scrollDismissesKeyboard(.interactively)
            .navigationTitle("Share a tune").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
        }
    }
}
