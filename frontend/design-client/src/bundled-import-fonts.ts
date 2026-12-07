import type { DesignDocument } from './model'
import { applyMatchedFonts, fontMatchKey, matchFont, unmatchedSourceFontRequests, unmatchedSourceFonts, type FontResource, type SourceFontRequest } from './font-matching'
import { abeezeeAbsentFaceDiagnosis, parseFontStyle } from './font-catalog'
import { font_faces_json } from './generated/design-kernel/design_kernel'
import { readKernelAsset } from './kernel/initialization'
import { initializeKernelModule } from './kernel/module'
import { emptySystem } from './design-system'
import type { FigInstanceTextLayout } from './import-fig-text'

type ImportFace = {
  family: string
  style: string
  postscript: string
  /** SHA-256 of the file bytes. This is the document font id. */
  sha: string
  /** SHA-1 of the same bytes. FIG fontDigest uses this, not the family name. */
  sha1: string
  file?: string
  /** True when the shipped file is a Variable Font with a `wght` axis. */
  variable?: boolean
  /** Inclusive `[min, max]` range of the `wght` axis for variable faces. */
  wght?: readonly [number, number]
}

// These exact, unmodified OFL / Bitstream Vera faces ship with both web and desktop. Importing
// never contacts a font service or guesses an unavailable family/weight.
// Name matching uses this list. A FIG digest never falls through to it.
export const bundledImportFonts: readonly ImportFace[] = [
  {family:'Poppins',style:'Regular',postscript:'Poppins-Regular',sha:'7e65201e9b79159e2300267cc885e16c8dcef2424cdfa09a29bfb0980a94a7ba',sha1:'86a425be5a919d86729b85b2bc1d07da5ce413d4'},
  {family:'Poppins',style:'Medium',postscript:'Poppins-Medium',sha:'90373e7d838d32468438fc3e152dca0bdb12edcab99ea639f158790b1ba1fd05',sha1:'e837165aedb031ea74872c5983a3217d1c190a1a'},
  {family:'Poppins',style:'Bold',postscript:'Poppins-Bold',sha:'983676516167748b74de6f4771fb384c664fd913acb8b471122ecacf5da5ea6c',sha1:'45e4d582cbb4dab2bbad3f624fad9ae567c66547'},
  {family:'Poppins',style:'SemiBold',postscript:'Poppins-SemiBold',sha:'d3bf1bdaf0550e83da9ac0b1d1d9fe6db086835a83aa28578e609a394b9a0286',sha1:'622ca6ccbe2f22c5611dffa016b745bd26be154c'},
  {family:'Poppins',style:'Italic',postscript:'Poppins-Italic',sha:'4fa76ae75b40f926420514044722cb97f32186cafd3b38263cc34dad7174d46d',sha1:'85a636b7eadeaa3dc87564646116c605dfe8b2dd'},
  {family:'Poppins',style:'Medium Italic',postscript:'Poppins-MediumItalic',sha:'765addf6c7c11ec3c54325cacd68cabd05df8e4b6455302d812a9b9bafd1c614',sha1:'9fd00d893b868be7e2663d239c80c755798ef757'},
  {family:'Poppins',style:'SemiBold Italic',postscript:'Poppins-SemiBoldItalic',sha:'16bb118aa232c9a13fa238027d24d7854dd1a1d9cbaf99b17fec4388d56b432c',sha1:'6b964f47d83a831957c5c3a47b4cdfb74d939f64'},
  {family:'Poppins',style:'Bold Italic',postscript:'Poppins-BoldItalic',sha:'3572ac8116a0ac7317d342262b29937bcbaf94d8f03f90df6fe666fa7e2fb43a',sha1:'fd1116b4e4a527ab1ed75ac50fef2de2c1e1e60e'},
  {family:'Inter',style:'Regular',postscript:'Inter-Regular',sha:'40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82',sha1:'6e3430f906a4b42b4b63fd8f33e498a43d9f8d84'},
  {family:'Inter',style:'Medium',postscript:'Inter-Medium',sha:'97ad806f526e41546d46365bb3a393145f75b7b1568913db74549ad8b8dba872',sha1:'c1d25d8c10adb45a970e71c387bbd6380f10992d'},
  {family:'Inter',style:'SemiBold',postscript:'Inter-SemiBold',sha:'78a843fade9d4612a5567302fb595b56976eb5fcebf4fea5a5912d638bafcde3',sha1:'b4bdaf6bdd6a479b46c452a7bbae13f5cb2079bf'},
  {family:'Inter',style:'Bold',postscript:'Inter-Bold',sha:'288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f',sha1:'9461e7c083137c2abe6d198f784fb0d341a527a1'},
  {family:'ABeeZee',style:'Regular',postscript:'ABeeZee-Regular',sha:'2901c8df256648cc2bb2e3afb381cb8d28e65ed3dbe11de20695ae4d5ffdeda9',sha1:'27a9e143d0a2f245006abdc4e1c644f6c6c50233'},
  {family:'ABeeZee',style:'Italic',postscript:'ABeeZee-Italic',sha:'3892bb74578207ed6edae040a0869e54dcae13a466d005460570947062137dd8',sha1:'6c31f36044a58b0f2129c79ac74eafa5e7919888'},
  {family:'DejaVu Sans',style:'Regular',postscript:'DejaVuSans',sha:'ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280',sha1:'3061cf7af25793a655a1ff5a509385f3620f3eb3'},
  {family:'DejaVu Serif',style:'Regular',postscript:'DejaVuSerif',sha:'8f2c103bfa3fd5de71f1b92b18f21906b5a26871fb7e19a9a4c9af539c3cc7ab',sha1:'8565e353606fb91ab1cff0d20e69151410111aaf',file:'dejavu/DejaVuSerif.ttf'},
  {family:'Roboto',style:'Regular',postscript:'Roboto-Regular',sha:'d7598e12c5dbef095ff8272cfc55da0250bd07fbdecbac8a530b9b277872a134',sha1:'764a6afeae3101d6ca0299e9de789d4921ea1126',file:'roboto/Roboto-Variable.ttf',variable:true,wght:[100,900]},
  {family:'Roboto',style:'Italic',postscript:'Roboto-Italic',sha:'9725a847af6b460ffca162ae66d20dad48b01876137947180b42d7dcd7887182',sha1:'36da2dbaee97d51e21bf934c58a9e4581462b830',file:'roboto/Roboto-Italic.ttf',variable:true,wght:[100,900]},
  {family:'Open Sans',style:'Regular',postscript:'OpenSans-Regular',sha:'36643644f318a812aab2d2ed3bb98f8cf0872527f835fe9398d95fe6b9adb878',sha1:'5d6a27e51031a826cea0b09c0311a16c4d3f3982',file:'opensans/OpenSans-Variable.ttf',variable:true,wght:[300,800]},
  {family:'Open Sans',style:'Italic',postscript:'OpenSans-Italic',sha:'fe269381e992f32e135801740998544d6235061e37c93ec067ad2be3edd5b17b',sha1:'078530ced04ae53bc6fed4590335f62729c2372e',file:'opensans/OpenSans-Italic.ttf',variable:true,wght:[300,800]},
  {family:'Montserrat',style:'Regular',postscript:'Montserrat-Thin',sha:'0f7b311b2f3279e4eef9b2f968bcdbab6e28f4daeb1f049f4f278a902bcd82f7',sha1:'071f7ef85781d3df3e9611d8a25fb677e08b9c76',file:'montserrat/Montserrat-Variable.ttf',variable:true,wght:[100,900]},
  {family:'Montserrat',style:'Italic',postscript:'Montserrat-ThinItalic',sha:'51607f316bc020e59f03cbf51543eecffbea501c0b31d73e5b82927c5cca442c',sha1:'b57f6aa601698c7c8c9f43218ff85f3f7664d53f',file:'montserrat/Montserrat-Italic.ttf',variable:true,wght:[100,900]},
  {family:'Source Sans 3',style:'Regular',postscript:'SourceSans3-Roman',sha:'042fe2cc0b933e328410d7acbd0aa6a1873dca5aef81875f4bc214b08825c7b9',sha1:'98e4029dc4496f469672746496ad0d8a20c253a6',file:'sourcesans3/SourceSans3-Variable.ttf',variable:true,wght:[200,900]},
  {family:'Source Sans 3',style:'Italic',postscript:'SourceSans3-Italic',sha:'39e3ab05ccd7cb94907c31005bb5bec1d5432f0b096a2b782976e217a540eb6c',sha1:'2136d9edf2f5c8b528a6a0e12b5cb75f20acfce3',file:'sourcesans3/SourceSans3-Italic.ttf',variable:true,wght:[200,900]},
  {family:'DM Sans',style:'Regular',postscript:'DMSans-9ptRegular',sha:'8cd08d97e89c24d0aa92edd2f0f4c8ee6195eee9b7c9f154865a58b02f0c1c0d',sha1:'7e47b9a429a493edc94b4e12fd1a8f0122e4a196',file:'dmsans/DMSans-Variable.ttf',variable:true,wght:[100,1000]},
  {family:'DM Sans',style:'Italic',postscript:'DMSans-9ptItalic',sha:'22259c0cc8237221b80f44c76ba8d36e6bce3cda72779f5b2773643d499720ae',sha1:'ef08a918e592cc19f461e46b1ccacabc2f406b43',file:'dmsans/DMSans-Italic.ttf',variable:true,wght:[100,1000]},
  {family:'Plus Jakarta Sans',style:'Regular',postscript:'PlusJakartaSans-Regular',sha:'89b3fb38aa0d275d7a731d0d817a4f1622b316b4d7fbdedcf02ee9099ff68bc8',sha1:'c1944a75be1fe04f2484038968cfa7b08383ed31',file:'plusjakartasans/PlusJakartaSans-Variable.ttf',variable:true,wght:[200,800]},
  {family:'Plus Jakarta Sans',style:'Italic',postscript:'PlusJakartaSans-Italic',sha:'9529eb888668b6a3c6dd75b6341a2fc5263fb6c9e788822e6117c29dd9e8b115',sha1:'d88be0965c903c33b25f9af85c3d7f169945ae96',file:'plusjakartasans/PlusJakartaSans-Italic.ttf',variable:true,wght:[200,800]},
  {family:'Nunito',style:'Regular',postscript:'Nunito-ExtraLight',sha:'bb55a5ca5c2042335b3991af27c4d0705d0ef41cac6164ac737fd8f2a1e85207',sha1:'3aff2b496d7aa7ad6fe47df4413e31674533c0b8',file:'nunito/Nunito-Variable.ttf',variable:true,wght:[200,1000]},
  {family:'Nunito',style:'Italic',postscript:'Nunito-ExtraLightItalic',sha:'b520cc871868b0acfca1beda875df7f4a44ebce914f8a89f83977fc9c09529c8',sha1:'3f81c2024fc121cd65758e6ffb89380fb9b2f14a',file:'nunito/Nunito-Italic.ttf',variable:true,wght:[200,1000]},
  {family:'Playfair Display',style:'Regular',postscript:'PlayfairDisplay-Regular',sha:'c40f2293766a503bc70cce9e512ef844a4ccb7cbcde792fe2ea31d191917d8d6',sha1:'a0e3babd3c318e1b14fd3e43b9570153a5b194fe',file:'playfairdisplay/PlayfairDisplay-Variable.ttf',variable:true,wght:[400,900]},
  {family:'Playfair Display',style:'Italic',postscript:'PlayfairDisplay-Italic',sha:'a5e26dc5e2e77fb2803a0bf02fd4f81ee136ec8dea863ccdb0c59a263b21378b',sha1:'83a180802529fd1f7702f4e6308b87fdbd7b5a96',file:'playfairdisplay/PlayfairDisplay-Italic.ttf',variable:true,wght:[400,900]},
  {family:'Lora',style:'Regular',postscript:'Lora-Regular',sha:'822a6621ccbe8d97d20ac88c1c41f5615c9c2c202eaa75f272cd452aac6475a7',sha1:'2b770fae41c7e1ee781ed458bd3df94e3dc0fce3',file:'lora/Lora-Variable.ttf',variable:true,wght:[400,700]},
  {family:'Lora',style:'Italic',postscript:'Lora-Italic',sha:'22d8d8854b53807aa664ca34f2031a9ed57a1d0dea296b8b96cdd3aad937a2b3',sha1:'eaebae22bb425221932ec05e297ae74504891012',file:'lora/Lora-Italic.ttf',variable:true,wght:[400,700]},
  {family:'JetBrains Mono',style:'Regular',postscript:'JetBrainsMono-Regular',sha:'48715a42ec242c21e9f02692891e147d022299a52e48d5e413e1a942193ffeda',sha1:'bef242b36d905170007caed53cd6a07775dbfb82',file:'jetbrainsmono/JetBrainsMono-Variable.ttf',variable:true,wght:[100,800]},
  {family:'JetBrains Mono',style:'Italic',postscript:'JetBrainsMono-Italic',sha:'85ae2a5cd3f56baf1ce1c21a851322c58e3d8fbe8e8ad4a4d090a820dd7fe558',sha1:'dfcdf096f4a0fc4759c4fee58b2033a46e994d38',file:'jetbrainsmono/JetBrainsMono-Italic.ttf',variable:true,wght:[100,800]},
  {family:'Roboto Mono',style:'Regular',postscript:'RobotoMono-Regular',sha:'66a80e79d17e4c7cabd162e2916578a4cc08fd19eef6e2a643305eae9c567b2b',sha1:'52404673c66139115b2427d2fa02bbae722fe2ff',file:'robotomono/RobotoMono-Variable.ttf',variable:true,wght:[100,700]},
  {family:'Roboto Mono',style:'Italic',postscript:'RobotoMono-Italic',sha:'49ac343bb7b070071e53f0a8a501d68d140ed98ebd0a43b6b8fb96cf22f09ff7',sha1:'055c5e3497ffb70178c933455440b2a05688a522',file:'robotomono/RobotoMono-Italic.ttf',variable:true,wght:[100,700]},
  {family:'Oswald',style:'Regular',postscript:'Oswald-Regular',sha:'5b38c246e255a12f5712d640d56bcced0472466fc68983d2d0410ec0457c2817',sha1:'915239d305bb1c5505590264a619e97f8b1918a7',file:'oswald/Oswald-Variable.ttf',variable:true,wght:[200,700]},
  {family:'Work Sans',style:'Regular',postscript:'WorkSans-Regular',sha:'f50f61f2ba738e239442d40bf1069adb195c224b6a5a73a581fc2f3ed62a9f63',sha1:'2a4021bb80127d9bc52d7167fdcbbddc80400809',file:'worksans/WorkSans-Variable.ttf',variable:true,wght:[100,900]},
  {family:'Work Sans',style:'Italic',postscript:'WorkSans-Italic',sha:'0a9f935ea490d3477fc97e40248f356c29bce11a1973939056c4316b122341ec',sha1:'281624360577686f37728daa66e0be8d9e5408e1',file:'worksans/WorkSans-Italic.ttf',variable:true,wght:[100,900]},
  {family:'Manrope',style:'Regular',postscript:'Manrope-ExtraLight',sha:'3ae11c49db0455a3cc33e37d380f20fdb8c7f8b41dc07625c177e3d87a9d6ae6',sha1:'5758ca7ea31d2b7be29e35e086e914fb2bd4e17b',file:'manrope/Manrope-Variable.ttf',variable:true,wght:[200,800]},
  {family:'Raleway',style:'Regular',postscript:'Raleway-Thin',sha:'8bbcc3eb8275c388f4bcd998832f8a4b943eadbaf6a595205312774b5951aefb',sha1:'c47cb1cc13723715c4d72dd10170db55014b7868',file:'raleway/Raleway-Variable.ttf',variable:true,wght:[100,900]},
  {family:'Raleway',style:'Italic',postscript:'Raleway-ThinItalic',sha:'96629caf2202183fab46c70237055a7d67e6a5400b85413d45a77ed6f2a0770c',sha1:'4bfdd7ce5f1d859f1bbec8b5cd0964686b17b79f',file:'raleway/Raleway-Italic.ttf',variable:true,wght:[100,900]},
]
/** Older upstream versions require a FIG source digest for automatic selection.
 * Name-only matches keep using the faces above. See sources.json. */
export const digestSourceFonts: readonly ImportFace[] = [
  {family:'Poppins',style:'Regular',postscript:'Poppins-Regular',sha:'4554cfac77e8cefa48f89ffcd4f1705f7c02ee34bd9b25415d1208065e4edb52',sha1:'58ca484f2ec5b8817a63136af362e1db1d29d49e',file:'poppins/v2.000/Poppins-Regular.ttf'},
  {family:'Poppins',style:'Medium',postscript:'Poppins-Medium',sha:'2f0180fd06a508c270696893eec11bb01fe595be9cb88cd2122bc33e638f6f6f',sha1:'01be8feaed323d19eeccf16fd79ea3b74206cfdb',file:'poppins/v2.000/Poppins-Medium.ttf'},
  {family:'Poppins',style:'Bold',postscript:'Poppins',sha:'b8b92424acfd9581c9dd74723a5627b6a5882a643b2148bd0463e9cd077d3728',sha1:'45dc28c425c3ee2237440bf9cb926753c5aa3b5c',file:'poppins/v2.000/Poppins-Bold.ttf'},
  {family:'Inter',style:'Regular',postscript:'Inter',sha:'9ee35efa458e90e993897c32c5101bd9e0b14d6d40716798aa8ce426216e72a9',sha1:'d483e2c7f8032c6638d047167efbeba0030f0649',file:'inter/v3.19/Inter.ttf'},
]
type Face = ImportFace
const digestFaces: readonly Face[] = [...digestSourceFonts, ...bundledImportFonts]
const fontId = (face: Face) => face.sha + '-0'
const selectableFaces = new Map(digestFaces.map(face => [fontId(face), face]))
export function isBundledTypeface(id: string) { return selectableFaces.has(id) }
export const bundledTypefaceOptions = [...bundledImportFonts, ...digestSourceFonts].map(face => {
  const version = face.file?.match(/\/v([\d.]+)\//)?.[1] ??
    (face.family === 'Poppins' ? '4' : face.family === 'Inter' ? '4.1' : undefined)
  const style = face.file === 'inter/v3.19/Inter.ttf' ? 'Variable' : face.style
  return { id: fontId(face), label: `${face.family} ${style}${version ? ` (v${version})` : ''}` }
})
const MAX_ASSET_BYTES=2*1024*1024
export const fontDownloads = [
  { family: 'Noto Sans SC', url: 'https://github.com/notofonts/noto-cjk/raw/main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf', license: 'OFL-1.1', note: '本仓库已带 public/fonts/NotoSansSC.ttf，供画布渲染；不把 17MB 写进每份文档。' },
  { family: 'Roboto', url: 'https://github.com/googlefonts/roboto/releases', license: 'Apache-2.0' },
  { family: 'Source Sans 3', url: 'https://github.com/adobe-fonts/source-sans/releases', license: 'OFL-1.1' },
  { family: 'Noto Sans', url: 'https://github.com/notofonts/latin-greek-cyrillic/releases', license: 'OFL-1.1' },
] as const
export function fontDownloadFor(name: string) {
  const compact = name.toLowerCase().replace(/[\s_-]/g, '')
  return fontDownloads.find(entry => compact.startsWith(entry.family.toLowerCase().replace(/[\s_-]/g, '')))
}
function fontRelative(face: Face) {
  if (face.file) return face.file
  if (face.postscript.startsWith('Inter-')) return `inter/${face.postscript}.ttf`
  if (face.postscript.startsWith('ABeeZee')) return `abeezee/${face.postscript}.ttf`
  if (face.postscript.startsWith('DejaVu')) return `dejavu/${face.postscript}.ttf`
  return `poppins/${face.postscript}.ttf`
}
export function bundledFontPath(face: Face) {
  return fontRelative(face)
}
const BUNDLED_FAMILY_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['plusjakartasans', 'Plus Jakarta Sans'],
  ['playfairdisplay', 'Playfair Display'],
  ['jetbrainsmono', 'JetBrains Mono'],
  ['sourcesanspro', 'Source Sans 3'],
  ['sourcesans3', 'Source Sans 3'],
  ['dejavuserif', 'DejaVu Serif'],
  ['dejavusans', 'DejaVu Sans'],
  ['robotomono', 'Roboto Mono'],
  ['montserrat', 'Montserrat'],
  ['opensans', 'Open Sans'],
  ['worksans', 'Work Sans'],
  ['poppins', 'Poppins'],
  ['abeezee', 'ABeeZee'],
  ['manrope', 'Manrope'],
  ['raleway', 'Raleway'],
  ['dmsans', 'DM Sans'],
  ['roboto', 'Roboto'],
  ['nunito', 'Nunito'],
  ['oswald', 'Oswald'],
  ['inter', 'Inter'],
  ['lora', 'Lora'],
]
function nearestBundled(name: string): Face | undefined {
  const compact = name.toLowerCase().replace(/[\s_-]/g, '')
  const matched = BUNDLED_FAMILY_PREFIXES.find(([prefix]) => compact.startsWith(prefix))
  if (!matched) return
  const family = matched[1]
  const italic = compact.includes('italic') || compact.includes('oblique')
  if (family === 'ABeeZee') {
    const style = compact === 'abeezeeitalic' ? 'Italic'
      : ['abeezee','abeezeeregular','abeezeenormal','abeezeeroman'].includes(compact) ? 'Regular' : undefined
    return bundledImportFonts.find(face => face.family === family && face.style === style)
  }
  if (family === 'DejaVu Sans' || family === 'DejaVu Serif') {
    if (italic || /bold|medium|semibold|demibold|light|thin|black|heavy|condensed/.test(compact)) return
    return bundledImportFonts.find(face => face.family === family && face.style === 'Regular')
  }
  const variableFaces = bundledImportFonts.filter(face => face.family === family && face.variable)
  if (variableFaces.length) {
    return (italic ? variableFaces.find(face => face.style === 'Italic') : undefined)
      ?? variableFaces.find(face => face.style === 'Regular')
      ?? variableFaces[0]
  }
  const weight = compact.includes('semibold') || compact.includes('demibold') ? 'SemiBold'
    : compact.includes('medium') ? 'Medium'
    : compact.includes('bold') || compact.includes('black') || compact.includes('heavy') ? 'Bold'
    : 'Regular'
  const style = !italic ? weight : weight === 'Regular' ? 'Italic' : `${weight} Italic`
  return bundledImportFonts.find(face => face.family === family && face.style === style)
}

/** A requested ABeeZee face this package does not ship. Undefined for the
 * Regular and Italic and for every other family. */
export function abeezeeLineBreakDiagnostic(name: string) {
  return abeezeeAbsentFaceDiagnosis(name)
}

/** Exact bundled face, or a nearest face that is actually shipped. A digest
 * selects only the file with that SHA-1. A different cut of the same family
 * is not a match. Unshipped ABeeZee cuts return undefined. */
export function selectBundledImportFace(name: string, digest?: string): Face | undefined {
  if (digest) return digestFaces.find(face => face.sha1 === digest)
  return matchFont(name, [...bundledImportFonts]) || nearestBundled(name)
}

export function fontDigestDiagnostic(name: string, digest: string) {
  return `字体 ${name} 的来源摘要 ${digest} 与随包文件不一致，不能把同名的另一个文件当成这份文字的字形或换行。文字已保留，显示用当前回退。`
}

async function readBundledFont(face:Face):Promise<Uint8Array>{
  // Worker scripts live in src/ during development and assets/ in a build.
  // Their sibling fonts/ directory retains the application's deployment base.
  // Node tests read the same files from public/fonts when that fetch has no origin.
  try {
    const response=await fetch(new URL(`../fonts/${fontRelative(face)}?v=${face.sha}`,self.location.href),{cache:'force-cache'})
    if(response.ok&&response.body){
      const reader=response.body.getReader(),parts:Uint8Array[]=[];let length=0
      try{
        while(true){const {value,done}=await reader.read();if(done)break
          length+=value.byteLength;if(length>MAX_ASSET_BYTES){await reader.cancel();throw Error('Bundled font exceeds its bounded asset size')}
          parts.push(value)
        }
      }finally{reader.releaseLock()}
      const bytes=new Uint8Array(length);let offset=0
      for(const part of parts){bytes.set(part,offset);offset+=part.byteLength}
      return bytes
    }
  } catch { /* The public file below is the same OFL face. */ }
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  return new Uint8Array(readFileSync(fileURLToPath(new URL(`../public/fonts/${fontRelative(face)}`, import.meta.url))))
}

const HEX_BYTES = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'))
const verifiedBundledFontCache = new Map<string, Readonly<FontResource>>()

function sha256Hex(digest: ArrayBuffer): string {
  const view = new Uint8Array(digest)
  let hex = ''
  for (let i = 0; i < view.length; i++) hex += HEX_BYTES[view[i]]
  return hex
}

function encodeBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64
  if (typeof native === 'function') return native.call(bytes)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return btoa(binary)
}

async function verifyBundledFont(face: Face, bytes: Uint8Array): Promise<FontResource> {
  if (bytes.byteLength > MAX_ASSET_BYTES) throw new Error('内置字体资源超过大小限制')
  const hash = sha256Hex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
  if (hash !== face.sha) throw new Error(`内置字体 ${face.family} ${face.style} 的文件校验不匹配`)
  const cacheKey = `${hash}\0${face.family}\0${face.style}\0${face.postscript}\0${face.file ?? ''}`
  const cached = verifiedBundledFontCache.get(cacheKey)
  if (cached) return { ...cached }
  const faces = JSON.parse(font_faces_json(bytes)) as {
    family: string; typographicFamily?: string; postscript: string; index: number
  }[]
  const [actual] = faces
  const family = `${face.family} ${face.style}`
  if (faces.length !== 1 || (![face.family, family].includes(actual.family) && actual.typographicFamily !== face.family) ||
      actual.postscript !== face.postscript || actual.index !== 0)
    throw new Error(`内置字体 ${family} 的字形标识不匹配`)
  const verified = Object.freeze({ family, postscript: face.postscript, index: 0, data: encodeBase64(bytes) })
  verifiedBundledFontCache.set(cacheKey, verified)
  return { ...verified }
}

/** UI selection and imported font digests use the same verified file bytes. */
export async function loadBundledTypeface(id: string, signal: AbortSignal): Promise<FontResource> {
  const face = selectableFaces.get(id)
  if (!face) throw new Error('内置字体不存在，请重新选择')
  await initializeKernelModule()
  signal.throwIfAborted()
  const bytes = typeof document === 'undefined'
    ? await readBundledFont(face)
    : await readKernelAsset(`/fonts/${fontRelative(face)}`, MAX_ASSET_BYTES, signal)
  return verifyBundledFont(face, bytes)
}

/** Only a fresh imported document is mutated. The import worker owns this
 * bounded two-task preparation and termination revokes the whole operation. */
function foldedFontName(value: string) {
  return value.normalize('NFKC').toLowerCase()
}

function namesSameFamily(name: string, family: string) {
  const left = foldedFontName(name)
  const right = foldedFontName(family)
  return left === right || left.startsWith(right + ' ') || left.startsWith(right + '-')
}

/** Drop the generic “family still needs a match” warning once that family was
 * attached, including a different casing. A still-missing face of the family
 * keeps the warning. Other warnings stay. */
export function retainedFontWarnings(warnings: readonly string[], fonts: {
  families: readonly string[]
  missing: readonly string[]
  substitutions: readonly { from: string }[]
  digestMismatches?: readonly { name: string }[]
}) {
  return warnings.filter(warning => {
    const family = /^字体 (.+) 尚需匹配，已保留文字内容$/.exec(warning)?.[1]
    if (!family) return true
    if (fonts.substitutions.some(item => namesSameFamily(item.from, family))) return false
    const still = fonts.missing.filter(name => namesSameFamily(name, family))
    const diagnosed = fonts.digestMismatches || []
    if (still.length && still.every(name => diagnosed.some(item => item.name === name))) return false
    const attached = fonts.families.some(name => foldedFontName(name) === foldedFontName(family))
    return !attached || still.length > 0
  })
}

function installFigInstanceTextLayouts(
  document: DesignDocument, layouts: readonly FigInstanceTextLayout[],
  matches: ReadonlyMap<string, { id: string; resource: FontResource }>,
) {
  let installed = 0
  for (const layout of layouts) {
    const target = document.nodes[layout.template]
    const owner = document.nodes[layout.owner]
    const match = matches.get(fontMatchKey(layout.name, layout.digest))
    if (target?.kind !== 'text' || !target.textStyle || !owner?.instance || !match) continue
    ;(document.fonts ??= {})[match.id] = match.resource
    const signature = structuredClone({
      text: target.text, textStyle: target.textStyle, fontSize: target.fontSize,
      textRuns: target.textRuns ?? [], sizing: target.sizing,
    })
    const metadata = (document.designSystem ??= emptySystem()).sketchContainers ??= {}
    const sources = (metadata.textSourceLayouts ??= {}) as Record<string, { instances?: Record<string, object> }>
    const instances = (sources[layout.owner] ??= {}).instances ??= {}
    instances[layout.path] = {
      format: 'fig',
      base: { signature, width: target.width, height: target.height, transform: [...target.transform] },
      signature: { ...signature, textStyle: { ...signature.textStyle, fontId: match.id } },
      width: layout.width, height: layout.height, transform: [...layout.transform],
      fontId: match.id,
    }
    installed++
  }
  return installed
}

export async function matchBundledImportFonts(document:DesignDocument,read=readBundledFont,instanceLayouts:readonly FigInstanceTextLayout[]=[]):Promise<{changed:number;missing:string[];families:string[];substitutions:{from:string;face:string}[];digestMismatches:{name:string;digest:string}[]}>{
  const asks=new Map<string, SourceFontRequest>()
  for(const node of Object.values(document.nodes)) for(const ask of unmatchedSourceFontRequests(document,node)) asks.set(fontMatchKey(ask.name, ask.digest), ask)
  for (const { name, digest } of instanceLayouts) asks.set(fontMatchKey(name, digest), { name, digest })
  const substitutions: {from:string; face:string}[] = []
  const requested=[...new Set([...asks.values()].map(ask=>selectBundledImportFace(ask.name, ask.digest)).filter((face):face is Face=>!!face))]
  const available=Math.max(0,32-Object.keys(document.fonts||{}).length)
  const candidates=requested.filter(face=>document.fonts?.[fontId(face)]).concat(requested.filter(face=>!document.fonts?.[fontId(face)]).slice(0,available))
  const loaded=new Map<Face,{id:string;resource:FontResource}>();let next=0
  const prepare=async()=>{while(next<candidates.length){const face=candidates[next++]
    try{
      const id=fontId(face),resource=await verifyBundledFont(face,await read(face))
      const old=document.fonts?.[id]
      if(old&&(old.data!==resource.data||(old.index||0)!==0))continue
      loaded.set(face,{id,resource:old||resource})
    }catch{/* A missing or rejected optional face keeps its original source identity and warning. */}
  }}
  await Promise.all(Array.from({length:Math.min(6,candidates.length)},prepare))
  const matches=new Map<string,{id:string;resource:FontResource}>()
  for(const ask of asks.values()){
    const face=selectBundledImportFace(ask.name, ask.digest)
    const entry=face&&loaded.get(face)
    if(!entry) continue
    matches.set(fontMatchKey(ask.name, ask.digest),entry)
    const named=matchFont(ask.name,[...bundledImportFonts])
    const parsedAsk = parseFontStyle(ask.name.slice(face.family.length).trim())
    const askWght = parsedAsk.weight ?? 400
    const variableExact = !!face.variable && (!parsedAsk.italic || face.style === 'Italic') &&
      (!face.wght || (askWght >= face.wght[0] && askWght <= face.wght[1]))
    if(!ask.digest && !named && !variableExact) substitutions.push({ from: ask.name, face: `${face.family} ${face.style}` })
  }
  const changed=applyMatchedFonts(document,matches)+installFigInstanceTextLayouts(document,instanceLayouts,matches)
  if(substitutions.length && document.designSystem?.fontSources) for(const source of Object.values(document.designSystem.fontSources)){
    const namesOnNode=[source.style, ...Object.values(source.runs || {})].filter((item): item is string => !!item)
    const resolved=substitutions.filter(item=>namesOnNode.includes(item.from)).map(item=>item.from)
    if(resolved.length) source.resolved=[...new Set([...(source.resolved || []), ...resolved])]
  }
  const missing=new Set<string>();for(const node of Object.values(document.nodes))unmatchedSourceFonts(document,node).forEach(name=>missing.add(name))
  for (const { name, digest } of instanceLayouts) if (!matches.has(fontMatchKey(name, digest))) missing.add(name)
  const digestMismatches=[...asks.values()].flatMap(ask => ask.digest && missing.has(ask.name) &&
    !matches.has(fontMatchKey(ask.name, ask.digest)) ? [{ name: ask.name, digest: ask.digest }] : [])
  return {changed,missing:[...missing],families:[...new Set([...loaded.keys()].map(face=>face.family))],substitutions,digestMismatches}
}
