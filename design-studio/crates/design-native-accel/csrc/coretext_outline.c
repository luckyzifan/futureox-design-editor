#ifdef __APPLE__
#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <CoreText/CoreText.h>
#include <math.h>
#include <pthread.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "abi_layout.h"

typedef struct {
    CTFontRef font;
    int32_t units;
    uint32_t glyph_count;
    CGFloat normalization;
    bool valid;
} CachedCoreTextFace;

static pthread_once_t g_faces_once = PTHREAD_ONCE_INIT;
static CachedCoreTextFace g_text_face = {NULL, 0, 0, 0.0, false};
static CachedCoreTextFace g_display_face = {NULL, 0, 0, 0.0, false};

#define SYSTEM_FACE_CACHE_CAP 32
#define SYSTEM_FACE_NAME_MAX 128

typedef struct {
    char postscript[SYSTEM_FACE_NAME_MAX];
    int32_t size_tenths;
    uint64_t last_use;
    CachedCoreTextFace face;
    bool occupied;
} SystemFaceSlot;

static pthread_mutex_t g_system_face_mu = PTHREAD_MUTEX_INITIALIZER;
static SystemFaceSlot g_system_faces[SYSTEM_FACE_CACHE_CAP];
static uint64_t g_system_face_clock = 0;

static void init_pingfang_face(CachedCoreTextFace *out, CGFloat size, const char *expected_postscript) {
    out->valid = false;
    CTFontRef base = CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, size, CFSTR("zh-Hans"));
    if (!base) return;
    CFStringRef sample = CFSTR("\xE7\xB3\xBB"); /* U+7CFB UTF-8 */
    CTFontRef font = CTFontCreateForString(base, sample, CFRangeMake(0, 1));
    CFRelease(base);
    if (!font) return;

    CFStringRef ps = CTFontCopyPostScriptName(font);
    bool match = false;
    if (ps) {
        char buf[SYSTEM_FACE_NAME_MAX];
        if (CFStringGetCString(ps, buf, sizeof(buf), kCFStringEncodingUTF8)) {
            match = (strcmp(buf, expected_postscript) == 0);
        }
        CFRelease(ps);
    }
    unsigned int units = CTFontGetUnitsPerEm(font);
    if (!match || units == 0) {
        CFRelease(font);
        return;
    }
    out->font = font;
    out->units = (int32_t)units;
    out->glyph_count = (uint32_t)CTFontGetGlyphCount(font);
    out->normalization = (CGFloat)units / size;
    out->valid = true;
}

static void init_all_faces(void) {
    init_pingfang_face(&g_text_face, 16.0, ".PingFangUITextSC-Regular");
    init_pingfang_face(&g_display_face, 46.0, ".PingFangUIDisplaySC-Regular");
}

static void init_named_face(CachedCoreTextFace *out, const char *postscript, CGFloat size) {
    out->valid = false;
    out->font = NULL;
    out->units = 0;
    out->glyph_count = 0;
    out->normalization = 0.0;
    if (!postscript || postscript[0] == '\0' || !(size > 0.0 && size < 4096.0)) {
        return;
    }
    CFStringRef name = CFStringCreateWithCString(kCFAllocatorDefault, postscript, kCFStringEncodingUTF8);
    if (!name) return;
    CTFontRef font = CTFontCreateWithName(name, size, NULL);
    CFRelease(name);
    if (!font) return;

    CFStringRef actual = CTFontCopyPostScriptName(font);
    bool match = false;
    if (actual) {
        char buf[SYSTEM_FACE_NAME_MAX];
        if (CFStringGetCString(actual, buf, sizeof(buf), kCFStringEncodingUTF8)) {
            match = (strcmp(buf, postscript) == 0);
        }
        CFRelease(actual);
    }
    unsigned int units = CTFontGetUnitsPerEm(font);
    if (!match || units == 0) {
        CFRelease(font);
        return;
    }
    out->font = font;
    out->units = (int32_t)units;
    out->glyph_count = (uint32_t)CTFontGetGlyphCount(font);
    out->normalization = (CGFloat)units / size;
    out->valid = true;
}

typedef struct {
    FutureoxOutlineCmd *out;
    size_t capacity;
    size_t count;
    CGFloat normalization;
    bool valid;
} PathWalkCtx;

static void walk_cgpath_element(void *info, const CGPathElement *element) {
    PathWalkCtx *ctx = (PathWalkCtx *)info;
    if (!ctx->valid || ctx->count >= ctx->capacity || ctx->count >= 4096) {
        ctx->valid = false;
        return;
    }
    uint8_t opcode = 0;
    int points = 0;
    switch (element->type) {
        case kCGPathElementMoveToPoint:
            opcode = 0;
            points = 1;
            break;
        case kCGPathElementAddLineToPoint:
            opcode = 1;
            points = 1;
            break;
        case kCGPathElementAddQuadCurveToPoint:
            opcode = 2;
            points = 2;
            break;
        case kCGPathElementAddCurveToPoint:
            opcode = 3;
            points = 3;
            break;
        case kCGPathElementCloseSubpath:
            opcode = 4;
            points = 0;
            break;
        default:
            ctx->valid = false;
            return;
    }
    FutureoxOutlineCmd cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.opcode = opcode;
    for (int i = 0; i < points; i++) {
        double x = (double)(element->points[i].x * ctx->normalization);
        double y = (double)(element->points[i].y * ctx->normalization);
        if (!isfinite(x) || !isfinite(y) || fabs(x) >= 65536.0 || fabs(y) >= 65536.0) {
            ctx->valid = false;
            return;
        }
        cmd.coords[i * 2] = (float)x;
        cmd.coords[i * 2 + 1] = (float)y;
    }
    ctx->out[ctx->count++] = cmd;
}

static int32_t extract_face_outline(
    const CachedCoreTextFace *face,
    uint16_t glyph,
    int32_t expected_units,
    FutureoxOutlineCmd *out_cmds,
    size_t capacity,
    double *out_advance
) {
    if (!face->valid || !face->font) {
        return 0;
    }
    if (face->units != expected_units) {
        return -1;
    }
    if (glyph == 0 || (uint32_t)glyph >= face->glyph_count) {
        return 0;
    }
    CGPathRef path = CTFontCreatePathForGlyph(face->font, (CGGlyph)glyph, NULL);
    if (!path) {
        return 0;
    }
    PathWalkCtx ctx = {
        .out = out_cmds,
        .capacity = capacity,
        .count = 0,
        .normalization = face->normalization,
        .valid = true,
    };
    CGPathApply(path, &ctx, walk_cgpath_element);
    CFRelease(path);

    if (!ctx.valid || ctx.count == 0 || ctx.count > 4096) {
        return ctx.valid ? 0 : -1;
    }
    CGGlyph cg_glyph = (CGGlyph)glyph;
    CGSize advance = CGSizeZero;
    CTFontGetAdvancesForGlyphs(face->font, kCTFontOrientationHorizontal, &cg_glyph, &advance, 1);
    double advance_units = (double)(advance.width * face->normalization);
    if (!isfinite(advance_units) || advance_units <= 0.0 || advance_units >= 65536.0) {
        return -1;
    }
    *out_advance = advance_units;
    return (int32_t)ctx.count;
}

int32_t futureox_macos_pingfang_available(void) {
    pthread_once(&g_faces_once, init_all_faces);
    return (g_text_face.valid || g_display_face.valid) ? 1 : 0;
}

/*
 * Returns:
 *   > 0 : number of outline commands written into `out_cmds` (1..=4096)
 *     0 : glyph has no outline or face unavailable
 *    -1 : validation failure (unexpected units or invalid command range)
 */
int32_t futureox_macos_pingfang_outline(
    int32_t display,
    uint16_t glyph,
    int32_t expected_units,
    FutureoxOutlineCmd *out_cmds,
    size_t capacity,
    double *out_advance
) {
    pthread_once(&g_faces_once, init_all_faces);
    const CachedCoreTextFace *face = display ? &g_display_face : &g_text_face;
    return extract_face_outline(face, glyph, expected_units, out_cmds, capacity, out_advance);
}

/*
 * Bounded thread-safe LRU CoreText outline extractor keyed by
 * (PostScriptName, optical_size_tenths). Retains CFRetain'd font across the
 * extraction call so LRU eviction on another thread cannot release it mid-read.
 */
int32_t futureox_macos_system_font_outline(
    const char *postscript,
    double optical_size,
    uint16_t glyph,
    int32_t expected_units,
    FutureoxOutlineCmd *out_cmds,
    size_t capacity,
    double *out_advance
) {
    if (!postscript || postscript[0] == '\0' || !isfinite(optical_size) || optical_size <= 0.0 || optical_size >= 4096.0) {
        return 0;
    }
    size_t name_len = strnlen(postscript, SYSTEM_FACE_NAME_MAX);
    if (name_len == 0 || name_len >= SYSTEM_FACE_NAME_MAX) {
        return 0;
    }
    int32_t size_tenths = (int32_t)llround(optical_size * 10.0);
    if (size_tenths <= 0) {
        return 0;
    }
    CGFloat bucket_size = (CGFloat)size_tenths / 10.0;

    CachedCoreTextFace local_face = {NULL, 0, 0, 0.0, false};
    pthread_mutex_lock(&g_system_face_mu);
    int found = -1;
    int free_idx = -1;
    int lru_idx = 0;
    uint64_t lru_use = UINT64_MAX;
    for (int i = 0; i < SYSTEM_FACE_CACHE_CAP; i++) {
        if (g_system_faces[i].occupied) {
            if (g_system_faces[i].size_tenths == size_tenths &&
                strcmp(g_system_faces[i].postscript, postscript) == 0) {
                found = i;
                break;
            }
            if (g_system_faces[i].last_use < lru_use) {
                lru_use = g_system_faces[i].last_use;
                lru_idx = i;
            }
        } else if (free_idx < 0) {
            free_idx = i;
        }
    }
    if (found >= 0) {
        g_system_faces[found].last_use = ++g_system_face_clock;
        local_face = g_system_faces[found].face;
        if (local_face.valid && local_face.font) {
            CFRetain(local_face.font);
        }
        pthread_mutex_unlock(&g_system_face_mu);
    } else {
        pthread_mutex_unlock(&g_system_face_mu);
        CachedCoreTextFace created = {NULL, 0, 0, 0.0, false};
        init_named_face(&created, postscript, bucket_size);

        pthread_mutex_lock(&g_system_face_mu);
        int slot_idx = free_idx >= 0 ? free_idx : lru_idx;
        for (int i = 0; i < SYSTEM_FACE_CACHE_CAP; i++) {
            if (g_system_faces[i].occupied &&
                g_system_faces[i].size_tenths == size_tenths &&
                strcmp(g_system_faces[i].postscript, postscript) == 0) {
                slot_idx = i;
                break;
            }
        }
        if (g_system_faces[slot_idx].occupied &&
            g_system_faces[slot_idx].size_tenths == size_tenths &&
            strcmp(g_system_faces[slot_idx].postscript, postscript) == 0) {
            if (created.font) {
                CFRelease(created.font);
            }
            g_system_faces[slot_idx].last_use = ++g_system_face_clock;
            local_face = g_system_faces[slot_idx].face;
        } else {
            if (g_system_faces[slot_idx].occupied && g_system_faces[slot_idx].face.font) {
                CFRelease(g_system_faces[slot_idx].face.font);
            }
            memcpy(g_system_faces[slot_idx].postscript, postscript, name_len + 1);
            g_system_faces[slot_idx].size_tenths = size_tenths;
            g_system_faces[slot_idx].last_use = ++g_system_face_clock;
            g_system_faces[slot_idx].face = created;
            g_system_faces[slot_idx].occupied = true;
            local_face = created;
        }
        if (local_face.valid && local_face.font) {
            CFRetain(local_face.font);
        }
        pthread_mutex_unlock(&g_system_face_mu);
    }

    if (!local_face.valid || !local_face.font) {
        return 0;
    }
    int32_t res = extract_face_outline(&local_face, glyph, expected_units, out_cmds, capacity, out_advance);
    CFRelease(local_face.font);
    return res;
}

static size_t normalize_font_name(const char *input, char *output, size_t capacity) {
    if (!input || !output || capacity < 2u) {
        return 0u;
    }
    size_t out = 0u;
    for (size_t i = 0u; input[i] != '\0';) {
        unsigned char c = (unsigned char)input[i];
        if (c == 0xC2u && (unsigned char)input[i + 1u] == 0xA0u) {
            i += 2u;
            continue;
        }
        i += 1u;
        if (c == ' ' || c == '_' || c == '-') {
            continue;
        }
        if (c >= 'A' && c <= 'Z') {
            c = (unsigned char)(c - 'A' + 'a');
        }
        if (out + 1u >= capacity) {
            return 0u;
        }
        output[out++] = (char)c;
    }
    output[out] = '\0';
    return out;
}

/*
 * Compact family/PostScript identity exactly like the kernel's source-name
 * matching (ASCII case fold, drop space/underscore/hyphen/NBSP) and verify
 * the requested name resolved to a real face instead of CoreText's fallback
 * substitution, then copy the font file URL path. Returns the UTF-8 byte
 * length written to `out_path`, or 0 when unresolved/rejected.
 */
size_t futureox_macos_match_system_font(
    const char *name_utf8,
    char *out_path,
    size_t out_path_cap
) {
    if (!name_utf8 || !out_path || out_path_cap < 8u) {
        return 0u;
    }
    size_t name_len = 0u;
    while (name_len < SYSTEM_FACE_NAME_MAX && name_utf8[name_len] != '\0') {
        name_len++;
    }
    if (name_len == 0u || name_len >= SYSTEM_FACE_NAME_MAX) {
        return 0u;
    }
    char wanted[SYSTEM_FACE_NAME_MAX];
    if (normalize_font_name(name_utf8, wanted, sizeof(wanted)) == 0u) {
        return 0u;
    }
    CFStringRef requested = CFStringCreateWithCString(
        kCFAllocatorDefault,
        name_utf8,
        kCFStringEncodingUTF8
    );
    if (!requested) {
        return 0u;
    }
    CTFontRef font = CTFontCreateWithName(requested, 16.0, NULL);
    CFRelease(requested);
    if (!font) {
        return 0u;
    }

    bool name_matches = false;
    CFStringRef candidates[3] = {
        CTFontCopyPostScriptName(font),
        CTFontCopyFamilyName(font),
        CTFontCopyFullName(font),
    };
    for (int i = 0; i < 3 && !name_matches; i++) {
        if (!candidates[i]) {
            continue;
        }
        char actual[SYSTEM_FACE_NAME_MAX];
        if (CFStringGetCString(
                candidates[i],
                actual,
                (CFIndex)sizeof(actual),
                kCFStringEncodingUTF8
            )) {
            char normalized[SYSTEM_FACE_NAME_MAX];
            if (normalize_font_name(actual, normalized, sizeof(normalized)) > 0u &&
                strcmp(wanted, normalized) == 0) {
                name_matches = true;
            }
        }
    }
    for (int i = 0; i < 3; i++) {
        if (candidates[i]) {
            CFRelease(candidates[i]);
        }
    }

    size_t written = 0u;
    if (name_matches) {
        CFTypeRef attribute = CTFontCopyAttribute(font, kCTFontURLAttribute);
        if (attribute) {
            if (CFGetTypeID(attribute) == CFURLGetTypeID()) {
                CFStringRef path = CFURLCopyFileSystemPath(
                    (CFURLRef)attribute,
                    kCFURLPOSIXPathStyle
                );
                if (path) {
                    char buffer[1024];
                    if (CFStringGetCString(
                            path,
                            buffer,
                            (CFIndex)sizeof(buffer),
                            kCFStringEncodingUTF8
                        )) {
                        const size_t len = strlen(buffer);
                        bool valid = len > 0u && len < out_path_cap && buffer[0] == '/';
                        for (size_t i = 0u; valid && i < len; i++) {
                            const unsigned char c = (unsigned char)buffer[i];
                            if (c < 0x20u || c == 0x7fu) {
                                valid = false;
                            }
                        }
                        if (valid) {
                            memcpy(out_path, buffer, len);
                            out_path[len] = '\0';
                            written = len;
                        }
                    }
                    CFRelease(path);
                }
            }
            CFRelease(attribute);
        }
    }
    CFRelease(font);
    return written;
}
#endif
