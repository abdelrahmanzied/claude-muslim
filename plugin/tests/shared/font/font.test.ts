import { expect, test } from 'claude-code/testing'
import { AREF_RUQAA_FAMILY, TAJAWAL_FAMILY } from '../../../src/shared/font/index.ts'

test('the font stacks name the installed font first and an Arabic system font after it, and embed nothing', () => {
  expect(TAJAWAL_FAMILY).toBe('Tajawal, "Geeza Pro", "Segoe UI", "Noto Sans Arabic", "DejaVu Sans", sans-serif')
  expect(AREF_RUQAA_FAMILY).toBe('"Aref Ruqaa", "Diwan Thuluth", "Traditional Arabic", "Noto Naskh Arabic", serif')
  for (const stack of [TAJAWAL_FAMILY, AREF_RUQAA_FAMILY]) {
    expect(stack).not.toContain('@font-face')
    expect(stack).not.toContain('data:')
  }
})
