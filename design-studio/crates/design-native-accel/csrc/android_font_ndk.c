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

static size_t match_system_font_run(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    const uint16_t* sample_utf16,
    size_t sample_len,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index,
    uint32_t* out_matched_utf16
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
            if (out_matched_utf16 != NULL) {
                const uint32_t clamped = run_len > (uint32_t)sample_len
                    ? (uint32_t)sample_len
                    : run_len;
                *out_matched_utf16 = clamped;
            }
            written = len;
        }
    }
    g_close(font);
    return written;
}

size_t futureox_android_match_system_font_run(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    const uint16_t* sample_utf16,
    size_t sample_len,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index,
    uint32_t* out_matched_utf16
) {
    return match_system_font_run(
        family_utf8,
        weight,
        italic,
        sample_utf16,
        sample_len,
        out_path,
        out_path_cap,
        out_ttc_index,
        out_matched_utf16
    );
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
    return match_system_font_run(
        family_utf8,
        weight,
        italic,
        sample_utf16,
        sample_len,
        out_path,
        out_path_cap,
        out_ttc_index,
        NULL
    );
}

#else

size_t futureox_android_match_system_font_run(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    const uint16_t* sample_utf16,
    size_t sample_len,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index,
    uint32_t* out_matched_utf16
) {
    (void)family_utf8;
    (void)weight;
    (void)italic;
    (void)sample_utf16;
    (void)sample_len;
    (void)out_path;
    (void)out_path_cap;
    (void)out_ttc_index;
    (void)out_matched_utf16;
    return 0u;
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

#if defined(__linux__) && !defined(__ANDROID__)
#include <dlfcn.h>
#include <pthread.h>
#include <stdbool.h>
#include <string.h>

typedef struct _FcPattern FcPattern;
typedef int FcBool;
typedef int FcResult;
typedef unsigned char FcChar8;

typedef FcBool (*pfn_FcInit)(void);
typedef FcPattern* (*pfn_FcPatternCreate)(void);
typedef void (*pfn_FcPatternDestroy)(FcPattern*);
typedef FcBool (*pfn_FcPatternAddString)(FcPattern*, const char*, const FcChar8*);
typedef FcBool (*pfn_FcPatternAddInteger)(FcPattern*, const char*, int);
typedef FcBool (*pfn_FcConfigSubstitute)(void*, FcPattern*, int);
typedef void (*pfn_FcDefaultSubstitute)(FcPattern*);
typedef FcPattern* (*pfn_FcFontMatch)(void*, FcPattern*, FcResult*);
typedef FcResult (*pfn_FcPatternGetString)(const FcPattern*, const char*, int, FcChar8**);
typedef FcResult (*pfn_FcPatternGetInteger)(const FcPattern*, const char*, int, int*);

/* fontconfig property object names and constants from fontconfig.h. */
static const char FC_FAMILY[] = "family";
static const char FC_WEIGHT[] = "weight";
static const char FC_SLANT[] = "slant";
static const char FC_FILE[] = "file";
static const char FC_INDEX[] = "index";
#define FC_MATCH_PATTERN 0
#define FC_SLANT_ROMAN 0
#define FC_SLANT_ITALIC 100
#define FC_RESULT_MATCH 0

static pthread_once_t g_fc_once = PTHREAD_ONCE_INIT;
static int g_fc_ready = 0;
static pfn_FcInit g_fc_init = NULL;
static pfn_FcPatternCreate g_fc_pattern_create = NULL;
static pfn_FcPatternDestroy g_fc_pattern_destroy = NULL;
static pfn_FcPatternAddString g_fc_pattern_add_string = NULL;
static pfn_FcPatternAddInteger g_fc_pattern_add_integer = NULL;
static pfn_FcConfigSubstitute g_fc_config_substitute = NULL;
static pfn_FcDefaultSubstitute g_fc_default_substitute = NULL;
static pfn_FcFontMatch g_fc_font_match = NULL;
static pfn_FcPatternGetString g_fc_pattern_get_string = NULL;
static pfn_FcPatternGetInteger g_fc_pattern_get_integer = NULL;

static void init_fontconfig_api(void) {
    void* lib = dlopen("libfontconfig.so.1", RTLD_LAZY | RTLD_LOCAL);
    if (!lib) {
        return;
    }
    g_fc_init = (pfn_FcInit)dlsym(lib, "FcInit");
    g_fc_pattern_create = (pfn_FcPatternCreate)dlsym(lib, "FcPatternCreate");
    g_fc_pattern_destroy = (pfn_FcPatternDestroy)dlsym(lib, "FcPatternDestroy");
    g_fc_pattern_add_string = (pfn_FcPatternAddString)dlsym(lib, "FcPatternAddString");
    g_fc_pattern_add_integer = (pfn_FcPatternAddInteger)dlsym(lib, "FcPatternAddInteger");
    g_fc_config_substitute = (pfn_FcConfigSubstitute)dlsym(lib, "FcConfigSubstitute");
    g_fc_default_substitute = (pfn_FcDefaultSubstitute)dlsym(lib, "FcDefaultSubstitute");
    g_fc_font_match = (pfn_FcFontMatch)dlsym(lib, "FcFontMatch");
    g_fc_pattern_get_string = (pfn_FcPatternGetString)dlsym(lib, "FcPatternGetString");
    g_fc_pattern_get_integer = (pfn_FcPatternGetInteger)dlsym(lib, "FcPatternGetInteger");
    if (!g_fc_init || !g_fc_pattern_create || !g_fc_pattern_destroy ||
        !g_fc_pattern_add_string || !g_fc_pattern_add_integer ||
        !g_fc_config_substitute || !g_fc_default_substitute || !g_fc_font_match ||
        !g_fc_pattern_get_string || !g_fc_pattern_get_integer) {
        return;
    }
    if (g_fc_init()) {
        g_fc_ready = 1;
    }
}

static int css_weight_to_fontconfig(uint16_t weight) {
    if (weight <= 100u) return 0;    /* thin */
    if (weight <= 200u) return 40;   /* extra-light */
    if (weight <= 300u) return 50;   /* light */
    if (weight <= 400u) return 80;   /* regular */
    if (weight <= 500u) return 100;  /* medium */
    if (weight <= 600u) return 180;  /* demibold */
    if (weight <= 700u) return 200;  /* bold */
    if (weight <= 800u) return 205;  /* extra-bold */
    return 210;                      /* black */
}

size_t futureox_linux_match_system_font(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index
) {
    if (!family_utf8 || !out_path || out_path_cap < 8u || !out_ttc_index) {
        return 0u;
    }
    size_t family_len = 0u;
    while (family_len < 128u && family_utf8[family_len] != '\0') {
        family_len++;
    }
    if (family_len == 0u || family_len >= 128u) {
        return 0u;
    }
    pthread_once(&g_fc_once, init_fontconfig_api);
    if (!g_fc_ready) {
        return 0u;
    }
    FcPattern* pattern = g_fc_pattern_create();
    if (!pattern) {
        return 0u;
    }
    if (!g_fc_pattern_add_string(pattern, FC_FAMILY, (const FcChar8*)family_utf8) ||
        !g_fc_pattern_add_integer(pattern, FC_WEIGHT, css_weight_to_fontconfig(weight)) ||
        !g_fc_pattern_add_integer(pattern, FC_SLANT, italic != 0 ? FC_SLANT_ITALIC : FC_SLANT_ROMAN)) {
        g_fc_pattern_destroy(pattern);
        return 0u;
    }
    if (!g_fc_config_substitute(NULL, pattern, FC_MATCH_PATTERN)) {
        g_fc_pattern_destroy(pattern);
        return 0u;
    }
    g_fc_default_substitute(pattern);
    FcResult result = 1; /* FcResultNoMatch */
    FcPattern* matched = g_fc_font_match(NULL, pattern, &result);
    g_fc_pattern_destroy(pattern);
    if (!matched) {
        return 0u;
    }
    FcChar8* file = NULL;
    size_t written = 0u;
    if (g_fc_pattern_get_string(matched, FC_FILE, 0, &file) == FC_RESULT_MATCH &&
        file != NULL) {
        int index = 0;
        if (g_fc_pattern_get_integer(matched, FC_INDEX, 0, &index) != FC_RESULT_MATCH ||
            index < 0) {
            index = 0;
        }
        const size_t len = strlen((const char*)file);
        if (len > 0u && len < out_path_cap && file[0] == '/') {
            bool valid = true;
            for (size_t i = 0; i < len; ++i) {
                const unsigned char c = file[i];
                if (c < 0x20u || c == 0x7fu) {
                    valid = false;
                    break;
                }
            }
            if (valid) {
                memcpy(out_path, file, len);
                out_path[len] = '\0';
                *out_ttc_index = (uint32_t)index;
                written = len;
            }
        }
    }
    g_fc_pattern_destroy(matched);
    return written;
}

#else

size_t futureox_linux_match_system_font(
    const char* family_utf8,
    uint16_t weight,
    int italic,
    char* out_path,
    size_t out_path_cap,
    uint32_t* out_ttc_index
) {
    (void)family_utf8;
    (void)weight;
    (void)italic;
    (void)out_path;
    (void)out_path_cap;
    (void)out_ttc_index;
    return 0u;
}

#endif
