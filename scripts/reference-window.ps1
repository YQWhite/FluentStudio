param([string]$Output='docs/references/bilibili-beijing-window.png',[switch]$Maximize,[int]$ClickX=-1,[int]$ClickY=-1,[string]$Keys='')
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class RefCapture {
 [StructLayout(LayoutKind.Sequential)] public struct RECT {public int Left,Top,Right,Bottom;}
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd,out RECT rect);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd,IntPtr hdc,uint flags);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd,int cmd);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
}
'@
[RefCapture]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
Add-Type -AssemblyName System.Drawing
$referenceProcess=Get-Process | Where-Object { $_.MainWindowTitle -like '*2026IEM北京*' } | Select-Object -First 1
if(!$referenceProcess){throw '未找到 IEM 北京哔哩哔哩窗口'}
$referenceHandle=$referenceProcess.MainWindowHandle
if($Maximize){[RefCapture]::ShowWindow($referenceHandle,3) | Out-Null}
$referenceShell=New-Object -ComObject WScript.Shell
$referenceShell.AppActivate($referenceProcess.Id) | Out-Null
[RefCapture]::SetForegroundWindow($referenceHandle) | Out-Null
Start-Sleep -Milliseconds 500
$referenceRect=New-Object RefCapture+RECT
[RefCapture]::GetWindowRect($referenceHandle,[ref]$referenceRect) | Out-Null
if($ClickX -ge 0){[RefCapture]::SetCursorPos(($referenceRect.Left+$ClickX),($referenceRect.Top+$ClickY)) | Out-Null;[RefCapture]::mouse_event(2,0,0,0,[UIntPtr]::Zero);[RefCapture]::mouse_event(4,0,0,0,[UIntPtr]::Zero);Start-Sleep -Milliseconds 500}
if($Keys){$referenceShell.SendKeys($Keys);Start-Sleep -Milliseconds 500}
$referenceBitmap=New-Object System.Drawing.Bitmap ($referenceRect.Right-$referenceRect.Left),($referenceRect.Bottom-$referenceRect.Top)
$referenceGraphics=[System.Drawing.Graphics]::FromImage($referenceBitmap)
$referenceDc=$referenceGraphics.GetHdc()
$captured=[RefCapture]::PrintWindow($referenceHandle,$referenceDc,2)
$referenceGraphics.ReleaseHdc($referenceDc)
$referenceBitmap.Save((Join-Path (Get-Location) $Output))
$referenceGraphics.Dispose();$referenceBitmap.Dispose()
[PSCustomObject]@{Captured=$captured;X=$referenceRect.Left;Y=$referenceRect.Top;Width=$referenceRect.Right-$referenceRect.Left;Height=$referenceRect.Bottom-$referenceRect.Top;Title=$referenceProcess.MainWindowTitle}|ConvertTo-Json
