import SwiftUI
import AVFoundation
import AVKit
import UniformTypeIdentifiers
import CEngine
import ManadjCore

@main struct ManadjApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase
    var body: some Scene {
        WindowGroup {
            Group {
                #if DEBUG
                if ProcessInfo.processInfo.arguments.contains("--cloud-sync-ui-fixture") { SettingsView() }
                else if ProcessInfo.processInfo.arguments.contains("--local-live-ui-fixture") { LocalLiveView() }
                else { WorkspaceView() }
                #else
                WorkspaceView()
                #endif
            }.environmentObject(model)
                .onAppear { model.syncWake.setActive(scenePhase == .active) }
                .onChange(of: scenePhase) { _, phase in
                    model.syncWake.setActive(phase == .active)
                    if phase != .active { model.stopCloudSyncForBackground() }
                }
                .font(Ink.font()).foregroundStyle(Ink.text)
                .tint(Ink.accent).preferredColorScheme(.dark)
        }
    }
}

/// Android STANDARD structure, native SwiftUI/UIKit controls. Runtime parity remains under review.
struct WorkspaceView: View {
    @EnvironmentObject var model: AppModel
    @StateObject private var feedback = LiveFeedbackSession()
    @State private var outputRoute = AVAudioSession.sharedInstance().currentRoute
    @State private var browsing = false
    @State private var preparedBrowser: (version: Int, rows: [LibraryTrack])?
    #if DEBUG
    @State private var browseActionCount = 0
    #endif
    @State private var browserDrag: CGFloat = 0
    @State private var browserHandleDiagnostic = "not started"
    @State private var feedbackRequested = false
    @State private var feedbackTargets: [FeedbackTarget] = []
    @State private var keyboardOpen = false
    @State private var settings = false
    @State private var files = false
    @State private var fileTarget = 0
    @State private var pitch: Int?
    @State private var xf = true
    @State private var timingOpen = false
    @State private var fx = false
    @State private var effect = 0
    @State private var fxTarget = 0
    @State private var fxBeatIndex = 3
    @State private var saved = false
    @State private var yavers = false
    @State private var privateCopy = MusicAccount.preview && (!UserDefaults.standard.bool(forKey: "hanzo-enrolled") || ProcessInfo.processInfo.arguments.contains("--preview-recipient"))
    @State private var showInvitation = true

    private let fxBeats = [0.0625, 0.125, 0.25, 0.5, 1.0, 2.0, 4.0, 8.0]
    @State private var fxDepth = -0.5
    @State private var selected = 0
    @State private var sessionsOpen = false
    @AppStorage("hanzo.tour.complete.v1") private var tourDone = false
    @State private var showDesktop = false
    @State private var notice: String?
    var body: some View {
        GeometryReader { geometry in
            let landscape = geometry.size.width > geometry.size.height
            Group { if landscape { landscapeBody } else { portraitBody } }
                .background(Ink.base)
                .overlayPreferenceValue(KnobReadouts.self) { items in
                    GeometryReader { proxy in
                        let spots = KnobReadouts.positions(items, in: proxy)
                        ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                            item.content.position(spots[index]).transition(.opacity)
                        }
                    }.allowsHitTesting(false).accessibilityHidden(true)
                        .animation(.easeOut(duration: 0.12), value: items.map(\.id))
                }
                .overlay(alignment: .top) {
                    if let issue = model.historyError { Text(issue).font(Ink.font(11)).padding(8).background(Ink.crust).padding(.top, 50).onTapGesture { model.historyError = nil } }
                    if model.activeMusic == .recipient && !tourDone && !keyboardOpen && !settings && !feedback.active {
                        HanzoCoach(browsing: browsing, desktop: { showDesktop = true }, skip: { tourDone = true })
                            .padding(.horizontal, 8).padding(.top, landscape ? 0 : 43)
                    }
                }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardOpen = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardOpen = false }
        .fileImporter(isPresented: $files, allowedContentTypes: [.audio]) { result in
            switch result {
            case .success(let url): model.importFile(url, deck: fileTarget)
            case .failure(let error): model.error = error.localizedDescription
            }
        }
        .sheet(isPresented: $sessionsOpen) {
            SessionHistoryView(archive: model.sessionArchive).environmentObject(model)
        }
        .sheet(isPresented: $showDesktop) { HanzoDesktopGuide() }
        .sheet(isPresented: $saved) { SettingsView().environmentObject(model) }
        .fullScreenCover(isPresented: $privateCopy, onDismiss: { showInvitation = false }) {
            CopyBrowser(welcome: showInvitation) {
                if ProcessInfo.processInfo.arguments.contains("--hanzo-fixture") { tourDone = false }
                if MusicAccount.preview { UserDefaults.standard.set(true, forKey: "hanzo-enrolled") }
                browsing = false
            }
        }
        .sheet(isPresented: $model.musicLogin) {
            if let account = model.activeMusic {
                MusicLogin(account: account, complete: model.resumeMusic)
            }
        }
        .sheet(isPresented: $yavers) { TuneExchange() }
        .onOpenURL { url in
            if url.absoluteString == "earth.murtaza.manadj.ios://copy" || (MusicAccount.preview && url.absoluteString == "earth.murtaza.manadj.preview://copy") { showInvitation = true; privateCopy = true }
            if url.absoluteString == "earth.murtaza.manadj.ios://yavers" { yavers = true }
        }
        .alert("manaDJ", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
            Button("OK", role: .cancel) { model.error = nil }
        } message: { Text(model.error ?? "") }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)) { _ in outputRoute = AVAudioSession.sharedInstance().currentRoute; model.applyTiming() }
        .onChange(of: browsing) { old, value in
            #if DEBUG
            print("BROWSE_STATE actionCount=\(browseActionCount) old=\(old) new=\(value) uptime=\(ProcessInfo.processInfo.systemUptime)")
            #endif
            model.noteFeedbackAction(value ? "browser-open" : "browser-close")
        }
        .onChange(of: settings) { _, value in model.noteFeedbackAction(value ? "settings-open" : "settings-close") }
        .task(id: model.libraryVersion) {
            guard let snapshot = model.snapshot else { preparedBrowser = nil; return }
            let version = model.libraryVersion
            let rows = await Task.detached(priority: .userInitiated) {
                Self.defaultBrowserRows(snapshot)
            }.value
            guard !Task.isCancelled else { return }
            preparedBrowser = (version, rows)
        }
        .onPreferenceChange(FeedbackTargetPreference.self) { feedbackTargets = $0 }
        .feedbackReporter(model: model, session: feedback, browsing: browsing, settings: settings, requested: $feedbackRequested, targets: feedbackTargets,
                          autoPresent: ProcessInfo.processInfo.arguments.contains("--feedback-ui-fixture"))
    }
    private var portraitBody: some View {
        GeometryReader { geometry in
            // Keep a real bottom gutter even on runtimes that let a bottom
            // button's background extend through the home-indicator safe area.
            let availableHeight = geometry.size.height - 24
            let compact = availableHeight < 860
            let gap: CGFloat = compact ? 3 : 8
            let infoHeight: CGFloat = compact ? 36 : 44
            let mixerFloor: CGFloat = 272
            // Reserve the full mixer, overview and safe-area-contained transport
            // before allocating flexible loop/jump spacing on shorter phones.
            let deckHeight: CGFloat = compact ? min(316, max(284, availableHeight - infoHeight - 36 - gap * 5 - mixerFloor - 103)) : 360
            // Budget real row heights rather than letting the deck's minimum
            // overflow the viewport. Only waveform height yields on standard phones.
            let waveHeight: CGFloat = compact ? (availableHeight >= 720 ? 103 : max(36, min(103, availableHeight - infoHeight - deckHeight - 36 - gap * 5 - mixerFloor))) : 135
            VStack(spacing: gap) {
                HStack(spacing: 10) { deckInfo(0); deckInfo(1) }.frame(height: browsing && keyboardOpen ? 36 : infoHeight)
                if !(browsing && keyboardOpen) { VStack(spacing: 3) { detailWave(0); detailWave(1) }.frame(height: waveHeight).fixedSize(horizontal: false, vertical: true).layoutPriority(1) }
                // The drawer slides over Perform, revealing it as the user pulls down.
                VStack(spacing: gap) {
                    mixer.frame(maxHeight: .infinity)
                    HStack(spacing: 6) { minimap(0); browseKey.frame(width: 84); minimap(1) }.frame(height: compact ? 36 : 44)
                    HStack(alignment: .top, spacing: 14) { deckControls(0, compact: compact); deckControls(1, compact: compact) }.frame(height: deckHeight)
                }
                .frame(height: browsing && keyboardOpen ? max(0, availableHeight - 36 - gap) : nil)
                .allowsHitTesting(!browsing && !settings)
                .accessibilityHidden(browsing || settings)
                .overlay(alignment: .bottom) {
                    ZStack(alignment: .bottom) {
                        if browsing {
                            VStack(spacing: 0) {
                                if !keyboardOpen { Capsule().fill(Ink.muted.opacity(0.7)).frame(width: 40, height: 4).frame(maxWidth: .infinity).frame(height: 24).contentShape(Rectangle())
                                    .overlay {
                                        BrowserHandlePan(changed: { distance in
                                            var transaction = Transaction(); transaction.disablesAnimations = true
                                            withTransaction(transaction) { browserDrag = distance }
                                        }, ended: { distance, velocity in
                                            let close = shouldCloseBrowser(distance: distance, velocity: velocity)
                                            withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) { browsing = !close; browserDrag = 0 }
                                        }, diagnostic: { browserHandleDiagnostic = $0 })
                                    }
                                    .accessibilityValue(browserHandleDiagnostic)
                                    .accessibilityIdentifier("browser-drag-handle")
                                    .accessibilityLabel("Close browser drag handle") }
                                if feedback.active { LiveFeedbackToolbar(session: feedback, model: model).frame(maxWidth: 300) }
                                library
                                HStack(spacing: 12) { transport(0, browser: true); transport(1, browser: true) }.frame(height: 44).padding(.horizontal, 6).background(Ink.panel)
                            }.background(Ink.base).clipped().geometryGroup().offset(y: browserDrag).transition(.move(edge: .bottom))
                                .accessibilityElement(children: .contain).accessibilityIdentifier("browser-drawer")
                        }
                        if settings {
                            VStack(spacing: 0) {
                                HStack { Text("SETTINGS").font(Ink.font(14, bold: true)); Spacer(); Button("CLOSE") { settings = false }.buttonStyle(PerformanceKeyStyle()).frame(width: 75, height: 38) }
                                if feedback.active { LiveFeedbackToolbar(session: feedback, model: model).frame(maxWidth: 300) }
                                SettingsView()
                            }.background(Ink.base).transition(.move(edge: .bottom))
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                    .clipped()
                }
            }.frame(height: availableHeight, alignment: .top).padding(.horizontal, 8).padding(.bottom, 24)
            .animation(.spring(response: 0.3, dampingFraction: 0.9), value: browsing)
            .onChange(of: browsing) { _, _ in browserDrag = 0 }
            .animation(.easeOut(duration: 0.24), value: settings)
        }
    }
    private func shouldCloseBrowser(distance: CGFloat, velocity: CGFloat) -> Bool {
        // Project a short release coast, rather than making nearby native
        // velocity samples on either side of one cutoff behave differently.
        distance > 180 || (distance > 60 && distance + max(0, velocity) * 0.2 > 180)
    }
    private var feedbackButton: some View {
        Button { feedbackRequested = true } label: {
            Image(systemName: "bubble.left.and.text.bubble.right")
                .font(.system(size: 13, weight: .medium)).frame(maxWidth: .infinity, minHeight: 28)
        }.buttonStyle(.plain).foregroundStyle(Ink.accent)
            .accessibilityLabel("Feedback").accessibilityIdentifier("feedback-open")
            .feedbackTarget("Feedback button")
    }
    private var landscapeBody: some View {
        GeometryReader { geometry in
            HStack(spacing: 10) {
                VStack(spacing: 4) { deckInfo(0).frame(height: 36); minimap(0).frame(height: 30); deckControls(0, compact: true) }.frame(width: geometry.size.width * 0.28)
                VStack(spacing: 4) {
                    HStack(spacing: 3) { detailWave(0, vertical: true); detailWave(1, vertical: true) }.frame(maxHeight: .infinity)
                    mixer
                    browseKey.frame(height: 36)
                }
                VStack(spacing: 4) { deckInfo(1).frame(height: 36); minimap(1).frame(height: 30); deckControls(1, compact: true) }.frame(width: geometry.size.width * 0.28)
            }.padding(.horizontal, 8)
            .overlay(alignment: .leading) {
                if browsing { VStack { if feedback.active { LiveFeedbackToolbar(session: feedback, model: model).frame(maxWidth: 300) }; library; browseKey.frame(height: 36) }.frame(width: geometry.size.width * 0.6).background(Ink.base) }
                if settings { VStack { Button("CLOSE SETTINGS") { settings = false }; if feedback.active { LiveFeedbackToolbar(session: feedback, model: model).frame(maxWidth: 300) }; SettingsView() }.frame(width: geometry.size.width * 0.6).background(Ink.base) }
            }
        }
    }
    private func deckInfo(_ index: Int) -> some View {
        let deck = model.decks[index]
        return HStack(spacing: 6) {
            Rectangle().fill(Ink.decks[index].opacity(selected == index ? 1 : 0.3)).frame(width: 4)
            VStack(alignment: .leading, spacing: 2) {
                Text("\(Ink.deckName(index))  \(deck.duration > 0 ? deck.title : "LOAD A TRACK")").font(Ink.font(14, bold: true)).foregroundStyle(Ink.decks[index]).lineLimit(1)
                HStack(spacing: 2) {
                    Text(deck.duration > 0 ? deck.artist : "local file").lineLimit(1)
                    Spacer(minLength: 0)
                    DeckTimeReadout(clock: model.positionReadouts[index], duration: deck.duration, playing: deck.engine.playing)
                }.font(Ink.font(10)).foregroundStyle(Ink.muted)
            }
        }.contentShape(Rectangle()).onTapGesture { selected = index; model.loadTarget = index }
        .contextMenu { Button("Import audio from Files") { fileTarget = index; files = true } }
        .accessibilityElement(children: .ignore)
        .accessibilityIdentifier("deck-\(index)-info")
        .accessibilityLabel("Select \(Ink.deckName(index))")
        .accessibilityValue(deck.duration > 0 ? "\(deck.title), \(deck.artist)" : "No track loaded")
        .feedbackTarget("Deck \(Ink.deckName(index)) track info")
        .accessibilityAddTraits(.isButton)
    }
    private func detailWave(_ index: Int, vertical: Bool = false) -> some View {
        let deck = model.decks[index]
        return PerformanceWave(index: index, vertical: vertical)
            .overlay {
                if let pending = deck.pendingTrack {
                    let action = model.downloaded.contains(pending.id) ? "Loading" : "Downloading"
                    HStack(spacing: 5) {
                        ProgressView().controlSize(.small).tint(Ink.decks[index])
                        Text(action + " · " + pending.title).font(Ink.font(11, bold: true)).lineLimit(1)
                    }.padding(6).background(Ink.crust.opacity(0.94), in: Capsule())
                        .allowsHitTesting(false)
                } else if deck.duration == 0 { Text("\(Ink.deckName(index)) · no track").font(Ink.font(11)).foregroundStyle(Ink.muted) }
                else if let notice = deck.waveformNotice { Text(notice).font(Ink.font(9)).foregroundStyle(Ink.muted).padding(4) } }
            .accessibilityLabel("\(Ink.deckName(index)) detail wave").feedbackTarget("Deck \(Ink.deckName(index)) waveform")
    }
    private func minimap(_ index: Int) -> some View {
        PerformanceWave(index: index, overview: true).feedbackTarget("Deck \(Ink.deckName(index)) overview")
    }

    private var browseKey: some View {
        Button("BROWSE") {

            #if DEBUG
            browseActionCount += 1
            print("BROWSE_ACTION begin count=\(browseActionCount) browsing=\(browsing) settings=\(settings) uptime=\(ProcessInfo.processInfo.systemUptime)")
            if !browsing { model.browserOpenStarted = ProcessInfo.processInfo.systemUptime }
            #endif
            withAnimation { settings = false; browsing.toggle() }
            #if DEBUG
            print("BROWSE_ACTION end count=\(browseActionCount) browsing=\(browsing) settings=\(settings) uptime=\(ProcessInfo.processInfo.systemUptime)")
            #endif
        }
        #if DEBUG
        .accessibilityValue("actions=\(browseActionCount);browsing=\(browsing);settings=\(settings)")
        #endif
        .accessibilityIdentifier("browser-open").buttonStyle(PerformanceKeyStyle(color: Ink.warning, active: browsing)).feedbackTarget("Browse library")
    }
    private var initialBrowserRows: [LibraryTrack] {
        if let preparedBrowser, preparedBrowser.version == model.libraryVersion { return preparedBrowser.rows }
        return []
    }
    private nonisolated static func defaultBrowserRows(_ snapshot: Snapshot) -> [LibraryTrack] {
        var query = LibraryQuery()
        query.sort = .dateAdded
        query.descending = true
        return Library(snapshot).query(query)
    }
    private var library: some View {
        LibraryBrowser(onExchange: { yavers = true }, onClose: { withAnimation { browsing = false } }, onDrawerPull: { distance in
            var transaction = Transaction(); transaction.disablesAnimations = true
            withTransaction(transaction) { browserDrag = distance }
        }, onDrawerRelease: { distance, velocity in
            let close = shouldCloseBrowser(distance: distance, velocity: velocity)
            withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) { browsing = !close; browserDrag = 0 }
        }, onLoad: { track in
            let accepted = model.load(track, deck: model.loadTarget)
            if accepted { withAnimation { browsing = false } }
            return accepted
        }, visibleDeckIndices: [0, 1], initialRows: initialBrowserRows) // Both current portrait and landscape workspaces render A/B only.
    }
    private var centerModePicker: some View {
        HStack(spacing: 0) {
            ForEach(["FX", "FEEDBACK", "AUDIO", "SYNC"], id: \.self) { tab in
                let selected = feedback.contextual == tab || (tab == "AUDIO" && feedback.contextual == "OUTPUT")
                Button {
                    if tab == "FEEDBACK" { feedback.open() }
                    else { feedback.contextual = tab == "AUDIO" ? "OUTPUT" : tab }
                } label: {
                    Image(systemName: tab == "FX" ? "sparkles" : tab == "FEEDBACK" ? "bubble.left.and.text.bubble.right" : tab == "AUDIO" ? outputSymbol : "desktopcomputer")
                        .font(.system(size: 15)).frame(maxWidth: .infinity, minHeight: 44)
                        .background(selected ? Ink.panel : Color.clear,
                                    in: UnevenRoundedRectangle(topLeadingRadius: 12, topTrailingRadius: 12))
                        .overlay(alignment: .top) {
                            if selected { Capsule().fill(Ink.accent).frame(width: 22, height: 3) }
                        }
                }.buttonStyle(.plain).contentShape(Rectangle())
                    .foregroundStyle(selected ? Ink.accent : Ink.muted)
                    .accessibilityLabel(tab == "FEEDBACK" ? "Feedback" : tab.capitalized)
                    .accessibilityIdentifier(tab == "FEEDBACK" ? "feedback-open" : "center-tab-" + tab.lowercased())
                    .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }.frame(height: 44)
    }
    private var mixer: some View {
        HStack(spacing: 0) {
            knobColumn(0).frame(width: 48)
            channel(0).frame(width: 42)
            VStack(spacing: 4) {
                HStack(spacing: 5) {
                    HStack(spacing: 0) {
                        Button("QUANT") { quantization.wrappedValue.toggle() }
                            .buttonStyle(PerformanceKeyStyle(active: model.quantize))
                            .accessibilityValue(model.quantize ? "On" : "Off").feedbackTarget("Quantize")
                        Button { timingOpen = true } label: {
                            // Heard delay at a glance (#600); the popover still adjusts it.
                            if model.heardTiming {
                                Text("\(Int(model.delayMS))ms").font(Ink.font(10, bold: true)).lineLimit(1).minimumScaleFactor(0.6)
                            } else {
                                Image(systemName: "slider.horizontal.3").font(.system(size: 15))
                            }
                        }.buttonStyle(PerformanceKeyStyle(active: timingOpen)).frame(width: model.heardTiming ? 52 : 44)
                            .accessibilityLabel("Quantize settings").accessibilityValue(model.heardTiming ? "Heard delay \(Int(model.delayMS)) milliseconds" : "Heard timing off").accessibilityIdentifier("quantize-settings")
                            .popover(isPresented: $timingOpen) { timingSettings }
                    }.overlay(Capsule().stroke(Ink.edge, lineWidth: 1).allowsHitTesting(false))
                    Button("XF") { xf.toggle(); if !xf { model.crossfade = 0; model.set(MDJCrossfade, 0, 0) } }.buttonStyle(PerformanceKeyStyle(active: xf)).frame(width: 44)
                    Button { model.waveTouchLock.toggle() } label: { Image(systemName: model.waveTouchLock ? "lock.fill" : "lock.open") }.buttonStyle(PerformanceKeyStyle(active: model.waveTouchLock)).frame(width: 44)
                        .accessibilityLabel("Lock playing waveform touch").accessibilityIdentifier("wave-touch-lock").accessibilityValue(model.waveTouchLock ? "Locked while playing" : "Unlocked")
                }.frame(height: 44)
                HStack(spacing: 0) {
                    Button { sessionsOpen = true } label: { Image(systemName: "clock.arrow.circlepath") }
                        .buttonStyle(MixerGlassButton()).accessibilityLabel("Sessions")
                    Button { withAnimation { browsing = false; settings.toggle() } } label: { Image(systemName: "gearshape") }
                        .buttonStyle(MixerGlassButton()).accessibilityLabel("Settings").feedbackTarget("Settings")
                    Button { model.toggleRecording() } label: { Image(systemName: model.recording ? "stop.fill" : "record.circle") }
                        .buttonStyle(MixerGlassButton(recording: model.recording))
                        .accessibilityLabel(model.recording ? "Stop master recording" : "Record master").feedbackTarget("Master recording")
                    Button { saved = true } label: { Image(systemName: "waveform.path") }
                        .buttonStyle(MixerGlassButton()).accessibilityLabel("Saved recordings").accessibilityValue("\(model.recordings.count)")
                }.frame(height: 44).accessibilityIdentifier("compact-session-recording-row")
                Spacer(minLength: 0)
                VStack(spacing: 0) {
                    centerModePicker
                    contextPanel.frame(height: 80).background(Ink.panel)
                }
                .background(Ink.crust, in: RoundedRectangle(cornerRadius: 12))
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Ink.edge, lineWidth: 1).allowsHitTesting(false))
                if xf { PerformanceFader(value: Binding(get: { (model.crossfade + 1) / 2 }, set: { model.crossfade = $0 * 2 - 1; model.set(MDJCrossfade, 0, model.crossfade) }), color: Ink.accent, vertical: false, label: "Crossfader").frame(height: 40).feedbackTarget("Crossfader") }
            }.padding(.horizontal, 3)
            channel(1).frame(width: 42)
            knobColumn(1).frame(width: 48)
        }
    }
    @ViewBuilder private var contextPanel: some View {
        if feedback.contextual == "SYNC" {
            LANPairing().accessibilityElement(children: .contain).accessibilityIdentifier("center-sync-panel")
        } else if feedback.contextual == "FEEDBACK" {
            LiveFeedbackToolbar(session: feedback, model: model)
        } else if feedback.contextual == "OUTPUT" {
            outputContext
        } else { fxCard }
    }
    private func knobColumn(_ index: Int) -> some View {
        VStack(spacing: 0) {
            PerformanceKnob(label: "TRIM", color: Ink.muted, value: value(index, MDJTrim, Double(model.decks[index].engine.trim))).feedbackTarget("Deck \(Ink.deckName(index)) trim")
            ForEach(0..<3, id: \.self) { i in
                PerformanceKnob(label: ["HI", "MID", "LOW"][i], color: Ink.bands[2 - i], value: Binding(get: {
                    let eq = model.decks[index].engine.eq
                    return Double(i == 0 ? eq.2 : i == 1 ? eq.1 : eq.0)
                }, set: { model.set(MDJEq, index, $0, slot: 2 - i) }), eqKillToggle: true).feedbackTarget("Deck \(Ink.deckName(index)) \(["HI", "MID", "LOW"][i]) EQ")
            }
            PerformanceKnob(label: "FILTER", color: Ink.muted, value: Binding(get: { Double(model.decks[index].engine.filter) }, set: { model.filter(index, position: $0) }), range: -1...1, neutral: 0).feedbackTarget("Deck \(Ink.deckName(index)) filter")
        }
    }
    private func channel(_ index: Int) -> some View {
        VStack(spacing: 2) {
            PerformanceFader(value: value(index, MDJFader, Double(model.decks[index].engine.fader)), color: Ink.decks[index], label: "\(Ink.deckName(index)) channel fader").feedbackTarget("Deck \(Ink.deckName(index)) volume fader")
            Button { model.set(MDJPfl, index, model.decks[index].engine.pfl ? 0 : 1) } label: { Image(systemName: "headphones") }.buttonStyle(PerformanceKeyStyle(color: Ink.decks[index], active: model.decks[index].engine.pfl)).frame(height: 30).accessibilityLabel("\(Ink.deckName(index)) headphone cue").feedbackTarget("Deck \(Ink.deckName(index)) headphone cue")
        }
    }
    /// Recording belongs in the shared center panel, between channel faders.
    private var recordingBar: some View {
        HStack(spacing: 4) {
            Spacer(minLength: 0)
            Button { model.toggleRecording() } label: {
                HStack(spacing: 4) {
                    Image(systemName: model.recording ? "stop.fill" : "record.circle")
                    Text(model.recording ? "STOP" : "REC")
                }
            }.buttonStyle(PerformanceKeyStyle(color: model.recording ? Ink.danger : Ink.text, active: model.recording)).frame(width: 70)
                .accessibilityLabel(model.recording ? "Stop master recording" : "Record master")
            Button { saved = true } label: {
                HStack(spacing: 3) { Image(systemName: "waveform.path"); Text("\(model.recordings.count)") }
            }.buttonStyle(PerformanceKeyStyle(color: Ink.muted)).frame(width: 52)
                .accessibilityLabel("Saved recordings")
            Spacer(minLength: 0)
        }
    }
    private var outputDescription: String { outputRoute.outputs.map(\.portName).joined(separator: ", ") }
    private var outputSymbol: String {
        guard let output = outputRoute.outputs.first else { return "speaker.slash" }
        switch output.portType {
        case .builtInSpeaker: return "iphone.gen3.radiowaves.left.and.right"
        case .headphones: return "headphones"
        case .bluetoothA2DP, .bluetoothHFP, .bluetoothLE: return "antenna.radiowaves.left.and.right"
        case .usbAudio, .lineOut, .HDMI: return "cable.connector"
        default: return "speaker.wave.2"
        }
    }
    private var outputContext: some View {
        HStack(spacing: 5) {
            NativeRoutePicker().frame(width: 44, height: 44).accessibilityLabel("Choose system audio output")
            VStack(alignment: .leading, spacing: 3) {
                Text(outputDescription.isEmpty ? "No output route" : outputDescription)
                    .font(Ink.font(12, bold: true)).lineLimit(1).truncationMode(.middle)
                Toggle("Split mono", isOn: $model.splitOutput)
                    .onChange(of: model.splitOutput) { _, on in
                        model.noteFeedbackAction("split-mono", value: on ? 1 : 0)
                        model.audio?.splitOutput(on)
                    }.accessibilityHint("Use a DJ splitter cable. Left is master, right is cue.")
                Text(model.splitOutput ? "L master / R cue" : "DJ splitter for cue")
                    .foregroundStyle(Ink.muted)
            }.font(Ink.font(11)).lineLimit(1).minimumScaleFactor(0.75)
        }.padding(.horizontal, 6).frame(maxWidth: .infinity).frame(height: 80)
            .background(Ink.panel, in: RoundedRectangle(cornerRadius: 10))
            .accessibilityElement(children: .contain).accessibilityIdentifier("center-output-panel")
    }
    private var quantization: Binding<Bool> {
        Binding(get: { model.quantize }, set: { enabled in
            model.quantize = enabled
            model.applyTiming()
        })
    }
    private var timingSettings: some View {
        VStack(alignment: .leading, spacing: 12) {
            Toggle("Snap to beat", isOn: quantization).accessibilityIdentifier("quantize-toggle")
            Toggle("Heard timing", isOn: Binding(get: { model.heardTiming }, set: {
                model.heardTiming = $0
                model.applyTiming()
            })).accessibilityIdentifier("heard-toggle")
            if model.heardTiming {
                Text(outputDescription).font(.caption).lineLimit(1)
                Stepper("\(Int(model.delayMS)) ms", value: Binding(get: { model.delayMS }, set: { model.calibrate($0) }), in: 0...2000, step: 5)
                Slider(value: Binding(get: { model.delayMS }, set: { model.calibrate($0) }), in: 0...2000, step: 5)
                    .accessibilityLabel("Output delay")
                Button("Use device estimate") { model.calibrate(nil) }.disabled(model.customDelay == nil)
            }
            Text(model.heardTiming ? "Time hot cues, loops and launches to the audio you hear. Delay adjustments are saved for this output." : "Snap cue points and loops to the beat grid. Enable Heard timing to compensate for output delay.")
                .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Button("Done") { timingOpen = false }.buttonStyle(.borderedProminent)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }.padding().frame(width: 268).presentationCompactAdaptation(.popover)
    }
    private var fxCard: some View {
        VStack(spacing: 2) {
            HStack(spacing: 2) {
                Button(["ECHO", "LOW CUT", "REVERB", "FLANGER", "TRANS", "ROLL"][effect]) { effect = (effect + 1) % 6; updateFX() }.buttonStyle(PerformanceKeyStyle(color: Ink.warning))
                Button(["→ A", "→ B", "→ C", "→ D", "MASTER"][fxTarget]) { fxTarget = fxTarget == 0 ? 1 : fxTarget == 1 ? 4 : 0; updateFX() }.buttonStyle(PerformanceKeyStyle(color: fxTarget < 4 ? Ink.decks[fxTarget] : Ink.accent))
            }.frame(height: 32)
            HStack(spacing: 2) {
                Button(["1/16", "1/8", "1/4", "1/2", "1", "2", "4", "8"][fxBeatIndex] + " BT") { fxBeatIndex = (fxBeatIndex + 1) % fxBeats.count; updateFX() }.buttonStyle(PerformanceKeyStyle(color: Ink.warning))
                PerformanceKnob(label: "DEPTH", color: Ink.muted, value: $fxDepth, range: -1...1, neutral: 0).feedbackTarget("Beat FX depth").frame(width: 34).onChange(of: fxDepth) { _, _ in updateFX() }
                Button(fx ? "ON" : "OFF") { fx.toggle(); updateFX() }.buttonStyle(PerformanceKeyStyle(color: Ink.warning, active: fx)).frame(width: 44)
            }.frame(height: 40)
        }.padding(3)
    }
    private func updateFX() { model.noteFeedbackAction("beat-fx", value: fxDepth, slot: effect); model.noteFeedbackAction("beat-fx-enabled", value: fx ? 1 : 0, slot: fxTarget); model.noteFeedbackAction("beat-fx-beats", value: fxBeats[fxBeatIndex]); model.audio?.beatFX(effect: effect, target: fxTarget, on: fx, depth: fxDepth, beats: fxBeats[fxBeatIndex]) }
    private func value(_ index: Int, _ op: MDJOp, _ current: Double) -> Binding<Double> { Binding(get: { current }, set: { model.set(op, index, $0) }) }
    private func transport(_ index: Int, browser: Bool = false) -> some View {
        let state = model.decks[index].engine
        return HStack(spacing: browser ? 4 : 0) {
            if browser { Text(Ink.deckName(index)).font(Ink.font(10, bold: true)).foregroundStyle(Ink.decks[index]).frame(width: 12) }
            HoldControl(title: "CUE", color: Ink.warning, active: state.preview && state.previewSlot == 8, enabled: state.ready, rounded: true, bare: false, compact: browser, down: { model.set(MDJCueDown, index, 0) }, up: { model.set(MDJCueUp, index, 0) }, canLatch: { let live = model.audio?.state(index); return live?.preview == true && live?.previewSlot == 8 }, latch: { model.set(MDJPlay, index, 0) }).accessibilityIdentifier("deck-\(index)-cue-hold").feedbackTarget("Deck \(Ink.deckName(index)) cue")
            Button { model.play(index) } label: { Label(state.playing ? "PAUSE" : "PLAY", systemImage: state.playing ? "pause.fill" : "play.fill") }.buttonStyle(BrowserAwareTransportStyle(compact: browser, active: state.playing)).disabled(!state.ready).accessibilityLabel("\(Ink.deckName(index)) play pause").feedbackTarget("Deck \(Ink.deckName(index)) play pause")
        }
    }
    private func deckControls(_ index: Int, compact: Bool) -> some View {
        PerformanceDeckControls(index: index, pitch: Binding(get: { pitch == index }, set: { pitch = $0 ? index : nil }), compact: compact, onTransport: { AnyView(transport(index)) })
    }
}

private struct NativeRoutePicker: UIViewRepresentable {
    func makeUIView(context: Context) -> AVRoutePickerView { let view = AVRoutePickerView(); view.tintColor = .white; return view }
    func updateUIView(_ view: AVRoutePickerView, context: Context) {}
}

private struct MixerGlassButton: ButtonStyle {
    var recording = false
    func makeBody(configuration: Configuration) -> some View {
        // Size the visible glass independently of the tap target.
        face(configuration.label.font(.system(size: 16, weight: .medium))
            .foregroundStyle(recording ? Ink.danger : Ink.text).frame(width: 36, height: 36))
            .scaleEffect(configuration.isPressed ? 0.93 : 1)
            .frame(maxWidth: 48, minHeight: 44).contentShape(Rectangle())
    }
    @ViewBuilder private func face<V: View>(_ view: V) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            view.glassEffect(.regular.tint(recording ? Ink.danger.opacity(0.3) : nil).interactive(), in: Circle())
        } else { view.background(Ink.panel, in: Circle()) }
        #else
        view.background(Ink.panel, in: Circle())
        #endif
    }
}

/// Only this small text observes the 10Hz position clock, not the mixer tree.
struct DeckTimeReadout: View {
    @ObservedObject var clock: DeckPositionReadout
    var duration: Double
    var playing: Bool
    var precise = false
    var body: some View {
        Text(precise ? String(format: "%.2fs", clock.position)
             : "\(Ink.clock(clock.position)) -\(Ink.clock(max(0, duration - clock.position)))")
            .foregroundStyle(playing ? Ink.play : Ink.text).lineLimit(1)
    }
}
