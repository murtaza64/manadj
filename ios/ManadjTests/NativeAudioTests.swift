import AudioToolbox
import XCTest
import Combine
import UIKit
import MetalKit
import AVFoundation
import ManadjAudio
import ManadjCore
import CEngine
@testable import Manadj

final class NativeAudioTests: XCTestCase {
    func testImportedHotCuePads() throws {
        let json = #"{"version":1,"tag_categories":[],"tags":[],"settings":{},"playlists":[],"tracks":[{"id":1,"file_name":"a","hot_cues":[{"slot":1,"time":0},{"slot":8,"time":2},{"slot":9,"time":3}]}]}"#
        let track = try XCTUnwrap(SnapshotJson.parse(json).tracks.first)
        XCTAssertEqual(track.hotCues.compactMap(\.padIndex), [0, 7])
    }
    func testMixerDetentAndTempo() throws {
        var knob = KnobDetent(offset: -0.1)
        XCTAssertEqual(knob.move(points: 30, initialOffset: -0.1), 0)
        XCTAssertTrue(knob.snapped)
        XCTAssertEqual(knob.move(points: 39, initialOffset: -0.1), 0)
        XCTAssertEqual(knob.move(points: 41, initialOffset: -0.1), 1.0 / 264, accuracy: 1e-6)
        XCTAssertEqual(knob.move(points: 38, initialOffset: -0.1), 0)
        XCTAssertTrue(knob.snapped)
        XCTAssertEqual(knob.move(points: 29, initialOffset: -0.1), 0)
        var sync = DeckTempoSync()
        var a = MDJDeck(), b = MDJDeck()
        a.ready = true; a.bpm = 120; b.ready = true; b.bpm = 62
        XCTAssertEqual(sync.members, 3)
        XCTAssertEqual(try XCTUnwrap(sync.update([a,b])[1]), (60.0 / 62 - 1) * 100, accuracy: 1e-6)
        XCTAssertEqual(sync.locked, 3)
        XCTAssertEqual(try XCTUnwrap(sync.update([a,b], fader: (1, 0))[0]), (124.0 / 120 - 1) * 100, accuracy: 1e-6)
        sync.toggle(1)
        XCTAssertNil(sync.update([a,b])[1])
        b.bpm = 150
        sync.toggle(1)
        XCTAssertEqual(sync.update([a,b])[1], -8)
        XCTAssertEqual(sync.limited, 2)
    }
    @MainActor func testLANPairingCode() {
        XCTAssertEqual(LANPairing.localURL("Desk.local.")?.host, "desk.local")
        XCTAssertEqual(LANPairing.localURL("Desk")?.port, 48127)
        XCTAssertNil(LANPairing.localURL("192.168.1.2"))
        XCTAssertNil(LANPairing.localURL("host.example.com"))
        XCTAssertNil(LANPairing.localURL("host/path"))
        XCTAssertEqual(LANPairing.typedURL("studio.local:48128")?.port, 48128)
        XCTAssertNil(LANPairing.typedURL("studio.local:65536"))
        XCTAssertEqual(LANPairing.normalized(" abcde-23fgh "), "ABCDE-23FGH")
        XCTAssertEqual(LANPairing.normalized("ABCDE23FGH"), "ABCDE-23FGH")
        XCTAssertNil(LANPairing.normalized("ABCD"))
        XCTAssertNil(LANPairing.normalized("ABCDE-12345"))
        XCTAssertNil(LANPairing.normalized("ABCDE-23FGH!"))
        XCTAssertEqual(Bundle.main.object(forInfoDictionaryKey: "NSBonjourServices") as? [String], ["_manadj._tcp"])
    }

    @MainActor func testBrowserSpectralRasterUsesMinimapStyleAndRetinaColumns() throws {
        let wave = try syntheticMultibandWave()
        let plain = BrowserPreviewRaster.shared.image(key: "test-default", wave: wave, json: nil, scale: 3)
        let alternate = BrowserPreviewRaster.shared.image(key: "test-layered", wave: wave,
            json: #"{"version":1,"minimap":{"styleId":"layered-opaque"}}"#, scale: 3)
        XCTAssertEqual(plain.cgImage?.width, 330)
        XCTAssertEqual(plain.cgImage?.height, 57)
        XCTAssertNotEqual(plain.pngData(), alternate.pngData(), "Synced minimap slot must change real browser pixels")
        for (name, image) in [("Default spectral browser preview synthetic", plain), ("Layered minimap slot browser preview synthetic", alternate)] {
            let shot = XCTAttachment(image: image); shot.name = name; shot.lifetime = .keepAlways; add(shot)
        }
    }
    func testReportAvailableSystemAudioEncoders() throws {
        var size: UInt32 = 0
        XCTAssertEqual(AudioFormatGetPropertyInfo(kAudioFormatProperty_EncodeFormatIDs, 0, nil, &size), noErr)
        var formats = [AudioFormatID](repeating: 0, count: Int(size) / MemoryLayout<AudioFormatID>.size)
        let status = formats.withUnsafeMutableBytes { AudioFormatGetProperty(kAudioFormatProperty_EncodeFormatIDs, 0, nil, &size, $0.baseAddress!) }
        XCTAssertEqual(status, noErr)
        print("SYSTEM_AUDIO_ENCODER_CAPABILITY mp3=\(formats.contains(kAudioFormatMPEGLayer3)) aac=\(formats.contains(kAudioFormatMPEG4AAC)) simulatorOnly=true")
    }

    @MainActor func testSeekHoldPixelsMatchAcknowledgedTransportWithoutSnapback() throws {
        let wave = try syntheticMultibandWave()
        for overview in [false, true] {
            let view = PerformanceWaveView(frame: CGRect(x: 0, y: 0, width: 390, height: 64))
            var state = MDJDeck(); state.position = 4; state.transport = 1
            view.wave = wave; view.duration = wave.durationSecs; view.overview = overview; view.state = { state }
            let renderer = UIGraphicsImageRenderer(size: view.bounds.size)
            let before = renderer.image { _ in view.draw(view.bounds) }
            view.beginSeekHold(12)
            let held = renderer.image { _ in view.draw(view.bounds) }
            XCTAssertNotEqual(before.pngData(), held.pngData(), "Seek must visibly leave the old position")
            let stale = renderer.image { _ in view.draw(view.bounds) }
            XCTAssertEqual(held.pngData(), stale.pngData(), "Stale engine state must not snap back the wave")
            state.position = 12; state.transport = 2
            let acknowledged = renderer.image { _ in view.draw(view.bounds) }
            XCTAssertEqual(held.pngData(), acknowledged.pngData(), "Acknowledging the same drop position must not shift pixels")
            for (name, image) in [("before", before), ("held", held), ("acknowledged", acknowledged)] {
                let shot = XCTAttachment(image: image); shot.name = "Native seek continuity overview=\(overview) " + name; shot.lifetime = .keepAlways; add(shot)
            }
        }
    }
    private func syntheticMultibandWave() throws -> PreviewWaveform {
        let resource = try XCTUnwrap(Bundle.main.url(forResource: "synthetic-A", withExtension: "mwf"))
        var bytes = [UInt8](try Data(contentsOf: resource))
        let n = Int(bytes[32]), counts = 40 + (n + 1) * 4
        let peaks = (0..<4).reduce(0) { $0 | (Int(bytes[counts + $1]) << ($1 * 8)) }
        let start = counts + 8 + peaks
        // Generated independent band motion exercises color nesting, not just
        // the pure-low sine fixture. No user's audio or waveform is involved.
        for i in start..<bytes.count {
            let frame = (i - start) / max(1, n), band = (i - start) % max(1, n)
            bytes[i] = UInt8((frame * (band + 3) + band * 43) % 231)
        }
        return try PreviewWaveform.parse(Data(bytes))
    }

    @MainActor func testMetalAsynchronousDriverCompletionReturnsFramePermits() async throws {
        let gpu = try XCTUnwrap(MetalWaveBody(experimentFrame: CGRect(x: 0, y: 0, width: 390, height: 60)))
        let device = try XCTUnwrap(gpu.device)
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: 1170, height: 180, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]; descriptor.storageMode = .shared
        let texture = try XCTUnwrap(device.makeTexture(descriptor: descriptor))
        let resource = try XCTUnwrap(Bundle.main.url(forResource: "synthetic-A", withExtension: "mwf"))
        let wave = try PreviewWaveform.parse(Data(contentsOf: resource))
        var submitted = 0
        for _ in 0..<100 {
            if gpu.render(wave: wave, source: 1, start: 0, span: 12, gain: 1, vertical: false, target: texture) != nil { submitted += 1 }
            if submitted >= 12 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertGreaterThanOrEqual(submitted, 12, "Driver completions must return permits beyond the three-frame in-flight cap")
    }

    @MainActor func testMetalWaveBodyGPUCompletionAndReadbackSynthetic() throws {
        let gpu = try XCTUnwrap(MetalWaveBody(experimentFrame: CGRect(x: 0, y: 0, width: 390, height: 60)), "Metal must initialize; fallback alone is not proof")
        let device = try XCTUnwrap(gpu.device)
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: 1170, height: 180, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]; descriptor.storageMode = .shared
        let texture = try XCTUnwrap(device.makeTexture(descriptor: descriptor))
        let wave = try syntheticMultibandWave()
        var cpu = 0.0, gpuTime = 0.0, validGPUSamples = 0
        for i in 0..<100 {
            let result = try XCTUnwrap(gpu.render(wave: wave, source: 1, start: 4.4 + Double(i) / 60, span: 12, gain: 1, vertical: false, target: texture, wait: true))
            if i >= 10 { cpu += result.cpuMS; if result.gpuMS > 0 { gpuTime += result.gpuMS; validGPUSamples += 1 } }
        }
        print("SYNTHETIC_METAL_BODY cpuEncodeMeanMS=\(cpu/90) gpuMeanMS=\(validGPUSamples > 0 ? gpuTime/Double(validGPUSamples) : -1) gpuTimestampSamples=\(validGPUSamples) frames=90 size=1170x180 simulatorNotPhone=true excludesCueOverlay=true")
        _ = try XCTUnwrap(gpu.render(wave: wave, source: 1, start: 4.4, span: 12, gain: 1, vertical: false, target: texture, wait: true))
        var reference = MDJDeck(); reference.position = 8; reference.hotCues = (-1,-1,-1,-1,-1,-1,-1,-1)
        let cpuView = PerformanceWaveView(frame: CGRect(x: 0, y: 0, width: 390, height: 60))
        cpuView.wave = wave; cpuView.duration = wave.durationSecs; cpuView.state = { reference }; cpuView.contentScaleFactor = 3
        let format = UIGraphicsImageRendererFormat(); format.scale = 3
        let cpuImage = UIGraphicsImageRenderer(size: cpuView.bounds.size, format: format).image { _ in cpuView.draw(cpuView.bounds) }
        let cpuShot = XCTAttachment(image: cpuImage); cpuShot.name = "Core Graphics comparison same synthetic body plus playhead"; cpuShot.lifetime = .keepAlways; add(cpuShot)
        var bytes = [UInt8](repeating: 0, count: 1170 * 180 * 4)
        bytes.withUnsafeMutableBytes { raw in texture.getBytes(raw.baseAddress!, bytesPerRow: 1170 * 4, from: MTLRegionMake2D(0,0,1170,180), mipmapLevel: 0) }
        XCTAssertTrue(bytes.enumerated().contains { $0.offset % 4 != 3 && $0.element > 32 }, "GPU output must contain waveform pixels, not just a clear")
        var referenceBytes = [UInt8](repeating: 0, count: bytes.count)
        let referenceImage = try XCTUnwrap(cpuImage.cgImage)
        referenceBytes.withUnsafeMutableBytes { raw in
            let context = CGContext(data: raw.baseAddress, width: 1170, height: 180, bitsPerComponent: 8, bytesPerRow: 1170 * 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
            context.draw(referenceImage, in: CGRect(x: 0, y: 0, width: 1170, height: 180))
        }
        var active = 0, mismatched = 0
        for y in 0..<180 { for x in 0..<1170 {
            if (345...355).contains(x) { continue } // CPU-only playhead, not waveform parity.
            let i = (y * 1170 + x) * 4
            if (0..<3).contains(where: { max(bytes[i + $0], referenceBytes[i + $0]) > 10 }) {
                active += 1
                if (0..<3).contains(where: { abs(Int(bytes[i + $0]) - Int(referenceBytes[i + $0])) > 30 }) { mismatched += 1 }
            }
        } }
        XCTAssertGreaterThan(active, 1000, "Parity must compare visible waveform pixels, not a black image")
        let mismatch = Double(mismatched) / Double(max(1, active))
        print("SYNTHETIC_METAL_PIXEL_PARITY activePixels=\(active) differingActiveFraction=\(mismatch) channelTolerance=30 excludesCPUPlayhead=true")
        XCTAssertLessThan(mismatch, 0.10, "GPU and CPU must agree on at least 90% of active waveform pixels within channel tolerance")
        let data = Data(bytes)
        let provider = try XCTUnwrap(CGDataProvider(data: data as CFData))
        let image = try XCTUnwrap(CGImage(width: 1170, height: 180, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 1170*4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue).union(.byteOrder32Little), provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent))
        let shot = XCTAttachment(image: UIImage(cgImage: image)); shot.name = "Metal synthetic body actual GPU readback without cue overlay"; shot.lifetime = .keepAlways; add(shot)
    }

    @MainActor func testDetailRasterTilesWarmColdParityAndBoundedCache() throws {
        let wave = try syntheticMultibandWave()
        var state = MDJDeck(); state.ready = true
        state.hotCues = (-1,-1,-1,-1,-1,-1,-1,-1)
        for vertical in [false, true] {
            let size = vertical ? CGSize(width: 60, height: 390) : CGSize(width: 390, height: 60)
            let view = PerformanceWaveView(frame: CGRect(origin: .zero, size: size))
            view.wave = wave; view.duration = wave.durationSecs; view.state = { state }
            view.vertical = vertical; view.contentScaleFactor = 3
            let format = UIGraphicsImageRendererFormat(); format.scale = 3
            let renderer = UIGraphicsImageRenderer(size: size, format: format)
            for span in [0.75, 12.0, 48.0] {
                view.spanSeconds = span
                for position in [0.0, 0.73, 8.0, 15.2, 23.9] {
                    state.position = position
                    let cold = renderer.image { _ in view.draw(view.bounds) }
                    XCTAssertGreaterThan(view.cachedDetailTileCount, 0)
                    let warm = renderer.image { _ in view.draw(view.bounds) }
                    XCTAssertEqual(cold.pngData(), warm.pngData(), "Warm raster must exactly match a cold draw")
                    view.invalidateDetailTiles()
                    let rebuilt = renderer.image { _ in view.draw(view.bounds) }
                    XCTAssertEqual(cold.pngData(), rebuilt.pngData(), "Clearing tiles cannot alter the waveform")
                }
            }
            view.spanSeconds = 0.75
            for position in stride(from: 0.0, through: 24.0, by: 0.25) {
                state.position = position
                _ = renderer.image { _ in view.draw(view.bounds) }
                XCTAssertLessThanOrEqual(view.cachedDetailTileCount, 96)
            }
        }
    }

    @MainActor func testRendererBeforeAfterFrozenBaselineSynthetic() throws {
        let resource = try XCTUnwrap(Bundle.main.url(forResource: "synthetic-A", withExtension: "mwf"))
        let wave = try PreviewWaveform.parse(Data(contentsOf: resource))
        var state = MDJDeck(); state.ready = true; state.bpm = 128; state.position = 8
        state.hotCues = (-1,-1,-1,-1,-1,-1,-1,-1)
        for overview in [false, true] {
            let size = CGSize(width: overview ? 150 : 390, height: overview ? 36 : 60)
            let old = BaselinePerformanceWaveView(frame: CGRect(origin: .zero, size: size))
            let now = PerformanceWaveView(frame: CGRect(origin: .zero, size: size))
            old.wave = wave; old.duration = wave.durationSecs; old.state = { state }; old.overview = overview
            now.wave = wave; now.duration = wave.durationSecs; now.state = { state }; now.overview = overview
            old.contentScaleFactor = 3; now.contentScaleFactor = 3
            let format = UIGraphicsImageRendererFormat(); format.scale = 3
            let renderer = UIGraphicsImageRenderer(size: size, format: format)
            func run(_ draw: () -> Void) -> Double {
                let begin = ProcessInfo.processInfo.systemUptime
                for i in 0..<90 { state.position = 8 + Double(i) / 60; autoreleasepool { _ = renderer.image { _ in draw() } } }
                return (ProcessInfo.processInfo.systemUptime - begin) * 1000 / 90
            }
            _ = run { old.draw(old.bounds) }; _ = run { now.draw(now.bounds) }
            let baseline = run { old.draw(old.bounds) }, revised = run { now.draw(now.bounds) }
            print("SYNTHETIC_WAVE_DRAW overview=\(overview) baselineMsPerFrame=\(baseline) revisedMsPerFrame=\(revised) scale=3 frames=90 mode=Debug simulatorNotDevice=true")
            state.position = 8
            for (name, draw) in [("Frozen baseline", { old.draw(old.bounds) }), ("Revised Android columns", { now.draw(now.bounds) })] {
                let image = renderer.image { _ in draw() }; let shot = XCTAttachment(image: image)
                shot.name = "\(name) synthetic wave overview=\(overview)"; shot.lifetime = .keepAlways; add(shot)
            }
        }
    }

    @MainActor func testPositionObservationIsScopedButSnapshotsAndTransportStayFresh() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let model = AppModel(storageRoot: root)
        try await Task.sleep(for: .milliseconds(250))
        var controlChanges = 0, readoutChanges = 0
        let controls = model.objectWillChange.sink { controlChanges += 1 }
        let readout = model.positionReadouts[0].objectWillChange.sink { readoutChanges += 1 }
        var snapshots = model.decks
        snapshots[0].engine.position = 2.35
        model.applyEngineSnapshots(snapshots)
        XCTAssertEqual(controlChanges, 0)
        XCTAssertEqual(readoutChanges, 1)
        XCTAssertEqual(model.decks[0].engine.position, 2.35, accuracy: 0.001)
        XCTAssertEqual(model.positionReadouts[0].position, 2.35, accuracy: 0.001)
        snapshots[0].engine.playing = true
        snapshots[0].engine.position = 2.47
        model.applyEngineSnapshots(snapshots)
        XCTAssertEqual(controlChanges, 1, "Transport still publishes immediately")
        XCTAssertEqual(readoutChanges, 2)
        XCTAssertTrue(model.decks[0].engine.playing)
        XCTAssertEqual(model.decks[0].engine.position, 2.47, accuracy: 0.001)
        withExtendedLifetime((controls, readout)) {}
    }

    @MainActor func testIdleControlPollingDoesNotPublishUnchangedDecks() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let model = AppModel(storageRoot: root)
        try await Task.sleep(for: .milliseconds(250))
        model.poll()
        var changes = 0
        let sink = model.objectWillChange.sink { changes += 1 }
        for _ in 0..<100 { model.poll() }
        XCTAssertEqual(changes, 0, "Idle engine snapshots must not invalidate the whole SwiftUI tree")
        withExtendedLifetime(sink) {}
    }

    @MainActor func testNativeOutputClockAndSourceRateAgainstRenderedFrames() async throws {
        for rate in [44_100.0, 48_000.0] {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
            defer { try? FileManager.default.removeItem(at: url) }
            let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2))
            do {
                let file = try AVAudioFile(forWriting: url, settings: format.settings)
                let pcm = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(rate * 6)))
                pcm.frameLength = pcm.frameCapacity
                let channels = try XCTUnwrap(pcm.floatChannelData)
                for i in 0..<Int(pcm.frameLength) { let v = Float(sin(Double(i) * .pi * 2 * 440 / rate)) * 0.05; channels[0][i] = v; channels[1][i] = v }
                try file.write(from: pcm)
            }
            let audio = try NativeAudio()
            _ = try await audio.load(url, deck: 0)
            XCTAssertTrue(audio.send(MDJPlay))
            try await Task.sleep(for: .milliseconds(100))
            let startFrames = audio.renderedFrames, startPosition = audio.state(0).position
            let begin = ProcessInfo.processInfo.systemUptime
            try await Task.sleep(for: .seconds(2))
            let wall = ProcessInfo.processInfo.systemUptime - begin
            let rendered = Double(audio.renderedFrames - startFrames) / 48_000
            let moved = audio.state(0).position - startPosition
            print("SYNTHETIC_AUDIO_TIMING source=\(rate) wall=\(wall) outputSeconds=\(rendered) playheadSeconds=\(moved) starvedFrames=\(audio.starvedFrames)")
            XCTAssertEqual(moved, rendered, accuracy: 0.05, "Source-rate conversion must follow output frames")
            XCTAssertGreaterThan(rendered, wall * 0.70, "Simulator output clock is unexpectedly stalled; not a phone benchmark")
            XCTAssertLessThan(rendered, wall * 1.30)
            XCTAssertEqual(audio.starvedFrames, 0)
            audio.send(MDJPause)
        }
    }

    func testFeedbackTargetMatchesSmallestRegisteredControlAndNeverGuesses() {
        let targets = [FeedbackTarget(label: "Deck A", frame: CGRect(x: 0, y: 0, width: 200, height: 400)),
                       FeedbackTarget(label: "Deck A cue", frame: CGRect(x: 20, y: 200, width: 60, height: 44))]
        let viewport = CGSize(width: 400, height: 800)
        XCTAssertEqual(FeedbackTarget.label(at: CGPoint(x: 0.1, y: 0.275), viewport: viewport, in: targets), "Deck A cue")
        XCTAssertNil(FeedbackTarget.label(at: CGPoint(x: 0.8, y: 0.8), viewport: viewport, in: targets))
        XCTAssertNil(FeedbackTarget.label(at: CGPoint(x: -0.1, y: 0.1), viewport: viewport, in: targets))
        XCTAssertNil(FeedbackTarget.label(at: .zero, viewport: .zero, in: targets))
    }

    @MainActor func testFeedbackTargetMarkerIsFlattenedIntoReviewedImage() throws {
        let image = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 400)).image { context in
            UIColor.black.setFill(); context.fill(CGRect(x: 0, y: 0, width: 200, height: 400))
        }
        let plain = FeedbackCanvasView.flatten(image, strokes: [])
        let marked = FeedbackCanvasView.flatten(image, strokes: [], selection: CGPoint(x: 0.5, y: 0.5))
        XCTAssertNotEqual(plain.pngData(), marked.pngData())
        XCTAssertEqual(marked.size, image.size)
    }

    @MainActor func testReplayHandoverAndEditing() async throws {
        let root = try XCTUnwrap(AppModel.makePerformanceUIFixture())
        defer { try? FileManager.default.removeItem(at: root) }
        let model = AppModel(storageRoot: root)
        let doc = ReplayDocument(source: "fixture", title: "Two decks", events: try AppModel.fixtureMix(root))
        let timeline = try doc.timeline()
        let blend = try XCTUnwrap(timeline.blends.first)
        XCTAssertEqual(blend.start, 4)
        XCTAssertEqual(blend.end, 9)
        XCTAssertEqual(timeline.cursor(7).0.decks[1].head(7), 5)
        var edit = TransitionEdit(source: doc.source, name: "Trial", start: 3, end: 12, outDeck: 0, inDeck: 1)
        edit.moves = [MixEvent(t: 5, kind: "control", channel: "A", control: "eqLow", value: 0.7)]
        try await model.sessionArchive.save(edit, document: doc)
        let reopened = try await SessionArchive(root: root).saved()
        XCTAssertEqual(reopened.count, 1)
        let saved = try XCTUnwrap(reopened.first)
        let edited = try saved.document.timeline(edit: saved.edit)
        XCTAssertEqual(edited.cursor(7).0.decks[0].eq[0], 0.7)
        XCTAssertEqual(timeline.cursor(7).0.decks[0].eq[0], 0.1)
        let player = SessionPlayer()
        player.position = 3.9
        player.play(doc, timeline: edited, end: 4.4, model: model, archive: model.sessionArchive)
        for _ in 0..<200 {
            if !player.running { break }
            try await Task.sleep(for: .milliseconds(30))
        }
        XCTAssertNil(player.problem)
        XCTAssertEqual(player.position, 4.4, accuracy: 0.01)
        XCTAssertFalse(player.running)
        XCTAssertEqual(model.audio?.state(0).load, 0)
        var bailout = doc.events
        bailout[5] = MixEvent(t: 9, kind: "transport", channel: "B", action: "pause", playhead: 7)
        XCTAssertTrue(try MixTimeline(events: bailout).blends.isEmpty)
    }

    @MainActor func testAutomaticLocalSession() async throws {
        let root = try XCTUnwrap(AppModel.makePerformanceUIFixture())
        defer { try? FileManager.default.removeItem(at: root) }
        let model = AppModel(storageRoot: root)
        model.startHistory()
        let journal = try XCTUnwrap(model.historyJournal)
        let audio = try XCTUnwrap(model.audio)
        let store = try LibraryStore(root: root.appendingPathComponent("library"))
        let text = try String(contentsOf: store.root.appendingPathComponent("snapshot.json"), encoding: .utf8)
        let track = try SnapshotJson.parse(text).tracks[0]
        let file = try XCTUnwrap(store.audioFile(track))
        _ = try await audio.load(file, deck: 0, libraryTrackID: track.id, title: track.title)
        try await Task.sleep(for: .milliseconds(180))
        let silent = await journal.all()
        XCTAssertTrue(silent.isEmpty)
        model.play(0)
        try await Task.sleep(for: .milliseconds(350))
        audio.send(MDJEq, deck: 0, value: 0.7, slot: 2)
        try await Task.sleep(for: .milliseconds(1100))
        model.play(0)
        try await Task.sleep(for: .milliseconds(120))
        audio.splitHistory()
        try await Task.sleep(for: .milliseconds(250))
        let rows = await journal.all()
        XCTAssertNil(model.historyError)
        let row = try XCTUnwrap(rows.first)
        XCTAssertNotNil(row.endedAt)
        XCTAssertFalse(row.incomplete)
        XCTAssertTrue(row.chunks.count > 1)
        let events = row.chunks.map { String(decoding: $0.events, as: UTF8.self) }.joined()
        XCTAssertTrue(events.contains("synthetic-A.wav"))
        XCTAssertTrue(events.contains("eqHigh"))
    }

    @MainActor func testRouteChangeWaitsForOneExplicitPlay() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let model = AppModel(storageRoot: root)
        let audio = try XCTUnwrap(model.audio)
        let url = try XCTUnwrap(Bundle.main.url(forResource: "synthetic-A", withExtension: "wav"))
        _ = try await audio.load(url, deck: 0)
        model.play(0)
        try await Task.sleep(for: .milliseconds(180))
        model.poll()
        XCTAssertTrue(model.decks[0].engine.playing)
        NotificationCenter.default.post(name: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance(),
            userInfo: [AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue])
        for _ in 0..<50 where audio.running { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(audio.running)
        XCTAssertFalse(audio.state(0).playing)
        let stopped = audio.state(0).position
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(audio.state(0).position, stopped, accuracy: 0.001)
        model.play(0)
        try await Task.sleep(for: .milliseconds(180))
        XCTAssertTrue(audio.state(0).playing)
        XCTAssertGreaterThan(audio.state(0).position, stopped)
    }

    @MainActor func testPreviewPlayTakeoverSurvivesCueRelease() async throws {
        let audio = try NativeAudio()
        let url = try XCTUnwrap(Bundle.main.url(forResource: "synthetic-A", withExtension: "wav"))
        _ = try await audio.load(url, deck: 0)
        for hotcue in [false, true] {
            audio.send(MDJPause); audio.send(MDJSeek, value: 0)
            if hotcue { audio.send(MDJHotCueSetAt, value: 0, slot: 0) }
            try await Task.sleep(for: .milliseconds(80))
            audio.send(hotcue ? MDJHotCueDown : MDJCueDown, slot: 0)
            try await Task.sleep(for: .milliseconds(80))
            XCTAssertTrue(audio.state(0).preview)
            audio.send(MDJPlay)
            audio.send(hotcue ? MDJHotCueUp : MDJCueUp, slot: 0)
            try await Task.sleep(for: .milliseconds(80))
            XCTAssertTrue(audio.state(0).playing); XCTAssertFalse(audio.state(0).preview)
        }
        audio.send(MDJPause); audio.send(MDJSeek, value: 0)
        try await Task.sleep(for: .milliseconds(80))
        audio.send(MDJCueDown); try await Task.sleep(for: .milliseconds(80))
        audio.send(MDJCueUp); try await Task.sleep(for: .milliseconds(80))
        XCTAssertFalse(audio.state(0).playing); XCTAssertFalse(audio.state(0).preview)
    }

    @MainActor func testLoadedDeckReadsOfflineFullWaveformCache() async throws {
        let root = try XCTUnwrap(AppModel.makePerformanceUIFixture())
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try LibraryStore(root: root.appendingPathComponent("library"))
        let track = try XCTUnwrap(store.readSnapshot()?.tracks.first)
        let model = AppModel(storageRoot: root)
        for _ in 0..<100 { if model.snapshot != nil && model.audio != nil && model.downloaded.contains(track.id) { break }; try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(model.load(track, deck: 0), model.error ?? "No load error")
        // Audio decode and offline full-waveform hydration complete separately.
        // Wait for the actual cache result being asserted, not audio readiness.
        for _ in 0..<500 { if !model.decks[0].loading && (model.decks[0].waveform?.bandFrames ?? 0) > 256 && model.decks[0].waveformNotice == nil { break }; try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertGreaterThan(model.decks[0].waveform?.bandFrames ?? 0, 256)
        XCTAssertNil(model.decks[0].waveformNotice)
    }

    @MainActor func testLoadedDeckUsesDecodedDurationAndDoesNotMagnifyPreviewAsDetail() async throws {
        let root = try XCTUnwrap(AppModel.makePerformanceUIFixture())
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try LibraryStore(root: root.appendingPathComponent("library"))
        // Deliberately stale catalog duration. Preview exists but no full-wave revision.
        let stale = try String(contentsOf: store.root.appendingPathComponent("snapshot.json"), encoding: .utf8)
            .replacingOccurrences(of: "\"duration_secs\":24", with: "\"duration_secs\":240")
            .replacingOccurrences(of: ",\"waveform_rev\":\"detail-fixture\"", with: "")
        try store.saveSnapshot(stale)
        let track = try SnapshotJson.parse(stale).tracks[0]
        let model = AppModel(storageRoot: root)
        for _ in 0..<100 { if model.snapshot != nil && model.audio != nil && model.downloaded.contains(track.id) { break }; try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(model.load(track, deck: 0), model.error ?? "No load error")
        for _ in 0..<200 { if !model.decks[0].loading { break }; try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(model.decks[0].duration, 24, accuracy: 0.1)
        for _ in 0..<500 {
            if model.decks[0].waveform != nil { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        let detail = try XCTUnwrap(model.decks[0].waveform)
        XCTAssertGreaterThan(detail.bandFrames, 256)
        XCTAssertEqual(detail.durationSecs, 24, accuracy: 0.1)
        XCTAssertTrue(detail.bands.contains { $0 > 0 })
        XCTAssertNil(model.decks[0].waveformNotice)
    }

    @MainActor func testSyncWakeScopeRestoresAfterSuccessFailureAndCancellation() async throws {
        var idle = false
        let scope = SyncWakeScope(read: { idle }, write: { idle = $0 })
        await scope.duringTransfer { XCTAssertTrue(idle) }
        XCTAssertFalse(idle)
        enum Expected: Error { case failed }
        do { try await scope.duringTransfer { XCTAssertTrue(idle); throw Expected.failed }; XCTFail() }
        catch Expected.failed {}
        XCTAssertFalse(idle)
        let work = Task { @MainActor in
            do { try await scope.duringTransfer { try await Task.sleep(for: .seconds(30)) } }
            catch { XCTAssertTrue(Task.isCancelled) }
        }
        for _ in 0..<100 where !idle { await Task.yield() }
        XCTAssertTrue(idle)
        work.cancel(); await work.value
        XCTAssertFalse(idle)
        idle = true
        await scope.duringTransfer { XCTAssertTrue(idle) }
        XCTAssertTrue(idle, "Restore previous owner policy, not a guessed false")
    }
    @MainActor func testSyncWakeScopeForegroundAndNestedLifetimes() async {
        var idle = false
        let scope = SyncWakeScope(read: { idle }, write: { idle = $0 })
        await scope.duringTransfer {
            XCTAssertTrue(idle)
            await scope.duringTransfer { XCTAssertTrue(idle) }
            XCTAssertTrue(idle)
            scope.setActive(false); XCTAssertFalse(idle)
            scope.setActive(true); XCTAssertTrue(idle)
        }
        XCTAssertFalse(idle)
        scope.setActive(false)
        await scope.duringTransfer { XCTAssertFalse(idle) }
        scope.setActive(true); XCTAssertFalse(idle, "No idle suppression after transfer finishes")
    }

    @MainActor func testCueFlagGeometryKeepsEdgesVisibleAndMinimapsCompact() {
        let lane = CGRect(x: 0, y: 0, width: 300, height: 48)
        for vertical in [false, true] {
            let end: CGFloat = vertical ? lane.height : lane.width
            for position in [CGFloat(0), end / 2, end] {
                let detail = PerformanceWaveView.cueFlagRect(at: position, bounds: lane, vertical: vertical, overview: false)
                let overview = PerformanceWaveView.cueFlagRect(at: position, bounds: lane, vertical: vertical, overview: true)
                XCTAssertTrue(lane.contains(detail))
                XCTAssertTrue(lane.contains(overview))
                XCTAssertEqual(detail.width, 14)
                XCTAssertEqual(overview.width, 5)
            }
        }
    }

    @MainActor func testAVFoundationDecodeAndTransport() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
        defer { try? FileManager.default.removeItem(at: url) }
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 2))
        do {
            let file = try AVAudioFile(forWriting: url, settings: format.settings)
            let pcm = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 44100))
            pcm.frameLength = 44100
            let channels = try XCTUnwrap(pcm.floatChannelData)
            for i in 0..<44100 { let v = Float(sin(Double(i) * .pi * 2 * 440 / 44100)) * 0.1; channels[0][i] = v; channels[1][i] = v }
            try file.write(from: pcm)
        }
        let audio = try NativeAudio()
        let duration = try await audio.load(url, deck: 0)
        XCTAssertEqual(duration, 1, accuracy: 0.001)
        XCTAssertTrue(audio.state(0).ready)
        XCTAssertTrue(audio.state(0).fullyDecoded)
        XCTAssertTrue(audio.send(MDJPlay))
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertTrue(audio.state(0).playing)
        XCTAssertGreaterThan(audio.state(0).position, 0.05)
        audio.send(MDJPause)
        try await Task.sleep(for: .milliseconds(50))
        audio.send(MDJSeek, value: 0.5)
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(audio.state(0).position, 0.5, accuracy: 0.01)
    }
    @MainActor func testLongLibraryTrackStreamsAndSeeksWithoutFullDecode() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".caf")
        defer { try? FileManager.default.removeItem(at: url) }
        // 360s at 48kHz exceeds the 16,777,216-frame full-decode ceiling.
        // Write a bounded one-second buffer repeatedly, not a whole-track array.
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1))
        do {
            let file = try AVAudioFile(forWriting: url, settings: format.settings)
            let pcm = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 48000))
            pcm.frameLength = 48000
            let channel = try XCTUnwrap(pcm.floatChannelData)[0]
            for i in 0..<48000 { channel[i] = Float(sin(Double(i) * .pi * 2 * 220 / 48000)) * 0.05 }
            for _ in 0..<360 { try file.write(from: pcm) }
        }
        let audio = try NativeAudio()
        let duration = try await audio.load(url, deck: 0)
        XCTAssertEqual(duration, 360, accuracy: 0.001)
        XCTAssertTrue(audio.state(0).ready)
        XCTAssertFalse(audio.state(0).fullyDecoded, "Long library tracks must use the bounded streaming path")
        audio.send(MDJPlay)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertGreaterThan(audio.state(0).position, 0.05)
        // Seek beyond the initial ring contents: fresh decoder refill is required.
        audio.send(MDJSeek, value: 350)
        for _ in 0..<100 {
            if audio.state(0).position > 350.05 { break }
            try await Task.sleep(for: .milliseconds(30))
        }
        XCTAssertGreaterThan(audio.state(0).position, 350.05)
        XCTAssertLessThan(audio.state(0).position, 354)
        XCTAssertFalse(audio.state(0).fullyDecoded)
        // Decoder reaches EOF, then remains available for a backwards refill.
        audio.send(MDJSeek, value: 359.8)
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(audio.state(0).position, 360, accuracy: 0.05)
        audio.send(MDJSeek, value: 30)
        audio.send(MDJPlay)
        for _ in 0..<100 {
            if audio.state(0).position > 30.05 && audio.state(0).position < 34 { break }
            try await Task.sleep(for: .milliseconds(30))
        }
        XCTAssertGreaterThan(audio.state(0).position, 30.05)
        XCTAssertLessThan(audio.state(0).position, 34)
        XCTAssertTrue(audio.state(0).playing)
        audio.send(MDJPause)
    }
    @MainActor func testCommonLibraryCodecsDecodeAndPlayNatively() async throws {
        let audio = try NativeAudio()
        for ext in ["mp3", "m4a", "flac", "aiff"] {
            let url = try XCTUnwrap(Bundle.main.url(forResource: "synthetic-codec", withExtension: ext))
            let duration = try await audio.load(url, deck: 0)
            XCTAssertEqual(duration, 2, accuracy: 0.1, ext)
            XCTAssertTrue(audio.state(0).ready, ext)
            XCTAssertTrue(audio.state(0).fullyDecoded, ext)
            audio.send(MDJPlay)
            try await Task.sleep(for: .milliseconds(160))
            XCTAssertTrue(audio.state(0).playing, ext)
            XCTAssertGreaterThan(audio.state(0).position, 0.05, ext)
            audio.send(MDJPause)
            try await Task.sleep(for: .milliseconds(50))
        }
    }
    @MainActor func testRealDesktopPairSyncDownloadAndOfflinePlay() async throws {
        guard let fixture = Bundle.main.url(forResource: "lan-fixture", withExtension: "json") else {
            throw XCTSkip("Use with_lan_fixture.py to exercise the real desktop LAN listener")
        }
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let origin = try XCTUnwrap(object["origin"] as? String)
        let url = try XCTUnwrap(URL(string: origin))
        XCTAssertEqual(url.host, "127.0.0.1", "Synthetic tests must never use a real user's desktop")
        let client = SyncClient(try DesktopConnection(url: url))
        let ticket = try await client.requestPairing(deviceId: UUID().uuidString, deviceName: "Native synthetic LAN test")
        var token: String?
        for _ in 0..<40 {
            let result = try await client.pollPairing(ticket)
            if let approved = result.token { token = approved; break }
            try await Task.sleep(for: .milliseconds(100))
        }
        let approved = try XCTUnwrap(token, "Real desktop coordinator must approve the synthetic device")
        let connection = try DesktopConnection(url: url, deviceToken: approved)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let repository = try LibraryRepository(root: root)
        let snapshot = try await repository.sync(connection)
        XCTAssertEqual(snapshot.tracks.count, object["snapshot_tracks"] as? Int)
        let track = try XCTUnwrap(snapshot.tracks.first)
        XCTAssertEqual(track.id, object["track_id"] as? Int)
        XCTAssertEqual(track.audioRev, object["audio_rev"] as? String)
        XCTAssertEqual(track.previewRev, object["preview_rev"] as? String)
        let archive = SessionArchive(root: root)
        let headers = try await archive.headers(connection)
        let header = try XCTUnwrap(headers.first(where: { $0.uuid == "synthetic-replay" }))
        let document = try await archive.desktop(header, connection)
        let timeline = try document.timeline()
        XCTAssertEqual(timeline.spans.first?.track, track.id)
        XCTAssertEqual(timeline.duration, 1)
        let first = timeline.cursor(0).0.decks[0]
        let material = try await archive.audio(first, document: document, connection: connection)
        let offline = try await archive.audio(first, document: document, connection: nil)
        XCTAssertEqual(material, offline)
        let player = SessionPlayer()
        let model = AppModel(storageRoot: root)
        player.play(document, timeline: timeline, end: 1, model: model, archive: archive)
        for _ in 0..<160 {
            if !player.running { break }
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTAssertNil(player.problem)
        XCTAssertEqual(player.position, 1, accuracy: 0.01)
        let preview = await repository.preview(track)
        XCTAssertNotNil(preview, "Real MPK1/MWF1 preview must populate the cache")
        let downloaded = try await repository.audio(track, connection: connection)
        XCTAssertEqual(try Data(contentsOf: downloaded).prefix(4), Data("RIFF".utf8))
        let reopened = try LibraryRepository(root: root)
        let cached = try await reopened.audio(track, connection: nil)
        XCTAssertEqual(cached, downloaded, "Offline reopen must use downloaded audio without a connection")
        let audio = try NativeAudio()
        let duration = try await audio.load(cached, deck: 0)
        XCTAssertEqual(duration, 2, accuracy: 0.01)
        XCTAssertTrue(audio.state(0).fullyDecoded)
        audio.send(MDJPlay)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertTrue(audio.state(0).playing)
        XCTAssertGreaterThan(audio.state(0).position, 0.05)
        audio.send(MDJPause)
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertFalse(audio.state(0).playing)
    }
    func testProjectConfigurationHasLocalNetworkPurposeAndFonts() throws {
        XCTAssertNotNil(Bundle.main.object(forInfoDictionaryKey: "NSLocalNetworkUsageDescription"))
        XCTAssertNotNil(Bundle.main.url(forResource: "UbuntuMono-Regular", withExtension: "ttf"))
    }
    @MainActor func testLibraryLoadAcceptanceIsNotDecodeCompletion() async throws {
        let root = try XCTUnwrap(AppModel.makeLibraryUIFixture())
        defer { try? FileManager.default.removeItem(at: root) }
        let model = AppModel(storageRoot: root)
        for _ in 0..<100 {
            if model.snapshot != nil && model.downloaded.contains(1) { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(model.downloaded.contains(1), "Fixture cache should finish opening before requesting a load")
        let snapshot = try XCTUnwrap(model.snapshot)
        let cached = try XCTUnwrap(snapshot.tracks.first { $0.id == 1 })
        let offline = try XCTUnwrap(snapshot.tracks.first { $0.id == 2 })
        XCTAssertFalse(model.load(cached, deck: -1))
        XCTAssertFalse(model.load(cached, deck: 4))
        XCTAssertFalse(model.load(offline, deck: 0))
        XCTAssertFalse(model.decks[0].loading)
        XCTAssertTrue(model.load(cached, deck: 0), model.error ?? "Load refused without a reason")
        XCTAssertTrue(model.decks[0].loading)
        XCTAssertEqual(model.decks[0].pendingTrack?.id, cached.id)
        XCTAssertTrue(model.load(cached, deck: 0), "A new request replaces the in-flight load")
        for _ in 0..<150 {
            if !model.decks[0].loading { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertFalse(model.decks[0].loading)
        XCTAssertNil(model.decks[0].pendingTrack)
        XCTAssertEqual(model.decks[0].track?.id, cached.id)
        XCTAssertTrue(model.audio?.state(0).ready == true)
    }
    @MainActor func testFailedDownloadKeepsPreviousTrackAndClearsProgress() async throws {
        let root = try XCTUnwrap(AppModel.makeLibraryUIFixture())
        defer { try? FileManager.default.removeItem(at: root) }
        let model = AppModel(storageRoot: root)
        for _ in 0..<150 {
            if model.downloaded.contains(1) { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        let tracks = try XCTUnwrap(model.snapshot).tracks
        let local = try XCTUnwrap(tracks.first { $0.id == 1 })
        let missing = try XCTUnwrap(tracks.first { $0.id == 2 })
        XCTAssertTrue(model.load(local, deck: 0))
        for _ in 0..<150 {
            if !model.decks[0].loading { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(model.decks[0].track?.id, local.id)
        let token = model.audio?.state(0).load
        model.useLocalLiveTestConnection(try DesktopConnection(url: XCTUnwrap(URL(string: "http://127.0.0.1:1"))))
        XCTAssertTrue(model.load(missing, deck: 0))
        XCTAssertEqual(model.decks[0].pendingTrack?.id, missing.id)
        for _ in 0..<600 {
            if !model.decks[0].loading { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertNil(model.decks[0].pendingTrack)
        XCTAssertFalse(model.downloaded.contains(missing.id))
        XCTAssertEqual(model.decks[0].track?.id, local.id)
        XCTAssertEqual(model.audio?.state(0).load, token)
        XCTAssertTrue(model.audio?.state(0).ready == true)
        XCTAssertTrue(model.error?.contains(missing.title) == true)
        XCTAssertEqual(model.feedbackActions.last?["action"] as? String, "load-failed")
    }
    @MainActor func testOverlappingDifferentTrackLoadsKeepLastSelection() async throws {
        let root = try XCTUnwrap(AppModel.makePerformanceUIFixture())
        defer { try? FileManager.default.removeItem(at: root) }
        let model = AppModel(storageRoot: root)
        for _ in 0..<150 {
            if model.snapshot != nil && model.downloaded.count == 2 { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        let tracks = try XCTUnwrap(model.snapshot).tracks
        let first = try XCTUnwrap(tracks.first { $0.id == 1 })
        let last = try XCTUnwrap(tracks.first { $0.id == 2 })
        XCTAssertTrue(model.load(first, deck: 0))
        XCTAssertTrue(model.decks[0].loading)
        XCTAssertTrue(model.load(last, deck: 0), "Different-track replacement must not be refused")
        XCTAssertEqual(model.decks[0].pendingTrack?.id, last.id)
        for _ in 0..<300 {
            if !model.decks[0].loading && model.decks[0].waveform != nil { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertFalse(model.decks[0].loading)
        XCTAssertEqual(model.decks[0].track?.id, last.id)
        XCTAssertEqual(model.decks[0].title, last.title)
        XCTAssertTrue(model.audio?.state(0).ready == true)
        XCTAssertNotNil(model.decks[0].waveform)
        // Give a superseded task another turn; it must not restore the first row.
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(model.decks[0].track?.id, last.id)
        XCTAssertNil(model.error)
    }
    @MainActor func testLocalLiveRealPairedSyntheticHostAndNativeTakeover() async throws {
        let fixture = try XCTUnwrap(Bundle.main.url(forResource: "lan-fixture", withExtension: "json"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let origin = try XCTUnwrap(object["origin"] as? String)
        let url = try XCTUnwrap(URL(string: origin))
        let candidate = SyncClient(try DesktopConnection(url: url))
        let ticket = try await candidate.requestPairing(deviceId: UUID().uuidString, deviceName: "Synthetic local-live test")
        var token: String?
        for _ in 0..<40 {
            if let value = try await candidate.pollPairing(ticket).token { token = value; break }
            try await Task.sleep(for: .milliseconds(100))
        }
        let connection = try DesktopConnection(url: url, deviceToken: XCTUnwrap(token))
        var envelope = try await SyncClient(connection).liveState()
        for _ in 0..<60 {
            if envelope.state == "live" { break }
            try await Task.sleep(for: .milliseconds(100))
            envelope = try await SyncClient(connection).liveState()
        }
        XCTAssertEqual(envelope.state, "live")
        XCTAssertEqual(envelope.anchor?.decks.count, 4)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("live-test-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let model = AppModel(storageRoot: root)
        for _ in 0..<100 {
            if model.status.contains("Pair with") { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        model.useLocalLiveTestConnection(connection)
        model.startLocalLive()
        defer { model.stopLocalLive() }
        var heardPlaying = false
        // The fixture only plays for three seconds in each ten-second cycle.
        // Download/decode plus an overloaded simulator can miss the first window.
        // Keep the behavior assertion, but allow three real fixture cycles rather
        // than assuming readiness and a playing anchor fit inside the first one.
        let readinessStarted = ProcessInfo.processInfo.systemUptime
        let readinessDeadline = readinessStarted + 30
        var previousStatus = ""
        while ProcessInfo.processInfo.systemUptime < readinessDeadline {
            if model.liveStatus != previousStatus {
                previousStatus = model.liveStatus
                print("SYNTHETIC_LIVE_TRANSITION elapsed=\(ProcessInfo.processInfo.systemUptime - readinessStarted) status=\(previousStatus) roundTrip=\(model.liveRoundTrip) audioReady=\(model.audio?.state(0).ready ?? false)")
            }
            if model.audio?.state(0).playing == true { heardPlaying = true; break }
            try await Task.sleep(for: .milliseconds(40))
        }
        let readyState = model.audio?.state(0)
        print("SYNTHETIC_LIVE_READINESS elapsed=\(ProcessInfo.processInfo.systemUptime - readinessStarted) heardPlaying=\(heardPlaying) ready=\(readyState?.ready ?? false) decodedSeconds=\(readyState?.decodedSeconds ?? 0) status=\(model.liveStatus)")
        XCTAssertTrue(heardPlaying, model.liveStatus + " " + (model.error ?? ""))
        XCTAssertEqual(model.decks[0].title, "Synthetic LAN Tone")
        XCTAssertGreaterThan(model.liveRoundTrip, 0)
        var sawStalePause = false
        for _ in 0..<300 {
            if model.liveStatus.contains("Waiting for fresh") || model.liveStatus.contains("Desktop is not live") {
                try await Task.sleep(for: .milliseconds(100))
                sawStalePause = model.audio?.state(0).playing != true
                if sawStalePause { break }
            }
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTAssertTrue(sawStalePause, "Synthetic source silence must pause native sound: " + model.liveStatus)
        model.stopLocalLive()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(model.audio?.state(0).playing == true)
        XCTAssertFalse(model.liveListening)
        XCTAssertTrue(model.liveStatus.hasPrefix("Stopped"), "Cancelled transport must not overwrite STOP")
        // Let the cancelled URLSession completion return to the MainActor.
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertTrue(model.liveStatus.hasPrefix("Stopped"), "STOP stays authoritative after cancellation settles")
        XCTAssertFalse(model.audio?.state(0).playing == true)
    }

}

extension NativeAudioTests {
    @MainActor func testSessionCaptureCandidateRemainsDisabledAndLifecycleCloses() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let journal = try SessionEventJournal(file: root.appendingPathComponent("manifest.json"))
        let audio = try NativeAudio()
        try audio.prepareSessionCapture(journal: journal, libraryIdentity: "generated-apple-host")
        XCTAssertTrue(audio.sessionCaptureIsPrepared)
        XCTAssertNil(audio.captureSnapshot(), "Preparing host ownership never enables capture")
        try await audio.drainPreparedSessionCapture()
        let sessions = await journal.all(); XCTAssertTrue(sessions.isEmpty)
        audio.stopSessionCapture(incomplete: true)
        XCTAssertFalse(audio.sessionCaptureIsPrepared)
        XCTAssertThrowsError(try audio.prepareSessionCapture(journal: journal, libraryIdentity: "generated-apple-host"))
    }

    @MainActor func testPreparedCaptureStartsOnRunningEngineAndFencesCompleteClose() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("generated.wav")
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2))
        do {
            let file = try AVAudioFile(forWriting: url, settings: format.settings)
            let pcm = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 96000))
            pcm.frameLength = 96000
            let channels = try XCTUnwrap(pcm.floatChannelData)
            for i in 0..<96000 { let v = Float(sin(Double(i) * .pi * 2 * 440 / 48000)) * 0.1; channels[0][i] = v; channels[1][i] = v }
            try file.write(from: pcm)
        }
        let audio = try NativeAudio()
        _ = try await audio.load(url, deck: 0, libraryTrackID: 42)
        XCTAssertTrue(audio.running)
        let journal = try SessionEventJournal(file: root.appendingPathComponent("journal.json"))
        try audio.prepareSessionCapture(journal: journal, libraryIdentity: "generated-running-engine")
        try audio.armPreparedSessionCapture()
        XCTAssertTrue(audio.send(MDJPlay))
        for _ in 0..<12 {
            try await Task.sleep(for: .milliseconds(30))
            try await audio.drainPreparedSessionCapture()
        }
        await audio.stopSessionCapture(incomplete: false)?.value
        let saved = await journal.all()
        XCTAssertEqual(saved.count, 1)
        let session = try XCTUnwrap(saved.first)
        XCTAssertFalse(session.incomplete)
        XCTAssertNotNil(session.endedAt)
        XCTAssertFalse(session.chunks.isEmpty)
        XCTAssertFalse(audio.sessionCaptureIsPrepared)
        XCTAssertThrowsError(try audio.prepareSessionCapture(journal: journal, libraryIdentity: "generated-running-engine"))
    }

}

extension NativeAudioTests {
    func testIndependentCopyCueSlots() throws {
        let input = Data(#"{"generated_at":"test","tracks":[{"hot_cues":[{"slot":1},{"slot":8}]}]}"#.utf8)
        let once = try LibraryCopy.nativeCatalog(input)
        let twice = try LibraryCopy.nativeCatalog(once)
        let result = try XCTUnwrap(try JSONSerialization.jsonObject(with: twice) as? [String:Any])
        let tracks = try XCTUnwrap(result["tracks"] as? [[String:Any]])
        let cues = try XCTUnwrap(tracks.first?["hot_cues"] as? [[String:Int]])
        XCTAssertEqual(cues.compactMap { $0["slot"] }, [0,7])
    }

    func testIndependentCopy() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let src = dir.appendingPathComponent("src")
        let audio = src.appendingPathComponent("audio")
        try FileManager.default.createDirectory(at: audio, withIntermediateDirectories: true)
        let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        let catalog = """
        {"version":1,"tag_categories":[],"tags":[],"playlists":[],"tracks":[{"id":1,"title":"Test","file_name":"track.mp3","filesize_bytes":3,"audio_rev":"\(hash)","duration_secs":60,"main_cue":5,"tag_ids":[3],"hot_cues":[{"slot":0,"time":1,"label":"start"}]}]}
        """
        try Data(catalog.utf8).write(to: src.appendingPathComponent("catalog.json"))
        let file = audio.appendingPathComponent(hash)
        try Data("bad".utf8).write(to: file)
        let copy = LibraryCopy(root: dir.appendingPathComponent("copy"))
        XCTAssertThrowsError(try copy.install(from: src))
        XCTAssertFalse(FileManager.default.fileExists(atPath: copy.root.path))
        try Data("abc".utf8).write(to: file)
        _ = try copy.install(from: src)
        _ = try copy.save(id: 1,cue: 12,tags: [8],slots: [0:3])
        let edited = try XCTUnwrap(copy.read().tracks.first)
        XCTAssertEqual(edited.mainCue,12)
        XCTAssertEqual(edited.hotCues.first?.time,3)
        XCTAssertEqual(edited.hotCues.first?.label,"start")
        XCTAssertEqual(edited.tagIds,[8])
        XCTAssertEqual(try LibraryCopy(root: src).read().tracks.first?.mainCue,5)
        XCTAssertThrowsError(try copy.install(from: src))
        XCTAssertThrowsError(try copy.save(id: 1,cue: 61,tags: [],slots: [:]))
    }

    func testNearbyLoan() throws {
        let code = NearbyCode()
        XCTAssertNil(NearbyCode("https://example.org"))
        let guest = try XCTUnwrap(NearbyCode(code.text))
        let name = UUID().uuidString
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(name+".mp3")
        defer { try? FileManager.default.removeItem(at: url) }
        let bytes = Data([10,2,3,10,4])
        try bytes.write(to: url)
        let packet = try Loan.seal(url: url,title: name,key: code.key)
        XCTAssertThrowsError(try Loan.receive(packet,key: NearbyCode().key))
        try Loan.receive(packet,key: guest.key)
        let loan = try XCTUnwrap(Loan.current().first { $0.title == name })
        defer {
            try? FileManager.default.removeItem(at: loan.url)
            try? FileManager.default.removeItem(at: loan.url.deletingPathExtension().appendingPathExtension("json"))
        }
        XCTAssertEqual(try Data(contentsOf: loan.url),bytes)
        XCTAssertFalse(loan.available(at: loan.expiry))
        XCTAssertTrue(loan.available(at: loan.expiry.addingTimeInterval(-1)))
    }
}
