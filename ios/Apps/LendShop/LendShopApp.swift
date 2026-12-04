import SwiftUI
import AppCore
import AuthFeature
import ShopFeatures

enum AppConfig {
    static var apiURL: URL {
        let raw = Bundle.main.object(forInfoDictionaryKey: "LendAPIURL") as? String ?? "http://localhost:3000"
        return URL(string: raw) ?? URL(string: "http://localhost:3000")!
    }
}

@main
struct LendShopApp: App {
    @State private var session = Session(baseURL: AppConfig.apiURL)

    var body: some Scene {
        WindowGroup {
            Group {
                if session.isRestoring {
                    ProgressView()
                } else if session.user != nil {
                    ShopRootView(session: session)
                } else {
                    AuthView(session: session, role: .shop)
                }
            }
            .task { await session.restore() }
        }
    }
}
