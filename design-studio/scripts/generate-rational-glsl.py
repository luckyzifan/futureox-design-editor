#!/usr/bin/env python3
"""Generate the deliberately restricted integer filter program for WebGL2.

This is not a general WGSL transpiler. Unsupported constructs fail closed;
hardware oracle tests cover the generated production helper independently.
"""
import argparse
from pathlib import Path
import re
ROOT=Path(__file__).resolve().parents[2]
SOURCE=ROOT/'design-studio/crates/design-gpu-packet/shaders/rational-filter.wgsl'
DEST=ROOT/'frontend/design-client/src/kernel/gpu/rational-filter.glsl'

def vector_comparisons(source):
    """Translate top-level comparisons passed to WGSL all()/any(), with balanced
    parentheses. GLSL requires equal/lessThan/etc for vector comparisons."""
    cursor=0
    operations={'==':'equal','!=':'notEqual','<=':'lessThanEqual','>=':'greaterThanEqual','<':'lessThan','>':'greaterThan'}
    while True:
        found=re.search(r'\b(?:all|any)\(',source[cursor:])
        if not found:return source
        start=cursor+found.start();body=start+4;depth=1;end=body
        while end<len(source) and depth:
            depth+=(source[end]=='(')-(source[end]==')');end+=1
        if depth:raise ValueError('Unbalanced vector comparison expression')
        expression=source[body:end-1];level=0;operator=None
        for index,char in enumerate(expression):
            if char in '([':level+=1
            elif char in ')]':level-=1
            elif level==0:
                for op in operations:
                    if expression.startswith(op,index):operator=(index,op);break
                if operator:break
        if operator:
            index,op=operator;replacement=found[0]+operations[op]+'('+expression[:index]+','+expression[index+len(op):]+'))'
            source=source[:start]+replacement+source[end:];cursor=start+len(replacement)
        else:cursor=end

def material_source(source):
    """WebGL2 can store one array in a struct, but has no arrays of arrays.
    Preserve WGSL's four planes, index order and early exits in the generated
    function. Reject other nested shapes in translate() as before.
    """
    # WGSL combines boolean vectors with |. GLSL ES compares vectors as a
    # whole, so test each byte separately before reducing all four lanes.
    source = source.replace(
        'all((p==vec4<u32>(0u))|(p==vec4<u32>(255u)))',
        '&&'.join(f'(p.{axis}==0u||p.{axis}==255u)' for axis in 'xyzw'),
    )
    quad = 'array<vec4<u32>,4>'
    planes = 'array<' + quad + ',4>'
    source = source.replace(planes, 'ColorPlanes').replace(quad, 'ColorTaps')
    source = source.replace('fn softwareSpatialTaps(', '''struct ColorTaps { uvec4 colors[4]; };
struct ColorPlanes { ColorTaps rows[4]; };
fn softwareSpatialTaps(''')
    args = r'(\w+,\w+,\w+,\w+)'
    source = re.sub(r'\bColorPlanes\(' + args + r'\)', r'ColorPlanes(ColorTaps[4](\1))', source)
    source = re.sub(r'\bColorTaps\(' + args + r'\)', r'ColorTaps(uvec4[4](\1))', source)
    source = re.sub(r'\bplanes\[([j0])\]\[([i0])\]', r'planes.rows[\1].colors[\2]', source)
    source = re.sub(r'(?<![.])\btaps\[([0-3])\]', r'taps.colors[\1]', source)
    # WGSL can call a function defined later. GLSL needs a declaration.
    source = source.replace('fn hostedStraightByteImage(', 'vec4 linearImage(vec2 p);\nfn hostedStraightByteImage(')
    source = source.replace('textureDimensions(sourceD)', 'uvec2(textureSize(sourceD,0))')
    declarations = {
        'opaqueColorEndpoints': {'first':'vec4<u32>', 'second':'vec4<u32>', 'pixel':'vec4<u32>',
                                 'chromatic':'bool', 'blackWhite':'bool'},
        'figmaSpatialResolve': dict.fromkeys('abcd', 'ColorTaps'),
        'legacyTexture': {'original':'vec4<f32>', 'q':'vec2<i32>', 'delta':'vec2<f32>', 'device':'vec2<f32>'},
        'measuredGradientOver': {'encoded':'vec4<u32>'},
        'glassFieldAxis': {'bounds':'vec4<i32>'},
        'analyticGlass': {'field':'vec4<f32>', 'q':'vec2<i32>'},
        'sourceTableWord': {'bits':'vec4<u32>'},
        'linearImageTexel': {'v':'vec4<f32>', 'b':'vec4<i32>', 'row':'i32', 'a':'f32'},
        'textureBlendPixel': {'mode':'i32'},
        'applyGlassTint': {'tint':'vec4<f32>', 'inverse':'f32'},
        'materialTexture': {'original':'vec4<f32>'},
    }
    def annotate(m):
        block = m[0]
        for name, kind in declarations.get(m[1], {}).items():
            block = re.sub(r'\b(let|var) ' + name + '=', r'\1 ' + name + ':' + kind + '=', block)
        return block
    return re.sub(r'^fn (\w+)\(.*?(?=^fn |\Z)', annotate, source, flags=re.M|re.S)


def translate(source):
    kinds={'u32':'uint','i32':'int','f32':'float','bool':'bool',
           'vec2<u32>':'uvec2','vec3<u32>':'uvec3','vec4<u32>':'uvec4','vec2<i32>':'ivec2',
           'vec2<f32>':'vec2','vec3<f32>':'vec3','vec4<f32>':'vec4',
           'vec4<i32>':'ivec4', 'vec4<bool>':'bvec4', 'ColorTaps':'ColorTaps', 'ColorPlanes':'ColorPlanes',
           'texture_2d<f32>':'highp sampler2D'}
    def parameter(p):
        name,kind=p.strip().split(':');return kinds[kind]+' '+name
    source=re.sub(r'fn (\w+)\(([^)]*)\)->([^\s{]+)',lambda m:kinds[m[3]]+' '+m[1]+'('+','.join(parameter(p)for p in m[2].split(',') if p.strip())+')',source)
    source=re.sub(r'var(?:<private>)? (\w+):array<u32,(\d+)>;',r'uint \1[\2];',source)
    source=re.sub(r'\b(?:let|var) (\w+):([^=;]+)',lambda m:kinds[m[2]]+' '+m[1],source)
    source=source.replace('bitcast<vec2<u32>>','floatBitsToUint').replace('bitcast<u32>','floatBitsToUint').replace('bitcast<f32>','uintBitsToFloat')
    for a,b in sorted(kinds.items(),key=lambda x:-len(x[0])):
        source=re.sub(r'\b'+re.escape(a)+r'\(',b+'(',source)
    source=source.replace('atan2(', 'atan(')
    # WGSL round is round-to-nearest-even; GLSL round leaves ties to the
    # implementation, so Windows/macOS/Linux drivers can disagree.
    source=re.sub(r'\bround\(', 'roundEven(', source)
    source=source.replace('textureLoad(', 'texelFetch(')
    source=source.replace('textureDimensions(', 'textureSize(')
    source=re.sub(r'\bu\(([^()]+)\)',r'u[\1]',source)
    source=source.replace('select(', 'rfSelect(')
    # GLSL ES reserves `sample` (as a stage input qualifier) even though WGSL
    # accepts it as an ordinary local name. Rename it in code, preserving
    # comments, so generated shaders compile on WebGL2 drivers instead of
    # accumulating hand-edited drift.
    parts=re.split(r'(//[^\n]*)',source)
    source=''.join(part if index%2 else re.sub(r'\bsample\b','texel',part)
                   for index,part in enumerate(parts))
    # GLSL comparisons of vectors use named builtins.
    source=source.replace('q<ivec2(0)','lessThan(q,ivec2(0))').replace('q>=ivec2(u[1].zw)','greaterThanEqual(q,ivec2(u[1].zw))').replace('q>=ivec2(u[2].zw)','greaterThanEqual(q,ivec2(u[2].zw))')
    source=re.sub(r'all\(([\w.]+)==(uvec[234]\(0u?\))\)',r'all(equal(\1,\2))',source)
    source=vector_comparisons(source)
    code=re.sub(r'//[^\n]*','',source)
    if re.search(r'\b(fn|var|let|bitcast|array|u32|i32|f32)\b|\bvec[234]<',code):raise ValueError('Untranslated construct')
    return source

def generate():
    return '// Generated by design-studio/scripts/generate-rational-glsl.py.\nuint rfSelect(uint a,uint b,bool s){return s?b:a;}\nint rfSelect(int a,int b,bool s){return s?b:a;}\n'+translate(SOURCE.read_text())

def replace_block(text,label,body):
    start='// BEGIN GENERATED '+label+'\n'
    end='// END GENERATED '+label
    if text.count(start)!=1 or text.count(end)!=1:
        raise ValueError('Missing or ambiguous generated marker: '+label)
    before,rest=text.split(start,1)
    _,after=rest.split(end,1)
    return before+start+body+end+after

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--check',action='store_true');args=parser.parse_args()
    outputs={DEST:generate()}
    wgsl=(ROOT/'design-studio/crates/design-gpu-packet/shaders/vector.wgsl').read_text()
    vector=ROOT/'frontend/design-client/src/kernel/gpu/vector.glsl';text=vector.read_text()
    # Both conic gradients and generated blend modes call this exact helper.
    angle=wgsl[wgsl.index('fn atan2RN('):wgsl.index('fn gradientT(')]
    text=replace_block(text,'POLAR ANGLE',translate(angle))
    source=wgsl.split('// BEGIN GENERATED MATERIAL MATH SOURCE\n',1)[1].split('// END GENERATED MATERIAL MATH SOURCE',1)[0]
    text=replace_block(text,'MATERIAL MATH','uint materialSelect(uint a,uint b,bool s){return s?b:a;}\nint materialSelect(int a,int b,bool s){return s?b:a;}\nvec4 materialSelect(vec4 a,vec4 b,bvec4 s){return mix(a,b,s);}\n'+translate(material_source(source)).replace('rfSelect(', 'materialSelect('))
    source=wgsl.split('// BEGIN GENERATED BLEND MATH SOURCE\n',1)[1].split('// END GENERATED BLEND MATH SOURCE',1)[0]
    text=replace_block(text,'BLEND MATH',translate(source))
    source=wgsl[wgsl.index('fn blendRN('):wgsl.index('fn fixedLinear(')]
    for name,kind in [('cb','vec3<f32>'),('cs','vec3<f32>'),('components','vec3<f32>'),('m','vec4<f32>'),('left','vec4<f32>'),('middle','vec4<f32>'),('right','vec4<f32>'),('rgb','vec4<f32>')]:
        source=re.sub(r'\b(let|var) '+name+'=',r'\1 '+name+':'+kind+'=',source)
    text=replace_block(text,'BLEND COMPOSITE',translate(source));outputs[vector]=text
    for name in ['coverage64','area']:
        source=(ROOT/f'design-studio/crates/design-gpu-packet/shaders/{name}.wgsl').read_text()
        if name == 'area':
            sampled = (SOURCE.parent/'sample-coverage.wgsl').read_text()
            for decl in ('row','x','stride','at','lo','hi','mid','span'):
                kind = 'i32' if decl == 'row' else 'u32'
                sampled = re.sub(r'\b(let|var) ' + decl + '=', r'\1 ' + decl + ':' + kind + '=', sampled)
            source = 'float rfSelect(float a,float b,bool s){return s?b:a;}\n' + sampled + source
        prelude='uint rfSelect(uint a,uint b,bool s){return s?b:a;}\n' if name=='coverage64' else ''
        outputs[ROOT/f'frontend/design-client/src/kernel/gpu/{name}.glsl']='// Generated by design-studio/scripts/generate-rational-glsl.py.\n'+prelude+translate(source)
    # Construct and validate every output before changing any generated file.
    for path,expected in outputs.items():
        if args.check and path.read_text()!=expected:raise SystemExit('Generated GLSL is stale: '+str(path))
    if not args.check:
        for path,expected in outputs.items():path.write_text(expected)
    print('Filter, material, blend and coverage GLSL match the shared programs')
