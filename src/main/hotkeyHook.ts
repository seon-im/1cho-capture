import { app } from 'electron'
import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/**
 * v0.9.11: 단축키 우선 적용 (Windows 전용, 알캡처 방식).
 *
 * globalShortcut(RegisterHotKey)은 다른 프로그램이 같은 단축키를 먼저 잡으면
 * 등록에 실패한다. resources/hotkey-hook/HotkeyHook.exe 가 저수준 키보드
 * 후킹으로 키 입력을 먼저 받아, 우리 단축키면 "HIT <id>" 로 알리고 입력을
 * 삼킨다 → 충돌하는 프로그램이 있어도 1초캡처가 이김.
 *
 * exe 가 없거나(dev 모드, 맥) 후킹 설치에 실패하면 onFail 로 알려서
 * hotkey.ts 가 globalShortcut 으로 폴백한다.
 */

export interface HookBinding {
  id: string
  accelerator: string
  handler: () => void
}

const MOD_CTRL = 1
const MOD_SHIFT = 2
const MOD_ALT = 4
const MOD_WIN = 8

const NAMED_VK: Record<string, number> = {
  space: 0x20,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  escape: 0x1b,
  esc: 0x1b,
  backspace: 0x08,
  insert: 0x2d,
  delete: 0x2e,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  arrowup: 0x26,
  arrowdown: 0x28,
  arrowleft: 0x25,
  arrowright: 0x27,
  printscreen: 0x2c
}

/** Electron accelerator → "vk:mods". 후킹으로 표현 못 하는 키면 null (globalShortcut 사용). */
export function acceleratorToVk(accelerator: string): { vk: number; mods: number } | null {
  let mods = 0
  let vk: number | null = null
  for (const raw of accelerator.split('+')) {
    const part = raw.trim().toLowerCase()
    if (['control', 'ctrl', 'commandorcontrol', 'cmdorctrl'].includes(part)) mods |= MOD_CTRL
    else if (part === 'shift') mods |= MOD_SHIFT
    else if (['alt', 'option', 'altgr'].includes(part)) mods |= MOD_ALT
    else if (['super', 'meta', 'command', 'cmd'].includes(part)) mods |= MOD_WIN
    else if (vk !== null) return null
    else if (/^[a-z0-9]$/.test(part)) vk = part.toUpperCase().charCodeAt(0)
    else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(part)) vk = 0x6f + Number(part.slice(1))
    else if (part in NAMED_VK) vk = NAMED_VK[part]
    else return null
  }
  return vk === null ? null : { vk, mods }
}

let proc: ChildProcessWithoutNullStreams | null = null
let handlers = new Map<string, () => void>()
let onFailCurrent: (reason: string) => void = () => undefined

function hookExePath(): string {
  // resources/ 는 asar 안에 패키징되므로 실행 파일은 asarUnpack 된 경로에서 실행
  return path
    .join(__dirname, '../../resources/hotkey-hook/HotkeyHook.exe')
    .replace('app.asar', 'app.asar.unpacked')
}

function specString(bindings: HookBinding[]): string {
  return bindings
    .map((b) => {
      const k = acceleratorToVk(b.accelerator)
      return k ? `${b.id}:${k.vk}:${k.mods}` : null
    })
    .filter(Boolean)
    .join(',')
}

/**
 * 후킹 도우미를 띄우거나(이미 떠 있으면 단축키 목록만 갱신) 한다.
 * onFail 은 도우미를 쓸 수 없게 됐을 때 한 번 호출된다.
 */
export function startHotkeyHook(bindings: HookBinding[], onFail: (reason: string) => void): void {
  handlers = new Map(bindings.map((b) => [b.id, b.handler]))
  onFailCurrent = onFail
  const spec = specString(bindings)

  if (proc && proc.exitCode === null && !proc.killed) {
    proc.stdin.write(`SET ${spec}\n`)
    return
  }

  const exe = hookExePath()
  if (process.platform !== 'win32' || !fs.existsSync(exe)) {
    onFail('후킹 도우미 없음')
    return
  }

  let failed = false
  const fail = (reason: string): void => {
    if (failed) return
    failed = true
    clearTimeout(readyTimer)
    console.warn('[hotkey-hook] 사용 불가 → globalShortcut 폴백:', reason)
    stopHotkeyHook()
    // 실행 중 단축키가 바뀌었을 수 있으므로 최신 콜백으로 폴백
    onFailCurrent(reason)
  }
  const readyTimer = setTimeout(() => fail('READY 응답 없음'), 5000)

  const child = spawn(exe, [spec], { windowsHide: true })
  proc = child
  child.stdout.setEncoding('utf8')
  let buf = ''
  child.stdout.on('data', (chunk: string) => {
    buf += chunk
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (line === 'READY') {
        clearTimeout(readyTimer)
        console.log('[hotkey-hook] 우선 적용 모드 동작 중')
      } else if (line.startsWith('ERR')) {
        fail(`후킹 설치 실패 (${line})`)
      } else if (line.startsWith('HIT ')) {
        handlers.get(line.slice(4))?.()
      }
    }
  })
  child.on('error', (e) => fail(`실행 실패: ${e.message}`))
  child.on('exit', (code) => {
    if (proc === child) proc = null
    // 실행 중에 죽었으면 (백신 차단 등) 폴백. 우리가 stop 한 경우는 제외.
    if (!child.killed) fail(`도우미 종료 (code ${code})`)
  })
}

export function stopHotkeyHook(): void {
  const p = proc
  proc = null
  if (p && p.exitCode === null && !p.killed) p.kill()
}
