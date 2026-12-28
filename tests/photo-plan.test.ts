import { describe, expect, it } from 'vitest'
import type { FilePrintSettings } from '../src/types/models'
import { photoPrintGroups, selectedPhotoPageNumbers } from '../src/services/orders/photo-plan'

const photoSettings = (overrides: Partial<FilePrintSettings> = {}) => ({
  layoutMode: 'photo_grid',
  pageMode: 'all',
  currentPage: 1,
  selectedPages: 'all',
  pagesPerSheet: 4,
  copies: 2,
  sides: 'duplex',
  printerName: '',
  ...overrides,
} as FilePrintSettings)

describe('photo output planning', () => {
  it('calculates ten photos as three print sides and two duplex sheets per copy', () => {
    const files = Array.from({ length: 10 }, (_, index) => ({
      mime: 'image/jpeg',
      pageCount: 1,
      displayName: `photo-${index + 1}.jpg`,
      settings: photoSettings(),
    }))

    expect(photoPrintGroups(files)).toMatchObject([{
      photoCount: 10,
      photosPerSheet: 4,
      printSides: 3,
      paperSheetsPerCopy: 2,
      copies: 2,
      totalPaperSheets: 4,
    }])
  })

  it('excludes image files whose single photo is not selected', () => {
    const files = [
      { mime: 'image/jpeg', pageCount: 1, settings: photoSettings() },
      { mime: 'image/jpeg', pageCount: 1, settings: photoSettings({ pageMode: 'none' }) },
      { mime: 'image/jpeg', pageCount: 1, settings: photoSettings({ pageMode: 'current', currentPage: 2 }) },
    ]

    expect(selectedPhotoPageNumbers(files)).toEqual([1])
    expect(photoPrintGroups(files).map(group => group.photoCount)).toEqual([1])
  })
})
