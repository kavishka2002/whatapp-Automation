import { useRef, useState } from 'react'
import { Check, Keyboard, Pencil, RotateCcw, X } from 'lucide-react'
import { Button, Card } from '../components/ui'
import { bindingError, bindingFromEvent, defaultShortcuts, formatShortcut, normalizeShortcuts, shortcutDefinitions, SHORTCUTS_ENABLED_KEY, SHORTCUTS_KEY, type ShortcutAction, type ShortcutBinding, type ShortcutBindings } from './shortcuts-model'

export function useShortcutPreferences(){
  const [enabled,setEnabledState]=useState(()=>{try{return localStorage.getItem(SHORTCUTS_ENABLED_KEY)!=='false'}catch{return true}})
  const [bindings,setBindingsState]=useState(()=>{try{return normalizeShortcuts(JSON.parse(localStorage.getItem(SHORTCUTS_KEY)??'null'))}catch{return defaultShortcuts()}})
  const setEnabled=(next:boolean)=>{try{localStorage.setItem(SHORTCUTS_ENABLED_KEY,String(next))}catch{throw new Error('Could not save shortcut preferences. Try again after freeing some storage.')}setEnabledState(next)}
  const setBindings=(next:ShortcutBindings)=>{try{localStorage.setItem(SHORTCUTS_KEY,JSON.stringify(next))}catch{throw new Error('Could not save shortcuts. Your previous shortcuts are still active.')}setBindingsState(next)}
  return {enabled,bindings,setEnabled,setBindings}
}
export function ShortcutSettings({enabled,setEnabled,bindings,setBindings}:{enabled:boolean;setEnabled:(value:boolean)=>void;bindings:ShortcutBindings;setBindings:(value:ShortcutBindings)=>void}){
  const [recording,setRecording]=useState<ShortcutAction|null>(null)
  const [error,setError]=useState(''),[notice,setNotice]=useState('')
  const editor=useRef<HTMLElement>(null)
  const edit=(action:ShortcutAction)=>{setRecording(action);setError('');setNotice('');requestAnimationFrame(()=>editor.current?.querySelector<HTMLButtonElement>(`[data-action="${action}"] .shortcut-record`)?.focus())}
  const update=(action:ShortcutAction,binding:ShortcutBinding|null)=>{
    const reason=binding?bindingError(binding,bindings,action):null
    if(reason){setError(reason);return}
    try{setBindings({...bindings,[action]:binding});setRecording(null);setError('');setNotice(`${shortcutDefinitions.find(item=>item.id===action)!.label}: ${formatShortcut(binding)}. Saved on this computer.`)}catch(reason){setError((reason as Error).message)}
  }
  const reset=()=>{try{setBindings(defaultShortcuts());setRecording(null);setError('');setNotice('Default shortcuts restored.')}catch(reason){setError((reason as Error).message)}}
  return <section ref={editor} className="shortcut-editor" data-shortcut-editor>
    <Card><div className="section-title"><div><h3>Keyboard shortcuts</h3><p>Make everyday actions a little faster. Click a shortcut to change its keys.</p></div><Keyboard size={19} className="muted-icon"/></div>
      <div className="toggle-list"><div className="toggle-row"><div><strong>Enable keyboard shortcuts</strong><small>On-screen buttons always remain available.</small></div><button className={`switch ${enabled?'on':''}`} type="button" role="switch" aria-label="Enable keyboard shortcuts" aria-checked={enabled} onClick={()=>{try{setEnabled(!enabled);setRecording(null);setError('');setNotice(enabled?'Keyboard shortcuts disabled.':'Keyboard shortcuts enabled.')}catch(reason){setError((reason as Error).message)}}}><span/></button></div></div>
      <div className="shortcut-editor-hint"><Keyboard size={16}/><span>Click a key combination, then press your new shortcut. Use <strong>Ctrl</strong> (or Cmd) with a key. <strong>Esc</strong> cancels. Changes save automatically.</span></div>
      <div className={`shortcut-list customizable ${enabled?'':'disabled'}`} aria-label="Available keyboard shortcuts">{shortcutDefinitions.map(item=><div className={`shortcut-row ${recording===item.id?'recording':''}`} key={item.id} data-action={item.id}>
        <span className="shortcut-action-label">{item.label}</span><div className="shortcut-row-actions"><button type="button" className="shortcut-record" aria-label={`Change ${item.label} shortcut`} aria-pressed={recording===item.id} disabled={!enabled} onClick={()=>recording===item.id?setRecording(null):edit(item.id)} onKeyDown={event=>{
          if(recording!==item.id)return
          if(event.key==='Tab'){setRecording(null);setError('');return}
          event.preventDefault();event.stopPropagation()
          if(event.key==='Escape'){setRecording(null);setError('');return}
          if(['Control','Meta','Alt','Shift'].includes(event.key))return
          const binding=bindingFromEvent(event.nativeEvent)
          if(!binding){if(!event.repeat&&!event.nativeEvent.isComposing)setError('Hold Ctrl (or Cmd) and press a letter, number or another supported key.');return}
          update(item.id,binding)
        }} onBlur={()=>{if(recording===item.id)setRecording(null)}}><kbd>{recording===item.id?'Press new keys…':formatShortcut(bindings[item.id])}</kbd><Pencil size={12}/></button>{bindings[item.id]&&<button type="button" className="icon-button shortcut-clear" aria-label={`Clear ${item.label} shortcut`} title="Remove this shortcut" disabled={!enabled} onClick={()=>update(item.id,null)}><X size={13}/></button>}</div>
      </div>)}</div>
      {error&&<div className="shortcut-error" role="alert">{error}</div>}{notice&&<div className="shortcut-notice" role="status"><Check size={14}/>{notice}</div>}
      <div className="shortcut-editor-footer"><span>{enabled?'Your customized shortcuts work throughout the workspace.':'Shortcuts are paused. Enable them to edit or use combinations.'}</span><Button size="sm" variant="secondary" onClick={reset}><RotateCcw size={14}/> Restore defaults</Button></div>
    </Card>
  </section>
}
