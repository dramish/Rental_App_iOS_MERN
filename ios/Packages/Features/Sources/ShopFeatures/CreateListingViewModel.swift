import Foundation
import Observation
import AppCore
import Networking

@MainActor
@Observable
final class CreateListingViewModel {
    enum DraftPhase: Equatable { case idle, drafting, drafted }
    enum PublishPhase: Equatable { case idle, publishing, failed(String) }

    static let maxPhotos = 5

    var form = ListingForm()
    var photos: [Data] = []        // already downsampled JPEGs
    var transcript = ""            // spoken or typed; editable before sending
    private(set) var draftPhase: DraftPhase = .idle
    private(set) var publishPhase: PublishPhase = .idle
    var notice: String?
    private(set) var published: [Sku] = [] // TBI: replace with the shop's real listings once the catalog can filter by shop

    private let session: Session
    private var draftTask: Task<Void, Never>?
    /// One key per publish intent: a retry of the SAME request reuses it, an edited request gets a new one.
    private var pendingPublish: (key: String, request: CreateSkuRequest)?

    init(session: Session) { self.session = session }

    var trimmedTranscript: String { transcript.trimmingCharacters(in: .whitespacesAndNewlines) }
    var canDraft: Bool { draftPhase != .drafting && (!photos.isEmpty || !trimmedTranscript.isEmpty) }

    // MARK: Photos

    func addPhoto(_ raw: Data) async {
        guard photos.count < Self.maxPhotos else { return }
        let jpeg = await Task.detached(priority: .userInitiated) { ImageDownsampler.jpeg(from: raw) }.value
        guard let jpeg else { notice = "That photo could not be read."; return }
        guard photos.count < Self.maxPhotos else { return } // re-check: several photos may be loading at once
        photos.append(jpeg)
    }

    func removePhoto(at index: Int) {
        guard photos.indices.contains(index) else { return }
        photos.remove(at: index)
    }

    // MARK: Draft

    func startDraft() {
        guard canDraft else {
            notice = "Add a photo or describe the item first."
            return
        }
        draftTask?.cancel()
        draftTask = Task { await runDraft() }
    }

    func cancelDraft() {
        draftTask?.cancel()
        draftTask = nil
        draftPhase = .idle
    }

    private func runDraft() async {
        draftPhase = .drafting
        notice = nil
        let request = ListingDraftRequest(images: photos.map { DraftImage(jpegData: $0) }, transcript: trimmedTranscript)
        do {
            let response = try await session.api.draftListing(request, timeout: 20)
            guard !Task.isCancelled else { return } // the shop cancelled or started over: drop the stale answer
            form.apply(response)
            draftPhase = .drafted
        } catch {
            guard !Task.isCancelled else { return }
            draftPhase = .idle
            // Never block the shop: the manual form is untouched and still works.
            notice = Self.fallbackMessage(for: error)
        }
    }

    static func fallbackMessage(for error: Error) -> String {
        if let api = error as? APIError, case .server(let status, let code, _) = api {
            if status == 429 { return "Too many AI drafts for now. Please fill the form in manually." }
            if code == "draft_timeout" { return "The AI took too long. You can fill the form in manually." }
        }
        if let url = error as? URLError {
            switch url.code {
            case .timedOut: return "The AI took too long. You can fill the form in manually."
            case .notConnectedToInternet, .networkConnectionLost: return "You're offline. Quick List needs a connection; fill the form in manually."
            default: break
            }
        }
        return "AI draft isn't available right now. You can fill the form in manually."
    }

    // MARK: Publish

    func publish() async {
        guard publishPhase != .publishing, form.canPublish, let request = form.makeRequest() else { return }
        let key: String
        if let pending = pendingPublish, pending.request == request {
            key = pending.key
        } else {
            key = UUID().uuidString
            pendingPublish = (key, request)
        }
        publishPhase = .publishing
        do {
            let sku = try await session.api.createSku(request, idempotencyKey: key)
            published.insert(sku, at: 0)
            pendingPublish = nil
            reset()
        } catch let APIError.server(_, code, message) {
            publishPhase = .failed(message ?? code ?? "Could not publish.")
        } catch {
            publishPhase = .failed("Could not reach the server. Nothing was lost: tap Publish to try again.")
        }
    }

    func reset() {
        draftTask?.cancel()
        form.reset()
        photos = []
        transcript = ""
        draftPhase = .idle
        publishPhase = .idle
        notice = nil
    }
}
