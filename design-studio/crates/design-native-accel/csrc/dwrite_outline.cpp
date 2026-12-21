#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <d2d1.h>
#include <dwrite.h>
#include <dwrite_3.h>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

#include "abi_layout.h"

namespace {

constexpr size_t kMaxOutlineCmds = 4096;
constexpr size_t kSystemFaceCacheCap = 32;
constexpr size_t kSystemFaceNameMax = 128;
constexpr UINT32 kMaxFamilyScan = 1024;

struct CachedDWriteFace {
    IDWriteFontFace *face;
    int32_t units;
    uint16_t glyph_count;
    bool valid;
};

struct SystemFaceSlot {
    char name[kSystemFaceNameMax];
    uint64_t last_use;
    CachedDWriteFace entry;
    bool occupied;
};

INIT_ONCE g_dwrite_once = INIT_ONCE_STATIC_INIT;
IDWriteFactory *g_dwrite_factory = nullptr;
IDWriteFontCollection *g_system_collection = nullptr;
IDWriteFontSet *g_system_font_set = nullptr;

SRWLOCK g_face_cache_lock = SRWLOCK_INIT;
SystemFaceSlot g_face_slots[kSystemFaceCacheCap] = {};
uint64_t g_face_clock = 0;

BOOL CALLBACK InitDWriteOnce(PINIT_ONCE, PVOID, PVOID *) {
    IDWriteFactory *factory = nullptr;
    HRESULT hr = DWriteCreateFactory(
        DWRITE_FACTORY_TYPE_SHARED,
        __uuidof(IDWriteFactory),
        reinterpret_cast<IUnknown **>(&factory)
    );
    if (FAILED(hr) || !factory) {
        return TRUE;
    }
    IDWriteFontCollection *collection = nullptr;
    hr = factory->GetSystemFontCollection(&collection, FALSE);
    if (FAILED(hr) || !collection) {
        factory->Release();
        return TRUE;
    }
    g_dwrite_factory = factory;
    g_system_collection = collection;
    IDWriteFactory3 *factory3 = nullptr;
    if (SUCCEEDED(factory->QueryInterface(
            __uuidof(IDWriteFactory3),
            reinterpret_cast<void **>(&factory3))) &&
        factory3) {
        IDWriteFontSet *font_set = nullptr;
        if (SUCCEEDED(factory3->GetSystemFontSet(&font_set)) && font_set) {
            g_system_font_set = font_set;
        }
        factory3->Release();
    }
    return TRUE;
}

bool EnsureDWriteReady() {
    InitOnceExecuteOnce(&g_dwrite_once, InitDWriteOnce, nullptr, nullptr);
    return g_dwrite_factory != nullptr && g_system_collection != nullptr;
}

bool ValidCoord(double v) {
    return std::isfinite(v) && std::fabs(v) < 65536.0;
}

class OutlineGeometrySink final : public IDWriteGeometrySink {
public:
    OutlineGeometrySink(FutureoxOutlineCmd *out, size_t capacity)
        : out_(out), capacity_(capacity), count_(0), valid_(true), figure_open_(false) {}

    STDMETHOD(QueryInterface)(REFIID riid, void **ppvObject) override {
        if (!ppvObject) return E_POINTER;
        if (riid == __uuidof(IUnknown) ||
            riid == __uuidof(ID2D1SimplifiedGeometrySink) ||
            riid == __uuidof(IDWriteGeometrySink)) {
            *ppvObject = static_cast<IDWriteGeometrySink *>(this);
            return S_OK;
        }
        *ppvObject = nullptr;
        return E_NOINTERFACE;
    }

    STDMETHOD_(ULONG, AddRef)() override { return 1; }
    STDMETHOD_(ULONG, Release)() override { return 1; }

    STDMETHOD_(void, SetFillMode)(D2D1_FILL_MODE) override {}
    STDMETHOD_(void, SetSegmentFlags)(D2D1_PATH_SEGMENT) override {}

    STDMETHOD_(void, BeginFigure)(D2D1_POINT_2F startPoint, D2D1_FIGURE_BEGIN) override {
        double x = static_cast<double>(startPoint.x);
        double y = -static_cast<double>(startPoint.y);
        if (!valid_ || count_ >= capacity_ || count_ >= kMaxOutlineCmds || !ValidCoord(x) || !ValidCoord(y)) {
            valid_ = false;
            return;
        }
        FutureoxOutlineCmd cmd = {};
        cmd.opcode = 0;
        cmd.coords[0] = static_cast<float>(x);
        cmd.coords[1] = static_cast<float>(y);
        out_[count_++] = cmd;
        figure_open_ = true;
    }

    STDMETHOD_(void, AddLines)(const D2D1_POINT_2F *points, UINT32 pointsCount) override {
        if (!valid_ || !points) {
            valid_ = false;
            return;
        }
        for (UINT32 i = 0; i < pointsCount; ++i) {
            double x = static_cast<double>(points[i].x);
            double y = -static_cast<double>(points[i].y);
            if (count_ >= capacity_ || count_ >= kMaxOutlineCmds || !ValidCoord(x) || !ValidCoord(y)) {
                valid_ = false;
                return;
            }
            FutureoxOutlineCmd cmd = {};
            cmd.opcode = 1;
            cmd.coords[0] = static_cast<float>(x);
            cmd.coords[1] = static_cast<float>(y);
            out_[count_++] = cmd;
        }
    }

    STDMETHOD_(void, AddBeziers)(const D2D1_BEZIER_SEGMENT *beziers, UINT32 beziersCount) override {
        if (!valid_ || !beziers) {
            valid_ = false;
            return;
        }
        for (UINT32 i = 0; i < beziersCount; ++i) {
            double x1 = static_cast<double>(beziers[i].point1.x);
            double y1 = -static_cast<double>(beziers[i].point1.y);
            double x2 = static_cast<double>(beziers[i].point2.x);
            double y2 = -static_cast<double>(beziers[i].point2.y);
            double x3 = static_cast<double>(beziers[i].point3.x);
            double y3 = -static_cast<double>(beziers[i].point3.y);
            if (count_ >= capacity_ || count_ >= kMaxOutlineCmds ||
                !ValidCoord(x1) || !ValidCoord(y1) ||
                !ValidCoord(x2) || !ValidCoord(y2) ||
                !ValidCoord(x3) || !ValidCoord(y3)) {
                valid_ = false;
                return;
            }
            FutureoxOutlineCmd cmd = {};
            cmd.opcode = 3;
            cmd.coords[0] = static_cast<float>(x1);
            cmd.coords[1] = static_cast<float>(y1);
            cmd.coords[2] = static_cast<float>(x2);
            cmd.coords[3] = static_cast<float>(y2);
            cmd.coords[4] = static_cast<float>(x3);
            cmd.coords[5] = static_cast<float>(y3);
            out_[count_++] = cmd;
        }
    }

    STDMETHOD_(void, EndFigure)(D2D1_FIGURE_END figureEnd) override {
        if (!valid_) return;
        if (figureEnd == D2D1_FIGURE_END_CLOSED && figure_open_) {
            if (count_ >= capacity_ || count_ >= kMaxOutlineCmds) {
                valid_ = false;
                return;
            }
            FutureoxOutlineCmd cmd = {};
            cmd.opcode = 4;
            out_[count_++] = cmd;
        }
        figure_open_ = false;
    }

    STDMETHOD(Close)() override {
        return valid_ ? S_OK : E_FAIL;
    }

    size_t count() const { return count_; }
    bool valid() const { return valid_; }

private:
    FutureoxOutlineCmd *out_;
    size_t capacity_;
    size_t count_;
    bool valid_;
    bool figure_open_;
};

bool MatchesInformationalString(
    IDWriteFont *font,
    DWRITE_INFORMATIONAL_STRING_ID id,
    const wchar_t *wanted
) {
    IDWriteLocalizedStrings *strings = nullptr;
    BOOL exists = FALSE;
    if (FAILED(font->GetInformationalStrings(id, &strings, &exists)) || !exists || !strings) {
        if (strings) strings->Release();
        return false;
    }
    UINT32 count = strings->GetCount();
    wchar_t buf[kSystemFaceNameMax];
    bool matched = false;
    for (UINT32 i = 0; i < count && i < 16; ++i) {
        UINT32 len = 0;
        if (SUCCEEDED(strings->GetStringLength(i, &len)) && len > 0 && len < kSystemFaceNameMax) {
            if (SUCCEEDED(strings->GetString(i, buf, kSystemFaceNameMax))) {
                if (_wcsicmp(buf, wanted) == 0) {
                    matched = true;
                    break;
                }
            }
        }
    }
    strings->Release();
    return matched;
}

bool ResolveFontSetFace(const wchar_t *wanted, CachedDWriteFace *out) {
    if (!g_system_font_set || !wanted || wanted[0] == L'\0') {
        return false;
    }
    const DWRITE_FONT_PROPERTY_ID ids[2] = {
        DWRITE_FONT_PROPERTY_ID_POSTSCRIPT_NAME,
        DWRITE_FONT_PROPERTY_ID_FULL_NAME,
    };
    for (int which = 0; which < 2; ++which) {
        DWRITE_FONT_PROPERTY property = {};
        property.propertyId = ids[which];
        property.propertyValue = wanted;
        // Filtering ignores locale when localeName is null (DWRITE_FONT_PROPERTY).
        property.localeName = nullptr;
        IDWriteFontSet *filtered = nullptr;
        if (FAILED(g_system_font_set->GetMatchingFonts(&property, 1, &filtered)) || !filtered) {
            continue;
        }
        UINT32 count = filtered->GetFontCount();
        if (count > 8) count = 8;
        for (UINT32 i = 0; i < count; ++i) {
            IDWriteFontFaceReference *reference = nullptr;
            if (FAILED(filtered->GetFontFaceReference(i, &reference)) || !reference) {
                continue;
            }
            IDWriteFontFace3 *face3 = nullptr;
            const HRESULT hr = reference->CreateFontFace(&face3);
            reference->Release();
            if (FAILED(hr) || !face3) {
                continue;
            }
            IDWriteFontFace *face = static_cast<IDWriteFontFace *>(face3);
            DWRITE_FONT_METRICS metrics = {};
            face->GetMetrics(&metrics);
            if (metrics.designUnitsPerEm != 0) {
                out->face = face;
                out->units = static_cast<int32_t>(metrics.designUnitsPerEm);
                out->glyph_count = face->GetGlyphCount();
                out->valid = true;
                filtered->Release();
                return true;
            }
            face3->Release();
        }
        filtered->Release();
    }
    return false;
}

void ResolveNamedDWriteFace(CachedDWriteFace *out, const char *name_utf8) {
    out->face = nullptr;
    out->units = 0;
    out->glyph_count = 0;
    out->valid = false;
    if (!EnsureDWriteReady() || !name_utf8 || name_utf8[0] == '\0') {
        return;
    }
    wchar_t wname[kSystemFaceNameMax] = {};
    int wlen = MultiByteToWideChar(
        CP_UTF8,
        MB_ERR_INVALID_CHARS,
        name_utf8,
        -1,
        wname,
        static_cast<int>(kSystemFaceNameMax)
    );
    if (wlen <= 1) {
        return;
    }

    IDWriteFont *matched_font = nullptr;
    UINT32 family_index = 0;
    BOOL exists = FALSE;
    if (SUCCEEDED(g_system_collection->FindFamilyName(wname, &family_index, &exists)) && exists) {
        IDWriteFontFamily *family = nullptr;
        if (SUCCEEDED(g_system_collection->GetFontFamily(family_index, &family)) && family) {
            family->GetFirstMatchingFont(
                DWRITE_FONT_WEIGHT_REGULAR,
                DWRITE_FONT_STRETCH_NORMAL,
                DWRITE_FONT_STYLE_NORMAL,
                &matched_font
            );
            family->Release();
        }
    }

    if (!matched_font && ResolveFontSetFace(wname, out)) {
        return;
    }

    if (!matched_font) {
        UINT32 families = g_system_collection->GetFontFamilyCount();
        if (families > kMaxFamilyScan) families = kMaxFamilyScan;
        for (UINT32 f = 0; f < families && !matched_font; ++f) {
            IDWriteFontFamily *family = nullptr;
            if (FAILED(g_system_collection->GetFontFamily(f, &family)) || !family) continue;
            UINT32 font_count = family->GetFontCount();
            if (font_count > 32) font_count = 32;
            for (UINT32 j = 0; j < font_count; ++j) {
                IDWriteFont *candidate = nullptr;
                if (FAILED(family->GetFont(j, &candidate)) || !candidate) continue;
                if (MatchesInformationalString(candidate, DWRITE_INFORMATIONAL_STRING_POSTSCRIPT_NAME, wname) ||
                    MatchesInformationalString(candidate, DWRITE_INFORMATIONAL_STRING_FULL_NAME, wname)) {
                    matched_font = candidate;
                    break;
                }
                candidate->Release();
            }
            family->Release();
        }
    }

    if (!matched_font) {
        return;
    }
    IDWriteFontFace *face = nullptr;
    HRESULT hr = matched_font->CreateFontFace(&face);
    matched_font->Release();
    if (FAILED(hr) || !face) {
        return;
    }
    DWRITE_FONT_METRICS metrics = {};
    face->GetMetrics(&metrics);
    if (metrics.designUnitsPerEm == 0) {
        face->Release();
        return;
    }
    out->face = face;
    out->units = static_cast<int32_t>(metrics.designUnitsPerEm);
    out->glyph_count = face->GetGlyphCount();
    out->valid = true;
}

int32_t ExtractDWriteFaceOutline(
    const CachedDWriteFace *entry,
    uint16_t glyph,
    int32_t expected_units,
    FutureoxOutlineCmd *out_cmds,
    size_t capacity,
    double *out_advance
) {
    if (!entry || !entry->valid || !entry->face) {
        return 0;
    }
    if (entry->units != expected_units) {
        return -1;
    }
    if (glyph == 0 || glyph >= entry->glyph_count) {
        return 0;
    }
    OutlineGeometrySink sink(out_cmds, capacity);
    UINT16 glyph_id = glyph;
    HRESULT hr = entry->face->GetGlyphRunOutline(
        static_cast<FLOAT>(entry->units),
        &glyph_id,
        nullptr,
        nullptr,
        1,
        FALSE,
        FALSE,
        &sink
    );
    if (FAILED(hr) || !sink.valid() || sink.count() == 0 || sink.count() > kMaxOutlineCmds) {
        return sink.valid() ? 0 : -1;
    }
    DWRITE_GLYPH_METRICS glyph_metrics = {};
    hr = entry->face->GetDesignGlyphMetrics(&glyph_id, 1, &glyph_metrics, FALSE);
    if (FAILED(hr)) {
        return -1;
    }
    double advance_units = static_cast<double>(glyph_metrics.advanceWidth);
    if (!std::isfinite(advance_units) || advance_units <= 0.0 || advance_units >= 65536.0) {
        return -1;
    }
    *out_advance = advance_units;
    return static_cast<int32_t>(sink.count());
}

} // namespace

extern "C" int32_t futureox_windows_dwrite_available(void) {
    return EnsureDWriteReady() ? 1 : 0;
}

extern "C" int32_t futureox_windows_system_font_outline(
    const char *name_utf8,
    double optical_size,
    uint16_t glyph,
    int32_t expected_units,
    FutureoxOutlineCmd *out_cmds,
    size_t capacity,
    double *out_advance
) {
    if (!name_utf8 || name_utf8[0] == '\0' || !std::isfinite(optical_size) ||
        optical_size <= 0.0 || optical_size >= 4096.0 || !out_cmds || !out_advance) {
        return 0;
    }
    size_t name_len = strnlen(name_utf8, kSystemFaceNameMax);
    if (name_len == 0 || name_len >= kSystemFaceNameMax) {
        return 0;
    }

    CachedDWriteFace local_face = {nullptr, 0, 0, false};
    AcquireSRWLockExclusive(&g_face_cache_lock);
    int found = -1;
    int free_idx = -1;
    int lru_idx = 0;
    uint64_t lru_use = UINT64_MAX;
    for (size_t i = 0; i < kSystemFaceCacheCap; ++i) {
        if (g_face_slots[i].occupied) {
            if (_stricmp(g_face_slots[i].name, name_utf8) == 0) {
                found = static_cast<int>(i);
                break;
            }
            if (g_face_slots[i].last_use < lru_use) {
                lru_use = g_face_slots[i].last_use;
                lru_idx = static_cast<int>(i);
            }
        } else if (free_idx < 0) {
            free_idx = static_cast<int>(i);
        }
    }

    if (found >= 0) {
        g_face_slots[found].last_use = ++g_face_clock;
        local_face = g_face_slots[found].entry;
        if (local_face.valid && local_face.face) {
            local_face.face->AddRef();
        }
        ReleaseSRWLockExclusive(&g_face_cache_lock);
    } else {
        ReleaseSRWLockExclusive(&g_face_cache_lock);
        CachedDWriteFace created = {nullptr, 0, 0, false};
        ResolveNamedDWriteFace(&created, name_utf8);

        AcquireSRWLockExclusive(&g_face_cache_lock);
        int slot_idx = (free_idx >= 0) ? free_idx : lru_idx;
        for (size_t i = 0; i < kSystemFaceCacheCap; ++i) {
            if (g_face_slots[i].occupied && _stricmp(g_face_slots[i].name, name_utf8) == 0) {
                slot_idx = static_cast<int>(i);
                break;
            }
        }
        if (g_face_slots[slot_idx].occupied && _stricmp(g_face_slots[slot_idx].name, name_utf8) == 0) {
            if (created.face) {
                created.face->Release();
            }
            g_face_slots[slot_idx].last_use = ++g_face_clock;
            local_face = g_face_slots[slot_idx].entry;
        } else {
            if (g_face_slots[slot_idx].occupied && g_face_slots[slot_idx].entry.face) {
                g_face_slots[slot_idx].entry.face->Release();
            }
            std::memcpy(g_face_slots[slot_idx].name, name_utf8, name_len + 1);
            g_face_slots[slot_idx].last_use = ++g_face_clock;
            g_face_slots[slot_idx].entry = created;
            g_face_slots[slot_idx].occupied = true;
            local_face = created;
        }
        if (local_face.valid && local_face.face) {
            local_face.face->AddRef();
        }
        ReleaseSRWLockExclusive(&g_face_cache_lock);
    }

    if (!local_face.valid || !local_face.face) {
        return 0;
    }
    int32_t res = ExtractDWriteFaceOutline(&local_face, glyph, expected_units, out_cmds, capacity, out_advance);
    local_face.face->Release();
    return res;
}

bool CopyFontFilePath(IDWriteFontFace *face, char *out_path, size_t out_path_cap) {
    if (!face || !out_path || out_path_cap < 8u) {
        return false;
    }
    UINT32 file_count = 0;
    if (FAILED(face->GetFiles(&file_count, nullptr)) || file_count == 0 || file_count > 8) {
        return false;
    }
    IDWriteFontFile *files[8] = {};
    const UINT32 requested_files = file_count;
    if (FAILED(face->GetFiles(&file_count, files))) {
        return false;
    }
    bool copied = false;
    const int dest_cap = out_path_cap > 1024u ? 1024 : static_cast<int>(out_path_cap);
    for (UINT32 i = 0; i < requested_files && i < 8; ++i) {
        IDWriteFontFile *file = files[i];
        if (!file) {
            continue;
        }
        if (!copied) {
            const void *key = nullptr;
            UINT32 key_size = 0;
            IDWriteFontFileLoader *loader = nullptr;
            if (SUCCEEDED(file->GetReferenceKey(&key, &key_size)) &&
                key != nullptr && key_size > 0u &&
                SUCCEEDED(file->GetLoader(&loader)) && loader) {
                IDWriteLocalFontFileLoader *local_loader = nullptr;
                if (SUCCEEDED(loader->QueryInterface(
                        __uuidof(IDWriteLocalFontFileLoader),
                        reinterpret_cast<void **>(&local_loader))) &&
                    local_loader) {
                    UINT32 path_length = 0;
                    if (SUCCEEDED(local_loader->GetFilePathLengthFromKey(
                            key,
                            key_size,
                            &path_length)) &&
                        path_length > 0u && path_length < 1024u) {
                        wchar_t wide_path[1024] = {};
                        if (SUCCEEDED(local_loader->GetFilePathFromKey(
                                key,
                                key_size,
                                wide_path,
                                static_cast<UINT32>(1024))) &&
                            wide_path[0] != L'\0') {
                            size_t actual = 0u;
                            while (actual < 1024u && wide_path[actual] != L'\0') {
                                actual++;
                            }
                            if (actual > 0u && actual < 1024u) {
                                const int bytes = WideCharToMultiByte(
                                    CP_UTF8,
                                    WC_ERR_INVALID_CHARS,
                                    wide_path,
                                    static_cast<int>(actual),
                                    out_path,
                                    dest_cap - 1,
                                    nullptr,
                                    nullptr
                                );
                                if (bytes > 0 && bytes < dest_cap) {
                                    bool valid = true;
                                    for (int j = 0; j < bytes; ++j) {
                                        const unsigned char c =
                                            static_cast<unsigned char>(out_path[j]);
                                        if (c < 0x20u || c == 0x7fu) {
                                            valid = false;
                                            break;
                                        }
                                    }
                                    if (valid) {
                                        out_path[bytes] = '\0';
                                        copied = true;
                                    }
                                }
                            }
                        }
                    }
                    local_loader->Release();
                }
                loader->Release();
            }
        }
        file->Release();
    }
    return copied;
}

extern "C" size_t futureox_windows_match_system_font(
    const char *name_utf8,
    char *out_path,
    size_t out_path_cap
) {
    if (!name_utf8 || !out_path || out_path_cap < 8u) {
        return 0;
    }
    const size_t name_len = strnlen(name_utf8, kSystemFaceNameMax);
    if (name_len == 0 || name_len >= kSystemFaceNameMax) {
        return 0;
    }
    CachedDWriteFace face = {nullptr, 0, 0, false};
    ResolveNamedDWriteFace(&face, name_utf8);
    size_t written = 0;
    if (face.valid && face.face && CopyFontFilePath(face.face, out_path, out_path_cap)) {
        written = strlen(out_path);
    }
    if (face.face) {
        face.face->Release();
    }
    return written;
}

#endif // _WIN32
