#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <filesystem>
#include <vector>
#include <algorithm>
#include "whisper.h"

// The parent sends one recording at a time over private anonymous pipes.
// No file names, user identifiers or network listeners are needed for requests.
static bool readExact(void *data, size_t count) {
    return std::fread(data, 1, count, stdin) == count;
}

static uint64_t ticks(FILETIME t) {
    return (uint64_t(t.dwHighDateTime) << 32) | t.dwLowDateTime;
}

class Budget {
    uint64_t previousIdle = 0, previousTotal = 0;
    ULONGLONG previousTime = 0;
    int limit = 1;
public:
    int sample(bool allowExtra) {
        if (!allowExtra || GetActiveProcessorCount(ALL_PROCESSOR_GROUPS) < 8) return 1;
        // An idle gap can hide a game starting between clips. Take a fresh
        // short sample then, without polling while nobody is speaking.
        if (!previousTime || GetTickCount64() - previousTime > 1500) {
            if (!update()) return 1;
            Sleep(32);
        }
        return update() ? limit : 1;
    }
private:
    bool update() {
        FILETIME idle, kernel, user;
        if (!GetSystemTimes(&idle, &kernel, &user)) return false;
        previousTime = GetTickCount64();
        auto total = ticks(kernel) + ticks(user);
        auto elapsed = total - previousTotal;
        if (previousTotal && elapsed) {
            double free = double(ticks(idle) - previousIdle) / elapsed;
            if (free < 0.35) limit = 1;
            if (free > 0.50) limit = 2;
        }
        previousTotal = total;
        previousIdle = ticks(idle);
        return true;
    }
};

int wmain(int argc, wchar_t **argv) {
    if (argc != 3) return 2;
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    if (!SetPriorityClass(GetCurrentProcess(), BELOW_NORMAL_PRIORITY_CLASS)) return 3;
    Budget budget;
    HMODULE dll = LoadLibraryExW(argv[1], nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!dll) return 4;
#define BIND(name) auto name = reinterpret_cast<decltype(&::name)>(GetProcAddress(dll, #name)); if (!name) return 5
    BIND(whisper_context_default_params);
    BIND(whisper_init_from_buffer_with_params);
    BIND(whisper_free);
    BIND(whisper_full_default_params);
    BIND(whisper_full);
    BIND(whisper_full_n_segments);
    BIND(whisper_full_get_segment_text);
    BIND(whisper_full_get_segment_t0);
    BIND(whisper_full_get_segment_t1);
#undef BIND
    whisper_context *ctx = nullptr;
    {
        std::ifstream file(std::filesystem::path(argv[2]), std::ios::binary | std::ios::ate);
        auto length = file.tellg();
        if (length <= 0 || length > 200 * 1024 * 1024) return 6;
        std::vector<char> model(static_cast<size_t>(length));
        file.seekg(0);
        if (!file.read(model.data(), model.size())) return 6;
        auto options = whisper_context_default_params();
        options.use_gpu = false;
        ctx = whisper_init_from_buffer_with_params(model.data(), model.size(), options);
        if (!ctx) return 7;
    }
    std::puts("READY");
    std::fflush(stdout);
    std::vector<int16_t> pcm;
    std::vector<float> samples;
    uint32_t header[2];
    while (readExact(header, sizeof header)) {
        const uint32_t count = header[0], flags = header[1];
        if (!count || count > 48000 * 20 || count % 3 || flags > 7) break;
        pcm.resize(count);
        if (!readExact(pcm.data(), count * sizeof(int16_t))) break;
        samples.resize(count / 3);
        for (size_t i = 0; i < samples.size(); ++i) {
            const auto p = pcm.data() + i * 3;
            samples[i] = (p[0] + p[1] + p[2]) / (3.0f * 32768.0f);
        }
        auto params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        params.n_threads = budget.sample((flags & 4) != 0);
        params.language = (flags & 3) == 1 ? "zh" : (flags & 3) == 2 ? "en" : "auto";
        // Whisper encodes 50 frames/s. Leave five seconds of padding and
        // enough context for language detection even on brief callouts.
        params.audio_ctx = std::clamp(int(samples.size() / 320) + 250, 512, 1500);
        params.no_context = true; // Never pass a player's words to the next speaker.
        params.print_progress = params.print_realtime = params.print_timestamps = params.print_special = false;
        params.greedy.best_of = 1;
        params.temperature_inc = 0;
        auto transcribe = [&]() { return whisper_full(ctx, params, samples.data(), static_cast<int>(samples.size())); };
        int result = transcribe();
        // Retry with the full window on an implausibly long generated caption.
        if (!result && params.audio_ctx < 1500 && whisper_full_n_segments(ctx) &&
            whisper_full_get_segment_t1(ctx, whisper_full_n_segments(ctx) - 1) > int(samples.size() / 160) + 150) {
            params.audio_ctx = 0;
            result = transcribe();
        }
        if (result) {
            std::puts("ERROR");
        } else {
            int segments = whisper_full_n_segments(ctx);
            for (int i = 0; i < segments; ++i) {
                std::printf("S\t%lld\t%lld\t", 10LL * whisper_full_get_segment_t0(ctx, i), 10LL * whisper_full_get_segment_t1(ctx, i));
                for (const char *p = whisper_full_get_segment_text(ctx, i); p && *p; ++p)
                    std::putchar(static_cast<unsigned char>(*p) < 32 ? ' ' : static_cast<unsigned char>(*p));
                std::putchar('\n');
            }
            std::printf("DONE\t%d\n", params.n_threads);
        }
        if (std::fflush(stdout) != 0) break;
    }
    whisper_free(ctx);
    return 0;
}
