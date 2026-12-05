import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Shrinks a photo before it is sent to the draft endpoint.
/// Why: a 12 MP camera photo is 3-5 MB; the model does not need it, and the request body limit is 8 MB for up to 5 photos.
/// Re-encoding also drops EXIF metadata (including GPS location) because only the pixels are written back.
enum ImageDownsampler {
    static func jpeg(from data: Data, maxDimension: Int = 1280, quality: Double = 0.7) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, // bake in the EXIF orientation
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxDimension,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }
}
