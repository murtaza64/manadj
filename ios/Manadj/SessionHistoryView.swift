import SwiftUI
import ManadjCore

struct SessionHistoryView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let archive: SessionArchive
    @State private var page = 0
    @State private var local = [JournalSession]()
    @State private var desktop = [SessionHeader]()
    @State private var saved = [SavedBlend]()
    @State private var loading = false
    @State private var message: String?
    @State private var review: Review?
    @State private var request: Task<Void,Never>?
    @State private var generation = UUID()

    private struct Review: Identifiable {
        let id = UUID()
        let doc: ReplayDocument
        let timeline: MixTimeline
        var edit: TransitionEdit?
    }
    var body: some View {
        NavigationStack {
            List {
                Picker("History", selection: $page) {
                    Text("iPhone").tag(0)
                    Text("Desktop").tag(1)
                    Text("Saved").tag(2)
                }.pickerStyle(.segmented).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
                if loading { ProgressView("Loading history…") }
                if let message { Text(message).foregroundStyle(Ink.warning).font(.callout) }
                if page == 0 {
                    if let error = model.historyError { Text(error).foregroundStyle(Ink.warning) }
                    if local.first?.endedAt == nil && !local.isEmpty {
                        Button("Finish current session") {
                            model.audio?.splitHistory()
                            Task {
                                try? await Task.sleep(for: .milliseconds(350))
                                await refresh()
                            }
                        }.disabled(model.decks.contains { $0.engine.playing || $0.engine.preview })
                    }
                    if local.isEmpty && !loading {
                        ContentUnavailableView("Play your first set", systemImage: "waveform",
                            description: Text("History starts when a track is audible. Deck moves and track references stay on this iPhone. Keep the audio downloaded for replay."))
                    }
                    ForEach(local, id: \.uuid) { row in
                        Button {
                            open { try await Task.detached { try ReplayDocument.local(row) }.value }
                        } label: {
                            rowLabel(row.startedAt.formatted(date: .abbreviated, time: .shortened),
                                row.incomplete ? "Recovered · incomplete" : row.endedAt.map { clock($0.timeIntervalSince(row.startedAt)) } ?? "In progress · review saved portion")
                        }.accessibilityIdentifier("local-session")
                    }
                    Section {
                        Text("A session closes after ten quiet minutes. Pull down to refresh. A replay uses cached tracks and leaves the live decks loaded.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                } else if page == 1 {
                    if model.syncConnection == nil {
                        ContentUnavailableView("Pair your desktop", systemImage: "desktopcomputer",
                            description: Text("Open the computer tab in the mixer and enter the desktop’s Phone sync code."))
                    } else if desktop.isEmpty && !loading && message == nil {
                        Text("No sessions on this desktop.")
                    }
                    ForEach(desktop) { row in
                        Button {
                            guard let connection = model.syncConnection else { return }
                            open { try await archive.desktop(row, connection) }
                        } label: {
                            rowLabel(row.date?.formatted() ?? row.started_at,
                                "\(row.origin ?? "Desktop") · \(row.ended_at == nil ? "In progress" : "\(row.take_count ?? 0) takes")")
                        }
                    }
                    Text("Opening a session fetches its event log. Play downloads missing tracks from the paired desktop. Your phone library stays unchanged.").font(.footnote).foregroundStyle(.secondary)
                } else {
                    if saved.isEmpty && !loading {
                        ContentUnavailableView("No saved transitions", systemImage: "slider.horizontal.3",
                            description: Text("Open a session and choose a detected handover, or mark a blend yourself."))
                    }
                    ForEach(saved) { item in
                        Button { open(edit: item.edit) { item.document } } label: {
                            rowLabel(item.edit.name, "\(item.document.title) · \(clock(item.edit.end - item.edit.start))")
                        }
                    }
                }
            }.navigationTitle("Sessions")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
                .task(id: page) { await refresh() }
                .refreshable { await refresh() }
                .onDisappear { request?.cancel() }
                .sheet(item: $review, onDismiss: { Task { await refresh() } }) { item in
                    SessionReview(doc: item.doc, timeline: item.timeline, archive: archive, edit: item.edit)
                }
        }.tint(Ink.accent)
    }
    private func rowLabel(_ title: String, _ caption: String) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 5) {
                Text(title).font(.headline).foregroundStyle(.primary)
                Text(caption).font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption)
        }.contentShape(Rectangle())
    }
    private func clock(_ secs: Double) -> String { Ink.clock(max(0, secs)) }
    private func refresh() async {
        request?.cancel()
        let id = UUID()
        generation = id
        message = nil
        loading = true
        defer { if id == generation { loading = false } }
        do {
            switch page {
            case 0:
                if let journal = model.historyJournal {
                    local = await journal.all().reversed()
                    if await journal.isReadOnly { message = "Local storage limit reached. Recording has stopped." }
                    if await !journal.damagedSessionIDs.isEmpty { message = "Some damaged session logs could not be opened." }
                }
            case 1:
                desktop = []
                guard let connection = model.syncConnection else { return }
                desktop = (try? await archive.headers(connection, cached: true)) ?? []
                let rows = try await archive.headers(connection)
                if generation == id { desktop = rows }
            default:
                saved = try await archive.saved()
            }
        } catch {
            if generation == id && !Task.isCancelled { message = error.localizedDescription }
        }
    }
    private func open(edit: TransitionEdit? = nil, read: @escaping @MainActor () async throws -> ReplayDocument) {
        request?.cancel()
        let id = UUID()
        generation = id
        loading = true
        message = nil
        request = Task {
            defer { if generation == id { loading = false } }
            do {
                let doc = try await read()
                let timeline = try await Task.detached { try doc.timeline() }.value
                guard !Task.isCancelled, generation == id else { return }
                review = Review(doc: doc, timeline: timeline, edit: edit)
            } catch {
                if !Task.isCancelled { message = error.localizedDescription }
            }
        }
    }
}

struct SessionReview: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    let doc: ReplayDocument
    let timeline: MixTimeline
    let archive: SessionArchive
    @StateObject private var player = SessionPlayer()
    @State private var draft: TransitionEdit?
    @State private var editedTimeline: MixTimeline?
    @State private var notice: String?
    @State private var lane = "fader"
    @State private var side = 0
    @State private var amount = 0.5
    @State private var updating = false
    @State private var original = false
    @State private var revision = 0
    @State private var existing: Bool

    init(doc: ReplayDocument, timeline: MixTimeline, archive: SessionArchive, edit: TransitionEdit?) {
        self.doc = doc
        self.timeline = timeline
        self.archive = archive
        _draft = State(initialValue: edit)
        _existing = State(initialValue: edit != nil)
    }
    private var lower: Double { draft?.start ?? 0 }
    private var upper: Double { draft?.end ?? timeline.duration }
    private var playingTimeline: MixTimeline { original ? timeline : editedTimeline ?? timeline }
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(doc.title).font(.subheadline).foregroundStyle(.secondary)
                    if doc.incomplete { Text("Recovered log · playback ends at the last saved event.").foregroundStyle(Ink.warning) }
                    if timeline.approximate { Text("Scratch landings and full mixes are used where individual movements or stems are unavailable.").font(.footnote) }
                    overview
                    HStack {
                        Button {
                            if player.running { player.pause() }
                            else {
                                if player.position >= upper || player.position < lower { player.position = lower }
                                player.play(doc, timeline: playingTimeline, end: upper, model: model, archive: archive)
                            }
                        } label: {
                            Label(player.running ? "Pause" : "Play", systemImage: player.running ? "pause.fill" : "play.fill")
                        }.buttonStyle(.borderedProminent).disabled(updating || upper <= lower).accessibilityIdentifier("session-play")
                        if player.buffering { ProgressView() }
                        Spacer()
                        Text("\(Ink.clock(player.position)) / \(Ink.clock(upper))").monospacedDigit()
                    }
                    if let reason = player.problem { Text(reason).foregroundStyle(Ink.warning) }
                    if let notice { Text(notice).foregroundStyle(Ink.accent) }
                    if let edit = draft { editor(edit) } else { handovers }
                }.padding()
            }
            .navigationTitle(draft == nil ? "Replay" : "Transition")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(draft != nil && !existing ? "Session" : "Close") {
                        player.pause()
                        if draft != nil && !existing { draft = nil; notice = nil; original = false }
                        else { dismiss() }
                    }
                }
            }
        }
        .onAppear { player.position = draft?.start ?? timeline.spans.first?.start ?? 0 }
        .onDisappear { player.pause() }
        .onChange(of: phase) { _, phase in if phase != .active { player.pause() } }
        .task(id: draft == nil ? -1 : revision) {
            editedTimeline = nil
            guard let edit = draft, !edit.moves.isEmpty else { updating = false; return }
            updating = true
            do {
                let rebuilt = try await Task.detached { try doc.timeline(edit: edit) }.value
                if !Task.isCancelled { editedTimeline = rebuilt }
            } catch { notice = error.localizedDescription }
            if !Task.isCancelled { updating = false }
        }
    }
    private var overview: some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                VStack { ForEach(MixEvent.labels, id: \.self) { Text($0).font(.caption.bold()).frame(height: 21) } }
                GeometryReader { geo in
                    let length = max(timeline.duration, 0.01)
                    let width = geo.size.width
                    ZStack(alignment: .leading) {
                        Canvas { ctx, size in
                            let h = size.height / 4
                            for span in timeline.spans {
                                let rect = CGRect(x: width * span.start / length, y: h * CGFloat(span.deck) + 3,
                                    width: max(1, width * (span.end - span.start) / length), height: h - 6)
                                ctx.fill(Path(roundedRect: rect, cornerRadius: 3), with: .color(Ink.decks[span.deck].opacity(0.84)))
                            }
                            if let draft {
                                let box = CGRect(x: width * draft.start / length, y: 0, width: width * (draft.end - draft.start) / length, height: size.height)
                                ctx.stroke(Path(box), with: .color(.white), lineWidth: 1.5)
                            }
                        }
                        Rectangle().fill(.white).frame(width: 2).offset(x: width * player.position / length)
                    }.contentShape(Rectangle()).gesture(DragGesture(minimumDistance: 0).onChanged { drag in
                        seek(length * drag.location.x / max(1, width))
                    })
                }
            }.frame(height: 108).padding(8).background(Ink.panel, in: RoundedRectangle(cornerRadius: 12))
            Slider(value: Binding(get: { min(upper,max(lower,player.position)) }, set: { seek($0) }), in: lower...max(lower+0.001,upper))
                .accessibilityLabel("Replay position")
            let decks = playingTimeline.cursor(player.position).0.decks
            ForEach(0..<4, id: \.self) { i in
                if let track = decks[i].track {
                    HStack {
                        Text(MixEvent.labels[i]).bold().foregroundStyle(Ink.decks[i])
                        Text(decks[i].title ?? doc.assets[track]?.title ?? "Track \(track)").lineLimit(1)
                        Spacer()
                        Text(Ink.clock(decks[i].head(player.position))).monospacedDigit()
                    }.font(.caption)
                }
            }
        }
    }
    private func seek(_ time: Double) { player.pause(); player.position = min(upper, max(lower,time)) }
    private var handovers: some View {
        VStack(alignment: .leading, spacing: 10) {
            Divider()
            HStack {
                Text("Handovers").font(.headline)
                Spacer()
                Button("Mark blend") {
                    let t = player.position
                    let decks = timeline.spans.filter { $0.start <= t && $0.end >= t }
                    let outgoing = decks.first?.deck ?? 0
                    let incoming = decks.dropFirst().first?.deck ?? (outgoing == 0 ? 1 : 0)
                    begin("New blend", max(0, t - 10), min(timeline.duration, t + 20), outgoing, incoming)
                }.disabled(timeline.duration <= 0)
            }
            if timeline.blends.isEmpty { Text("No sustained handover detected. Scrub to a blend and mark it manually.").foregroundStyle(.secondary) }
            ForEach(timeline.blends) { blend in
                Button {
                    begin(blend.name, max(0,blend.start - 4), min(timeline.duration,blend.end + 4), blend.outgoing.deck, blend.incoming.deck)
                } label: {
                    HStack {
                        VStack(alignment: .leading) {
                            Text(blend.name).multilineTextAlignment(.leading)
                            Text("\(Ink.clock(blend.start)) · \(String(format: "%.1f",blend.end - blend.start))s overlap").font(.caption)
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                    }.padding().background(Ink.panel, in: RoundedRectangle(cornerRadius: 12))
                }.accessibilityIdentifier("review-handover")
            }
        }
    }
    private func begin(_ name: String, _ start: Double, _ end: Double, _ a: Int, _ b: Int) {
        player.pause()
        player.position = start
        draft = TransitionEdit(source: doc.source, name: name, start: start, end: end, outDeck: a, inDeck: b)
        notice = nil
        side = 0
        original = false
        revision += 1
    }
    private func editor(_ edit: TransitionEdit) -> some View {
        let i = side == 0 ? edit.outDeck : edit.inDeck
        let channel = MixEvent.labels[i]
        return VStack(alignment: .leading, spacing: 12) {
            TextField("Transition name", text: Binding(get: { draft?.name ?? "" }, set: { draft?.name = $0 })).textFieldStyle(.roundedBorder)
            Text("In  \(Ink.clock(edit.start))   ·   Out  \(Ink.clock(edit.end))").monospacedDigit()
            Slider(value: Binding(get: { lower }, set: { value in
                player.pause(); draft?.start = value; player.position = value; revision += 1
            }), in: 0...max(0.001, edit.end - 0.1)).accessibilityLabel("Transition start")
            Slider(value: Binding(get: { upper }, set: { value in
                player.pause(); draft?.end = value; player.position = lower; revision += 1
            }), in: min(edit.start + 0.1,timeline.duration)...timeline.duration).accessibilityLabel("Transition end")
            Picker("Deck", selection: $side) {
                Text("Out · \(MixEvent.labels[edit.outDeck])").tag(0)
                Text("In · \(MixEvent.labels[edit.inDeck])").tag(1)
            }.pickerStyle(.segmented)
            Picker("Control", selection: $lane) {
                Text("Fader").tag("fader")
                Text("Low").tag("eqLow")
                Text("Mid").tag("eqMid")
                Text("High").tag("eqHigh")
            }.pickerStyle(.segmented)
            HStack {
                Slider(value: $amount, in: 0...1).accessibilityLabel("Control value")
                Text("\(Int((amount * 100).rounded()))%").monospacedDigit()
            }
            Text("Set a value at the playhead to replace this control’s recorded moves in the selection. Other controls keep their original moves.")
                .font(.footnote).foregroundStyle(.secondary)
            HStack {
                Button("Set at playhead") {
                    player.pause()
                    draft?.moves.removeAll { $0.channel == channel && $0.control == lane && abs($0.t - player.position) < 0.01 }
                    draft?.moves.append(MixEvent(t: player.position, kind: "control", channel: channel, control: lane, value: amount))
                    original = false; revision += 1
                }.buttonStyle(.bordered).disabled(player.position >= upper)
                Button("Restore lane") {
                    player.pause()
                    draft?.moves.removeAll { $0.channel == channel && $0.control == lane }
                    revision += 1
                }
            }
            ForEach(edit.moves.indices, id: \.self) { k in
                let point = edit.moves[k]
                if point.control == lane && point.channel == channel {
                    Button("\(String(format: "%.2fs", point.t)) · \(Int((point.value ?? 0)*100))%") { seek(point.t); amount = point.value ?? 0 }
                }
            }
            Toggle("Audition original", isOn: $original).onChange(of: original) { _,_ in seek(lower) }
            Button(existing ? "Update transition" : "Save transition") {
                player.pause()
                Task {
                    do { try await archive.save(edit, document: doc); notice = "Saved on this iPhone"; existing = true }
                    catch { notice = error.localizedDescription }
                }
            }.buttonStyle(.borderedProminent).disabled(edit.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }
}
