import { describe, expect, it } from 'vitest'
import QRCode from 'qrcode'
import { PNG } from 'pngjs'
import { decodeQrPixels } from '../src/renderer/qr-reader'

describe('pickup QR reader', () => {
  it('decodes current and earlier customer ticket QR image settings', async () => {
    for (const settings of [
      { width: 800, margin: 4, errorCorrectionLevel: 'H' as const },
      { width: 640, margin: 2, errorCorrectionLevel: 'Q' as const },
    ]) {
      const png = await QRCode.toBuffer('PF-0014', { type: 'png', ...settings })
      const image = PNG.sync.read(png)
      expect(decodeQrPixels(new Uint8ClampedArray(image.data), image.width, image.height)).toBe('PF-0014')
    }
  })

  it('returns no code for an empty camera frame', () => {
    expect(decodeQrPixels(new Uint8ClampedArray(64 * 64 * 4), 64, 64)).toBeNull()
  })
})
