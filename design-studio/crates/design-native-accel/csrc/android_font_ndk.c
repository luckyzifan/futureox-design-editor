#include "android_font_ndk.h"

#if defined(__ANDROID__)
#include <dlfcn.h>
#include <pthread.h>
#include <stdbool.h>
#include <string.h>

typedef struct AFontMatcher AFontMatcher;
typedef struct AFont AFont;

typedef AFontMatcher* (*pfn_AFontMatcher_create)(void);
typedef void (*pfn_AFontMatcher_destroy)(AFontMatcher*);
typedef void (*pfn_AFontMatcher_setStyle)(AFontMatcher*, uint16_t, bool);
typedef AFont* (*pfn_AFontMatcher_match)(
    const AFontMatcher*,
    const char*,
    const uint16_t*,
    uint32_t,
    uint32_t*
);
typedef const char* (*pfn_AFont_getFontFilePath)(const AFont*);
typedef size_t (*pfn_AFont_getCollectionIndex)(const AFont*);
typedef void (*pfn_AFont_close)(AFont*);

static pthread_once_t g_ndk_font_once = PTHREAD_ONCE_INIT;
static int g_ndk_font_ready = 0;
static pfn_AFontMatcher_create g_create = NULL;
static pfn_AFontMatcher_destroy g_destroy = NULL;
static pfn_AFontMatcher_setStyle g_set_style = NULL;
static pfn_AFontMatcher_match g_match = NULL;
static pfn_AFont_getFontFilePath g_get_path = NULL;
static pfn_AFont_getCollectionIndex g_get_index = NULL;
static pfn_AFont_close g_close = NULL;

static void init_ndk_font_api(void) {
    void* lib = dlopen("libandroid.so", RTLD_LAZY | RTLD_LOCAL);
    if (!lib) {
        return;
    }
    g_create = (pfn_AFontMatcher_create)dlsym(lib, "AFontMatcher_create");
    g_destroy = (pfn_AFontMatcher_destroy)dlsym(lib, "AFontMatcher_destroy");
    g_set_style = (pfn_AFontMatcher_setStyle)dlsym(lib, "AFontMatcher_setStyle");
    g_match = (pfn_AFontMatcher_match)dlsym(lib, "AFontMatcher_match");
    g_get_path = (pfn_AFont_getFontFilePath)dlsym(lib, "AFont_getFontFilePath");
    g_get_index = (pfn_AFont_getCollectionIndex)dlsym(lib, "AFont_getCollectionIndex");
    g_close = (pfn_AFont_close)dlsym(lib, "AFont_close");
    if (g_create && g_destroy && g_set_style && g_match && g_get_path && g_get_index && g_close) {
        g_ndk_font_ready = 1;
    }
}

size_t futureox_android_match_system_font(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    const uint16_t* sample_utf16,
    size_t sample_len,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index
) {
    if (!family_utf8 || !sample_utf16 || sample_len == 0u || sample_len > 64u ||
        !out_path || out_path_cap < 8u || !out_ttc_index) {
        return 0u;
    }
    pthread_once(&g_ndk_font_once, init_ndk_font_api);
    if (!g_ndk_font_ready) {
        return 0u;
    }
    const uint16_t clamped_weight = weight < 1u ? 400u : (weight > 1000u ? 1000u : weight);
    AFontMatcher* matcher = g_create();
    if (!matcher) {
        return 0u;
    }
    g_set_style(matcher, clamped_weight, italic != 0);
    uint32_t run_len = 0u;
    AFont* font = g_match(matcher, family_utf8, sample_utf16, (uint32_t)sample_len, &run_len);
    g_destroy(matcher);
    if (!font) {
        return 0u;
    }
    const char* path = g_get_path(font);
    const size_t ttc_idx = g_get_index(font);
    size_t written = 0u;
    if (path != NULL) {
        const size_t len = strlen(path);
        if (len > 0u && len < out_path_cap && path[0] == '/') {
            memcpy(out_path, path, len);
            out_path[len] = '\0';
            *out_ttc_index = (uint32_t)ttc_idx;
            written = len;
        }
    }
    g_close(font);
    return written;
}

#else

size_t futureox_android_match_system_font(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    const uint16_t* sample_utf16,
    size_t sample_len,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index
) {
    (void)family_utf8;
    (void)weight;
    (void)italic;
    (void)sample_utf16;
    (void)sample_len;
    (void)out_path;
    (void)out_path_cap;
    (void)out_ttc_index;
    return 0u;
}

#endif
