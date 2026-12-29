import { describe,expect,it } from 'vitest'
import { bindingError,bindingFromEvent,defaultShortcuts,formatShortcut,matchShortcut,normalizeShortcuts,type ShortcutKeyEvent } from '../src/renderer/shortcuts-model'
const key=(values:Partial<ShortcutKeyEvent>={}):ShortcutKeyEvent=>({key:'1',code:'Digit1',ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,...values})
describe('custom keyboard shortcuts',()=>{
  it('formats every modifier with a plus sign',()=>{
    expect(formatShortcut(defaultShortcuts().dashboard)).toBe('Ctrl + 1')
    expect(formatShortcut(defaultShortcuts().addCustomer)).toBe('Ctrl + Alt + N')
    expect(formatShortcut({key:'k',alt:true,shift:true})).toBe('Ctrl + Alt + Shift + K')
    expect(formatShortcut(null)).toBe('Not assigned')
  })
  it('matches exact modifiers, shifted digits and Cmd on supported keyboards',()=>{
    const bindings=defaultShortcuts()
    expect(matchShortcut(key(),bindings)).toBe('dashboard')
    expect(matchShortcut(key({shiftKey:true}),bindings)).toBeNull()
    expect(matchShortcut(key({ctrlKey:false}),bindings)).toBeNull()
    expect(matchShortcut(key({ctrlKey:false,metaKey:true}),bindings)).toBe('dashboard')
    expect(bindingFromEvent(key({key:'!',shiftKey:true}))).toEqual({key:'1',alt:false,shift:true})
    expect(matchShortcut(key({key:'<',code:'Comma',shiftKey:true}),bindings)).toBeNull()
  })
  it('rejects conflicting and reserved bindings without mutating active preferences',()=>{
    const bindings=defaultShortcuts()
    expect(bindingError({key:'2',alt:false,shift:false},bindings,'dashboard')).toContain('Incoming orders')
    expect(bindingError({key:'r',alt:false,shift:false},bindings,'dashboard')).toContain('reserved')
    expect(bindingError({key:'F4',alt:true,shift:false},bindings,'dashboard')).toContain('reserved')
    expect(bindings.dashboard?.key).toBe('1')
  })
  it('loads custom and cleared bindings and recovers from corrupt or duplicated preferences',()=>{
    const bindings=defaultShortcuts();bindings.dashboard={key:'g',alt:false,shift:true};bindings.search=null
    expect(normalizeShortcuts(bindings)).toEqual(bindings)
    expect(matchShortcut(key({key:'G',code:'KeyG',shiftKey:true}),bindings)).toBe('dashboard')
    expect(matchShortcut(key(),bindings)).toBeNull()
    bindings.dashboard=bindings.orders
    expect(normalizeShortcuts(bindings)).toEqual(defaultShortcuts())
    expect(normalizeShortcuts(null)).toEqual(defaultShortcuts())
  })
  it('ignores repeat, composition and handled key events',()=>{
    for(const values of [{repeat:true},{isComposing:true},{defaultPrevented:true}])expect(matchShortcut(key(values),defaultShortcuts())).toBeNull()
  })
})
