import { describe,expect,it } from 'vitest'
import { contrastOnWhite,defaultAppearance,normalizeAppearance,readableAccent,themePresets,themeVariables } from '../src/renderer/appearance-model'

describe('shop appearance',()=>{
  it('recovers safely from missing or invalid saved appearance',()=>{
    expect(normalizeAppearance(null)).toEqual(defaultAppearance)
    const value=normalizeAppearance({primary:'red;display:none',secondary:'#123456',mode:'invalid',angle:999,logo:'data:image/svg+xml;base64,AAAA',logoFit:'invalid',logoShape:'invalid'})
    expect(value).toEqual({...defaultAppearance,secondary:'#123456',angle:360})
    expect(normalizeAppearance({angle:NaN}).angle).toBe(defaultAppearance.angle)
  })
  it('keeps white text readable for presets and very light custom colors',()=>{
    for(const color of [...themePresets.flatMap(theme=>[theme.primary,theme.secondary]),'#ffffff','#ffff00','#00ff00','#111111']){
      expect(contrastOnWhite(readableAccent(color))).toBeGreaterThanOrEqual(4.5)
    }
  })
  it('applies both custom colors and the selected direction to gradient surfaces',()=>{
    const variables=themeVariables({...defaultAppearance,primary:'#123456',secondary:'#654321',angle:270})
    expect(variables['--pf-gradient']).toBe('linear-gradient(270deg, #123456, #654321)')
    expect(variables['--brand-hero']).toContain('270deg')
    expect(variables['--brand-sidebar']).toContain('270deg')
  })
  it('uses a solid color across branded surfaces when solid mode is selected',()=>{
    const variables=themeVariables({...defaultAppearance,mode:'solid'})
    for(const key of ['--pf-gradient','--brand-hero','--brand-sidebar'])expect(variables[key]).toMatch(/^#[\da-f]{6}$/i)
  })
})
