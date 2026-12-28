export function normalizeOrderCode(input: string) {
  const match = input.trim().toUpperCase().replace(/\s+/g, '').match(/^(?:PF-?)?(\d{1,10})$/)
  if (!match) throw new Error('Enter a valid job number such as PF-0001, or scan its QR code.')
  return `PF-${match[1].padStart(4, '0')}`
}
