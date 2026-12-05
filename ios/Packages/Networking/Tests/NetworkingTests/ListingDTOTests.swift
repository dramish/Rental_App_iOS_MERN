import XCTest
@testable import Networking

final class ListingDTOTests: XCTestCase {
    func testDecodesDraftResponseAndIgnoresUnknownFields() throws {
        let json = """
        {"draftId":"64b7f0f2a1b2c3d4e5f60718",
         "draft":{"title":"Canon EOS R50","description":null,"category":"cameras","dailyPriceMinor":80000,"depositMinor":500000,"totalQty":2},
         "confidence":{"title":0.9,"description":0,"category":0.8,"dailyPriceMinor":0.95,"depositMinor":0.95,"totalQty":0.9,"futureField":1},
         "missingFields":["description","someFutureField"],
         "lowConfidenceFields":["category"],
         "source":{"images":1,"transcript":true},
         "provider":"fake","latencyMs":12}
        """.data(using: .utf8)!
        let res = try JSONDecoder().decode(ListingDraftResponse.self, from: json)
        XCTAssertEqual(res.draft.dailyPriceMinor, 80000)
        XCTAssertNil(res.draft.description)
        XCTAssertEqual(res.missing, [.description]) // unknown field names are dropped, not fatal
        XCTAssertEqual(res.lowConfidence, [.category])
    }

    func testRequestEncodesBase64ImagesAndOmitsNilDraftId() throws {
        let req = ListingDraftRequest(images: [DraftImage(jpegData: Data([0x41, 0x42, 0x43]))], transcript: "a drill")
        let obj = try JSONSerialization.jsonObject(with: JSONEncoder().encode(req)) as? [String: Any]
        let image = (obj?["images"] as? [[String: Any]])?.first
        XCTAssertEqual(image?["mediaType"] as? String, "image/jpeg")
        XCTAssertEqual(image?["data"] as? String, "QUJD")

        let sku = CreateSkuRequest(title: "t", description: "", category: "tools", totalQty: 1, dailyPriceMinor: 100, depositMinor: 0)
        let skuObj = try JSONSerialization.jsonObject(with: JSONEncoder().encode(sku)) as? [String: Any]
        XCTAssertNil(skuObj?["aiDraftId"])
        XCTAssertEqual(skuObj?["currency"] as? String, "INR")
    }

    func testEndpointTimeoutDefaultsToNil() {
        XCTAssertNil(Endpoint(path: "v1/x").timeout)
        XCTAssertEqual(Endpoint(path: "v1/x", timeout: 5).timeout, 5)
    }
}
