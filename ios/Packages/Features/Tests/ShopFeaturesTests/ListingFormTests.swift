import XCTest
import Networking
import DesignSystem
@testable import ShopFeatures

final class ListingFormTests: XCTestCase {
    private func response(
        draft: ListingDraft = ListingDraft(title: "Canon EOS R50", description: "Kit lens included.", category: "cameras",
                                           dailyPriceMinor: 80000, depositMinor: 500000, totalQty: 2),
        missing: [String] = [], low: [String] = []
    ) -> ListingDraftResponse {
        ListingDraftResponse(draftId: "64b7f0f2a1b2c3d4e5f60718", draft: draft, missingFields: missing, lowConfidenceFields: low)
    }

    func testApplyFillsEmptyFieldsAndMarksThemAsAI() {
        var form = ListingForm()
        form.apply(response())
        XCTAssertEqual(form.title, "Canon EOS R50")
        XCTAssertEqual(form.dailyPrice, "800")   // minor units shown as rupees
        XCTAssertEqual(form.deposit, "5000")
        XCTAssertEqual(form.quantity, "2")
        XCTAssertEqual(form.aiFilled, Set(DraftField.allCases))
    }

    func testNeverOverwritesWhatTheShopTyped() {
        var form = ListingForm()
        form.setUserText(.title, "My own title")
        form.apply(response())
        XCTAssertEqual(form.title, "My own title")
        XCTAssertFalse(form.aiFilled.contains(.title))
        XCTAssertEqual(form.category, "cameras")
    }

    func testAIFilledMoneyBlocksPublishUntilConfirmed() {
        var form = ListingForm()
        form.apply(response())
        XCTAssertEqual(Set(form.unconfirmedMoney), [.dailyPriceMinor, .depositMinor])
        XCTAssertFalse(form.canPublish)
        XCTAssertNotNil(form.publishBlocker)

        form.confirm(.dailyPriceMinor)
        XCTAssertFalse(form.canPublish) // deposit still unconfirmed
        form.confirm(.depositMinor)
        XCTAssertTrue(form.canPublish)
    }

    func testEditingAnAIFieldCountsAsConfirmingIt() {
        var form = ListingForm()
        form.apply(response())
        form.setUserText(.dailyPriceMinor, "900")
        form.setUserText(.depositMinor, "5500")
        XCTAssertTrue(form.canPublish)
        XCTAssertEqual(form.makeRequest()?.dailyPriceMinor, 90000)
        XCTAssertEqual(form.makeRequest()?.depositMinor, 550000)
        XCTAssertFalse(form.aiFilled.contains(.dailyPriceMinor))
    }

    func testMissingFieldsAreHighlightedUntilFilled() {
        var form = ListingForm()
        form.apply(response(draft: ListingDraft(title: "Drill", category: "tools"), missing: ["dailyPriceMinor", "depositMinor", "totalQty", "description"]))
        XCTAssertTrue(form.aiMissing.contains(.dailyPriceMinor))
        XCTAssertFalse(form.aiMissing.contains(.description)) // optional field: never flagged
        form.setUserText(.dailyPriceMinor, "250")
        XCTAssertFalse(form.aiMissing.contains(.dailyPriceMinor))
        XCTAssertTrue(form.aiMissing.contains(.depositMinor))
        XCTAssertEqual(form.dailyPrice, "250")
        XCTAssertFalse(form.canPublish) // deposit and quantity are still empty
    }

    func testLowConfidenceNonMoneyFieldNeedsCheckButDoesNotBlockPublish() {
        var form = ListingForm()
        form.apply(response(low: ["category"]))
        XCTAssertTrue(form.needsCheck.contains(.category))
        form.confirm(.dailyPriceMinor)
        form.confirm(.depositMinor)
        XCTAssertTrue(form.canPublish)
    }

    func testRequestCarriesMinorUnitsAndTheDraftId() throws {
        var form = ListingForm()
        form.apply(response())
        form.confirm(.dailyPriceMinor)
        form.confirm(.depositMinor)
        let request = try XCTUnwrap(form.makeRequest())
        XCTAssertEqual(request.dailyPriceMinor, 80000)
        XCTAssertEqual(request.depositMinor, 500000)
        XCTAssertEqual(request.totalQty, 2)
        XCTAssertEqual(request.aiDraftId, "64b7f0f2a1b2c3d4e5f60718")
        XCTAssertEqual(request.images, [])
    }

    func testInvalidInputBlocksPublish() {
        var form = ListingForm()
        form.setUserText(.title, "Drill")
        form.setUserText(.category, "tools")
        form.setUserText(.totalQty, "0")
        form.setUserText(.dailyPriceMinor, "12abc")
        form.setUserText(.depositMinor, "100")
        XCTAssertNil(form.makeRequest())
        form.setUserText(.totalQty, "1")
        XCTAssertNil(form.makeRequest()) // price still invalid
        form.setUserText(.dailyPriceMinor, "120.5")
        XCTAssertEqual(form.makeRequest()?.dailyPriceMinor, 12050)
        XCTAssertTrue(form.canPublish) // all typed by hand: nothing to confirm
    }

    func testASecondDraftReplacesUntouchedAIValuesButNotEditedOnes() {
        var form = ListingForm()
        form.apply(response())
        form.setUserText(.title, "Edited title")
        form.apply(response(draft: ListingDraft(title: "New AI title", category: "electronics", dailyPriceMinor: 70000, depositMinor: 300000, totalQty: 1)))
        XCTAssertEqual(form.title, "Edited title")
        XCTAssertEqual(form.category, "electronics")
        XCTAssertEqual(form.dailyPrice, "700")
    }
}

final class MoneyParsingTests: XCTestCase {
    func testParsesPlainAmountsToMinorUnits() {
        XCTAssertEqual(Money.minor(fromMajor: "800"), 80000)
        XCTAssertEqual(Money.minor(fromMajor: "5,000"), 500000)
        XCTAssertEqual(Money.minor(fromMajor: "₹799.50"), 79950)
        XCTAssertEqual(Money.minor(fromMajor: " 0 "), 0)
    }

    func testRejectsAnythingThatIsNotAPlainAmount() {
        for bad in ["", "abc", "12abc", "-5", "1.234", "1e3", "8 00", "₹"] {
            XCTAssertNil(Money.minor(fromMajor: bad), bad)
        }
    }

    func testFormatsMinorUnitsForTextFields() {
        XCTAssertEqual(Money.majorString(minor: 80000), "800")
        XCTAssertEqual(Money.majorString(minor: 79950), "799.50")
        XCTAssertEqual(Money.majorString(minor: 5), "0.05")
    }
}
