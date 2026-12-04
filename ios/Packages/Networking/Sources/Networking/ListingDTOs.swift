import Foundation

/// The Sku fields that Quick List can fill. Raw values match the backend.
public enum DraftField: String, Codable, Sendable, CaseIterable, Hashable {
    case title, description, category, dailyPriceMinor, depositMinor, totalQty

    /// A wrong value here costs real money (the deposit is authorized on a card), so it is never trusted without a tap.
    public var isMoney: Bool { self == .dailyPriceMinor || self == .depositMinor }
}

public struct DraftImage: Codable, Sendable, Equatable {
    public let mediaType: String
    public let data: String // base64, no "data:" prefix
    public init(jpegData: Data) {
        mediaType = "image/jpeg"
        data = jpegData.base64EncodedString()
    }
}

public struct ListingDraftRequest: Codable, Sendable, Equatable {
    public let images: [DraftImage]
    public let transcript: String
    public init(images: [DraftImage], transcript: String) {
        self.images = images
        self.transcript = transcript
    }
}

public struct ListingDraft: Codable, Sendable, Equatable {
    public let title: String?
    public let description: String?
    public let category: String?
    public let dailyPriceMinor: Int?
    public let depositMinor: Int?
    public let totalQty: Int?
    public init(title: String? = nil, description: String? = nil, category: String? = nil,
                dailyPriceMinor: Int? = nil, depositMinor: Int? = nil, totalQty: Int? = nil) {
        self.title = title; self.description = description; self.category = category
        self.dailyPriceMinor = dailyPriceMinor; self.depositMinor = depositMinor; self.totalQty = totalQty
    }
}

public struct ListingDraftResponse: Codable, Sendable, Equatable {
    public let draftId: String
    public let draft: ListingDraft
    /// 0 for a missing field. Keyed by DraftField raw value; unknown keys from a newer server are ignored.
    public let confidence: [String: Double]
    public let missingFields: [String]
    public let lowConfidenceFields: [String]
    public let provider: String
    public let latencyMs: Int

    public init(draftId: String, draft: ListingDraft, confidence: [String: Double] = [:],
                missingFields: [String] = [], lowConfidenceFields: [String] = [], provider: String = "test", latencyMs: Int = 0) {
        self.draftId = draftId; self.draft = draft; self.confidence = confidence
        self.missingFields = missingFields; self.lowConfidenceFields = lowConfidenceFields
        self.provider = provider; self.latencyMs = latencyMs
    }

    public var missing: Set<DraftField> { Set(missingFields.compactMap(DraftField.init(rawValue:))) }
    public var lowConfidence: Set<DraftField> { Set(lowConfidenceFields.compactMap(DraftField.init(rawValue:))) }
}

public struct CreateSkuRequest: Codable, Sendable, Equatable {
    public let title: String
    public let description: String
    public let category: String
    public let images: [String] // TBI: image upload is not built yet, so this stays empty
    public let totalQty: Int
    public let bufferDays: Int
    public let dailyPriceMinor: Int
    public let depositMinor: Int
    public let currency: String
    /// Set when the form was pre-filled by Quick List, so the server can measure which fields were edited.
    public let aiDraftId: String?

    public init(title: String, description: String, category: String, images: [String] = [], totalQty: Int,
                bufferDays: Int = 0, dailyPriceMinor: Int, depositMinor: Int, currency: String = "INR", aiDraftId: String? = nil) {
        self.title = title; self.description = description; self.category = category; self.images = images
        self.totalQty = totalQty; self.bufferDays = bufferDays; self.dailyPriceMinor = dailyPriceMinor
        self.depositMinor = depositMinor; self.currency = currency; self.aiDraftId = aiDraftId
    }
}
