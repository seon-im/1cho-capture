import { Tray, Menu, MenuItemConstructorOptions, nativeImage, app } from 'electron'
// v0.5.1: 트레이 툴팁에 현재 버전을 표시해 자동 업데이트 적용 여부를 한눈에 확인
import path from 'node:path'
import { openRegionOverlay } from './windows/overlay'
import { openCaptureBox, isCaptureBoxOpen, shootCaptureBox } from './windows/captureBox'
import { startDelayFullScreenCapture } from './windows/delayBadge'
import { captureFullScreen } from './capture'
import { openEditorWithImage } from './windows/editor'
import { openSettingsWindow } from './windows/settings'
import { startScrollCapture } from './capture/scroll'
import { isToolbarVisible, showToolbar, hideToolbar } from './windows/toolbar'
import { checkForUpdatesManually, quitAndInstallIfReady, getLastDownloadedVersion } from './updater'
import { openSaveFolder } from './ipc'

let tray: Tray | null = null
let hotkeyFailures: string[] = []

export function createTray(): Tray {
  const iconPath = path.join(__dirname, '../../resources/tray-icon.png')
  let icon = nativeImage.createFromPath(iconPath)
  if (icon.isEmpty()) {
    icon = nativeImage.createEmpty()
  }
  if (process.platform === 'darwin') icon.setTemplateImage(true)

  tray = new Tray(icon)
  tray.setToolTip(`1초캡처 v${app.getVersion()}`)

  // v0.6.1: 트레이 아이콘 더블클릭(Win) / 클릭(Mac) 시 툴바 열기
  tray.on('double-click', () => {
    showToolbar()
    rebuildMenu()
  })
  tray.on('click', () => {
    // macOS에선 트레이 클릭 = 메뉴 오픈이 네이티브 동작이므로 click 리스너가 안 먹고,
    // Windows에서는 싱글 클릭으로도 툴바를 띄우고 싶은 경우가 많아 여기서 show.
    if (process.platform === 'win32') {
      showToolbar()
      rebuildMenu()
    }
  })

  rebuildMenu()
  return tray
}

/** 단축키 등록 실패 목록을 받아 UI에 경고 표시. 빈 배열이면 경고 해제. */
export function setHotkeyFailureBadge(failed: string[]): void {
  hotkeyFailures = failed
  if (tray) {
    if (failed.length > 0) {
      tray.setToolTip(
        `1초캡처 - ⚠️ 단축키 충돌: ${failed.join(', ')}\n(설정에서 변경하세요)`
      )
    } else {
      tray.setToolTip('1초캡처')
    }
  }
  rebuildMenu()
}

export function rebuildMenu(): void {
  if (!tray) return

  const items: MenuItemConstructorOptions[] = []

  // v0.5.1: 버전 라벨 (비활성 항목, 자동 업데이트 적용 여부 한눈에 확인용)
  items.push({ label: `1초캡처 v${app.getVersion()}`, enabled: false })
  items.push({ type: 'separator' })

  // 단축키 충돌 경고 배너
  if (hotkeyFailures.length > 0) {
    items.push({
      label: `⚠️ 단축키 충돌: ${hotkeyFailures.join(', ')}`,
      enabled: false
    })
    items.push({
      label: '→ 설정에서 다른 키로 변경하세요',
      click: () => openSettingsWindow()
    })
    items.push({ type: 'separator' })
  }

  items.push(
    {
      label: '영역 캡처 (직접 지정)',
      accelerator: 'Ctrl+Shift+C',
      click: () => openRegionOverlay()
    },
    {
      label: '전체 화면 캡처',
      accelerator: 'Ctrl+Shift+Z',
      click: async () => {
        const r = await captureFullScreen()
        await openEditorWithImage(r)
      }
    },
    {
      label: '창 캡처 (박스)',
      accelerator: 'Ctrl+Shift+X',
      click: () => {
        // v0.8.6: 토글 — 박스 떠있으면 그 영역 캡처
        if (isCaptureBoxOpen()) shootCaptureBox()
        else openCaptureBox()
      }
    },
    // v0.9.5: 스크롤 캡처는 Windows 전용 (자동 스크롤 방식)
    ...(process.platform === 'win32'
      ? [
          {
            label: '스크롤 캡처 (자동)',
            accelerator: 'Ctrl+Shift+D',
            click: () => startScrollCapture()
          } as MenuItemConstructorOptions
        ]
      : []),
    { type: 'separator' },
    {
      // v0.8.9: 팝업/드롭다운 유지 캡처의 정석 해법 — 창 안 띄우고 시간만 기다림
      label: '⏱ 지연 캡처 (팝업 유지)',
      submenu: [
        {
          label: '3초 후 전체화면',
          click: () => startDelayFullScreenCapture(3)
        },
        {
          label: '5초 후 전체화면',
          click: () => startDelayFullScreenCapture(5)
        },
        {
          label: '10초 후 전체화면',
          click: () => startDelayFullScreenCapture(10)
        }
      ]
    },
    { type: 'separator' },
    {
      label: isToolbarVisible() ? '툴바 숨기기' : '툴바 보이기',
      click: () => {
        if (isToolbarVisible()) hideToolbar()
        else showToolbar()
        setTimeout(rebuildMenu, 50)
      }
    },
    { label: '저장 폴더 열기', click: () => openSaveFolder() },
    { label: '설정…', click: () => openSettingsWindow() },
    { type: 'separator' }
  )

  // 자동 업데이트 관련 (v0.5.0)
  const readyVer = getLastDownloadedVersion()
  if (readyVer) {
    items.push({
      label: `🎉 v${readyVer} 설치하고 재시작`,
      click: () => quitAndInstallIfReady()
    })
  } else {
    items.push({
      label: '업데이트 확인…',
      click: () => checkForUpdatesManually()
    })
  }

  items.push(
    { type: 'separator' },
    { label: '종료', role: 'quit', click: () => app.quit() }
  )

  tray.setContextMenu(Menu.buildFromTemplate(items))
}
