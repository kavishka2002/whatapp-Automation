export interface ShortcutBinding {key:string;alt:boolean;shift:boolean}
export const shortcutDefinitions=[
  {id:'search',label:'Quick search',key:'k'},
  {id:'dashboard',label:'Dashboard',key:'1'},
  {id:'orders',label:'Incoming orders',key:'2'},
  {id:'conversations',label:'Live conversations',key:'3'},
  {id:'queue',label:'Print queue',key:'4'},
  {id:'customers',label:'Customers',key:'5'},
  {id:'printers',label:'Printers',key:'6'},
  {id:'pricing',label:'Pricing',key:'7'},
  {id:'payments',label:'Payments',key:'8'},
  {id:'reports',label:'Reports',key:'9'},
  {id:'settings',label:'Settings',key:','},
  {id:'addCustomer',label:'Add a customer',key:'n',alt:true},
  {id:'lookup',label:'Focus order lookup',key:'f',alt:true},
  {id:'scan',label:'Scan order QR',key:'q',alt:true},
  {id:'refresh',label:'Refresh data',key:'r',alt:true},
  {id:'whatsapp',label:'WhatsApp',key:'w',alt:true},
  {id:'simulation',label:'Development simulator',key:'d',alt:true},
  {id:'help',label:'Help',key:'h',alt:true},
  {id:'appearance',label:'Appearance & branding',key:'b',alt:true}
] as const
export type ShortcutAction=typeof shortcutDefinitions[number]['id']
export type ShortcutBindings=Record<ShortcutAction,ShortcutBinding|null>
export const SHORTCUTS_KEY='printflow-shortcut-bindings.v1'
export const SHORTCUTS_ENABLED_KEY='printflow-shortcuts-enabled'
export function defaultShortcuts():ShortcutBindings {
  return Object.fromEntries(shortcutDefinitions.map(item=>[item.id,{key:item.key,alt:'alt' in item&&item.alt,shift:false}])) as ShortcutBindings
}
const validKey=(key:string)=>/^[a-z0-9,.]$/.test(key)||/^F([1-9]|1[0-2])$/.test(key)||['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'].includes(key)
export function formatShortcut(binding:ShortcutBinding|null) {
  if(!binding)return 'Not assigned'
  const keyNames:Record<string,string>={ArrowUp:'Up',ArrowDown:'Down',ArrowLeft:'Left',ArrowRight:'Right',PageUp:'Page Up',PageDown:'Page Down'}
  return ['Ctrl',...(binding.alt?['Alt']:[]),...(binding.shift?['Shift']:[]),keyNames[binding.key]??(binding.key.length===1?binding.key.toUpperCase():binding.key)].join(' + ')
}
const same=(a:ShortcutBinding,b:ShortcutBinding)=>a.key===b.key&&a.alt===b.alt&&a.shift===b.shift
export function bindingError(binding:ShortcutBinding,bindings:ShortcutBindings,action:ShortcutAction):string|null {
  if(!validKey(binding.key))return 'Use a letter, number, F1–F12, arrow, navigation key, comma or period.'
  if(['F4','F5'].includes(binding.key)||(!binding.alt&&['r','w','q'].includes(binding.key))||(!binding.alt&&binding.shift&&['i','j','c'].includes(binding.key)))return `${formatShortcut(binding)} is reserved by the app or operating system. Choose another combination.`
  const duplicate=shortcutDefinitions.find(item=>item.id!==action&&bindings[item.id]&&same(bindings[item.id]!,binding))
  return duplicate?`${formatShortcut(binding)} is already used by ${duplicate.label}. Choose another combination.`:null
}
export function normalizeShortcuts(value:unknown):ShortcutBindings {
  const defaults=defaultShortcuts()
  if(!value||typeof value!=='object'||Array.isArray(value))return defaults
  const raw=value as Record<string,unknown>,result={...defaults}
  for(const item of shortcutDefinitions){
    const candidate=raw[item.id]
    if(candidate===null){result[item.id]=null;continue}
    if(candidate&&typeof candidate==='object'){
      const binding=candidate as Partial<ShortcutBinding>
      if(typeof binding.key==='string'&&validKey(binding.key)&&typeof binding.alt==='boolean'&&typeof binding.shift==='boolean')result[item.id]={key:binding.key,alt:binding.alt,shift:binding.shift}
    }
  }
  for(const item of shortcutDefinitions)if(result[item.id]&&bindingError(result[item.id]!,result,item.id))return defaults
  return result
}
export interface ShortcutKeyEvent {key:string;code:string;ctrlKey:boolean;metaKey:boolean;altKey:boolean;shiftKey:boolean;repeat?:boolean;isComposing?:boolean;defaultPrevented?:boolean}
export function bindingFromEvent(event:ShortcutKeyEvent):ShortcutBinding|null {
  if(!(event.ctrlKey||event.metaKey)||event.ctrlKey&&event.metaKey||event.repeat||event.isComposing)return null
  let key=event.key.length===1?event.key.toLowerCase():event.key
  if(/^Key[A-Z]$/.test(event.code))key=event.code.slice(3).toLowerCase()
  else if(/^Digit[0-9]$/.test(event.code))key=event.code.slice(5)
  else if(event.code==='Comma')key=','
  else if(event.code==='Period')key='.'
  return validKey(key)?{key,alt:event.altKey,shift:event.shiftKey}:null
}
export function matchShortcut(event:ShortcutKeyEvent,bindings:ShortcutBindings):ShortcutAction|null {
  if(event.defaultPrevented)return null
  const binding=bindingFromEvent(event)
  if(!binding)return null
  return shortcutDefinitions.find(item=>bindings[item.id]&&same(bindings[item.id]!,binding))?.id??null
}
