/**
 * ImageEncoder — Texture → base64 JPEG or PNG (no data: prefix), and raw JPEG bytes.
 * Works on camera stills and on imported texture assets.
 *
 * Use PNG for the skin photo: Meshy's retexture rejects the Lens's JPEGs as "invalid input" (tested with a
 * Lens Studio Preview JPEG; the same image as PNG works). Its multi-image-to-3d accepts the JPEGs fine.
 */

export function encodeTextureToJpegBase64(
  texture: Texture,
  quality: CompressionQuality = CompressionQuality.HighQuality
): Promise<string> {
  return encodeTexture(texture, EncodingType.Jpg, quality)
}

/** Lossless, so larger than JPEG: about 1 MB for a 740×494 photo. */
export function encodeTextureToPngBase64(texture: Texture): Promise<string> {
  return encodeTexture(texture, EncodingType.Png, CompressionQuality.HighQuality)
}

export async function encodeTextureToJpegBytes(
  texture: Texture,
  quality: CompressionQuality = CompressionQuality.HighQuality
): Promise<Uint8Array> {
  const b64 = await encodeTextureToJpegBase64(texture, quality)
  return Base64.decode(b64)
}

function encodeTexture(texture: Texture, type: EncodingType, quality: CompressionQuality): Promise<string> {
  const name = type === EncodingType.Png ? "PNG" : "JPEG"
  return new Promise<string>((resolve, reject) => {
    if (!texture) {
      reject(new Error(`encode ${name}: texture is missing`))
      return
    }
    Base64.encodeTextureAsync(
      texture,
      (encoded: string) => resolve(encoded),
      () => reject(new Error(`Base64.encodeTextureAsync (${name}) failed`)),
      quality,
      type
    )
  })
}
