import type { FilePrintSettings } from '../../types/models'
import { parsePageRanges } from '../pricing/pricing'

export interface PhotoPlanFile {
  mime: string
  pageCount: number
  displayName?: string
  settings: FilePrintSettings
}

export interface PhotoPrintGroup {
  key: string
  files: PhotoPlanFile[]
  photoCount: number
  photosPerSheet: number
  printSides: number
  paperSheetsPerCopy: number
  copies: number
  sides: FilePrintSettings['sides']
  totalPaperSheets: number
}

export function selectedPageIndexes(settings: FilePrintSettings, pageCount: number): number[] {
  if (!Number.isInteger(pageCount) || pageCount < 1 || settings.pageMode === 'none') return []
  if (settings.pageMode === 'all') return Array.from({ length: pageCount }, (_, index) => index)
  if (settings.pageMode === 'current') return settings.currentPage >= 1 && settings.currentPage <= pageCount ? [settings.currentPage - 1] : []
  if (settings.pageMode === 'odd') return Array.from({ length: pageCount }, (_, index) => index).filter(index => (index + 1) % 2 === 1)
  if (settings.pageMode === 'even') return Array.from({ length: pageCount }, (_, index) => index).filter(index => (index + 1) % 2 === 0)
  return settings.selectedPages.trim().toLowerCase() === 'all'
    ? Array.from({ length: pageCount }, (_, index) => index)
    : parsePageRanges(settings.selectedPages, pageCount).map(page => page - 1)
}

export function photoProfileKey(settings: FilePrintSettings, printerName = settings.printerName) {
  const profile = { ...settings, pageMode: 'all' as const, currentPage: 1, selectedPages: 'all' }
  return JSON.stringify([printerName, profile])
}

export function photoPrintGroups(files: readonly PhotoPlanFile[]): PhotoPrintGroup[] {
  const groups = new Map<string, PhotoPrintGroup>()
  for (const file of files) {
    const settings = file.settings
    if (!file.mime.startsWith('image/') || settings.layoutMode !== 'photo_grid') continue
    // Every accepted image file is one photo, regardless of a legacy page count.
    const photoCount = selectedPageIndexes(settings, 1).length
    if (!photoCount) continue
    const key = photoProfileKey(settings)
    const group = groups.get(key) ?? {
      key,
      files: [],
      photoCount: 0,
      photosPerSheet: settings.pagesPerSheet,
      printSides: 0,
      paperSheetsPerCopy: 0,
      copies: settings.copies,
      sides: settings.sides,
      totalPaperSheets: 0,
    }
    group.files.push(file)
    group.photoCount += photoCount
    groups.set(key, group)
  }
  return [...groups.values()].map(group => {
    group.printSides = Math.ceil(group.photoCount / group.photosPerSheet)
    group.paperSheetsPerCopy = group.sides === 'single' ? group.printSides : Math.ceil(group.printSides / 2)
    group.totalPaperSheets = group.paperSheetsPerCopy * group.copies
    return group
  })
}

export function selectedPhotoPageNumbers(files: readonly PhotoPlanFile[]): number[] {
  // DocumentService.compose accepts 1-based page numbers for its selectedPages argument.
  return files.flatMap((file, index) => file.mime.startsWith('image/') && selectedPageIndexes(file.settings, 1).length ? [index + 1] : [])
}
