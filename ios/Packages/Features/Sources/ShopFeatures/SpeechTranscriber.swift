import Foundation
import Observation

#if os(iOS)
import Speech
import AVFoundation

/// Live dictation with Apple's Speech framework. On-device when the device supports it, so there is no per-minute
/// transcription bill and the audio does not leave the phone. Only the resulting text goes to our backend.
@MainActor
@Observable
public final class SpeechTranscriber {
    public enum State: Equatable { case idle, requestingPermission, listening, denied, unavailable }

    public private(set) var state: State = .idle
    public private(set) var transcript = ""
    /// false means Apple's servers do the recognition (older device or unsupported locale). The UI says so.
    public private(set) var isOnDevice = false

    @ObservationIgnored private let recognizer: SFSpeechRecognizer?
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?
    @ObservationIgnored private let engine = AVAudioEngine()

    /// en-IN first: it handles Indian accents and ₹ amounts better than en-US. Falls back to the device default.
    public init(locale: Locale = Locale(identifier: "en-IN")) {
        recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer()
    }

    public func start() async {
        guard state != .listening, state != .requestingPermission else { return }
        guard let recognizer, recognizer.isAvailable else { state = .unavailable; return }
        state = .requestingPermission
        let speech = await Self.speechAuthorization()
        let mic = await AVAudioApplication.requestRecordPermission()
        guard speech == .authorized, mic else { state = .denied; return }

        do {
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
            try audio.setActive(true, options: .notifyOthersOnDeactivation)

            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            req.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
            isOnDevice = req.requiresOnDeviceRecognition
            request = req

            let input = engine.inputNode
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in
                req.append(buffer)
            }
            engine.prepare()
            try engine.start()

            transcript = ""
            state = .listening
            task = recognizer.recognitionTask(with: req) { [weak self] result, error in
                let text = result?.bestTranscription.formattedString
                let done = result?.isFinal == true || error != nil
                Task { @MainActor in
                    guard let self else { return }
                    if let text { self.transcript = text }
                    if done { self.finish() }
                }
            }
        } catch {
            cleanup()
            state = .unavailable
        }
    }

    /// Stops listening. The final text can still arrive a moment later and updates `transcript`.
    public func stop() {
        guard state == .listening else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        state = .idle
    }

    private func finish() {
        cleanup()
        if state == .listening { state = .idle }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func cleanup() {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        task?.cancel()
        task = nil
        request = nil
    }

    private static func speechAuthorization() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
    }
}

#else

/// macOS builds (package CI) have no AVAudioSession: same API, never listens.
@MainActor
@Observable
public final class SpeechTranscriber {
    public enum State: Equatable { case idle, requestingPermission, listening, denied, unavailable }
    public private(set) var state: State = .unavailable
    public private(set) var transcript = ""
    public private(set) var isOnDevice = false
    public init(locale: Locale = Locale(identifier: "en-IN")) {}
    public func start() async {}
    public func stop() {}
}

#endif
