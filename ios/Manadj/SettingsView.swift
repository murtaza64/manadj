import SwiftUI
import Darwin

struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    @State private var forgetConfirmation = false
    @State private var bulkConfirmation = false
    @State private var usb = false
    @State private var liveConfirmation = false
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Group {
                    HStack {
                        Link("Privacy Policy", destination: URL(string: "https://manadj.murtaza.earth/ios/privacy.html")!)
                            .frame(maxWidth: .infinity, minHeight: 44)
                        Link("Support", destination: URL(string: "https://manadj.murtaza.earth/ios/support.html")!)
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    Divider().overlay(Ink.edge)
                    SectionLabel(title: "DESKTOP · PHONE SYNC")
                }
                Text("On your computer, enable Settings → Library → Phone sync. Choose its name and enter the pairing code. Both devices must be on the same trusted Wi-Fi.").font(Ink.font(14)).foregroundStyle(Ink.muted)
                LANPairing(allowChange: true)
                CloudSyncPanel(controller: model.cloudSync, tracks: model.snapshot?.tracks ?? [], importConfiguration: model.configureCloudSync)
                Text(model.status).font(Ink.font(12)).foregroundStyle(Ink.muted)
                Text("LAN sync uses the desktop's HTTP listener. Audio, library data and pairing credentials are not encrypted in transit on that connection. Use a trusted private network.").font(Ink.font(11)).foregroundStyle(Ink.warning)
                if let progress = model.syncProgress {
                    VStack(alignment: .leading, spacing: 6) {
                        if progress.phase == .audio {
                            if progress.total > 0 { ProgressView(value: Double(progress.completed), total: Double(progress.total)).accessibilityLabel("Audio files ready") }
                            Text("Audio: \(progress.completed) of \(progress.total) files ready").accessibilityIdentifier("sync-audio-progress")
                            Text("Completed files, not bytes. Already cached files count as ready.")
                        } else if progress.phase == .details {
                            if progress.total > 0 { ProgressView(value: Double(progress.completed), total: Double(progress.total)).accessibilityLabel("Full waveforms ready") }
                            Text("Full waveforms: \(progress.completed) of \(progress.total) ready").accessibilityIdentifier("sync-detail-progress")
                        } else { Text(progress.phase == .library ? "Fetching library…" : "Caching browser previews…") }
                        Text("Screen stays awake during foreground sync. Keep manaDJ open; locking or leaving the app may interrupt it. Retry keeps complete cached files.")
                    }.font(Ink.font(11)).foregroundStyle(Ink.muted)
                }
                if model.snapshot?.schemaStale == true { Text("This desktop snapshot is older than the current sync schema. Update manaDJ desktop and sync again.").font(Ink.font(12)).foregroundStyle(Ink.warning) }
                Button("SYNC + ALL AUDIO") { bulkConfirmation = true }.buttonStyle(FlatButtonStyle()).disabled(model.busy || model.pairedOrigin == nil)
                Text("Normal sync caches the library, browser previews and full waveforms. Audio downloads when loaded. All audio can use substantial storage. This slice does not automatically remove old revisions.").font(Ink.font(11)).foregroundStyle(Ink.muted)
                if model.pairedOrigin != nil { Button("FORGET DESKTOP") { forgetConfirmation = true }.buttonStyle(FlatButtonStyle(color: Ink.danger)).disabled(model.busy) }
                Group {
                Divider().overlay(Ink.edge)
                Button("LISTEN TO LOCAL LIVE · PROTOTYPE") { liveConfirmation = true }.buttonStyle(FlatButtonStyle()).disabled(model.busy || model.pairedOrigin == nil || model.recording)
                Text("Desktop: turn on LOCAL LIVE. Replaces this phone's playback; audio downloads first. Trusted LAN only. Sampled-state timing is experimental.").font(Ink.font(11)).foregroundStyle(Ink.warning)
                Divider().overlay(Ink.edge)
                Button("REKORDBOX USB IMPORT") { usb = true }.buttonStyle(FlatButtonStyle())
                Divider().overlay(Ink.edge)
                SectionLabel(title: "AUDIO OUTPUT")
                Toggle("Split mono: left master / right cue", isOn: $model.splitOutput).onChange(of: model.splitOutput) { _, on in model.noteFeedbackAction("split-mono", value: on ? 1 : 0); model.audio?.splitOutput(on) }
                Text("Stereo is master only. Split mono requires a DJ splitter cable. Separate four-channel USB routing is not implemented in this slice.").font(Ink.font(11)).foregroundStyle(Ink.muted)
                HStack {
                    Text("CUE").font(Ink.font(11))
                    Slider(value: $model.cueMix, in: 0...1).onChange(of: model.cueMix) { _, value in model.set(MDJCueMix, 0, value) }.accessibilityLabel("Headphone cue and master blend")
                    Text("MASTER").font(Ink.font(11))
                }
                Text("Route changes and interruptions stop playback and invalidate an active recording. Resume manually. Real device latency, Bluetooth behavior and headphone routing still need Apple-device testing.").font(Ink.font(11)).foregroundStyle(Ink.warning)
                Divider().overlay(Ink.edge)
                SectionLabel(title: "SAVED MASTER RECORDINGS")
                if model.recordings.isEmpty { Text("No finalized recordings yet. REC captures the stereo master, not the microphone.").font(Ink.font(12)).foregroundStyle(Ink.muted) }
                ForEach(model.recordings, id: \.self) { url in
                    HStack {
                        Text(url.lastPathComponent).font(Ink.font(12)).lineLimit(2)
                        Spacer()
                        ShareLink(item: url) { Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44) }.accessibilityLabel("Share \(url.lastPathComponent)")
                    }
                }
                Divider().overlay(Ink.edge)
                SectionLabel(title: "IMPLEMENTATION STATUS")
                Text("Native SwiftUI interface · AVFoundation audio output and file decoding · shared C++ DSP engine · Swift library and Follow ranking. This is implementation work, not a verified release.").font(Ink.font(12)).foregroundStyle(Ink.muted)
                Text("Still missing: desktop write-back, saved imports browser, phase alignment when joining mid-play, scratch gestures, stems, guided tap calibration, full detail-waveform editing and four-channel output. Read the Android coverage map in ios/FEATURE_COVERAGE.md.").font(Ink.font(12)).foregroundStyle(Ink.warning)
                }
            }.padding(16)
        }.background(Ink.base)
        .confirmationDialog("Replace phone playback with your paired desktop?", isPresented: $liveConfirmation) {
            Button("Listen to local live") { model.startLocalLive() }
        } message: { Text("All phone decks pause. No control is sent back to the laptop. Stop leaves phone decks paused.") }
        .fullScreenCover(isPresented: $model.liveListening) { LocalLiveView().environmentObject(model) }
        .sheet(isPresented: $usb) { USBImportView().environmentObject(model) }
        .confirmationDialog("Forget this desktop on this iPhone?", isPresented: $forgetConfirmation) {
            Button("Forget desktop", role: .destructive) { model.forgetDesktop() }
        } message: { Text("Downloaded tracks remain offline. Remove this iPhone in desktop settings to revoke its token there too.") }
        .confirmationDialog("Download the whole library?", isPresented: $bulkConfirmation) {
            Button("Sync and download all audio") { model.sync(allAudio: true) }
        } message: { Text("This can take time and use substantial device storage. Existing cached tracks will be kept.") }
    }
}
import CEngine

/// Resolve the advertised host name, never persist a DHCP address or broadcast a code.
@MainActor
private final class DesktopBrowser: NSObject, ObservableObject, @preconcurrency NetServiceBrowserDelegate, @preconcurrency NetServiceDelegate {
    @Published var choices = [String: URL]()
    @Published var hint = "Finding desktops…"
    private var browser = NetServiceBrowser()
    private var timeout: Task<Void, Never>?
    private var services = [String: NetService]()
    func start() {
        stop()
        hint = "Searching…"
        timeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(6))
            guard !Task.isCancelled, let self, self.hint == "Searching…" else { return }
            self.hint = "No desktop"
        }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--performance-ui-fixture") { return }
        #endif
        browser = NetServiceBrowser()
        browser.delegate = self
        browser.searchForServices(ofType: "_manadj._tcp.", inDomain: "local.")
    }
    func stop() {
        timeout?.cancel()
        browser.delegate = nil
        browser.stop()
        for service in services.values { service.delegate = nil; service.stop() }
        services.removeAll()
        choices.removeAll()
    }
    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        services[service.name] = service
        service.delegate = self
        service.resolve(withTimeout: 6)
    }
    func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        services.removeValue(forKey: service.name)?.stop()
        choices.removeValue(forKey: service.name)
    }
    func netServiceBrowser(_ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
        hint = "Check LAN access"
    }
    // A legacy numeric origin can be labeled from an exact service match.
    // Never migrate credentials or change the connection on discovery alone.
    func matchingHostname(for url: URL) -> String? {
        guard let host = url.host, let port = url.port else { return nil }
        let matches = choices.compactMap { name, choice -> String? in
            guard choice.port == port, let records = services[name]?.addresses else { return nil }
            for data in records {
                var address = sockaddr_storage()
                guard data.count >= MemoryLayout<sockaddr_in>.size,
                      data.count <= MemoryLayout<sockaddr_storage>.size else { continue }
                _ = withUnsafeMutableBytes(of: &address) { data.copyBytes(to: $0) }
                var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                let result = withUnsafePointer(to: &address) { ptr in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        getnameinfo($0, socklen_t(data.count), &buffer, socklen_t(NI_MAXHOST), nil, 0, NI_NUMERICHOST)
                    }
                }
                if result == 0 && String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self) == host { return choice.host }
            }
            return nil
        }
        let names = Set(matches)
        return names.count == 1 ? names.first : nil
    }
    func netServiceDidResolveAddress(_ sender: NetService) {
        guard services[sender.name] === sender, let name = sender.hostName,
              let url = LANPairing.localURL(name, port: sender.port) else { return }
        choices[sender.name] = url
    }
    func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
        hint = "Retry discovery"
    }
}

struct LANPairing: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var browser = DesktopBrowser()
    @State private var selection: URL?
    @State private var hostname = ""
    @State private var enterHost = false
    @State private var code = ""
    @State private var changing = false
    @State private var help = false
    var allowChange = false

    static func normalized(_ input: String) -> String? {
        let raw = input.uppercased().filter { !$0.isWhitespace && $0 != "-" }
        guard raw.utf8.count == 10, raw.allSatisfy({ "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains($0) }) else { return nil }
        return String(raw.prefix(5)) + "-" + String(raw.suffix(5))
    }
    static func localURL(_ input: String, port: Int = 48127) -> URL? {
        var host = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if host.hasSuffix(".") { host.removeLast() }
        if host.hasSuffix(".local") { host.removeLast(6) }
        guard (1...65535).contains(port), (1...63).contains(host.utf8.count),
              host.first != "-", host.last != "-",
              host.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }) else { return nil }
        return URL(string: "http://\(host).local:\(port)")
    }
    static func typedURL(_ input: String) -> URL? {
        let parts = input.split(separator: ":", omittingEmptySubsequences: false)
        if parts.count == 1 { return localURL(input) }
        guard parts.count == 2, let port = Int(parts[1]) else { return nil }
        return localURL(String(parts[0]), port: port)
    }
    private func displayName(_ url: URL) -> String {
        guard let host = url.host, Self.localURL(host) != nil else {
            return browser.matchingHostname(for: url) ?? "Old pairing"
        }
        if let port = url.port, port != 48127 { return "\(host):\(port)" }
        return host
    }
    private var chosen: URL? {
        selection ?? (browser.choices.count == 1 ? browser.choices.values.first : nil)
    }
    private func useHostname() {
        guard let url = Self.typedURL(hostname) else { return }
        selection = url
        code = ""
        enterHost = false
    }
    private var needsDiscovery: Bool {
        guard !changing, let host = model.syncConnection?.baseURL.host else { return true }
        return Self.localURL(host) == nil
    }
    private var search: some View {
        Button("Search") {
            selection = nil
            code = ""
            if needsDiscovery { browser.start() }
            if model.syncConnection != nil { changing = true }
        }.buttonStyle(.bordered).controlSize(.small).fixedSize().accessibilityIdentifier("lan-search")
    }
    private var progress: String {
        guard let p = model.syncProgress else { return "Connecting…" }
        let name = p.phase == .audio ? "Audio" : p.phase == .details ? "Waves" : p.phase == .previews ? "Previews" : "Library"
        return p.total > 0 ? "\(name) \(p.completed)/\(p.total)" : name
    }
    var body: some View {
        VStack(spacing: 2) {
            if model.busy {
                Text(model.pairingDesktop.map(displayName) ?? model.syncConnection.map { displayName($0.baseURL) } ?? "Desktop sync")
                    .frame(height: 30).accessibilityIdentifier("sync-hostname")
                HStack(spacing: 4) {
                    Text(progress).frame(maxWidth: .infinity)
                    Button("CANCEL") { model.cancelWork() }.buttonStyle(PerformanceKeyStyle(color: Ink.warning)).frame(width: 64)
                }.frame(height: 44)
            } else if let desktop = model.syncConnection?.baseURL, !changing {
                HStack(spacing: 5) {
                    Image(systemName: "desktopcomputer").foregroundStyle(Ink.play)
                    Text(displayName(desktop)).truncationMode(.middle).accessibilityIdentifier("sync-hostname")
                        .frame(maxWidth: .infinity)
                    search
                }.frame(height: 30)
                HStack(spacing: 3) {
                    Button("SYNC") { model.sync() }.buttonStyle(PerformanceKeyStyle(color: Ink.play))
                    if allowChange {
                        Button("CHANGE") { changing = true }.buttonStyle(PerformanceKeyStyle())
                    } else {
                        Button { help = true } label: { Image(systemName: "info.circle") }
                            .buttonStyle(PerformanceKeyStyle()).frame(width: 44).accessibilityLabel("Sync details")
                    }
                }.frame(height: 44)
            } else {
                HStack(spacing: 4) {
                    Menu {
                        ForEach(browser.choices.keys.sorted(), id: \.self) { name in
                            if let url = browser.choices[name] {
                                Button(displayName(url)) { selection = url; code = "" }
                            }
                        }
                        Button("Enter hostname…") { enterHost = true }
                        Button("Pairing help") { help = true }
                        if changing { Button("Keep current desktop") { changing = false; selection = nil; code = "" } }
                    } label: {
                        HStack(spacing: 3) {
                            Text(chosen.map(displayName) ?? (browser.choices.isEmpty ? browser.hint : "Select desktop")).truncationMode(.middle)
                            Image(systemName: "chevron.down").font(.system(size: 9))
                        }.frame(maxWidth: .infinity)
                    }.accessibilityLabel(chosen.map(displayName) ?? "Select desktop")
                        .accessibilityIdentifier("desktop-chooser")
                    search
                }.frame(height: 30)

                HStack(spacing: 3) {
                    SecureField("LAN code", text: $code)
                        .textInputAutocapitalization(.characters).autocorrectionDisabled().keyboardType(.asciiCapable)
                        .accessibilityLabel("LAN pairing code").padding(.leading, 5)
                        .frame(maxWidth: .infinity, minHeight: 44).background(Ink.crust, in: RoundedRectangle(cornerRadius: 8))
                    Button("PAIR") {
                        guard let url = chosen else { return }
                        model.pair(desktop: url, code: code)
                        code = ""; changing = false
                    }.buttonStyle(PerformanceKeyStyle(active: Self.normalized(code) != nil && chosen != nil))
                        .frame(width: 54, height: 44).disabled(Self.normalized(code) == nil || chosen == nil)
                        .accessibilityIdentifier("lan-pair")
                    // #598: no code to type; approve the request on the desktop instead.
                    Button("ASK") {
                        guard let url = chosen else { return }
                        model.requestPairing(desktop: url)
                        code = ""; changing = false
                    }.buttonStyle(PerformanceKeyStyle(color: Ink.play, active: chosen != nil))
                        .frame(width: 50, height: 44).disabled(chosen == nil || model.busy)
                        .accessibilityLabel("Request pairing, approve on the desktop")
                        .accessibilityIdentifier("lan-ask")
                }.frame(height: 44)
            }
        }.font(Ink.font(12, bold: true)).lineLimit(1).minimumScaleFactor(0.75)
        .padding(2).frame(maxWidth: .infinity).frame(height: 80)
        .background(Ink.panel, in: RoundedRectangle(cornerRadius: 10))
        .task(id: needsDiscovery) {
            if needsDiscovery { browser.start() } else { browser.stop() }
        }
        .onDisappear { browser.stop() }
        .onChange(of: chosen) { previous, next in if previous != nil && previous != next { code = "" } }
        .sheet(isPresented: $enterHost) {
            NavigationStack {
                Form {
                    Section {
                        TextField("computer.local", text: $hostname)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.asciiCapable)
                            .submitLabel(.done).onSubmit(useHostname)
                            .accessibilityIdentifier("local-hostname")
                    } footer: {
                        Text("Enter your Mac’s local hostname, plus :port if needed, on trusted Wi-Fi. Check Local Network access for manaDJ. Some VPNs block local connections.")
                    }
                }
                .navigationTitle("Desktop hostname").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { enterHost = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Use", action: useHostname).accessibilityLabel("Use hostname")
                            .disabled(Self.typedURL(hostname) == nil)
                    }
                }
            }.presentationDetents([.medium, .large])
        }
        .alert(model.pairedOrigin != nil && !changing ? "Desktop sync" : "Pair on Wi-Fi", isPresented: $help) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.pairedOrigin != nil && !changing ? (model.syncConnection.map { displayName($0.baseURL) } ?? "") + "\n" + model.status + "\nFor an old address-based pairing, choose Search and pair again using the desktop hostname." : "On the same trusted Wi-Fi, open Settings → Library → Phone sync on your computer. Enable phone sync, select that computer here, and enter its ten-character pairing code. Allow Local Network access. Traffic is unencrypted.")
        }
    }
}
