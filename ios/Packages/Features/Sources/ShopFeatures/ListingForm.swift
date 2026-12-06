import Foundation
import Networking
import DesignSystem

/// The Create Listing form, as plain data. All the Quick List rules live here (not in the view) so they can be unit tested:
///  - AI never overwrites what the shop typed.
///  - A field the AI filled keeps its badge until the shop edits it or confirms it.
///  - AI-filled money (price, deposit) must be confirmed before Publish is enabled.
///  - Prices are typed in rupees and converted to integer minor units only when the request is built.
struct ListingForm: Equatable {
    var title = ""
    var details = ""
    var category = ""
    var dailyPrice = ""   // rupees, as typed
    var deposit = ""      // rupees, as typed
    var quantity = ""

    /// Filled by the AI and not yet touched by the shop.
    private(set) var aiFilled: Set<DraftField> = []
    /// AI-filled fields the shop should look at: low confidence, or money.
    private(set) var needsCheck: Set<DraftField> = []
    /// Fields the AI could not fill. Highlighted until the shop fills them.
    private(set) var aiMissing: Set<DraftField> = []
    private(set) var draftId: String?

    // MARK: Field access

    func text(_ f: DraftField) -> String {
        switch f {
        case .title: return title
        case .description: return details
        case .category: return category
        case .dailyPriceMinor: return dailyPrice
        case .depositMinor: return deposit
        case .totalQty: return quantity
        }
    }

    private mutating func set(_ f: DraftField, _ value: String) {
        switch f {
        case .title: title = value
        case .description: details = value
        case .category: category = value
        case .dailyPriceMinor: dailyPrice = value
        case .depositMinor: deposit = value
        case .totalQty: quantity = value
        }
    }

    private func isEmpty(_ f: DraftField) -> Bool { text(f).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    // MARK: Applying a draft

    mutating func apply(_ response: ListingDraftResponse) {
        draftId = response.draftId
        let d = response.draft
        let values: [(DraftField, String?)] = [
            (.title, d.title),
            (.description, d.description),
            (.category, d.category),
            (.dailyPriceMinor, d.dailyPriceMinor.map(Money.majorString(minor:))),
            (.depositMinor, d.depositMinor.map(Money.majorString(minor:))),
            (.totalQty, d.totalQty.map(String.init)),
        ]
        for (field, value) in values {
            guard let value, !value.isEmpty else { continue }
            // Never overwrite the shop's own typing. A previous AI fill that is still untouched may be replaced.
            guard isEmpty(field) || aiFilled.contains(field) else { continue }
            set(field, value)
            aiFilled.insert(field)
            needsCheck.remove(field)
            if field.isMoney || response.lowConfidence.contains(field) { needsCheck.insert(field) }
        }
        // The description is optional, so an empty one is not something to shout about.
        aiMissing = response.missing.filter { $0 != .description && isEmpty($0) }
    }

    // MARK: Editing and confirming

    /// Call from a text field's Binding setter (not from onChange: that would also fire when the AI fills the field).
    mutating func setUserText(_ f: DraftField, _ value: String) {
        guard value != text(f) else { return }
        set(f, value)
        userEdited(f)
    }

    /// Any edit makes the value the shop's own: the badge goes away and it counts as confirmed.
    mutating func userEdited(_ f: DraftField) {
        aiFilled.remove(f)
        needsCheck.remove(f)
        if !isEmpty(f) { aiMissing.remove(f) }
    }

    /// "Looks right" without changing the value.
    mutating func confirm(_ f: DraftField) {
        aiFilled.remove(f)
        needsCheck.remove(f)
    }

    mutating func reset() { self = ListingForm() }

    // MARK: Publish rules

    /// AI-filled price/deposit the shop has not confirmed yet.
    var unconfirmedMoney: [DraftField] { [.dailyPriceMinor, .depositMinor].filter { aiFilled.contains($0) } }

    /// nil until every required field is valid.
    func makeRequest() -> CreateSkuRequest? {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let c = category.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t.count <= 120, !c.isEmpty, c.count <= 40,
              let qty = Int(quantity.trimmingCharacters(in: .whitespaces)), qty >= 1, qty <= 10_000,
              let rate = Money.minor(fromMajor: dailyPrice),
              let dep = Money.minor(fromMajor: deposit) else { return nil }
        let desc = details.trimmingCharacters(in: .whitespacesAndNewlines)
        guard desc.count <= 2000 else { return nil }
        return CreateSkuRequest(title: t, description: desc, category: c, totalQty: qty,
                                dailyPriceMinor: rate, depositMinor: dep, aiDraftId: draftId)
    }

    var canPublish: Bool { makeRequest() != nil && unconfirmedMoney.isEmpty }

    /// Why Publish is disabled, in words, for the footer under the button.
    var publishBlocker: String? {
        if !unconfirmedMoney.isEmpty { return "Confirm the AI-filled price and deposit (tap “Looks right” or edit them)." }
        if makeRequest() == nil { return "Fill in title, category, quantity, daily price and deposit." }
        return nil
    }
}
