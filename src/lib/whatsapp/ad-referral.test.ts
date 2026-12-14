import { describe, expect, it } from 'vitest'
import { referralValues } from './ad-referral'

describe('referralValues', () => {
  it('keeps the ad fields and tags the contact per ad', () => {
    const { values, tags } = referralValues({
      source_id: '120212345678',
      source_type: 'ad',
      headline: '  Learn networking free  ',
      source_url: 'https://fb.me/abc',
      ctwa_clid: 'ARAkx',
      body: 'ignored',
    })
    expect(values).toEqual({
      source_id: '120212345678',
      headline: 'Learn networking free',
      source_url: 'https://fb.me/abc',
      ctwa_clid: 'ARAkx',
    })
    expect(tags).toEqual(['from-ad', 'ad:120212345678'])
  })

  it('tags posts as from-ad only and skips empty values', () => {
    const { values, tags } = referralValues({ source_id: '99', source_type: 'post', headline: ' ' })
    expect(values).toEqual({ source_id: '99' })
    expect(tags).toEqual(['from-ad'])
  })
})
