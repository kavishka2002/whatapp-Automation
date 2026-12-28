import jsQR from 'jsqr'

export function decodeQrPixels(data: Uint8ClampedArray, width: number, height: number): string | null {
  if (width < 1 || height < 1 || data.length < width * height * 4) return null
  return jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })?.data ?? null
}
