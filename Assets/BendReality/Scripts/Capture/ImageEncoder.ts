/**
 * ImageEncoder — Texture → base64 JPEG (no data: prefix) and raw JPEG bytes.
 * Works on camera stills and on imported texture assets.
 */

export function encodeTextureToJpegBase64(
  texture: Texture,
  quality: CompressionQuality = CompressionQuality.HighQuality
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (!texture) {
      reject(new Error("encodeTextureToJpegBase64: texture is missing"))
      return
    }
    Base64.encodeTextureAsync(
      texture,
      (encoded: string) => resolve(encoded),
      () => reject(new Error("Base64.encodeTextureAsync failed")),
      quality,
      EncodingType.Jpg
    )
  })
}

export async function encodeTextureToJpegBytes(
  texture: Texture,
  quality: CompressionQuality = CompressionQuality.HighQuality
): Promise<Uint8Array> {
  const b64 = await encodeTextureToJpegBase64(texture, quality)
  return Base64.decode(b64)
}
