import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export function createPinHash(pin:string){if(!/^\d{4,12}$/.test(pin))throw new Error('PIN must contain 4 to 12 digits');const salt=randomBytes(16).toString('hex');return `${salt}:${scryptSync(pin,salt,64).toString('hex')}`}
export function verifyPin(pin:string,stored:string){if(!/^\d{4,12}$/.test(pin))return false;const [salt,hash]=stored.split(':');if(!salt||!hash)return false;const candidate=scryptSync(pin,salt,64);const expected=Buffer.from(hash,'hex');return candidate.length===expected.length&&timingSafeEqual(candidate,expected)}
