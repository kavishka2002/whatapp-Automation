import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { LoaderCircle } from 'lucide-react'
export function Button({children,variant='primary',size='md',busy=false,className='',...props}:{children:ReactNode;variant?:'primary'|'secondary'|'ghost'|'danger';size?:'sm'|'md';busy?:boolean;className?:string}&ButtonHTMLAttributes<HTMLButtonElement>){return <button className={`btn btn-${variant} btn-${size} ${className}`} disabled={props.disabled||busy} {...props}>{busy&&<LoaderCircle size={16} className="spin"/>}{children}</button>}
export function Card({children,className=''}:{children:ReactNode;className?:string}){return <section className={`card ${className}`}>{children}</section>}
export function Badge({children,tone='gray'}:{children:ReactNode;tone?:'green'|'amber'|'red'|'blue'|'gray'}){return <span className={`badge badge-${tone}`}>{children}</span>}
export function Field({label,hint,children}:{label:string;hint?:string;children:ReactNode}){return <label className="field"><span className="field-label">{label}</span>{children}{hint&&<span className="field-hint">{hint}</span>}</label>}

export function Loading({label}:{label:string}){return <div className="loading-state" role="status"><LoaderCircle size={24} className="spin"/><span>{label}</span></div>}

const dialogStack:HTMLElement[]=[]
/** Focuses the dialog, keeps Tab inside it, closes the top one on Escape and restores focus. */
export function useDialog<T extends HTMLElement>(onClose:()=>void){
  const ref=useRef<T>(null)
  const close=useRef(onClose)
  close.current=onClose
  useEffect(()=>{
    const node:HTMLElement|null=ref.current
    if(!node)return
    const previous=document.activeElement as HTMLElement|null
    dialogStack.push(node)
    if(!node.contains(document.activeElement))node.focus()
    const onKey=(event:KeyboardEvent)=>{
      if(dialogStack[dialogStack.length-1]!==node)return
      if(event.key==='Escape'){event.preventDefault();close.current();return}
      if(event.key!=='Tab')return
      const items=Array.from(node.querySelectorAll<HTMLElement>('button,input,select,textarea,summary,[href]')).filter(item=>!item.matches(':disabled,[hidden]')&&item.offsetParent!==null)
      const first=items[0];const last=items[items.length-1]
      if(!first||!last)return
      if(event.shiftKey&&(document.activeElement===first||document.activeElement===node)){event.preventDefault();last.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
    }
    document.addEventListener('keydown',onKey)
    return()=>{document.removeEventListener('keydown',onKey);dialogStack.splice(dialogStack.indexOf(node),1);previous?.focus()}
  },[])
  return ref
}

/** In-app replacement for window.prompt, which Electron does not support. */
export function PromptDialog({title,label,hint,options,maxLength,confirmLabel,onConfirm,onCancel}:{title:string;label:string;hint?:string;options?:Array<{value:string;label:string}>;maxLength?:number;confirmLabel:string;onConfirm:(value:string)=>void;onCancel:()=>void}){
  const [value,setValue]=useState(options?.[0]?.value??'')
  const ref=useDialog<HTMLFormElement>(onCancel)
  return <div className="modal-backdrop prompt-backdrop" onMouseDown={event=>{event.stopPropagation();if(event.target===event.currentTarget)onCancel()}}><form ref={ref} tabIndex={-1} className="prompt-modal" role="dialog" aria-modal="true" aria-label={title} onSubmit={event=>{event.preventDefault();if(value.trim())onConfirm(value.trim())}}><h2>{title}</h2><Field label={label} hint={hint}>{options?<select autoFocus value={value} onChange={event=>setValue(event.target.value)}>{options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>:<input autoFocus maxLength={maxLength} value={value} onChange={event=>setValue(event.target.value)}/>}</Field><div className="prompt-actions"><Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button><Button type="submit" disabled={!value.trim()}>{confirmLabel}</Button></div></form></div>
}
