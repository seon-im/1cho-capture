import { app, ipcMain, dialog, clipboard, nativeImage, shell, BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { IPC } from '../shared/constants'
import type { AppSettings, RegionSelection } from '../shared/types'
import type { ToolbarCaptureMode } from '../shared/bridge'
import { getSettings, setSettings } from './store'
import { captureFullScreen, listWindowSources, captureWindowBySourceId } from './capture'
import {
  handleOverlaySelection,
  cancelRegionOverlay,
  openRegionOverlay
} from './windows/overlay'
import { openEditorWithImage, closeEditor } from './windows/editor'
import { openSettingsWindow } from './windows/settings'
import {
  hideToolbar,
  hideToolbarForCapture,
  restoreToolbarAfterCapture
} from './windows/toolbar'
import {
  openCaptureBox,
  closeCaptureBox,
  resizeCaptureBox,
  shootCaptureBox,
  isCaptureBoxOpen,
  captureBoxStartDrag,
  captureBoxDragMove,
  captureBoxDragEnd
} from './windows/captureBox'
import {
  startScrollCapture,
  addScrollFrame,
  finishScrollCapture,
  cancelScrollCapture
} from './capture/scroll'

export function registerIpcHandlers(): void {
  // ---------- Overlay ----------
  ipcMain.handle(IPC.OVERLAY_SELECT, async (_, sel: RegionSelection) => {
    await handleOverlaySelection(sel)
  })
  ipcMain.handle(IPC.OVERLAY_CANCEL, () => {
    cancelRegionOverlay()
  })

  // ---------- Editor ----------
  ipcMain.handle(
    IPC.EDITOR_SAVE,
    async (_, payload: { dataUrl: string; format?: 'png' | 'jpg' }) => {
      const settings = getSettings()
      const format = payload.format ?? settings.fileFormat
      const filename = buildFilename(settings, format)
      try {
        await fs.mkdir(settings.saveFolder, { recursive: true })
        const full = path.join(settings.saveFolder, filename)
        const buf = dataUrlToBuffer(payload.dataUrl)
        await fs.writeFile(full, buf)
        console.log('[editor] 저장 성공:', full)
        return full
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e)
        console.error('[editor] 저장 실패:', msg, 'folder:', settings.saveFolder)
        // 저장 실패 시 사용자 알림
        try {
          const { Notification } = await import('electron')
          new Notification({
            title: '1초캡처 — 저장 실패',
            body: `파일을 저장할 수 없어요.\n저장 경로: ${settings.saveFolder}\n오류: ${msg}`
          }).show()
        } catch {
          /* ignore */
        }
        throw e
      }
    }
  )

  ipcMain.handle(IPC.EDITOR_COPY, async (_, dataUrl: string) => {
    const img = nativeImage.createFromDataURL(dataUrl)
    clipboard.writeImage(img)
  })

  // v0.7.6: 편집 없을 때 무손실 저장/복사 — 원본 PNG 파일을 그대로 사용
  ipcMain.handle(
    IPC.EDITOR_SAVE_ORIGINAL,
    async (_, payload: { originalFilePath: string; format?: 'png' | 'jpg' }) => {
      const settings = getSettings()
      const format = payload.format ?? settings.fileFormat
      const filename = buildFilename(settings, format)
      try {
        await fs.mkdir(settings.saveFolder, { recursive: true })
        const full = path.join(settings.saveFolder, filename)
        // 원본을 그대로 복사 (PNG → PNG는 무손실, PNG → JPG는 변환 필요)
        if (format === 'png') {
          await fs.copyFile(payload.originalFilePath, full)
        } else {
          // PNG → JPG 변환 (Konva 캔버스 안 거치고 nativeImage로)
          const img = nativeImage.createFromPath(payload.originalFilePath)
          if (img.isEmpty()) throw new Error('원본 파일을 읽을 수 없음')
          await fs.writeFile(full, img.toJPEG(95))
        }
        console.log('[editor] 원본 저장 (무손실):', full)
        return full
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e)
        console.error('[editor] saveOriginal 실패:', msg)
        try {
          const { Notification } = await import('electron')
          new Notification({
            title: '1초캡처 — 저장 실패',
            body: `파일 저장 오류: ${msg}`
          }).show()
        } catch {
          /* ignore */
        }
        throw e
      }
    }
  )

  ipcMain.handle(IPC.EDITOR_COPY_ORIGINAL, async (_, originalFilePath: string) => {
    const img = nativeImage.createFromPath(originalFilePath)
    if (!img.isEmpty()) clipboard.writeImage(img)
  })

  // v0.7.8: 다른 이름으로 저장 — 사용자가 직접 경로 선택
  ipcMain.handle(
    IPC.EDITOR_SAVE_AS,
    async (event, payload: { dataUrl?: string; originalFilePath?: string }) => {
      const settings = getSettings()
      const defaultFilename = buildFilename(settings, settings.fileFormat)
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
      const dialogOpts: Electron.SaveDialogOptions = {
        title: '다른 이름으로 저장',
        defaultPath: path.join(settings.saveFolder, defaultFilename),
        filters: [
          { name: 'PNG 이미지', extensions: ['png'] },
          { name: 'JPG 이미지', extensions: ['jpg', 'jpeg'] }
        ]
      }
      const result = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)
      if (result.canceled || !result.filePath) return null

      const targetPath = result.filePath
      const ext = path.extname(targetPath).toLowerCase()
      const useFormat: 'png' | 'jpg' = ext === '.jpg' || ext === '.jpeg' ? 'jpg' : 'png'

      try {
        // 무손실 경로 우선
        if (payload.originalFilePath) {
          if (useFormat === 'png') {
            await fs.copyFile(payload.originalFilePath, targetPath)
          } else {
            const img = nativeImage.createFromPath(payload.originalFilePath)
            if (img.isEmpty()) throw new Error('원본 파일을 읽을 수 없음')
            await fs.writeFile(targetPath, img.toJPEG(95))
          }
        } else if (payload.dataUrl) {
          if (useFormat === 'jpg') {
            const img = nativeImage.createFromDataURL(payload.dataUrl)
            await fs.writeFile(targetPath, img.toJPEG(95))
          } else {
            await fs.writeFile(targetPath, dataUrlToBuffer(payload.dataUrl))
          }
        } else {
          throw new Error('저장할 데이터가 없음')
        }
        console.log('[editor] 다른 이름으로 저장:', targetPath)
        return targetPath
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e)
        console.error('[editor] saveAs 실패:', msg)
        try {
          const { Notification } = await import('electron')
          new Notification({
            title: '1초캡처 — 저장 실패',
            body: `다른 이름으로 저장 오류: ${msg}`
          }).show()
        } catch {
          /* ignore */
        }
        throw e
      }
    }
  )

  ipcMain.handle(IPC.EDITOR_CLOSE, () => {
    closeEditor()
  })

  // v0.6.3: renderer에서 CSP/same-origin 회피용으로 이미지 버퍼를 IPC로 읽어감
  ipcMain.handle(IPC.EDITOR_LOAD_IMAGE, async (_, filePath: string) => {
    try {
      return await fs.readFile(filePath)
    } catch (e) {
      console.error('[ipc] EDITOR_LOAD_IMAGE 실패:', filePath, e)
      return new Uint8Array()
    }
  })

  // ---------- Settings ----------
  ipcMain.handle(IPC.SETTINGS_GET, () => getSettings())

  ipcMain.handle(IPC.SETTINGS_SET, async (_, patch: Partial<AppSettings>) => {
    const next = setSettings(patch)
    // 단축키 변경 시 재등록 + 트레이 경고 업데이트
    if (patch.hotkeys || patch.hotkeyPriority !== undefined) {
      const [{ registerHotkeys }, { setHotkeyFailureBadge }] = await Promise.all([
        import('./hotkey'),
        import('./tray')
      ])
      const { failed } = registerHotkeys(next.hotkeys, next.hotkeyPriority)
      setHotkeyFailureBadge(failed)
    }
    // v0.6.2: 자동 시작 on/off 변경 시 OS 등록 상태 반영
    if (patch.autoStart !== undefined) {
      const { applyAutoStart } = await import('./autostart')
      applyAutoStart(next.autoStart)
    }
    return next
  })

  ipcMain.handle(IPC.SETTINGS_GET_VERSION, () => app.getVersion())

  ipcMain.handle(IPC.SETTINGS_PICK_FOLDER, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const res = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })

  // ---------- Capture entry points (from tray) ----------
  ipcMain.handle(IPC.CAPTURE_REGION, () => openRegionOverlay())
  ipcMain.handle(IPC.CAPTURE_FULLSCREEN, async () => {
    const r = await captureFullScreen()
    await openEditorWithImage(r)
  })
  ipcMain.handle(IPC.CAPTURE_LIST_WINDOWS, async () => listWindowSources())
  ipcMain.handle(IPC.CAPTURE_WINDOW, async (_, sourceId: string) => {
    const r = await captureWindowBySourceId(sourceId)
    if (r) await openEditorWithImage(r)
  })

  // ---------- 창 캡처 박스 (v0.8.0) ----------
  ipcMain.handle(IPC.CAPTURE_BOX_OPEN, () => openCaptureBox())
  ipcMain.handle(IPC.CAPTURE_BOX_SHOOT, () => shootCaptureBox())
  ipcMain.handle(IPC.CAPTURE_BOX_CLOSE, () => closeCaptureBox())
  ipcMain.handle(
    IPC.CAPTURE_BOX_RESIZE,
    (_, payload: { width: number; height: number }) => {
      resizeCaptureBox(payload.width, payload.height)
    }
  )
  ipcMain.handle(IPC.CAPTURE_BOX_GET_PRESETS, () => {
    return getSettings().captureBox?.presets ?? []
  })
  ipcMain.handle(
    IPC.CAPTURE_BOX_SET_PRESETS,
    (_, presets: import('../shared/types').CaptureBoxPreset[]) => {
      const current = getSettings().captureBox
      setSettings({
        captureBox: {
          ...current,
          presets
        }
      })
    }
  )

  // v0.8.5: JS 기반 창 드래그
  ipcMain.handle(IPC.CAPTURE_BOX_START_DRAG, (_, payload: { x: number; y: number }) => {
    captureBoxStartDrag(payload.x, payload.y)
  })
  ipcMain.handle(IPC.CAPTURE_BOX_DRAG_MOVE, (_, payload: { x: number; y: number }) => {
    captureBoxDragMove(payload.x, payload.y)
  })
  ipcMain.handle(IPC.CAPTURE_BOX_DRAG_END, () => {
    captureBoxDragEnd()
  })

  // ---------- Scroll capture ----------
  ipcMain.handle(IPC.CAPTURE_SCROLL, () => startScrollCapture())
  ipcMain.handle(IPC.SCROLL_ADD_FRAME, () => addScrollFrame())
  ipcMain.handle(IPC.SCROLL_DONE, () => finishScrollCapture())
  ipcMain.handle(IPC.SCROLL_CANCEL, () => cancelScrollCapture())
  // v0.7.0 스크롤 컨트롤러 창 제어
  ipcMain.handle(IPC.SCROLL_CONTROLLER_FINISH, () => finishScrollCapture())
  ipcMain.handle(IPC.SCROLL_CONTROLLER_CANCEL, () => cancelScrollCapture())

  // ---------- Toolbar (v0.4.0) ----------
  ipcMain.handle(IPC.TOOLBAR_CAPTURE, async (_, mode: ToolbarCaptureMode) => {
    // 툴바 자체가 스크린샷에 찍히지 않게 숨긴 후 캡처 실행
    hideToolbarForCapture()
    try {
      if (mode === 'region') {
        await openRegionOverlay()
      } else if (mode === 'window') {
        // v0.8.6: 박스 떠있으면 그 영역 캡처 (메뉴 유지), 아니면 열기
        if (isCaptureBoxOpen()) shootCaptureBox()
        else openCaptureBox()
        restoreToolbarAfterCapture()
      } else if (mode === 'fullscreen') {
        const r = await captureFullScreen()
        await openEditorWithImage(r)
        restoreToolbarAfterCapture()
      } else if (mode === 'scroll') {
        await startScrollCapture()
      }
    } catch (e) {
      console.error('[toolbar capture]', e)
      restoreToolbarAfterCapture()
    }
  })

  ipcMain.handle(IPC.TOOLBAR_HIDE, () => hideToolbar())
  ipcMain.handle(IPC.TOOLBAR_SETTINGS, () => openSettingsWindow())
  // 위치 저장은 main의 'move' 이벤트에서 이미 처리. 여기선 혹시라도 명시적 저장 요청 대응.
  ipcMain.handle(IPC.TOOLBAR_SAVE_POSITION, (_, pos: { x: number; y: number }) => {
    const current = getSettings()
    setSettings({ toolbar: { ...current.toolbar, position: pos } })
  })
}

function dataUrlToBuffer(dataUrl: string): Buffer {
  const m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl)
  if (!m) throw new Error('Invalid data URL')
  return Buffer.from(m[2], 'base64')
}

function buildFilename(settings: AppSettings, format: 'png' | 'jpg'): string {
  const d = new Date()
  const pad = (n: number, w = 2): string => n.toString().padStart(w, '0')
  const map: Record<string, string> = {
    YYYY: String(d.getFullYear()),
    MM: pad(d.getMonth() + 1),
    DD: pad(d.getDate()),
    HH: pad(d.getHours()),
    mm: pad(d.getMinutes()),
    ss: pad(d.getSeconds())
  }
  const base = settings.filenamePattern.replace(/{(YYYY|MM|DD|HH|mm|ss)}/g, (_, k) => map[k])
  return `${base}.${format}`
}

export function openSaveFolder(): void {
  const settings = getSettings()
  shell.openPath(settings.saveFolder).catch(() => undefined)
}
