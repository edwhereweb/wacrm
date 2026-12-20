import { describe, expect, it } from 'vitest'
import { channelForPhone, parseDialCodes } from './region'

describe('channelForPhone', () => {
  it('uses WhatsApp for India by default and email elsewhere', () => {
    expect(channelForPhone('+91 98765 43210')).toBe('whatsapp')
    expect(channelForPhone('919876543210')).toBe('whatsapp')
    expect(channelForPhone('+971501234567')).toBe('email') // UAE must not match "91"
    expect(channelForPhone('+14155550123')).toBe('email')
  })
  it('honours a custom list', () => {
    expect(channelForPhone('+971501234567', ['91', '971'])).toBe('whatsapp')
    expect(channelForPhone('+447700900123', ['91', '971'])).toBe('email')
  })
  it('does not guess when there is no phone', () => {
    expect(channelForPhone(null)).toBe('whatsapp')
  })
})

describe('parseDialCodes', () => {
  it('accepts arrays and comma/space separated text, de-duplicated', () => {
    expect(parseDialCodes('91, +971 91')).toEqual(['91', '971'])
    expect(parseDialCodes(['91', 966])).toEqual(['91', '966'])
  })
  it('rejects junk and empties', () => {
    expect(parseDialCodes('')).toBeNull()
    expect(parseDialCodes('abc')).toBeNull()
    expect(parseDialCodes('0091')).toBeNull()
    expect(parseDialCodes('12345')).toBeNull()
    expect(parseDialCodes(42)).toBeNull()
  })
})
