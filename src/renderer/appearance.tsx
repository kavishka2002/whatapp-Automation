import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, BookOpen, Check, ImagePlus, Palette, RotateCcw, Save, ShieldCheck, Sparkles, Trash2 } from 'lucide-react'
import { Button, Card, Field } from '../components/ui'
import { APPEARANCE_KEY, defaultAppearance, isHex, normalizeAppearance, themePresets, themeVariables, type Appearance } from './appearance-model'

interface AppearanceContextValue {
  saved:Appearance
  current:Appearance
  preview:(value:Appearance|null)=>void
  save:(value:Appearance)=>void
}
const AppearanceContext=createContext<AppearanceContextValue|null>(null)
export function AppearanceProvider({children}:{children:ReactNode}) {
  const [saved,setSaved]=useState<Appearance>(()=>{try{return normalizeAppearance(JSON.parse(localStorage.getItem(APPEARANCE_KEY)??'null'))}catch{return {...defaultAppearance}}})
  const [draft,setDraft]=useState<Appearance|null>(null)
  const preview=useCallback((value:Appearance|null)=>setDraft(value),[])
  const save=useCallback((value:Appearance)=>{
    const next=normalizeAppearance(value)
    try{localStorage.setItem(APPEARANCE_KEY,JSON.stringify(next))}catch{throw new Error('Your appearance could not be saved. Try a smaller logo or free some storage, then save again.')}
    setSaved(next);setDraft(null)
  },[])
  const current=draft??saved
  useEffect(()=>{for(const [key,value] of Object.entries(themeVariables(current)))document.documentElement.style.setProperty(key,value)},[current])
  return <AppearanceContext.Provider value={{saved,current,preview,save}}>{children}</AppearanceContext.Provider>
}
function useAppearance() {
  const value=useContext(AppearanceContext)
  if(!value)throw new Error('AppearanceProvider is missing')
  return value
}
export function useCurrentAppearance(){return useAppearance().current}
export function ShopLogo({shopName='Bookshop',className=''}:{shopName?:string;className?:string}) {
  const {current}=useAppearance()
  return <div className={`shop-logo logo-${current.logoShape} ${className}`}>{current.logo?<img src={current.logo} alt={`${shopName} logo`} style={{objectFit:current.logoFit}}/>:<BookOpen size={23} aria-hidden="true"/>}</div>
}
async function prepareLogo(file:File):Promise<string> {
  if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('Choose a PNG, JPG or WebP image.')
  if(file.size>5*1024*1024)throw new Error('Choose a logo smaller than 5 MB.')
  const bitmap=await createImageBitmap(file).catch(()=>{throw new Error('This image could not be opened. Try a different PNG, JPG or WebP file.')})
  try{
    const size=Math.min(1,384/Math.max(bitmap.width,bitmap.height))
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*size));canvas.height=Math.max(1,Math.round(bitmap.height*size))
    const context=canvas.getContext('2d');if(!context)throw new Error('Image processing is unavailable. Restart the app and try again.')
    context.drawImage(bitmap,0,0,canvas.width,canvas.height)
    const data=canvas.toDataURL('image/png')
    if(data.length>1500000)throw new Error('This logo has too much detail. Try a smaller image.')
    return data
  }finally{bitmap.close()}
}
export function AppearancePanel({shopName}:{shopName:string}) {
  const {saved,preview,save}=useAppearance()
  const [draft,setDraft]=useState<Appearance>(()=>({...saved}))
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[uploading,setUploading]=useState(false)
  const input=useRef<HTMLInputElement>(null),uploadVersion=useRef(0)
  const patch=(values:Partial<Appearance>)=>{setDraft(value=>({...value,...values}));setNotice('');setError('')}
  const dirty=JSON.stringify(draft)!==JSON.stringify(saved)
  useEffect(()=>{preview(draft)},[draft,preview])
  useEffect(()=>()=>{uploadVersion.current++;preview(null)},[preview])
  const upload=async(file?:File)=>{
    if(!file)return
    const version=++uploadVersion.current;setUploading(true);setError('');setNotice('')
    try{const logo=await prepareLogo(file);if(uploadVersion.current===version)patch({logo})}catch(reason){if(uploadVersion.current===version)setError((reason as Error).message)}finally{if(uploadVersion.current===version)setUploading(false)}
  }
  const restore=(value:Appearance)=>{uploadVersion.current++;setUploading(false);setDraft({...value});setError('');setNotice('')}
  const submit=()=>{
    if(!isHex(draft.primary)||!isHex(draft.secondary)){setError('Enter a six-digit hex color, for example #147D64.');return}
    try{save(draft);setNotice('Your shop appearance has been saved.');setError('')}catch(reason){setError((reason as Error).message)}
  }
  return <div className="appearance-page page-stack">
    <section className="appearance-banner"><div className="appearance-banner-icon"><Palette size={26}/></div><div><span className="eyebrow">MAKE IT YOURS</span><h2>A workspace that feels like your shop.</h2><p>Pick your colors, add your logo, and give your counter a personal touch.</p></div><span className="appearance-live"><Sparkles size={14}/> Live preview</span></section>
    <div className="appearance-layout"><div className="appearance-controls page-stack">
      <Card><div className="section-title"><div><h3>Your color palette</h3><p>Start with a favorite, then make it your own.</p></div><Palette size={19} className="muted-icon"/></div>
        <div className="theme-presets">{themePresets.map(preset=><button type="button" className={`theme-preset ${draft.primary.toLowerCase()===preset.primary&&draft.secondary.toLowerCase()===preset.secondary?'selected':''}`} key={preset.name} aria-pressed={draft.primary.toLowerCase()===preset.primary&&draft.secondary.toLowerCase()===preset.secondary} onClick={()=>patch({primary:preset.primary,secondary:preset.secondary})}><span className="theme-swatch" style={{background:`linear-gradient(135deg,${preset.primary},${preset.secondary})`}}>{draft.primary.toLowerCase()===preset.primary&&draft.secondary.toLowerCase()===preset.secondary&&<Check size={19}/>}</span><span>{preset.name}</span></button>)}</div>
        <div className="appearance-label">Color style</div><div className="appearance-segment" role="group" aria-label="Color style"><button type="button" aria-pressed={draft.mode==='solid'} onClick={()=>patch({mode:'solid'})}><span className="style-dot"/> Solid color</button><button type="button" aria-pressed={draft.mode==='gradient'} onClick={()=>patch({mode:'gradient'})}><span className="style-dot gradient"/> Gradient blend</button></div>
        <div className="appearance-colors">{([{key:'primary',label:draft.mode==='gradient'?'Start color':'Theme color'},{key:'secondary',label:'End color'}] as const).filter(color=>draft.mode==='gradient'||color.key==='primary').map(color=><div key={color.key}><span className="appearance-label">{color.label}</span><div className="color-input"><input type="color" aria-label={`${color.label} picker`} value={isHex(draft[color.key])?draft[color.key]:'#147d64'} onChange={event=>patch({[color.key]:event.target.value})}/><input aria-label={`${color.label} hex`} value={draft[color.key]} maxLength={7} spellCheck={false} onChange={event=>patch({[color.key]:event.target.value})}/></div></div>)}</div>
        {draft.mode==='gradient'&&<Field label={`Gradient direction · ${draft.angle}°`}><input className="angle-slider" type="range" min="0" max="360" step="5" aria-label="Gradient direction" value={draft.angle} onChange={event=>patch({angle:Number(event.target.value)})}/><div className="direction-labels"><span>0°</span><span>180°</span><span>360°</span></div></Field>}
        <p className="appearance-hint"><ShieldCheck size={14}/> Text contrast adjusts automatically to keep your workspace readable.</p>
      </Card>
      <Card><div className="section-title"><div><h3>Your bookshop logo</h3><p>A familiar mark, beautifully displayed around your workspace.</p></div><ImagePlus size={19} className="muted-icon"/></div>
        <div className="logo-upload-area"><ShopLogo shopName={shopName} className="logo-editor-preview"/><div><strong>{draft.logo?'Looking like your shop.':'Put your shop in the spotlight.'}</strong><p>PNG, JPG or WebP · up to 5 MB<br/>Transparent PNG works beautifully.</p><div className="button-row"><Button size="sm" variant="secondary" busy={uploading} onClick={()=>input.current?.click()}><ImagePlus size={15}/>{draft.logo?'Replace logo':'Upload logo'}</Button>{draft.logo&&<Button size="sm" variant="ghost" disabled={uploading} onClick={()=>patch({logo:''})}><Trash2 size={14}/> Remove</Button>}</div></div></div>
        <input ref={input} className="logo-file-input" aria-label="Upload bookshop logo" type="file" accept="image/png,image/jpeg,image/webp" onChange={event=>{void upload(event.target.files?.[0]);event.target.value=''}}/>
        <div className="appearance-logo-options"><Field label="Logo shape"><select value={draft.logoShape} onChange={event=>patch({logoShape:event.target.value as Appearance['logoShape']})}><option value="rounded">Rounded square</option><option value="circle">Circle</option></select></Field><Field label="Image placement"><select value={draft.logoFit} onChange={event=>patch({logoFit:event.target.value as Appearance['logoFit']})}><option value="contain">Fit entire logo</option><option value="cover">Fill frame</option></select></Field></div>
      </Card>
    </div><aside className="branding-preview"><div className="preview-caption"><span>YOUR BRAND IN ACTION</span><span className="preview-status"><span className="status-dot online"/> Preview</span></div><div className="mini-workspace"><div className="mini-sidebar"><BookOpen size={19}/><span/><span/><span/></div><div className="mini-content"><span className="mini-title">{shopName}</span><div className="mini-hero"><ShopLogo shopName={shopName}/><div><small>WELCOME TO YOUR WORKSPACE</small><strong>A fresh look.<br/>The same great service.</strong></div></div><div className="mini-stats"><div/><div/><div/></div><div className="mini-table"><span/><span/><span/></div><div className="branding-mini-action">Ready for a productive day <ArrowUpRight size={15}/></div></div></div><div className="preview-brand-card"><ShopLogo shopName={shopName}/><div><strong>{shopName}</strong><small>Your logo. Your colors. Your workspace.</small></div></div><p>Changes preview instantly. Save when it feels just right.</p></aside></div>
    {error&&<div className="load-error" role="alert">{error}</div>}{notice&&<div className="appearance-success" role="status"><Check size={16}/>{notice}</div>}
    <div className="appearance-footer"><div><strong>{dirty?'Make it official.':'Your workspace, your way.'}</strong><span>{dirty?'You have unsaved appearance changes.':'Your saved appearance is ready every time you open the app.'}</span></div><div className="button-row"><Button variant="ghost" disabled={uploading} onClick={()=>restore(defaultAppearance)}><RotateCcw size={15}/> Reset to default</Button>{dirty&&<Button variant="secondary" onClick={()=>restore(saved)}>Cancel changes</Button>}<Button disabled={!dirty||uploading} onClick={submit}><Save size={16}/> Save appearance</Button></div></div>
  </div>
}
