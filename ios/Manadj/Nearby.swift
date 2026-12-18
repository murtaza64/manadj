import AVFoundation
import CoreImage.CIFilterBuiltins
import CryptoKit
import ManadjCore
import Network
import SwiftUI
import VisionKit

struct Loan: Codable, Identifiable, Sendable {
  let id: UUID
  let title: String
  let ext: String
  let expiry: Date
  static let week: TimeInterval = 7 * 24 * 3600
  static let limit = 64 * 1024 * 1024
  static let formats = ["mp3", "m4a", "wav", "flac", "aif", "aiff", "aac"]
  static var folder: URL { URL.cachesDirectory.appendingPathComponent("nearby-audio") }
  var url: URL { Self.folder.appendingPathComponent(id.uuidString).appendingPathExtension(ext) }
  func available(at now: Date) -> Bool {
    expiry > now && expiry.timeIntervalSince(now) <= Self.week && Self.formats.contains(ext)
  }
  static func current(now: Date = Date()) -> [Loan] {
    let fm = FileManager.default
    let entries = (try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    return entries.filter { $0.pathExtension == "json" }.compactMap { file in
      guard let bytes = try? Data(contentsOf: file),
        let loan = try? JSONDecoder().decode(Loan.self, from: bytes),
        loan.id.uuidString == file.deletingPathExtension().lastPathComponent,
        formats.contains(loan.ext)
      else { return nil }
      guard loan.available(at: now), fm.fileExists(atPath: loan.url.path) else {
        try? fm.removeItem(at: loan.url)
        try? fm.removeItem(at: file)
        return nil
      }
      return loan
    }.sorted { $0.expiry > $1.expiry }
  }
  static func seal(url: URL, title: String, key: SymmetricKey) throws -> Data {
    let ext = url.pathExtension.lowercased()
    guard formats.contains(ext),
      let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 0, size <= limit
    else { throw AppFailure("Choose downloaded audio up to 64 MiB.") }
    var data = Data(
      (ext + "\n" + String(title.prefix(160)).replacingOccurrences(of: "\n", with: " ") + "\n").utf8
    )
    data.append(try Data(contentsOf: url))
    guard let box = try AES.GCM.seal(data, using: key).combined else {
      throw AppFailure("Unable to prepare audio.")
    }
    return box
  }
  static func receive(_ packet: Data, key: SymmetricKey) throws {
    let data = try AES.GCM.open(AES.GCM.SealedBox(combined: packet), using: key)
    let parts = data.split(separator: 10, maxSplits: 2, omittingEmptySubsequences: false)
    guard parts.count == 3, parts[1].count <= 1024, !parts[2].isEmpty, parts[2].count <= limit,
      let ext = String(data: parts[0], encoding: .utf8), formats.contains(ext)
    else { throw AppFailure("Invalid audio packet.") }
    let loan = Loan(
      id: UUID(), title: String(decoding: parts[1], as: UTF8.self), ext: ext,
      expiry: Date().addingTimeInterval(week))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let receipt = loan.url.deletingPathExtension().appendingPathExtension("json")
    try JSONEncoder().encode(loan).write(to: receipt, options: .atomic)
    try parts[2].write(to: loan.url, options: .atomic)
  }
}

struct NearbyCode: Sendable {
  let name: String
  let key: SymmetricKey
  init() {
    name = UUID().uuidString
    key = SymmetricKey(size: .bits256)
  }
  var text: String {
    "manaDJ1:" + name + ":" + key.withUnsafeBytes { Data($0).base64EncodedString() }
  }
  init?(_ text: String) {
    let fields = text.components(separatedBy: ":")
    guard fields.count == 3, fields[0] == "manaDJ1", UUID(uuidString: fields[1]) != nil,
      let data = Data(base64Encoded: fields[2]), data.count == 32
    else { return nil }
    name = fields[1]
    key = SymmetricKey(data: data)
  }
  var image: UIImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 6, y: 6)),
      let cg = CIContext().createCGImage(output, from: output.extent)
    else { return nil }
    return UIImage(cgImage: cg)
  }
}

@MainActor final class NearbyLink: ObservableObject {
  @Published var message = ""
  @Published var qr: UIImage?
  @Published var working = false
  @Published var loans = Loan.current()
  private var listener: NWListener?
  private var connection: NWConnection?
  private var timeout: Task<Void, Never>?
  private var generation = UUID()
  private let service = "_manadj-loan._tcp"
  private var parameters: NWParameters {
    let p = NWParameters.tcp
    p.requiredInterfaceType = .wifi
    return p
  }
  func stop(_ message: String = "") {
    generation = UUID()
    timeout?.cancel()
    listener?.cancel()
    listener = nil
    connection?.cancel()
    connection = nil
    qr = nil
    working = false
    self.message = message
  }
  private func start() -> UUID {
    stop()
    working = true
    timeout = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(120)) } catch { return }
      self?.stop("Link expired. Check Wi-Fi and Local Network access, then try again.")
    }
    return generation
  }
  func offer(url: URL, title: String) {
    let id = start()
    let code = NearbyCode()
    message = "Preparing audio…"
    Task {
      do {
        let packet = try await Task.detached {
          try Loan.seal(url: url, title: title, key: code.key)
        }.value
        guard id == generation else { return }
        let server = try NWListener(using: parameters)
        listener = server
        server.service = .init(name: code.name, type: service)
        server.stateUpdateHandler = { [weak self] state in
          Task { @MainActor in
            guard let self, id == self.generation else { return }
            switch state {
            case .ready:
              self.qr = code.image
              self.message = "Show this code to one friend on your Wi-Fi. Valid for two minutes."
            case .failed: self.stop("Check Wi-Fi and Local Network permission.")
            default: break
            }
          }
        }
        server.newConnectionHandler = { [weak self] peer in
          Task { @MainActor in
            guard let self, self.generation == id, self.connection == nil else {
              peer.cancel()
              return
            }
            self.connection = peer
            peer.start(queue: .main)
            // Authenticate the scanner before sending the encrypted track.
            peer.receive(minimumIncompleteLength: 32, maximumLength: 32) {
              [weak self] data, _, _, _ in
              Task { @MainActor in
                guard let self, self.generation == id else { return }
                guard let data,
                  HMAC<SHA256>.isValidAuthenticationCode(
                    data, authenticating: Data(code.name.utf8), using: code.key)
                else {
                  peer.cancel()
                  self.connection = nil
                  return
                }
                self.listener?.cancel()
                self.qr = nil
                self.message = "Sending…"
                peer.send(
                  content: packet, contentContext: .finalMessage, isComplete: true,
                  completion: .contentProcessed { [weak self] error in
                    Task { @MainActor in
                      guard let self, self.generation == id else { return }
                      self.stop(
                        error == nil
                          ? "Sent. Ask your friend to check Borrowed." : "Transfer interrupted.")
                    }
                  })
              }
            }
          }
        }
        server.start(queue: .main)
      } catch { if id == generation { stop(error.localizedDescription) } }
    }
  }
  func borrow(_ code: NearbyCode) {
    let id = start()
    message = "Receiving over Wi-Fi…"
    let peer = NWConnection(
      to: .service(name: code.name, type: service, domain: "local.", interface: nil),
      using: parameters)
    connection = peer
    peer.start(queue: .main)
    let proof = Data(HMAC<SHA256>.authenticationCode(for: Data(code.name.utf8), using: code.key))
    peer.send(content: proof, completion: .idempotent)
    Task {
      do {
        var packet = Data()
        while true {
          let result: (Data, Bool) = try await withCheckedThrowingContinuation { continuation in
            peer.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) {
              bytes, _, end, error in
              if let error {
                continuation.resume(throwing: error)
              } else {
                continuation.resume(returning: (bytes ?? Data(), end))
              }
            }
          }
          guard id == generation else { return }
          packet.append(result.0)
          guard packet.count <= Loan.limit + 2048 else { throw AppFailure("Track is too large.") }
          if result.1 { break }
        }
        let received = packet
        try await Task.detached { try Loan.receive(received, key: code.key) }.value
        guard id == generation else { return }
        loans = Loan.current()
        stop("Ready to play for seven days.")
      } catch {
        if id == generation {
          stop("Couldn’t link. Check both phones are on the same Wi-Fi and scan a fresh code.")
        }
      }
    }
  }
}

private struct LoanScanner: UIViewControllerRepresentable {
  let result: (String?) -> Void
  func makeCoordinator() -> Delegate { Delegate(result) }
  func makeUIViewController(context: Context) -> DataScannerViewController {
    let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])])
    scanner.delegate = context.coordinator
    Task { @MainActor in
      do { try scanner.startScanning() } catch { result(nil) }
    }
    return scanner
  }
  func updateUIViewController(_ view: DataScannerViewController, context: Context) {}
  @MainActor final class Delegate: NSObject, DataScannerViewControllerDelegate {
    let result: (String?) -> Void
    init(_ result: @escaping (String?) -> Void) { self.result = result }
    func dataScanner(
      _ scanner: DataScannerViewController, didAdd added: [RecognizedItem],
      allItems: [RecognizedItem]
    ) {
      for case .barcode(let item) in added {
        scanner.stopScanning()
        result(item.payloadStringValue)
        return
      }
    }
  }
}

struct NearbyView: View {
  @EnvironmentObject private var model: AppModel
  @Environment(\.dismiss) private var dismiss
  @StateObject private var link = NearbyLink()
  @State private var scanning = false
  @State private var search = ""
  var offered: LibraryTrack?
  var scanImmediately = false
  private func scan() async {
    guard DataScannerViewController.isSupported, await AVCaptureDevice.requestAccess(for: .video),
      DataScannerViewController.isAvailable
    else {
      link.message = "Allow Camera in Settings on a supported iPhone."
      return
    }
    scanning = true
  }
  var body: some View {
    NavigationStack {
      List {
        if !link.message.isEmpty { Text(link.message) }
        if let qr = link.qr {
          Image(uiImage: qr).interpolation(.none).resizable().scaledToFit().padding(16).background(
            .white)
        }
        if link.working {
          Button("Stop sharing or receiving") { link.stop() }
        } else {
          Button("Scan QR code to link") { Task { await scan() } }
          Text(
            "On the same Wi-Fi, scan your friend's code. Borrowed audio stays in this phone’s cache for up to seven days."
          )
          if !link.loans.isEmpty {
            Section("Borrowed") {
              ForEach(link.loans) { loan in
                VStack(alignment: .leading) {
                  Text(loan.title)
                  Text("Expires " + loan.expiry.formatted()).font(.caption)
                  HStack {
                    ForEach(0..<2) { deck in
                      Button("Load " + Ink.deckName(deck)) {
                        guard loan.available(at: Date()) else {
                          link.loans = Loan.current()
                          return
                        }
                        model.importFile(
                          loan.url, deck: deck, title: loan.title, artist: "Borrowed",
                          borrowed: true)
                        dismiss()
                      }.buttonStyle(.borderless)
                    }
                  }
                }
              }
            }
          }
          Section("Lend a downloaded track") {
            Text(
              "Share only music you have permission to lend. Keep this screen open until the transfer finishes."
            )
            if let offered {
              Button(offered.title) { offer(offered) }
            } else {
              TextField("Find a downloaded track", text: $search)
              ForEach(
                (model.snapshot?.tracks ?? []).filter {
                  model.downloaded.contains($0.id)
                    && (search.isEmpty || $0.title.localizedCaseInsensitiveContains(search))
                }
              ) { track in
                Button(track.title) { offer(track) }
              }
            }
          }
        }
      }.navigationTitle("Nearby").toolbar { Button("Done") { dismiss() } }
        .sheet(isPresented: $scanning) {
          LoanScanner { raw in
            scanning = false
            guard let raw, let code = NearbyCode(raw) else {
              link.message = "Scan a manaDJ nearby code."
              return
            }
            link.borrow(code)
          }
        }
    }.task { if scanImmediately && link.loans.isEmpty { await scan() } }
      .onDisappear { link.stop() }
  }
  private func offer(_ track: LibraryTrack) {
    Task {
      do {
        let url: URL
        if offered != nil {
          url = try model.ownerLibrary.file(track)
          guard FileManager.default.fileExists(atPath: url.path) else {
            throw AppFailure("Load this track once to download it before lending.")
          }
        } else {
          url = try await model.lendingFile(track)
        }
        link.offer(url: url, title: track.title)
      } catch { link.message = error.localizedDescription }
    }
  }
}
