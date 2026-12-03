// v0.9.11: 1초캡처 단축키 우선 적용 도우미 (Windows 전용).
//
// 저수준 키보드 후킹(WH_KEYBOARD_LL)은 다른 프로그램이 RegisterHotKey 로 잡은
// 단축키보다 먼저 키 입력을 받는다. 우리 단축키와 일치하면 "HIT <id>" 를
// stdout 으로 알리고 입력을 삼켜서, 다른 프로그램이 같은 단축키를 써도
// 1초캡처가 우선 동작한다 (알캡처 방식).
//
// 프로토콜 (stdin/stdout, 한 줄 단위):
//   실행 인자 / "SET <spec>"  spec = "id:vk:mods,id:vk:mods" (mods: Ctrl=1 Shift=2 Alt=4 Win=8)
//   출력 "READY" | "ERR <code>" | "HIT <id>"
// stdin 이 닫히면 (1초캡처 종료) 스스로 종료.
//
// 빌드: csc /target:winexe /r:System.Windows.Forms.dll HotkeyHook.cs (npm run build:hook)

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class HotkeyHook
{
    const int WH_KEYBOARD_LL = 13;
    const int WM_KEYDOWN = 0x100, WM_KEYUP = 0x101, WM_SYSKEYDOWN = 0x104, WM_SYSKEYUP = 0x105;
    const uint LLKHF_INJECTED = 0x10;
    const int MOD_CTRL = 1, MOD_SHIFT = 2, MOD_ALT = 4, MOD_WIN = 8;
    // Alt/Win 조합을 삼키면 Alt 단독 뗌 → 메뉴바, Win 단독 뗌 → 시작 메뉴가 열림.
    // 아무 기능 없는 가상키를 한 번 끼워 넣어 "단독 입력"으로 인식되지 않게 함.
    const byte VK_MASK = 0xE8;

    delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct KBDLLHOOKSTRUCT
    {
        public uint vkCode, scanCode, flags, time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll", SetLastError = true)]
    static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc fn, IntPtr hMod, uint threadId);
    [DllImport("user32.dll")]
    static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")]
    static extern IntPtr CallNextHookEx(IntPtr hook, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")]
    static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr GetModuleHandle(string name);

    class Spec
    {
        public string Id;
        public int Mods;
    }

    static readonly object gate = new object();
    static Dictionary<int, List<Spec>> specs = new Dictionary<int, List<Spec>>();
    // 삼킨 키: 자동 반복 keydown 과 이후 keyup 도 같이 삼킴
    static readonly HashSet<int> swallowing = new HashSet<int>();
    // 델리게이트가 GC 되면 후킹이 크래시하므로 static 으로 붙잡아 둠
    static readonly LowLevelKeyboardProc proc = HookProc;
    static IntPtr hook = IntPtr.Zero;

    static bool Down(int vk)
    {
        return (GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    static int CurrentMods()
    {
        int m = 0;
        if (Down(0x11)) m |= MOD_CTRL;
        if (Down(0x10)) m |= MOD_SHIFT;
        if (Down(0x12)) m |= MOD_ALT;
        if (Down(0x5B) || Down(0x5C)) m |= MOD_WIN;
        return m;
    }

    static void Emit(string line)
    {
        Console.Out.WriteLine(line);
        Console.Out.Flush();
    }

    static IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            int vk = (int)k.vkCode;
            int msg = wParam.ToInt32();
            if ((k.flags & LLKHF_INJECTED) == 0)
            {
                if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN)
                {
                    lock (gate)
                    {
                        if (swallowing.Contains(vk)) return (IntPtr)1;
                        List<Spec> list;
                        if (specs.TryGetValue(vk, out list))
                        {
                            int mods = CurrentMods();
                            foreach (Spec s in list)
                            {
                                if (s.Mods != mods) continue;
                                swallowing.Add(vk);
                                if ((mods & (MOD_ALT | MOD_WIN)) != 0)
                                {
                                    keybd_event(VK_MASK, 0, 0, UIntPtr.Zero);
                                    keybd_event(VK_MASK, 0, 2, UIntPtr.Zero);
                                }
                                Emit("HIT " + s.Id);
                                return (IntPtr)1;
                            }
                        }
                    }
                }
                else if (msg == WM_KEYUP || msg == WM_SYSKEYUP)
                {
                    lock (gate)
                    {
                        if (swallowing.Remove(vk)) return (IntPtr)1;
                    }
                }
            }
        }
        return CallNextHookEx(hook, nCode, wParam, lParam);
    }

    static void SetSpecs(string text)
    {
        Dictionary<int, List<Spec>> next = new Dictionary<int, List<Spec>>();
        foreach (string item in text.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries))
        {
            string[] p = item.Split(':');
            int vk, mods;
            if (p.Length != 3 || !int.TryParse(p[1], out vk) || !int.TryParse(p[2], out mods)) continue;
            List<Spec> list;
            if (!next.TryGetValue(vk, out list))
            {
                list = new List<Spec>();
                next[vk] = list;
            }
            list.Add(new Spec { Id = p[0], Mods = mods });
        }
        lock (gate)
        {
            specs = next;
            swallowing.Clear();
        }
    }

    static bool Install()
    {
        IntPtr next = SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(null), 0);
        if (next == IntPtr.Zero) return false;
        if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
        hook = next;
        return true;
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length > 0) SetSpecs(args[0]);

        Thread reader = new Thread(() =>
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                if (line.StartsWith("SET ")) SetSpecs(line.Substring(4));
            }
            Environment.Exit(0);
        });
        reader.IsBackground = true;
        reader.Start();

        if (!Install())
        {
            Emit("ERR " + Marshal.GetLastWin32Error());
            return 1;
        }
        Emit("READY");

        // 콜백이 시스템 제한시간(LowLevelHooksTimeout)을 넘기면 Windows 가 후킹을
        // 조용히 해제한다 (절전 복귀, 고부하 직후 등). 1분마다 다시 걸어서 복구.
        System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        timer.Interval = 60000;
        timer.Tick += (s, e) => Install();
        timer.Start();

        Application.Run();
        return 0;
    }
}
