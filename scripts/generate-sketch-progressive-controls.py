"""Generate the #473 optical controls solely from numeric geometry and solid colors."""
import argparse
import json
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo


def color(r, g, b, a=1):
    return {"_class": "color", "red": r, "green": g, "blue": b, "alpha": a}


def layer(kind, name, x, y, width, height):
    return {
        "_class": kind, "do_objectID": name, "name": name, "isVisible": True,
        "booleanOperation": -1, "resizingConstraint": 63, "resizingType": 0, "rotation": 0,
        "isLocked": False, "isFlippedHorizontal": False, "isFlippedVertical": False,
        "shouldBreakMaskChain": False, "isFixedToViewport": False,
        "nameIsFixed": False, "layerListExpandedType": 0,
        "exportOptions": {"_class": "exportOptions", "exportFormats": [], "includedLayerIds": [],
                          "layerOptions": 0, "shouldTrim": False},
        "frame": {"_class": "rect", "constrainProportions": False, "x": x, "y": y, "width": width, "height": height},
        "style": {"_class": "style", "do_objectID": "style-" + name, "endMarkerType": 0, "startMarkerType": 0,
                  "windingRule": 1, "miterLimit": 10, "borders": [], "shadows": [], "innerShadows": [], "contextSettings": {
            "_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1,
        }},
    }


def rectangle(name, x, y, width, height, rgba):
    rect = layer("rectangle", name, x, y, width, height)
    rect.update(isClosed=True, edited=False, pointRadiusBehaviour=1)
    rect["points"] = [
        {"_class": "curvePoint", "point": pos, "curveFrom": pos, "curveTo": pos,
         "curveMode": 1, "cornerRadius": 0, "hasCurveFrom": False, "hasCurveTo": False}
        for pos in ("{0, 0}", "{1, 0}", "{1, 1}", "{0, 1}")
    ]
    rect["style"]["fills"] = [{"_class": "fill", "fillType": 0, "isEnabled": True, "color": color(*rgba)}]
    return rect


RISING = [(0, 0), (1, 1)]
PEAK = [(0, 0), (.4, 1), (1, .2)]
EARLY_PEAK = [(0, 0), (.35, 1), (1, .2)]
LATE_PEAK = [(0, 0), (.45, 1), (1, .2)]
OFFSET = [(0, 0), (.3, 1), (.65, .15), (1, .85)]


def scene(name, kind, radius, stops, *, ellipse=0, start=None, end="{1, 0.5}",
          saturation=1, rotation=0, opacity=.05, translucent=False, mode="progressive"):
    board = layer("artboard", name, 0, 0, 192, 144)
    board.update(hasBackgroundColor=not translucent, includeBackgroundColorInExport=not translucent,
                 backgroundColor=color(1, 1, 1))
    backdrop = kind == "backdrop"
    if backdrop:
        colors = [(.1, .25, .8), (.92, .82, .12)]
        layers = [rectangle(f"stripe-{i}", 12*i, 0, 12, 144, colors[i % 2]) for i in range(16)]
        layers.extend(rectangle(f"bar-{i}", 0, y, 192, 14, (.85, .18, .32, .85))
                      for i, y in enumerate((20, 64, 108)))
        lens = rectangle("lens", 24, 20, 144, 104, (1, 1, 1, opacity))
    else:
        layers = []
        lens = layer("group", "layer-group", 24, 22, 144, 100)
        a = .65 if translucent else 1
        colors = [(.12, .3, .84, a), (.94, .76, .14, a)]
        lens["layers"] = [rectangle(f"stripe-{i}", 12*i, 0, 12, 100, colors[i % 2]) for i in range(12)]
        lens["layers"].append(rectangle("crossbar", 0, 36, 144, 24, (.86, .16, .34, a)))
    lens["rotation"] = rotation
    blur = {"_class": "blur", "isEnabled": mode != "clear", "isProgressive": mode == "progressive",
            "type": 3 if backdrop else 0, "radius": radius, "saturation": saturation}
    if mode == "progressive":
        blur["gradient"] = {
            "_class": "gradient", "gradientType": int(ellipse != 0), "elipseLength": ellipse,
            "from": start or ("{0.5, 0.5}" if ellipse else "{0, 0.5}"), "to": end,
            "stops": [{"_class": "gradientStop", "position": p, "alpha": a, "color": color(0, 0, 0, a)}
                      for p, a in stops],
        }
    # Sketch readers use the legacy scalar or the modern array, depending on the version.
    lens["style"].update(blur=blur, blurs=[blur])
    board["layers"] = [*layers, lens]
    return board


def cases():
    yield scene("b01-lin2-layer", "layer", 10, RISING)
    yield scene("b02-lin2-backdrop", "backdrop", 12, RISING, saturation=.25, opacity=.08)
    yield scene("b03-lin3-layer-nonmono", "layer", 12, LATE_PEAK)
    yield scene("b04-lin3-backdrop-nonmono", "backdrop", 14, LATE_PEAK)
    yield scene("b05-lin4-layer-piecewise", "layer", 10, [(0, .8), (.3, 0), (.7, 1), (1, .25)],
                start="{0, 0.2}", end="{1, 0.8}")
    yield scene("b06-lin4-backdrop-piecewise", "backdrop", 12, [(0, .1), (.35, 1), (.65, 0), (1, .85)],
                start="{0, 0.2}", end="{1, 0.8}", saturation=1.35, opacity=.06)
    yield scene("b07-rad2-layer-gentle", "layer", 10, [(0, .15), (1, 1)], ellipse=1.5)
    yield scene("b08-rad2-backdrop-gentle", "backdrop", 12, RISING, ellipse=1.25)
    yield scene("b09-rad2-layer-steep", "layer", 12, [(0, 0), (.4, 1)], ellipse=.45, end="{0.85, 0.5}")
    yield scene("b10-rad2-backdrop-steep", "backdrop", 14, [(0, 0), (.35, 1)], ellipse=.45, end="{0.85, 0.5}")
    yield scene("b11-rad3-layer-elliptical", "layer", 12, PEAK, ellipse=.5)
    yield scene("b12-rad3-backdrop-elliptical", "backdrop", 16, PEAK, ellipse=.65)
    yield scene("b13-rad4-layer-steep-offset", "layer", 10, OFFSET, ellipse=.5, start="{0.35, 0.6}", end="{0.85, 0.6}")
    yield scene("b14-rad4-backdrop-steep-offset", "backdrop", 12, OFFSET, ellipse=.5,
                start="{0.35, 0.6}", end="{0.85, 0.6}", saturation=.4)
    yield scene("b15-rot-backdrop-linear", "backdrop", 12, [(0, 0), (.5, 1), (1, .25)],
                saturation=.3, rotation=22, opacity=.06)
    yield scene("b16-rot-backdrop-radial", "backdrop", 12, EARLY_PEAK, ellipse=.55, rotation=22, opacity=.06)
    yield scene("b17-translucent-layer-radial", "layer", 10, EARLY_PEAK, ellipse=.5,
                end="{0.9, 0.5}", translucent=True)
    yield scene("clear-control", "backdrop", 16, PEAK, ellipse=.65, mode="clear")
    yield scene("uniform-control", "backdrop", 16, PEAK, ellipse=.65, mode="uniform")


def write_archive(board, directory):
    page = layer("page", "page", 0, 0, 0, 0)
    page["layers"] = [board]
    app = {"app": "com.bohemiancoding.sketch3", "appVersion": "2025.1", "compatibilityVersion": 99,
           "version": 136, "variant": "NONAPPSTORE", "commit": ""}
    contents = {
        "meta.json": {**app, "created": {**app, "build": 203472}, "autosaved": 0,
                      "saveHistory": ["NONAPPSTORE.203472"], "pagesAndArtboards": {
                          "page": {"name": "page", "artboards": {board["do_objectID"]: {"name": board["name"]}}}}},
        "document.json": {
            "_class": "document", "do_objectID": "doc", "colorSpace": 1, "currentPageIndex": 0,
            "foreignLayerStyles": [], "foreignSymbols": [], "foreignTextStyles": [],
            "assets": {"_class": "assetCollection", "do_objectID": "assets", "colors": [], "colorAssets": [],
                       "images": [], "gradients": [], "gradientAssets": [], "exportPresets": []},
            "layerStyles": {"_class": "sharedStyleContainer", "do_objectID": "styles", "objects": []},
            "layerTextStyles": {"_class": "sharedTextStyleContainer", "do_objectID": "text", "objects": []},
            "layerSymbols": {"_class": "symbolContainer", "do_objectID": "symbols", "objects": []},
            "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/page"}],
        },
        "user.json": {}, "pages/page.json": page,
    }
    with ZipFile(directory / (board["name"] + ".sketch"), "x") as archive:
        for name, value in contents.items():
            entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            archive.writestr(entry, json.dumps(value, sort_keys=True, separators=(",", ":")), ZIP_STORED)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("new_directory", type=Path)
    output = cli.parse_args().new_directory
    output.mkdir()
    for board in cases():
        write_archive(board, output)
