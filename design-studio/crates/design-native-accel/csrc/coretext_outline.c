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

typedef struct {
    uint8_t opcode;
    uint8_t _pad[3];
    float coords[6];
} FutureoxOutlineCmd;

typedef struct {
    CTFontRef font;
    int32_t units;
    CGFloat normalization;
    bool valid;
} PingFangFace;

static pthread_once_t g_faces_once = PTHREAD_ONCE_INIT;
static PingFangFace g_text_face = {NULL, 0, 0.0, false};
static PingFangFace g_display_face = {NULL, 0, 0.0, false};

static void init_face(PingFangFace *out, CGFloat size, const char *expected_postscript) {
    out->valid = false;
    CTFontRef base = CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, size, CFSTR("zh-Hans"));
    if (!base) return;
    CFStringRef sample = CFSTR("\xE7\xB3\xBB"); /* "系" UTF-8 */
    CTFontRef font = CTFontCreateForString(base, sample, CFRangeMake(0, 1));
    CFRelease(base);
    if (!font) return;

    CFStringRef ps = CTFontCopyPostScriptName(font);
    bool match = false;
    if (ps) {
        char buf[128];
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
    out->normalization = (CGFloat)units / size;
    out->valid = true;
}

static void init_all_faces(void) {
    init_face(&g_text_face, 16.0, ".PingFangUITextSC-Regular");
    init_face(&g_display_face, 46.0, ".PingFangUIDisplaySC-Regular");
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
    const PingFangFace *face = display ? &g_display_face : &g_text_face;
    if (!face->valid || !face->font) {
        return 0;
    }
    if (face->units != expected_units) {
        return -1;
    }
    CFIndex glyph_count = CTFontGetGlyphCount(face->font);
    if (glyph == 0 || (CFIndex)glyph >= glyph_count) {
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
#endif
