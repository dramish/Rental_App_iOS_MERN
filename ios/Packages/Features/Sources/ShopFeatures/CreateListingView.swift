import SwiftUI
import PhotosUI
import AppCore
import Networking
import DesignSystem
#if canImport(UIKit)
import UIKit
#endif

public struct CreateListingView: View {
    @State private var model: CreateListingViewModel
    @State private var speech = SpeechTranscriber()
    @State private var pickerItems: [PhotosPickerItem] = []
    @State private var dictationBase = ""
    #if os(iOS)
    @State private var showCamera = false
    #endif

    public init(session: Session) {
        _model = State(initialValue: CreateListingViewModel(session: session))
    }

    public var body: some View {
        Form {
            quickListSection
            detailsSection
            publishSection
            if !model.published.isEmpty { publishedSection }
        }
        .navigationTitle("New listing")
        .inlineTitle()
        .onChange(of: pickerItems) { _, items in
            guard !items.isEmpty else { return }
            Task {
                for item in items {
                    if let data = try? await item.loadTransferable(type: Data.self) { await model.addPhoto(data) }
                }
                pickerItems = []
            }
        }
        .onChange(of: speech.transcript) { _, new in
            guard !new.isEmpty else { return }
            // Dictation appends to whatever the shop already typed, instead of replacing it.
            model.transcript = dictationBase.isEmpty ? new : dictationBase + " " + new
        }
        #if os(iOS)
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { data in
                showCamera = false
                if let data { Task { await model.addPhoto(data) } }
            }
            .ignoresSafeArea()
        }
        #endif
    }

    // MARK: Quick List

    private var quickListSection: some View {
        Section {
            VStack(alignment: .leading, spacing: Spacing.m) {
                Label("Quick List with AI", systemImage: "sparkles").font(.headline)
                Text("Add photos and say what you are renting. Photos give the item; rate, deposit and how many come from what you say. You review everything before it goes live.")
                    .font(.footnote).foregroundStyle(.secondary)

                HStack(spacing: Spacing.s) {
                    PhotosPicker(selection: $pickerItems, maxSelectionCount: max(1, CreateListingViewModel.maxPhotos - model.photos.count), matching: .images) {
                        Label("Photos", systemImage: "photo.on.rectangle")
                    }
                    .disabled(model.photos.count >= CreateListingViewModel.maxPhotos)
                    #if os(iOS)
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        Button { showCamera = true } label: { Label("Camera", systemImage: "camera") }
                            .disabled(model.photos.count >= CreateListingViewModel.maxPhotos)
                    }
                    #endif
                    Button(action: toggleDictation) {
                        Label(speech.state == .listening ? "Stop" : "Speak",
                              systemImage: speech.state == .listening ? "stop.circle.fill" : "mic.fill")
                    }
                    .tint(speech.state == .listening ? .red : .accentColor)
                }
                .buttonStyle(.bordered)

                thumbnails

                TextField("Or type: “3 Canon R50 kits, ₹800 a day, ₹5,000 deposit”", text: $model.transcript, axis: .vertical)
                    .lineLimit(2...6)
                speechStatus

                if let notice = model.notice { NoticeBanner(notice) { model.notice = nil } }

                Button { model.startDraft() } label: {
                    if model.draftPhase == .drafting {
                        HStack(spacing: Spacing.s) { ProgressView().tint(.white); Text("Drafting…") }
                    } else {
                        Label("Fill form with AI", systemImage: "wand.and.stars")
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(!model.canDraft)
                if model.draftPhase == .drafting {
                    Button("Cancel", role: .cancel) { model.cancelDraft() }
                        .buttonStyle(.borderless).font(.footnote)
                }
            }
            .padding(.vertical, Spacing.xs)
        }
    }

    @ViewBuilder private var thumbnails: some View {
        #if canImport(UIKit)
        if !model.photos.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Spacing.s) {
                    ForEach(Array(model.photos.enumerated()), id: \.offset) { index, data in
                        ZStack(alignment: .topTrailing) {
                            if let image = UIImage(data: data) {
                                Image(uiImage: image).resizable().scaledToFill()
                                    .frame(width: 64, height: 64)
                                    .clipShape(RoundedRectangle(cornerRadius: 8))
                                    .accessibilityLabel("Photo \(index + 1)")
                            }
                            Button { model.removePhoto(at: index) } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(.white, .black.opacity(0.6))
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Remove photo \(index + 1)")
                        }
                    }
                }
            }
        }
        #endif
    }

    @ViewBuilder private var speechStatus: some View {
        switch speech.state {
        case .listening:
            Label(speech.isOnDevice ? "Listening… processed on this device" : "Listening… speech is processed by Apple",
                  systemImage: "waveform").font(.footnote).foregroundStyle(.red)
        case .denied:
            Text("Microphone or speech access is off. Type your note instead, or turn it on in Settings.")
                .font(.footnote).foregroundStyle(.secondary)
        case .unavailable:
            Text("Dictation isn't available here. Type your note instead.").font(.footnote).foregroundStyle(.secondary)
        case .idle, .requestingPermission:
            EmptyView()
        }
    }

    private func toggleDictation() {
        if speech.state == .listening {
            speech.stop()
        } else {
            dictationBase = model.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
            Task { await speech.start() }
        }
    }

    // MARK: Details

    private func binding(_ field: DraftField) -> Binding<String> {
        Binding(get: { model.form.text(field) }, set: { model.form.setUserText(field, $0) })
    }

    private var detailsSection: some View {
        Section("Details") {
            FieldRow(field: .title, form: model.form, onConfirm: { model.form.confirm(.title) }) {
                TextField("Title", text: binding(.title))
            }
            FieldRow(field: .description, form: model.form, onConfirm: { model.form.confirm(.description) }) {
                TextField("Description (optional)", text: binding(.description), axis: .vertical).lineLimit(1...4)
            }
            FieldRow(field: .category, form: model.form, onConfirm: { model.form.confirm(.category) }) {
                TextField("Category", text: binding(.category))
            }
            FieldRow(field: .totalQty, form: model.form, onConfirm: { model.form.confirm(.totalQty) }) {
                TextField("How many units", text: binding(.totalQty)).fieldKind(.quantity)
            }
            FieldRow(field: .dailyPriceMinor, form: model.form, onConfirm: { model.form.confirm(.dailyPriceMinor) }) {
                TextField("Price per day (₹)", text: binding(.dailyPriceMinor)).fieldKind(.money)
            }
            FieldRow(field: .depositMinor, form: model.form, onConfirm: { model.form.confirm(.depositMinor) }) {
                TextField("Refundable deposit (₹)", text: binding(.depositMinor)).fieldKind(.money)
            }
        }
    }

    // MARK: Publish

    private var publishSection: some View {
        Section {
            Button { Task { await model.publish() } } label: {
                if model.publishPhase == .publishing { ProgressView().tint(.white) } else { Text("Publish listing") }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(!model.form.canPublish || model.publishPhase == .publishing)

            if case .failed(let message) = model.publishPhase { ErrorBanner(message) }
            if let why = model.form.publishBlocker { Text(why).font(.footnote).foregroundStyle(.secondary) }
            // TBI: image upload (presigned URL) is not built, so photos only feed the AI draft and are not stored on the listing.
            if !model.photos.isEmpty {
                Text("Photos are used to draft the listing only. Image upload is not available yet.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    private var publishedSection: some View {
        Section("Published this session") {
            ForEach(model.published) { sku in
                VStack(alignment: .leading, spacing: Spacing.xs) {
                    Text(sku.title).font(.headline)
                    Text("\(Money.format(minor: sku.dailyPriceMinor, currency: sku.currency)) / day · \(sku.totalQty) units · \(sku.category)")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// One form row: the field, an "AI" badge while it holds an untouched AI value, and the hint underneath.
private struct FieldRow<Content: View>: View {
    let field: DraftField
    let form: ListingForm
    let onConfirm: () -> Void
    @ViewBuilder let content: Content

    private var filled: Bool { form.aiFilled.contains(field) }
    private var needsCheck: Bool { form.needsCheck.contains(field) }
    private var missing: Bool { form.aiMissing.contains(field) && form.text(field).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            HStack(alignment: .firstTextBaseline) {
                content
                if filled { AIBadge(needsCheck: needsCheck) }
            }
            if filled && needsCheck {
                HStack {
                    Text(field.isMoney ? "Check this amount before publishing." : "Low confidence. Please check.")
                        .font(.caption).foregroundStyle(.orange)
                    Spacer()
                    Button("Looks right", action: onConfirm).font(.caption.weight(.semibold)).buttonStyle(.borderless)
                }
            } else if missing {
                Text("The AI could not tell. Please fill this in.").font(.caption).foregroundStyle(.red)
            }
        }
    }
}
