// Minimal Node-API v1 binding used only by the temporary Windows upgrade helper.
// Resolve the stable ABI from Electron, with no redistributable Node SDK or runtime.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincrypt.h>
#include <cstdint>
#include <vector>

namespace {
struct napi_env__; struct napi_value__; struct napi_callback_info__;
using Env = napi_env__*;
using Value = napi_value__*;
using Info = napi_callback_info__*;
using Callback = Value (__cdecl *)(Env, Info);
using Arguments = int (__cdecl *)(Env,Info,size_t*,Value*,Value*,void**);
using String = int (__cdecl *)(Env,Value,char*,size_t,size_t*);
using Buffer = int (__cdecl *)(Env,size_t,const void*,void**,Value*);
using Function = int (__cdecl *)(Env,const char*,size_t,Callback,void*,Value*);
Arguments arguments;
String get_utf8;
Buffer copy_buffer;
Value __cdecl seal(Env env, Info info) {
    size_t count=1, bytes=0;
    Value input=nullptr, result=nullptr;
    if(arguments(env,info,&count,&input,nullptr,nullptr) || count!=1 ||
       get_utf8(env,input,nullptr,0,&bytes) || !bytes || bytes>1024*1024) return nullptr;
    std::vector<char> data(bytes+1);
    if(!get_utf8(env,input,data.data(),data.size(),&bytes)) {
        DATA_BLOB in{static_cast<DWORD>(bytes),reinterpret_cast<BYTE*>(data.data())}, out{};
        if(CryptProtectData(&in,nullptr,nullptr,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&out)) {
            if(copy_buffer(env,out.cbData,out.pbData,nullptr,&result)) result=nullptr;
            LocalFree(out.pbData);
        }
    }
    SecureZeroMemory(data.data(),data.size());
    return result;
}
}
extern "C" __declspec(dllexport) Value __cdecl napi_register_module_v1(Env env, Value) {
    auto host=GetModuleHandleW(nullptr);
    arguments=reinterpret_cast<Arguments>(GetProcAddress(host,"napi_get_cb_info"));
    get_utf8=reinterpret_cast<String>(GetProcAddress(host,"napi_get_value_string_utf8"));
    copy_buffer=reinterpret_cast<Buffer>(GetProcAddress(host,"napi_create_buffer_copy"));
    auto create=reinterpret_cast<Function>(GetProcAddress(host,"napi_create_function"));
    Value fn=nullptr;
    if(!arguments || !get_utf8 || !copy_buffer || !create || create(env,"seal",4,seal,nullptr,&fn)) return nullptr;
    return fn;
}
