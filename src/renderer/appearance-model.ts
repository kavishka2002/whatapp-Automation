export interface Appearance {
  primary: string
  secondary: string
  mode: 'solid' | 'gradient'
  angle: number
  logo: string
  logoShape: 'rounded' | 'circle'
  logoFit: 'contain' | 'cover'
}

export const APPEARANCE_KEY = 'printflow.appearance.v1'
export const defaultAppearance: Appearance = {primary:'#147d64',secondary:'#2475b9',mode:'gradient',angle:125,logo:'',logoShape:'rounded',logoFit:'contain'}
export const themePresets = [
  {name:'Emerald',primary:'#147d64',secondary:'#2475b9'},
  {name:'Ocean',primary:'#2563eb',secondary:'#0891b2'},
  {name:'Orchid',primary:'#7c3aed',secondary:'#db2777'},
  {name:'Sunset',primary:'#c2410c',secondary:'#be185d'},
  {name:'Rose',primary:'#be185d',secondary:'#7c3aed'},
  {name:'Midnight',primary:'#334155',secondary:'#4f46e5'}
]
export const isHex = (color:string) => /^#[\da-f]{6}$/i.test(color)
export function normalizeAppearance(value:unknown):Appearance {
  const raw = value && typeof value==='object' ? value as Partial<Appearance> : {}
  return {
    primary:typeof raw.primary==='string'&&isHex(raw.primary)?raw.primary:defaultAppearance.primary,
    secondary:typeof raw.secondary==='string'&&isHex(raw.secondary)?raw.secondary:defaultAppearance.secondary,
    mode:raw.mode==='solid'?'solid':'gradient',
    angle:typeof raw.angle==='number'&&Number.isFinite(raw.angle)?Math.max(0,Math.min(360,Math.round(raw.angle))):defaultAppearance.angle,
    logo:typeof raw.logo==='string'&&raw.logo.length<=1500000&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(raw.logo)?raw.logo:'',
    logoShape:raw.logoShape==='circle'?'circle':'rounded',
    logoFit:raw.logoFit==='cover'?'cover':'contain'
  }
}
const rgb=(hex:string)=>[1,3,5].map(index=>parseInt(hex.slice(index,index+2),16))
export function mix(color:string,target:string,weight:number) {
  const other=rgb(target)
  return '#'+rgb(color).map((value,index)=>Math.round(value+(other[index]-value)*weight).toString(16).padStart(2,'0')).join('')
}
export function contrastOnWhite(color:string) {
  const [r,g,b]=rgb(color).map(value=>{const s=value/255;return s<=.04045?s/12.92:((s+.055)/1.055)**2.4})
  return 1.05/(.2126*r+.7152*g+.0722*b+.05)
}
export function readableAccent(color:string) {
  let result=color
  for(let step=0;contrastOnWhite(result)<4.5&&step<24;step++) result=mix(result,'#000000',.08)
  return result
}
export function themeVariables(value:Appearance):Record<string,string> {
  const theme=normalizeAppearance(value)
  const primary=readableAccent(theme.primary),secondary=readableAccent(theme.secondary)
  const gradient=(first:string,last:string)=>theme.mode==='solid'?first:`linear-gradient(${theme.angle}deg, ${first}, ${last})`
  return {
    '--pf-green':primary,'--pf-green-dark':mix(primary,'#000000',.2),
    '--pf-green-light':mix(theme.primary,'#ffffff',.45),'--pf-green-pale':mix(theme.primary,'#ffffff',.93),
    '--pf-green-line':mix(theme.primary,'#ffffff',.77),'--pf-gradient':gradient(primary,secondary),
    '--pf-navy':mix(primary,'#000000',.72),'--pf-bg':mix(theme.primary,'#ffffff',.965),
    '--brand-hero':gradient(mix(primary,'#000000',.32),mix(secondary,'#000000',.16)),
    '--brand-sidebar':gradient(mix(primary,'#000000',.72),mix(secondary,'#000000',.78)),
    '--brand-light':mix(theme.primary,'#ffffff',.8),'--brand-glow':mix(theme.primary,'#ffffff',.65),
    '--brand-hover':mix(primary,'#000000',.15)
  }
}
