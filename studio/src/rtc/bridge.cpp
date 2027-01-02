// FFI only. The official Windows SDK exposes C++ virtual interfaces.
// There is no static SDK dependency and the microphone and hardware sink are disabled.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <vector>
#include "IAgoraRtcEngineEx.h"
#include "IAgoraMediaEngine.h"

using namespace agora;
using namespace agora::rtc;
using namespace agora::media;
using Callback = void (*)(void*,const char*,int,uint32_t,int,const int16_t*,int);
using DataCallback = void (*)(void*,const char*,uint32_t,const uint8_t*,int);

namespace {
struct Lib {
    HMODULE module;
    explicit Lib(const wchar_t* path) {
        static const HMODULE sdk = LoadLibraryExW(path,nullptr,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        module=sdk;
    }
    // The SDK owns process-level worker TLS. Release its engine, but unload its modules only on process exit.
    template<class T> T symbol(const char* name) const {
        return module ? reinterpret_cast<T>(GetProcAddress(module,name)) : nullptr;
    }
};
struct Events final : IRtcEngineEventHandler {
    std::string channel;
    uint32_t uid;
    void* context;
    Callback send;
    DataCallback message;
    Events(const char* c,uint32_t u,void* p,Callback f,DataCallback m): channel(c),uid(u),context(p),send(f),message(m){}
    void event(int kind,uint32_t remote,int code) const {
        send(context,channel.c_str(),kind,remote,code,nullptr,0);
    }
    void onJoinChannelSuccess(const char*,uid_t,int) override { event(1,0,0); }
    void onRejoinChannelSuccess(const char*,uid_t,int) override { event(1,0,0); }
    void onUserJoined(uid_t id,int) override { event(2,id,0); }
    void onUserOffline(uid_t id, USER_OFFLINE_REASON_TYPE reason) override {event(3,id,reason);}
    void onUserMuteAudio(uid_t id,bool muted) override {event(4,id,muted?1:0);}
    void onRemoteAudioStateChanged(uid_t id,REMOTE_AUDIO_STATE state,REMOTE_AUDIO_STATE_REASON,int) override {event(5,id,state);}
    void onStreamMessage(uid_t id,int,const char* data,size_t length,uint64_t) override {
        if(data && length>0 && length<=2048 && message)
            message(context,channel.c_str(),id,reinterpret_cast<const uint8_t*>(data),static_cast<int>(length));
    }
    void onConnectionStateChanged(CONNECTION_STATE_TYPE state,CONNECTION_CHANGED_REASON_TYPE why) override {event(6,state,why);}
    void onTokenPrivilegeWillExpire(const char*) override {event(7,0,0);}
    void onRequestToken() override {event(7,0,1);}
    void onError(int code,const char*) override {event(8,0,code);}
};
struct Bridge final : IAudioFrameObserver {
    Lib lib;
    IRtcEngineEx* engine=nullptr;
    IMediaEngine* media=nullptr;
    using Release = void(*)(RtcEngineReleaseCallback);
    Release release=nullptr;
    void* context;
    Callback send;
    DataCallback message;
    IRtcEngineEventHandler defaultEvents;
    // Leave is asynchronous. Keep handlers alive until synchronous engine teardown.
    std::vector<std::unique_ptr<Events>> handlers;
    Bridge(const wchar_t* dll,void* p,Callback f,DataCallback m):lib(dll),context(p),send(f),message(m){}
    ~Bridge(){
        if(media){media->registerAudioFrameObserver(nullptr);media->release();}
        if(engine&&release)release(nullptr);
    }
    int init(const char* appId){
        auto create=lib.symbol<decltype(&createAgoraRtcEngine)>("createAgoraRtcEngine");
        release=lib.symbol<Release>("?release@IRtcEngine@rtc@agora@@SAXP6AXXZ@Z");
        if(!create||!release)return -10001;
        engine=static_cast<IRtcEngineEx*>(create());
        if(!engine)return -10002;
        RtcEngineContext c;
        c.appId=appId; c.eventHandler=&defaultEvents;
        c.channelProfile=CHANNEL_PROFILE_COMMUNICATION;
        c.autoRegisterAgoraExtensions=false;
        c.logConfig.level=commons::LOG_LEVEL::LOG_LEVEL_NONE;
        int result=engine->initialize(c);
        if(result!=0)return result;
        if((result=engine->enableLocalAudio(false))!=0)return result;
        if((result=engine->queryInterface(AGORA_IID_MEDIA_ENGINE,reinterpret_cast<void**>(&media)))!=0)return result;
        if(!media)return -10003;
        if((result=media->setExternalAudioSink(true,48000,1))!=0)return result;
        if((result=engine->setPlaybackAudioFrameBeforeMixingParameters(48000,1))!=0)return result;
        return media->registerAudioFrameObserver(this);
    }
    bool onPlaybackAudioFrameBeforeMixing(const char* c,uid_t uid,AudioFrame& frame) override {
        if(c&&frame.buffer&&frame.samplesPerSec==48000&&frame.channels==1&&frame.bytesPerSample==TWO_BYTES_PER_SAMPLE)
            send(context,c,0,uid,0,static_cast<const int16_t*>(frame.buffer),frame.samplesPerChannel);
        return true;
    }
    bool onRecordAudioFrame(const char*,AudioFrame&) override {return true;}
    bool onPlaybackAudioFrame(const char*,AudioFrame&) override {return true;}
    bool onMixedAudioFrame(const char*,AudioFrame&) override {return true;}
    bool onEarMonitoringAudioFrame(AudioFrame&) override {return true;}
    int getObservedAudioFramePosition() override {return AUDIO_FRAME_POSITION_BEFORE_MIXING;}
    AudioParams getPlaybackAudioParams() override {return AudioParams(48000,1,RAW_AUDIO_FRAME_OP_MODE_READ_ONLY,480);}
    AudioParams getRecordAudioParams() override {return {};}
    AudioParams getMixedAudioParams() override {return {};}
    AudioParams getEarMonitoringAudioParams() override {return {};}
};
}

extern "C" int fs_rtc_probe(const wchar_t* dll){
    Lib lib(dll);
    auto version=lib.symbol<decltype(&getAgoraSdkVersion)>("getAgoraSdkVersion");
    if(!version)return -1;
    int build=0;const char* result=version(&build);
    return result&&std::strncmp(result,"4.7.0",5)==0?0:-2;
}
extern "C" int fs_rtc_open(const wchar_t* dll,const char* appId,void* context,Callback send,DataCallback message,Bridge** out){
    try{
        auto bridge=std::make_unique<Bridge>(dll,context,send,message);
        int status=bridge->init(appId);
        if(!status)*out=bridge.release();
        return status;
    }catch(...){return -10004;}
}
extern "C" int fs_rtc_join(Bridge* b,const char* channel,uint32_t uid,const char* token){
    try{
        ChannelMediaOptions options;
        options.publishCameraTrack=false;options.publishMicrophoneTrack=false;
        options.autoSubscribeAudio=true;options.autoSubscribeVideo=false;
        options.enableAudioRecordingOrPlayout=true;
        options.channelProfile=CHANNEL_PROFILE_COMMUNICATION;
        b->handlers.emplace_back(std::make_unique<Events>(channel,uid,b->context,b->send,b->message));
        return b->engine->joinChannelEx(token,RtcConnection(channel,uid),options,b->handlers.back().get());
    }catch(...){return -10004;}
}
extern "C" int fs_rtc_renew(Bridge* b,const char* channel,uint32_t uid,const char* token){
    ChannelMediaOptions options;options.token=token;
    return b->engine->updateChannelMediaOptionsEx(options,RtcConnection(channel,uid));
}
extern "C" void fs_rtc_pull(Bridge* b){
    int16_t samples[480]={};
    IAudioFrameObserver::AudioFrame f;
    f.samplesPerChannel=480;f.channels=1;f.samplesPerSec=48000;f.buffer=samples;
    b->media->pullAudioFrame(&f);
}
extern "C" void fs_rtc_leave(Bridge* b,const char* channel,uint32_t uid){
    b->engine->leaveChannelEx(RtcConnection(channel,uid));
}
extern "C" void fs_rtc_close(Bridge* b){delete b;}
