import SwiftUI
import AppCore
import Networking

public struct ShopRootView: View {
    private let session: Session
    public init(session: Session) { self.session = session }

    public var body: some View {
        NavigationStack {
            // TBI: a "My listings" tab needs GET /v1/skus filtered by shop (the catalog endpoint has no shop filter yet),
            // plus the shop dashboard from the README's "Not built" list. Until then the app is the create flow only.
            CreateListingView(session: session)
                .toolbar {
                    ToolbarItem(placement: .primaryAction) {
                        Menu {
                            Button("Sign out", role: .destructive) { Task { await session.signOut() } }
                        } label: {
                            Image(systemName: "person.crop.circle")
                        }
                        .accessibilityLabel("Account")
                    }
                }
        }
    }
}
