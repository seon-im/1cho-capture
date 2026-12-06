import Store from 'electron-store'
import { app } from 'electron'
import path from 'node:path'
import type { AppSettings } from '../shared/types'
import { DEFAULT_HOTKEYS, DEFAULT_SETTINGS, RESERVED_HOTKEYS } from '../shared/constants'
import type { CaptureBoxSettings } from '../shared/types'

const HOTKEY_SCHEMA_VERSION = 3

function defaultSaveFolder(): string {
  return path.join(app.getPath('pictures'), '1초캡처')
}

interface StoredAppSettings extends AppSettings {
  _hotkeyVersion?: number
}

export const store = new Store<StoredAppSettings>({
  defaults: {
    ...DEFAULT_SETTINGS,
    saveFolder: defaultSaveFolder()
  }
})

// 이전 버전(숫자 단축키 1/2/3/4)을 쓰던 사용자는 한 번 자동으로 새 기본값으로 마이그레이션.
// 저장된 hotkeys.region이 숫자로 끝나거나 비어있으면 v2 이전이라 판단.
const currentRegion = store.get('hotkeys')?.region ?? ''
const looksLikeV1 = /\+\d$/.test(currentRegion) || currentRegion === ''
if (looksLikeV1) {
  store.set('hotkeys', DEFAULT_HOTKEYS)
  store.set('_hotkeyVersion', HOTKEY_SCHEMA_VERSION)
  console.log('[store] 단축키를 v2 기본값으로 마이그레이션:', DEFAULT_HOTKEYS)
}

// v0.9.13: 스크롤 캡처 기본값 Ctrl+Shift+V → Ctrl+Shift+D (서식 없이 붙여넣기 충돌).
// 예전 기본값을 그대로 쓰던 사용자만 한 번 바꾸고, 이후 직접 V 로 다시 지정하면 유지.
if ((store.get('_hotkeyVersion') ?? 0) < 3) {
  const hk = store.get('hotkeys')
  if (hk?.scroll === 'Control+Shift+V') {
    store.set('hotkeys', { ...hk, scroll: DEFAULT_HOTKEYS.scroll })
    console.log('[store] 스크롤 캡처 단축키를 Ctrl+Shift+D 로 변경')
  }
  store.set('_hotkeyVersion', HOTKEY_SCHEMA_VERSION)
}

// v0.9.14: Ctrl+C 처럼 기본 단축키로 잘못 지정된 키는 기본값으로 되돌림
{
  const hk = store.get('hotkeys')
  if (hk) {
    const fixed = { ...hk }
    let changed = false
    for (const k of Object.keys(fixed) as Array<keyof typeof fixed>) {
      if (RESERVED_HOTKEYS.has(fixed[k])) {
        fixed[k] = DEFAULT_HOTKEYS[k]
        changed = true
      }
    }
    if (changed) {
      store.set('hotkeys', fixed)
      console.log('[store] 기본 단축키와 겹치는 키를 기본값으로 되돌림:', fixed)
    }
  }
}

// v0.8.0: captureBox 설정이 없는 기존 사용자는 default 적용
const existingCaptureBox = store.get('captureBox') as CaptureBoxSettings | undefined
if (!existingCaptureBox || !existingCaptureBox.lastSize || !existingCaptureBox.presets) {
  store.set('captureBox', DEFAULT_SETTINGS.captureBox)
  console.log('[store] captureBox 기본값 적용')
}

export function getSettings(): AppSettings {
  const { _hotkeyVersion: _v, ...rest } = store.store
  void _v
  return rest
}

export function setSettings(partial: Partial<AppSettings>): AppSettings {
  for (const [k, v] of Object.entries(partial)) {
    store.set(k as keyof StoredAppSettings, v as never)
  }
  return getSettings()
}
