import { globalShortcut } from 'electron'
import type { HotkeyConfig } from '../shared/types'
import { captureFullScreen } from './capture'
import { openEditorWithImage, getLastCapture } from './windows/editor'
import { openRegionOverlay } from './windows/overlay'
import {
  openCaptureBox,
  isCaptureBoxOpen,
  shootCaptureBox
} from './windows/captureBox'
import { startScrollCapture } from './capture/scroll'
import { acceleratorToVk, startHotkeyHook, stopHotkeyHook, type HookBinding } from './hotkeyHook'

/**
 * 단축키 등록 결과. `failed`는 다른 앱과 충돌해서 등록되지 못한 단축키 문자열 배열.
 * 트레이 UI에서 경고 표시에 활용.
 */
export interface RegisterResult {
  failed: string[]
}

export function registerHotkeys(cfg: HotkeyConfig, priority = true): RegisterResult {
  globalShortcut.unregisterAll()

  const bindings: HookBinding[] = []
  const bind = (id: string, accelerator: string, handler: () => void | Promise<void>): void => {
    if (!accelerator) return // 의도적 비활성화
    bindings.push({
      id,
      accelerator,
      handler: () => {
        Promise.resolve(handler()).catch((err) => console.error('[hotkey handler]', err))
      }
    })
  }

  bind('region', cfg.region, () => openRegionOverlay())
  bind('fullscreen', cfg.fullscreen, async () => {
    const r = await captureFullScreen()
    await openEditorWithImage(r)
  })
  bind('window', cfg.window, () => {
    // v0.8.6: 토글 동작
    // - 박스 안 떠있을 때: 박스 열기 (마지막 위치/크기 복원)
    // - 박스 떠있을 때: 그 영역을 캡처 (박스 클릭 안 하므로 펼쳐진 메뉴 유지됨)
    if (isCaptureBoxOpen()) {
      shootCaptureBox()
    } else {
      openCaptureBox()
    }
  })
  // v0.9.5: 스크롤 캡처는 Windows 전용 — Mac 은 단축키 자체를 등록하지 않음
  if (process.platform === 'win32') {
    bind('scroll', cfg.scroll, () => startScrollCapture())
  }
  bind('repeat', cfg.repeat, async () => {
    const last = getLastCapture()
    if (last) await openEditorWithImage(last)
  })

  // v0.9.11: Windows 우선 적용 모드 — 후킹으로 표현 가능한 단축키는 후킹 도우미가
  // 처리하고 (다른 프로그램과 충돌해도 우리가 이김), 나머지만 globalShortcut.
  const useHook = process.platform === 'win32' && priority
  const hooked = useHook ? bindings.filter((b) => acceleratorToVk(b.accelerator)) : []
  const failed = registerShortcuts(bindings.filter((b) => !hooked.includes(b)))

  if (hooked.length > 0) {
    startHotkeyHook(hooked, () => {
      // 후킹을 못 쓰면 (백신 차단 등) 기존 방식으로 폴백 + 트레이 경고 갱신
      const more = registerShortcuts(hooked)
      import('./tray')
        .then(({ setHotkeyFailureBadge }) => setHotkeyFailureBadge([...failed, ...more]))
        .catch(() => undefined)
    })
  } else {
    stopHotkeyHook()
  }

  return { failed }
}

/** globalShortcut 으로 등록하고 실패한 단축키 문자열 배열을 돌려준다. */
function registerShortcuts(bindings: HookBinding[]): string[] {
  const failed = bindings
    .filter((b) => !safeRegister(b.accelerator, b.handler))
    .map((b) => b.accelerator)
  if (failed.length > 0) {
    console.warn('[hotkey] 등록 실패:', failed.join(', '), '(다른 앱과 충돌)')
  }
  return failed
}

function safeRegister(accelerator: string, handler: () => void): boolean {
  try {
    return globalShortcut.register(accelerator, handler)
  } catch (e) {
    console.error('[hotkey register]', accelerator, e)
    return false
  }
}

export function unregisterAllHotkeys(): void {
  globalShortcut.unregisterAll()
  stopHotkeyHook()
}
