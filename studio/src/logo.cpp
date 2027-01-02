// Draw the first frame without loading a runtime, a web page or a file from disk.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <dwmapi.h>
#include <string>
#include <cwchar>
#include <cmath>

// Same viewBox, radius and bolt as public/assets/branding/fluentstudio.svg.
// UpdateLayeredWindow takes premultiplied BGRA. Four samples per pixel at native DPI.
static DWORD pixel(int col, int row, int size) {
    static constexpr POINT bolt[] = {{19,15},{50,15},{28,37},{45,37},{14,55},{23,30},{14,30}};
    unsigned a=0, r=0, g=0, b=0;
    for (int i=0; i<4; ++i) {
        double x=(col+0.25+(i&1)*0.5)*64/size, y=(row+0.25+(i>>1)*0.5)*64/size;
        double dx=fabs(x-32)-17, dy=fabs(y-32)-17;
        if (dx>0 && dy>0 && dx*dx+dy*dy>225) continue;
        bool ink=false;
        for (int j=0, k=6; j<7; k=j++) {
            auto p=bolt[j], q=bolt[k];
            if ((p.y>y)!=(q.y>y) && x < p.x+(q.x-p.x)*(y-p.y)/(q.y-p.y)) ink=!ink;
        }
        a+=255; r+=ink?17:223; g+=ink?20:255; b+=ink?17:0;
    }
    return (a/4<<24) | (r/4<<16) | (g/4<<8) | (b/4);
}

extern "C" HWND drawLogo() { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); HINSTANCE app=GetModuleHandleW(nullptr);
    MONITORINFO monitor{};monitor.cbSize=sizeof(monitor);
    POINT origin{};
    GetMonitorInfoW(MonitorFromPoint(origin,MONITOR_DEFAULTTOPRIMARY),&monitor);
    const auto area=monitor.rcWork;
    int size=MulDiv(104, GetDpiForSystem(), 96);
    POINT pos{area.left+(area.right-area.left-size)/2, area.top+(area.bottom-area.top-size)/2};
    HWND win=CreateWindowExW(WS_EX_TOPMOST|WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE|WS_EX_TRANSPARENT|WS_EX_LAYERED,
        L"STATIC", L"FluentStudio.Startup", WS_POPUP, pos.x,pos.y,size,size, nullptr,nullptr,app,nullptr);
    if (!win) return nullptr;
    const UINT dpi=GetDpiForWindow(win);
    if(dpi)size=MulDiv(104,dpi,96);
    pos={area.left+(area.right-area.left-size)/2,area.top+(area.bottom-area.top-size)/2};
    BITMAPINFO info{};
    info.bmiHeader={sizeof(BITMAPINFOHEADER),size,-size,1,32,BI_RGB};
    void* pixels=nullptr;
    HDC dc=CreateCompatibleDC(nullptr);
    HBITMAP bmp=CreateDIBSection(dc,&info,DIB_RGB_COLORS,&pixels,nullptr,0);
    BOOL ok=FALSE;
    if (dc && bmp && pixels) {
        auto prev=SelectObject(dc,bmp);
        for (int y=0; y<size; ++y) for (int x=0; x<size; ++x)
            static_cast<DWORD*>(pixels)[y*size+x]=pixel(x,y,size);
        SIZE dims{size,size};
        POINT src{};
        BLENDFUNCTION blend{AC_SRC_OVER,0,255,AC_SRC_ALPHA};
        ok=UpdateLayeredWindow(win,nullptr,&pos,&dims,dc,&src,0,&blend,ULW_ALPHA);
        SelectObject(dc,prev);
    }
    if (bmp) DeleteObject(bmp);
    if (dc) DeleteDC(dc);
    if (!ok) { DestroyWindow(win); return nullptr; }
    SetWindowPos(win,HWND_TOPMOST,0,0,0,0,SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE|SWP_SHOWWINDOW);
    DwmFlush();
    return win;
}

