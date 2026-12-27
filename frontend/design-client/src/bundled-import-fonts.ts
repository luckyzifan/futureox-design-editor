import type { DesignDocument } from './model'
import { applyMatchedFonts, fontMatchKey, matchFont, unmatchedSourceFontRequests, unmatchedSourceFonts, type FontResource, type SourceFontRequest } from './font-matching'
import { abeezeeAbsentFaceDiagnosis, parseFontStyle, recognizedFontStyle } from './font-catalog'
import { bundledCjkFaceById, type BundledCjkFace } from './bundled-cjk-fonts'
import { font_faces_json } from './generated/design-kernel/design_kernel'
import { readKernelAsset } from './kernel/initialization'
import { initializeKernelModule } from './kernel/module'
import { emptySystem } from './design-system'
import type { FigInstanceTextLayout } from './import-fig-text'
import { bytesToBase64 as encodeBase64, digestToHex as sha256Hex } from './shared/encoding'
import { finalizeFigWarnings } from './import-warnings'
import { resourceLimits } from './resource-budget'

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
  {family:'Barlow',style:'Regular',postscript:'Barlow-Regular',sha:'95aa02c7c43096e0dd44d787ba6216864a67157e402adab59b35572e0c1577ea',sha1:'d9301d2a82b5e2a4db2951afb351edf3b1f3f112',file:'barlow/Barlow-Regular.ttf'},
  {family:'Barlow',style:'Medium',postscript:'Barlow-Medium',sha:'f8906f762cb73dca441da034bc363b2d8e2e68bc10d5c05e58717646c20cc4b4',sha1:'b92efed6cae54e68aae2b30c93a7d1c2f3609395',file:'barlow/Barlow-Medium.ttf'},
  {family:'Barlow',style:'SemiBold',postscript:'Barlow-SemiBold',sha:'86577cb32f8abe3673db53ca0f4221e6856751a4f6730c867e00f720f8bb1fc5',sha1:'861d74254dc79fe4fc6d5e08183bdf3efc3b2572',file:'barlow/Barlow-SemiBold.ttf'},
  {family:'Barlow',style:'Bold',postscript:'Barlow-Bold',sha:'84e6a4d61e7c3e21f3c50ea6a4f7e5303a3467864c038be6ea3759bab8d547f9',sha1:'c1694b01b285276fd14230bfd00c6704d50a49d2',file:'barlow/Barlow-Bold.ttf'},
  {family:'Barlow',style:'Italic',postscript:'Barlow-Italic',sha:'70cf45c354af39e55082fd506e748cc6a0a1812949875f99ded3f76bf691e4ca',sha1:'2281624f6aa5d2fb04c477893577f188f965237e',file:'barlow/Barlow-Italic.ttf'},
  {family:'Barlow',style:'Medium Italic',postscript:'Barlow-MediumItalic',sha:'dbf6d2df1348c4a91874a15bbe7b3f3d893d491bd2ae73370795afe157c993b9',sha1:'2d2552d1e9ad68948410628ed3eeb885e62ff4c2',file:'barlow/Barlow-MediumItalic.ttf'},
  {family:'Barlow',style:'SemiBold Italic',postscript:'Barlow-SemiBoldItalic',sha:'277b45fc0b9f066bf77e88e5d147baae8d1ad7441cedee1dc305fc3dc6e84ce7',sha1:'093b13c82647f382dc61b575c85ca5f2523515eb',file:'barlow/Barlow-SemiBoldItalic.ttf'},
  {family:'Barlow',style:'Bold Italic',postscript:'Barlow-BoldItalic',sha:'079dcee4a53544177f3b16354b27b40b521e22861a40084ab4d052f0289ed9e8',sha1:'7737de534037ee3e5a8809f650e7efbf5be1a0ba',file:'barlow/Barlow-BoldItalic.ttf'},
  {family:'IBM Plex Sans',style:'Regular',postscript:'IBMPlexSans-Regular',sha:'3b031aa4216174205bd8471f88a49b91f093169e9e87bd5262242bc5967fe2e3',sha1:'105e2a899b781c6a6d8e0de1864a494e7ea5c2ae',file:'ibmplexsans/IBMPlexSans-Variable.ttf',variable:true,wght:[100,700]},
  {family:'IBM Plex Sans',style:'Italic',postscript:'IBMPlexSans-Italic',sha:'0b94c5e981993764db32bf9c610ecc60cbd34ad77ec2f10ba03c64ab75124d8e',sha1:'6169d7b34062c8d90dbb2e6dd3b757260903de3c',file:'ibmplexsans/IBMPlexSans-Italic.ttf',variable:true,wght:[100,700]},
  {family:'IBM Plex Serif',style:'Light',postscript:'IBMPlexSerif-Light',sha:'698bad1d5e52004cb1d504249bd704cf0aed03740d7ef22d7a533db2bc020f69',sha1:'f195b1c868d1a7ce9b1432dc3e16c6673d98e4d1',file:'ibmplexserif/IBMPlexSerif-Light.ttf'},
  {family:'IBM Plex Serif',style:'Regular',postscript:'IBMPlexSerif-Regular',sha:'e882efa9c41949a528ac2369079ec5ef050c1c996bbd0bacce3c3326d44cf80d',sha1:'06dba4f3ab31cc15e05acd4dcf05586d32084941',file:'ibmplexserif/IBMPlexSerif-Regular.ttf'},
  {family:'IBM Plex Serif',style:'Medium',postscript:'IBMPlexSerif-Medium',sha:'32925e73e5b4a441df9d23e847f2b8c4046c1fc3db094e90bad8883157811509',sha1:'57597fdddc1f98a75534f981d2e318037ea585a1',file:'ibmplexserif/IBMPlexSerif-Medium.ttf'},
  {family:'IBM Plex Serif',style:'SemiBold',postscript:'IBMPlexSerif-SemiBold',sha:'27ce4d105591b48f666b228e1e399838a704594efea22b730000951bea700a60',sha1:'ab0b2cdabd66bbf84c5909087a48ab873c115dc9',file:'ibmplexserif/IBMPlexSerif-SemiBold.ttf'},
  {family:'IBM Plex Serif',style:'Bold',postscript:'IBMPlexSerif-Bold',sha:'534c02c295999dd86e770457ece1d43db0de9256dd98bf741426f63ae904209e',sha1:'eed19206158fe3630d9340817390484e17045965',file:'ibmplexserif/IBMPlexSerif-Bold.ttf'},
  {family:'IBM Plex Serif',style:'Italic',postscript:'IBMPlexSerif-Italic',sha:'4b75b38be4673527231f49c48818d090c913d5042dd5c747b525bf6185d29ecb',sha1:'99e98a3ed3edfd167b43b2dbebb241215003cc14',file:'ibmplexserif/IBMPlexSerif-Italic.ttf'},
  {family:'IBM Plex Serif',style:'Bold Italic',postscript:'IBMPlexSerif-BoldItalic',sha:'2a32b76ac19c1942bf5942dbbd2a1566e5f1ae9833e421ebcf36d3522715e153',sha1:'1b83a2030cee2ed5250c28cdd4dfe9d4625098c0',file:'ibmplexserif/IBMPlexSerif-BoldItalic.ttf'},
  {family:'Schibsted Grotesk',style:'Regular',postscript:'SchibstedGrotesk-Regular',sha:'6ceeadf6be8e1fd7687011c7fa38ed0edd1abe967a0b73d97caec183552e823d',sha1:'0e38c6be15eb1e9eaf67724b99d4b4e3c502f769',file:'schibstedgrotesk/SchibstedGrotesk-Variable.ttf',variable:true,wght:[400,900]},
  {family:'Schibsted Grotesk',style:'Italic',postscript:'SchibstedGrotesk-Italic',sha:'b49fedb6f3a2ff9b43e13351888641505dc8e5f300941e597eecbc3f52ba357b',sha1:'686be2077cdd0679fe453757b0894ba5ccbcd844',file:'schibstedgrotesk/SchibstedGrotesk-Italic.ttf',variable:true,wght:[400,900]},
  {family:'Cinzel',style:'Regular',postscript:'Cinzel-Regular',sha:'f4d83d34d1f6c741193e4acf4b3dff9531e5a67b6aa65228d00a7db72a4e0f34',sha1:'060d1bc090cb2b06eaddaf89e4b55759ec99ac3c',file:'cinzel/Cinzel-Variable.ttf',variable:true,wght:[400,900]},
  {family:'Lato',style:'Light',postscript:'Lato-Light',sha:'cf2a774503baf418d584f49967bd160e1e03f087c13b25602f28024ec7788f08',sha1:'777eec52845c728c2ad519a7fb4a0612a248451b',file:'lato/Lato-Light.ttf'},
  {family:'Lato',style:'Regular',postscript:'Lato-Regular',sha:'d636e4683231f931eda222d588e944d082bfd3bdba02f928bee461c0f185b251',sha1:'29eb192629b0bbb41a7b7f49ab2aec82d4261921',file:'lato/Lato-Regular.ttf'},
  {family:'Lato',style:'Bold',postscript:'Lato-Bold',sha:'8a0aace75d33794eece4b28187bfc1df0bbd2888b5d8a56e01788c8d65d16be1',sha1:'a3a53a436baaf6dc2e7a05f05866a761c214692b',file:'lato/Lato-Bold.ttf'},
  {family:'Lato',style:'Italic',postscript:'Lato-Italic',sha:'e399c44efe1387100531d26c7e4800c5d12251b890d6654a3098c7c679cb1786',sha1:'5fab64c8752be020a42f18b74690b76356073fed',file:'lato/Lato-Italic.ttf'},
  {family:'Lato',style:'Bold Italic',postscript:'Lato-BoldItalic',sha:'62c1b7f0d2e74b45960154c3520efc337b553db0961bfdc950d5618334596cc8',sha1:'700d092c29a0b677abbfde8b73d81506147cfdfd',file:'lato/Lato-BoldItalic.ttf'},
  {family:'Rubik',style:'Regular',postscript:'Rubik-Light',sha:'1b3a7437ba2af80e465e773ed60c5036d1ba6ace492d89046dbcf18fb31e4e88',sha1:'3b7d0fe762b8d409f8c3b8dd48d35ef2e9a0b8ff',file:'rubik/Rubik-Variable.ttf',variable:true,wght:[300,900]},
  {family:'Rubik',style:'Italic',postscript:'Rubik-LightItalic',sha:'08c6c4018a5ada8b517407b46897e46cf6ebb106853fbd3e89addb51d3b59c62',sha1:'74e646840b79c3360750bc44ce01f0ae8f13cf3b',file:'rubik/Rubik-Italic.ttf',variable:true,wght:[300,900]},
  {family:'Mulish',style:'Regular',postscript:'Mulish-ExtraLight',sha:'00f1105796291a2fdda117a0fc7f25d8e68f8010cdbb34a411f60b3bd57717ac',sha1:'5345ed552b99de1690864fd4e69b886d4a03ed03',file:'mulish/Mulish-Variable.ttf',variable:true,wght:[200,1000]},
  {family:'Mulish',style:'Italic',postscript:'Mulish-ExtraLightItalic',sha:'4f4d5f97b530500232d9d487101b8283840168dcfe7b8b9a285af65f0fa8aaab',sha1:'1cb3c48b64e5bec9f8a9044603608784d8a58dad',file:'mulish/Mulish-Italic.ttf',variable:true,wght:[200,1000]},
  {family:'Karla',style:'Regular',postscript:'Karla-Regular',sha:'ed3ca4cd9bdd899c543927c30bf5ff50706b24b3f2b7328e64b25f7d2a9d23dc',sha1:'d96122d6b46f29eb39527703e20a429af1b57e66',file:'karla/Karla-Variable.ttf',variable:true,wght:[200,800]},
  {family:'Karla',style:'Italic',postscript:'Karla-Italic',sha:'98c02551288197a43d9c7e62c105f4b6f283a57f0f06d623313ea32d5c701977',sha1:'a3a0e3e8f48a256ecc732d990daae88b0f4ecb36',file:'karla/Karla-Italic.ttf',variable:true,wght:[200,800]},
  {family:'Fira Sans',style:'Light',postscript:'FiraSans-Light',sha:'e2172f4a23e9be22f977c34de3897d890401bbc5e9c47df968dfa2c01fb32235',sha1:'c1abaac3d8b6a912140c636fb33756c2abfd5172',file:'firasans/FiraSans-Light.ttf'},
  {family:'Fira Sans',style:'Regular',postscript:'FiraSans-Regular',sha:'c29556a2719bf613ef3d5e070e40d903a8965d9c081beca1375dc1e6e0f93c23',sha1:'84f881473fff39fee5fec71f8896a536326c2c77',file:'firasans/FiraSans-Regular.ttf'},
  {family:'Fira Sans',style:'Medium',postscript:'FiraSans-Medium',sha:'cbc1842cbed8c1d1146ba7c9db97d8f28c9bedfd25f41c5b0e1259ca48622328',sha1:'223c7e937ac2fdaff0abdd57d814983339c0721f',file:'firasans/FiraSans-Medium.ttf'},
  {family:'Fira Sans',style:'SemiBold',postscript:'FiraSans-SemiBold',sha:'db0321f83eb3e9f527b8af384a1b3fefdc1039cf2b06fd39b3f61492bda9561c',sha1:'886adaa7b63cedbef0515ca232a86e15604ae575',file:'firasans/FiraSans-SemiBold.ttf'},
  {family:'Fira Sans',style:'Bold',postscript:'FiraSans-Bold',sha:'a4d8e149ecdd4874a0726eb0af894488b3b31c423d6b0017c8f415ed1b795b45',sha1:'d667de8515d92d89f5a274472c4ba1d1003e6808',file:'firasans/FiraSans-Bold.ttf'},
  {family:'Fira Sans',style:'Italic',postscript:'FiraSans-Italic',sha:'a4204f9a8029c1c55daa5385ac95936f74abea3e232770f1fb2862a19d1dfa13',sha1:'9c4f2edccc667ffafb35c620f5d0fe0fbd599545',file:'firasans/FiraSans-Italic.ttf'},
  {family:'Fira Sans',style:'Bold Italic',postscript:'FiraSans-BoldItalic',sha:'1b96c16db9819bcaa9d588068bb397bb6e977c4874965d3d50d789a1943757eb',sha1:'96b57b33987a3ec23924b49eeede9b909d2fd2e2',file:'firasans/FiraSans-BoldItalic.ttf'},
  {family:'Source Code Pro',style:'Regular',postscript:'SourceCodePro-ExtraLight',sha:'b400fc584e10aff25d0e775ce181b4fc1c5ea1b5dc37b81aeb2084375b945790',sha1:'e75c8953e11133730fe2c1ef9314465031f95f91',file:'sourcecodepro/SourceCodePro-Variable.ttf',variable:true,wght:[200,900]},
  {family:'Source Code Pro',style:'Italic',postscript:'SourceCodePro-ExtraLightItalic',sha:'6db77d25aa7b30eff449305b5c998e475694c74d398421127ea5a60f536413cd',sha1:'cda0341eecae0f881380870d15303aedb4f3bbed',file:'sourcecodepro/SourceCodePro-Italic.ttf',variable:true,wght:[200,900]},
  {family:'Space Grotesk',style:'Regular',postscript:'SpaceGrotesk-Light',sha:'acad6de1fc93436f5c0f1f4137751ef04f1aea3063e7036535970ffcfbd79f72',sha1:'dc03dcd18b41fb1d43c192aaa8519b0a33cde8b6',file:'spacegrotesk/SpaceGrotesk-Variable.ttf',variable:true,wght:[300,700]},
  {family:'Outfit',style:'Regular',postscript:'Outfit-Thin',sha:'fc7287273e66929776e2ba54f144fe699080bec29f61bf649d70d871468aeade',sha1:'79d17fecaebca7d8229cbbeb3796859fcbcfdbd4',file:'outfit/Outfit-Variable.ttf',variable:true,wght:[100,900]},
  {family:'Figtree',style:'Regular',postscript:'Figtree-Light',sha:'26ad3db9b31ff7dde67a91ff515d022d2f495cd506590699cf264f0bfe6fb714',sha1:'a24b4898bc43ce9be6d82e15f713891e29f29e7a',file:'figtree/Figtree-Variable.ttf',variable:true,wght:[300,900]},
  {family:'Figtree',style:'Italic',postscript:'Figtree-LightItalic',sha:'94dec1f18b9275d69e8b4a91b6514bdc18199048347e1c36e1285b11b0b87653',sha1:'6dafe0c229dbaa786e87f2783fa45d872f014146',file:'figtree/Figtree-Italic.ttf',variable:true,wght:[300,900]},
  {family:'Sora',style:'Regular',postscript:'Sora-Regular',sha:'84ff7096ae3ec6c8be47d906d1a0ba4de7f2ce78c615275c77301964a316e16c',sha1:'dbee2c4c57653c69a492a073f526b78deef7717a',file:'sora/Sora-Variable.ttf',variable:true,wght:[100,800]},
  {family:'Lexend',style:'Regular',postscript:'Lexend-Regular',sha:'3add53e641fbc81da64da4bb254285e2831b52b029527bc0714e2b9610832ee6',sha1:'2dce6e8f7f6bbe0d481e89995b7db53a8dc8d77a',file:'lexend/Lexend-Variable.ttf',variable:true,wght:[100,900]},
  {family:'Archivo',style:'Regular',postscript:'Archivo-SemiBold',sha:'0e094a7d3c7c4c25cf1310c4b30014f1dae9332220b1c2c88f4fa996f0b05053',sha1:'7b9deb8883fbf04a3a623094affd293bdae5a0fe',file:'archivo/Archivo-Variable.ttf',variable:true,wght:[100,900]},
  {family:'Archivo',style:'Italic',postscript:'Archivo-SemiBoldItalic',sha:'305d13b4eb80e62f7d517f78d7c045250d977552a420f2dbed906f314e761305',sha1:'1ba3a92a74779a7f1008453641f7176c485edaab',file:'archivo/Archivo-Italic.ttf',variable:true,wght:[100,900]},
  {family:'Public Sans',style:'Regular',postscript:'PublicSans-Thin',sha:'d75a7dc1a27eb9e336d5b33f55489d2ecb5621bf694d5c43b2415bce2ca830a8',sha1:'cd9e3f5b16ffc28ef785ede936fa6acc3f1a1393',file:'publicsans/PublicSans-Variable.ttf',variable:true,wght:[100,900]},
  {family:'Public Sans',style:'Italic',postscript:'PublicSans-ThinItalic',sha:'6ce292b05aa8c66bc644bedff834b4d0ddee9af75c55f98dcb28faa32a81056f',sha1:'6718770cf06fea18ab8ac9ef3df194b49bcae932',file:'publicsans/PublicSans-Italic.ttf',variable:true,wght:[100,900]},
  {family:'PT Sans',style:'Regular',postscript:'PTSans-Regular',sha:'9cc831490532009bae2b3ce0d39c62adfc889060beb421593bfd9d2396d0f10a',sha1:'5654d490b5ed8cfdf865eea9c59ba5ef15e5f9ce',file:'ptsans/PTSans-Regular.ttf'},
  {family:'PT Sans',style:'Bold',postscript:'PTSans-Bold',sha:'3128bd5ecf01816e59a23d54c57a7a6b14615b07db53ff277c77376010265b05',sha1:'3190011addbaa6f881fe987a5edab7b423c7a6ff',file:'ptsans/PTSans-Bold.ttf'},
  {family:'PT Sans',style:'Italic',postscript:'PTSans-Italic',sha:'5a90fe2d0cd798700935240580bdcc12c0ffc9102c0c7163b3418e13bc21debd',sha1:'697b17dd18c33aac07e8d56426367fa1a0c7a467',file:'ptsans/PTSans-Italic.ttf'},
  {family:'PT Sans',style:'Bold Italic',postscript:'PTSans-BoldItalic',sha:'81ac221cdd02bccfa679c74adb122478e9d092e65a722e31ca11469961483785',sha1:'cd69d1075252eeec8546f29e42718f3a2099783f',file:'ptsans/PTSans-BoldItalic.ttf'},
  {family:'PT Serif',style:'Regular',postscript:'PTSerif-Regular',sha:'a4951fade06ff8f09b7673aa81ffb65a8cd409e24d3289a6dc670bc4dda2557a',sha1:'cc4709ae0d3195bc76b84d2fc0619fbf5bc8872f',file:'ptserif/PTSerif-Regular.ttf'},
  {family:'PT Serif',style:'Bold',postscript:'PTSerif-Bold',sha:'038ba7336bd7ea14f12ad155bed51a4345cac5153275d521dec3ba04021c526e',sha1:'4bd156af504ac636c09ef6ca5a10dc7fa0d272ec',file:'ptserif/PTSerif-Bold.ttf'},
  {family:'PT Serif',style:'Italic',postscript:'PTSerif-Italic',sha:'f57e95ff9dc85691a3b2e193f2028db36f6663939a46c0fc4f286d618b80b7ce',sha1:'c827b6d812498640e85eff92e0cb883aceed65ad',file:'ptserif/PTSerif-Italic.ttf'},
  {family:'PT Serif',style:'Bold Italic',postscript:'PTSerif-BoldItalic',sha:'f003788ba08981eb0988b3557a6f224a53dab49c20e283e8b74d5af3c466f8be',sha1:'069cd7532c83168fdd74024db4c663713c7a424c',file:'ptserif/PTSerif-BoldItalic.ttf'},
  {family:'Arimo',style:'Regular',postscript:'Arimo-Regular',sha:'e43898b143ec826ac8cb4034816458a7047fbe0836558de2a1f8c6223ae3e0ca',sha1:'c5c2003317f40e7ed4398c28f9432e09e647bbf7',file:'arimo/Arimo-Variable.ttf',variable:true,wght:[400,700]},
  {family:'Arimo',style:'Italic',postscript:'Arimo-Italic',sha:'a80fc54fd0233c1dfe298577c4d00f5ae81d5bb83510975e473c47e699b7f4ed',sha1:'6da1081c0563caa34f045ce39228c55919b58bf8',file:'arimo/Arimo-Italic.ttf',variable:true,wght:[400,700]},
  {family:'Cousine',style:'Regular',postscript:'Cousine-Regular',sha:'1da22250675fc4c42fcf3a9736c44bc0570516105331443b663fd5cfbd1412fe',sha1:'bfdd56f41ccb5da14b6412a71a143623c82758c6',file:'cousine/Cousine-Regular.ttf'},
  {family:'Cousine',style:'Bold',postscript:'Cousine-Bold',sha:'17c8a7245156d2253531c9e529474937b09d9f641c5ae7695c5e33f22822eef4',sha1:'0f10780992cee45eb4ff84c66748edc2ef155286',file:'cousine/Cousine-Bold.ttf'},
  {family:'Cousine',style:'Italic',postscript:'Cousine-Italic',sha:'ea2a76ae3d0ece9cd59f0d30fdc08dd70e8f5f457beee5b0852a7b50c2286c7c',sha1:'b4117df69d37a97c0405186fa3380e45a631f313',file:'cousine/Cousine-Italic.ttf'},
  {family:'Cousine',style:'Bold Italic',postscript:'Cousine-BoldItalic',sha:'848e858726fee0ae27b754e4cd6a2755209bf1428a8c91f747696d58c33906c3',sha1:'383c006ed3ff242de3f482188d22e19dc620c13c',file:'cousine/Cousine-BoldItalic.ttf'},
  {family:'Bebas Neue',style:'Regular',postscript:'BebasNeue-Regular',sha:'08e4623805102d819f58601e46e345648846075e363b2ceb23313c2d1c83ec73',sha1:'76057d206a498d40aa4779d0d5a382ad7554dd80',file:'bebasneue/BebasNeue-Regular.ttf'},
  {family:'DM Mono',style:'Light',postscript:'DMMono-Light',sha:'c7b3645dc8d28237317b4d017bc47b9ff09a7660758122dacb694a5a82552c24',sha1:'6627653b37e507f60694c322ea636981d39ad4c3',file:'dmmono/DMMono-Light.ttf'},
  {family:'DM Mono',style:'Regular',postscript:'DMMono-Regular',sha:'55b4c98f123daebb3ed27947ba47b2af00554fc6284d639a540bcef5e6258ad2',sha1:'bd7647d9b9e1085e8b875b84081fa1522c5c865a',file:'dmmono/DMMono-Regular.ttf'},
  {family:'DM Mono',style:'Medium',postscript:'DMMono-Medium',sha:'fd327daf461db87b44a87def475d251bf03b997f7c07d9680592d75dbbfaad0b',sha1:'a4cb0ea1d3f8cefac2538bc03652d8bf478681f4',file:'dmmono/DMMono-Medium.ttf'},
  {family:'DM Mono',style:'Italic',postscript:'DMMono-Italic',sha:'32b5bad9cbce64eac6d05c8abbeb619317f7e4cb354e1c33db761adbfaae1b16',sha1:'58b90e5120fa43d129b5afb7258fe99aa16d91e0',file:'dmmono/DMMono-Italic.ttf'},
  {family:'Noto Sans',style:'Regular',postscript:'NotoSans-Regular',sha:'bfb7bb691513f12e734dc346c03a03f784912432d7e3fa8e56efcf906fe86b3d',sha1:'e1487b2a5a5bc85de552d839e069ddb5fba43b21',file:'notosans/NotoSans-Variable.ttf',variable:true,wght:[100,900]},
  {family:'Noto Serif',style:'Regular',postscript:'NotoSerif-Regular',sha:'4d8e6761424656867019081a1a01336f3cb086982682698714054fc33f782713',sha1:'35f023a37f126313403845ac2a8a733baac79f8c',file:'notoserif/NotoSerif-Variable.ttf',variable:true,wght:[100,900]},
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
/** The kernel rejects a document font file above 20 MiB. Bundled regional
 * Noto Sans CJK faces are 9.6–11.9 MiB, so they use this bounded transfer
 * instead of the 2 MiB Latin-face budget. */
const MAX_CJK_ASSET_BYTES=resourceLimits().maxDocumentFontBytes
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
  ['schibstedgrotesk', 'Schibsted Grotesk'],
  ['plusjakartasans', 'Plus Jakarta Sans'],
  ['playfairdisplay', 'Playfair Display'],
  ['sourcecodepro', 'Source Code Pro'],
  ['jetbrainsmono', 'JetBrains Mono'],
  ['sourcesanspro', 'Source Sans 3'],
  ['ibmplexserif', 'IBM Plex Serif'],
  ['spacegrotesk', 'Space Grotesk'],
  ['sourcesans3', 'Source Sans 3'],
  ['ibmplexsans', 'IBM Plex Sans'],
  ['dejavuserif', 'DejaVu Serif'],
  ['dejavusans', 'DejaVu Sans'],
  ['robotomono', 'Roboto Mono'],
  ['publicsans', 'Public Sans'],
  ['montserrat', 'Montserrat'],
  ['bebasneue', 'Bebas Neue'],
  ['notoserif', 'Noto Serif'],
  ['opensans', 'Open Sans'],
  ['worksans', 'Work Sans'],
  ['firasans', 'Fira Sans'],
  ['notosans', 'Noto Sans'],
  ['poppins', 'Poppins'],
  ['abeezee', 'ABeeZee'],
  ['manrope', 'Manrope'],
  ['raleway', 'Raleway'],
  ['figtree', 'Figtree'],
  ['archivo', 'Archivo'],
  ['ptserif', 'PT Serif'],
  ['cousine', 'Cousine'],
  ['dmsans', 'DM Sans'],
  ['dmmono', 'DM Mono'],
  ['roboto', 'Roboto'],
  ['nunito', 'Nunito'],
  ['oswald', 'Oswald'],
  ['barlow', 'Barlow'],
  ['cinzel', 'Cinzel'],
  ['mulish', 'Mulish'],
  ['outfit', 'Outfit'],
  ['lexend', 'Lexend'],
  ['ptsans', 'PT Sans'],
  ['inter', 'Inter'],
  ['rubik', 'Rubik'],
  ['karla', 'Karla'],
  ['arimo', 'Arimo'],
  ['lora', 'Lora'],
  ['lato', 'Lato'],
  ['sora', 'Sora'],
]
function askStyleTail(name: string, family: string): string {
  const compact = name.toLowerCase().replace(/[\s_-]/g, '')
  const matched = BUNDLED_FAMILY_PREFIXES.find(([prefix, target]) => target === family && compact.startsWith(prefix))
  const rawTail = matched
    ? compact.slice(matched[0].length)
    : (() => {
        const familyCompact = family.toLowerCase().replace(/[\s_-]/g, '')
        return compact.startsWith(familyCompact) ? compact.slice(familyCompact.length) : name.slice(family.length).trim()
      })()
  return rawTail.replace(/^\d+pt/, '')
}
function nearestBundled(name: string): Face | undefined {
  const compact = name.toLowerCase().replace(/[\s_-]/g, '')
  const matched = BUNDLED_FAMILY_PREFIXES.find(([prefix]) => compact.startsWith(prefix))
  if (!matched) return
  const [prefix, family] = matched
  const tail = compact.slice(prefix.length).replace(/^\d+pt/, '')
  const parsedTail = tail && tail !== 'variable' ? parseFontStyle(tail) : { italic: false, stretch: 'normal' as const }
  if (tail && tail !== 'variable' && (!recognizedFontStyle(tail) || parsedTail.stretch !== 'normal')) return
  const italic = parsedTail.italic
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
  const weight = tail.includes('semibold') || tail.includes('demibold') ? 'SemiBold'
    : tail.includes('medium') ? 'Medium'
    : tail.includes('bold') || tail.includes('black') || tail.includes('heavy') ? 'Bold'
    : tail.includes('light') || tail.includes('thin') || tail.includes('hairline') ? 'Light'
    : 'Regular'
  const staticStyle = (w: string, ita: boolean) => (!ita ? w : w === 'Regular' ? 'Italic' : `${w} Italic`)
  const findStatic = (w: string, ita: boolean) =>
    bundledImportFonts.find(face => face.family === family && face.style === staticStyle(w, ita))
  const exact = findStatic(weight, italic)
  if (exact) return exact
  if (italic) {
    if (weight === 'SemiBold' || weight === 'Bold') return findStatic('Bold', true) ?? findStatic('Regular', true)
    if (weight === 'Light' || weight === 'Medium') return findStatic('Regular', true)
    return undefined
  }
  if (weight === 'Light' || weight === 'Medium') return findStatic('Regular', false)
  if (weight === 'SemiBold') return findStatic('Bold', false) ?? findStatic('Regular', false)
  if (weight === 'Bold') return findStatic('Medium', false) ?? findStatic('Regular', false)
  return undefined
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

async function readBundledFont(face:Face, maxBytes=MAX_ASSET_BYTES):Promise<Uint8Array>{
  // Worker scripts live in src/ during development and assets/ in a build.
  // Their sibling fonts/ directory retains the application's deployment base.
  // Node tests read the same files from public/fonts when that fetch has no origin.
  try {
    const response=await fetch(new URL(`../fonts/${fontRelative(face)}?v=${face.sha}`,self.location.href),{cache:'force-cache'})
    if(response.ok&&response.body){
      const reader=response.body.getReader(),parts:Uint8Array[]=[];let length=0
      try{
        while(true){const {value,done}=await reader.read();if(done)break
          length+=value.byteLength;if(length>maxBytes){await reader.cancel();throw Error('Bundled font exceeds its bounded asset size')}
          parts.push(value)
        }
      }finally{reader.releaseLock()}
      const bytes=new Uint8Array(length);let offset=0
      for(const part of parts){bytes.set(part,offset);offset+=part.byteLength}
      return bytes
    }
  } catch { /* The public file below is the same OFL face. */ }
  // Node unit tests (without browser fetch origin) read the same OFL faces from public/fonts/.
  // Use dynamic specifiers so Vite neither glob-copies public/fonts/ nor emits browser-external warnings.
  const fsModule = 'node:fs'
  const pathModule = 'node:path'
  const urlModule = 'node:url'
  const { readFileSync } = await import(/* @vite-ignore */ fsModule)
  const { dirname, resolve } = await import(/* @vite-ignore */ pathModule)
  const { fileURLToPath } = await import(/* @vite-ignore */ urlModule)
  return new Uint8Array(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../public/fonts', fontRelative(face))))
}

const MAX_VERIFIED_BUNDLED_FONTS = 24
const verifiedBundledFontCache = new Map<string, Readonly<FontResource>>()
const inFlightBundledFontLoads = new Map<string, Promise<Readonly<FontResource>>>()

export function clearVerifiedBundledFontCache(): void {
  verifiedBundledFontCache.clear()
}

export function peekVerifiedBundledFont(id: string): FontResource | undefined {
  const face = selectableFaces.get(id)
  if (!face) return undefined
  const cached = verifiedBundledFontCache.get(bundledFontCacheKey(face))
  return cached ? { ...cached } : undefined
}

function rememberVerifiedBundledFont(key: string, resource: Readonly<FontResource>): void {
  if (verifiedBundledFontCache.has(key)) verifiedBundledFontCache.delete(key)
  else if (verifiedBundledFontCache.size >= MAX_VERIFIED_BUNDLED_FONTS) {
    const oldest = verifiedBundledFontCache.keys().next().value
    if (oldest !== undefined) verifiedBundledFontCache.delete(oldest)
  }
  verifiedBundledFontCache.set(key, resource)
}

function bundledFontCacheKey(face: Face, hash = face.sha): string {
  return `${hash}\0${face.family}\0${face.style}\0${face.postscript}\0${face.file ?? ''}`
}

async function verifyBundledFont(face: Face, bytes: Uint8Array, maxBytes=MAX_ASSET_BYTES): Promise<FontResource> {
  if (bytes.byteLength > maxBytes) throw new Error('内置字体资源超过大小限制')
  const hash = sha256Hex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
  if (hash !== face.sha) throw new Error(`内置字体 ${face.family} ${face.style} 的文件校验不匹配`)
  const cacheKey = bundledFontCacheKey(face, hash)
  const cached = verifiedBundledFontCache.get(cacheKey)
  if (cached) {
    rememberVerifiedBundledFont(cacheKey, cached)
    return { ...cached }
  }
  const faces = JSON.parse(font_faces_json(bytes)) as {
    family: string; typographicFamily?: string; postscript: string; index: number
  }[]
  const [actual] = faces
  const family = `${face.family} ${face.style}`
  if (faces.length !== 1 || (![face.family, family].includes(actual.family) && actual.typographicFamily !== face.family) ||
      actual.postscript !== face.postscript || actual.index !== 0)
    throw new Error(`内置字体 ${family} 的字形标识不匹配`)
  const verified = Object.freeze({ family, postscript: face.postscript, index: 0, data: encodeBase64(bytes) })
  rememberVerifiedBundledFont(cacheKey, verified)
  return { ...verified }
}

async function loadBundledFaceBytes(face: Face): Promise<Readonly<FontResource>> {
  await initializeKernelModule()
  const bytes = typeof document === 'undefined'
    ? await readBundledFont(face)
    : await readKernelAsset(`/fonts/${fontRelative(face)}`, MAX_ASSET_BYTES, AbortSignal.timeout(30_000))
  return verifyBundledFont(face, bytes)
}

/** UI selection and imported font digests use the same verified file bytes. */
export async function loadBundledTypeface(id: string, signal: AbortSignal): Promise<FontResource> {
  const face = selectableFaces.get(id)
  if (!face) throw new Error('内置字体不存在，请重新选择')
  signal.throwIfAborted()
  const cacheKey = bundledFontCacheKey(face)
  const cached = verifiedBundledFontCache.get(cacheKey)
  if (cached) return { ...cached }
  let pending = inFlightBundledFontLoads.get(cacheKey)
  if (!pending) {
    pending = loadBundledFaceBytes(face).finally(() => {
      inFlightBundledFontLoads.delete(cacheKey)
    })
    inFlightBundledFontLoads.set(cacheKey, pending)
  }
  const resolved = await new Promise<Readonly<FontResource>>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    if (signal.aborted) { onAbort(); return }
    signal.addEventListener('abort', onAbort, { once: true })
    pending!.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value) },
      error => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
  return { ...resolved }
}

/** True when `id` names one of the bundled regional Noto Sans CJK faces.
 * These faces stay out of `bundledImportFonts`: their 9.6–11.9 MiB payload
 * must never be attached to a document implicitly by the import matcher. */
export function isBundledCjkTypeface(id: string): boolean {
  return bundledCjkFaceById(id) !== undefined
}

/** Load one bundled regional CJK face as a document font resource. The face is
 * verified by SHA-256 and by the kernel name table, exactly like the Latin
 * bundled faces; the caller decides whether the document budget admits it. */
export async function loadBundledCjkTypeface(id: string, signal: AbortSignal): Promise<FontResource> {
  const face: BundledCjkFace | undefined = bundledCjkFaceById(id)
  if (!face) throw new Error('内置 CJK 字体不存在，请重新选择')
  await initializeKernelModule()
  signal.throwIfAborted()
  const bytes = typeof document === 'undefined'
    ? await readBundledFont(face, MAX_CJK_ASSET_BYTES)
    : await readKernelAsset(`/fonts/${face.file}`, MAX_CJK_ASSET_BYTES, signal)
  return verifyBundledFont(face, bytes, MAX_CJK_ASSET_BYTES)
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
    const parsedAsk = parseFontStyle(askStyleTail(ask.name, face.family))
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

// A Sketch label remeasured with a Latin-only bundled face can carry a
// fractional fallback advance in the FIG box. Figma uses a full em per Han
// ideograph and rounds the single line box up. Never reflow authored FIG
// boxes, mixed runs, wrapped labels, or an unmatched resource.
function fitFallbackHanLabels(doc: DesignDocument, sketch = false) {
  const sources = doc.designSystem?.sketchContainers?.textSourceLayouts as
    Record<string, { width: number; height: number; signature: { text: string; fontSize: number }; frame?: object }> | undefined
  const latin = new Map(bundledImportFonts.filter(face => face.family === 'Barlow').map(face => [fontId(face), face.style]))
  for (const n of Object.values(doc.nodes)) {
    const s = n.textStyle, limits = n.sizing
    if (n.kind !== 'text' || n.textPath || n.instanceOrigin || !s || !latin.has(s.fontId) ||
        !doc.fonts?.[s.fontId] || s.lineBoxBaseline !== 'sketch-font-leading' ||
        limits?.width !== 'hug' || limits.height !== 'hug' || s.wrap || s.letterSpacing ||
        s.paragraphIndent || s.fallbacks.length || s.writingMode === 'vertical' ||
        !s.lineHeightPixels || !/^[\u4e00-\u9fff]+$/u.test(n.text)) continue
    const runs = n.textRuns ?? []
    if (runs.length !== 1 || runs[0].start !== 0 || runs[0].end !== n.text.length ||
        (runs[0].fontId ?? s.fontId) !== s.fontId || (runs[0].fontSize ?? n.fontSize) !== n.fontSize ||
        runs[0].lineHeight || runs[0].letterSpacing || runs[0].baselineOffset || runs[0].paragraph?.indent) continue
    const width = Math.ceil(n.fontSize * n.text.length), height = Math.ceil(s.lineHeightPixels)
    if (width < limits.minWidth || width > limits.maxWidth || height < limits.minHeight || height > limits.maxHeight) continue
    // Barlow supplies no Han ink. Center the fallback on the same pixel
    // line as FIG, including on reopen of an already fitted label.
    // Sketch may encode Medium only in the static Latin face name. Han
    // comes from the variable fallback, which needs the numeric weight.
    const run = runs[0]
    const medium = latin.get(s.fontId) === 'Medium' && s.weight === 400 && run.weight == null &&
      !s.italic && !run.italic && !s.variations?.length && !run.variations?.length
    const style = { ...s, weight: medium ? 500 : s.weight, lineBoxBaseline: 'figma-pixel-leading' as const }
    if (sketch) {
      const source = sources?.[n.id]
      // Matching the local Latin face invalidates Sketch's original layout
      // signature. Keep only an authored full-em, single-line box. Retain
      // the original frame for an unedited Sketch round trip.
      if (!sources || !source?.frame || source.width !== n.width || source.height !== n.height ||
          source.signature?.text !== n.text || source.signature.fontSize !== n.fontSize ||
          n.width !== width || Math.abs(n.height - s.lineHeightPixels) >= 1) continue
      const signature = structuredClone({ text: n.text, fontSize: n.fontSize, textStyle: style, textRuns: runs, sizing: limits })
      sources[n.id] = { ...source, height, signature }
    } else if ((n.width !== width || n.height !== height) &&
        (Math.abs(s.lineHeightPixels - n.height) > 1e-4 || Number.isInteger(n.width))) continue
    n.textStyle = style
    n.width = width
    n.height = height
  }
}

export async function applyBundledSketchFonts(doc: DesignDocument) {
  const fonts = await matchBundledImportFonts(doc)
  if (fonts.changed) fitFallbackHanLabels(doc, true)
}

// A fixed, vertically centered FIG caption can have a line taller than
// its box. With the bundled face, center the explicit line rather than
// applying the old Sketch ascender. Leave authored metrics and runs alone.
function matchPortableCaptions(doc: DesignDocument) {
  let changed = false
  for (const [id, face] of Object.entries(doc.designSystem?.fontSources ?? {})) {
    const regular = face.style === 'Noto Sans SC Regular'
    const numeric = face.style === 'Inter-Regular'
    if ((!regular && !numeric) || face.digest || face.resolved?.length ||
        Object.keys(face.runDigests ?? {}).length ||
        Object.values(face.runs ?? {}).some(name => name !== face.style)) continue
    const n = doc.nodes[id], s = n?.textStyle, run = n?.textRuns?.[0]
    if (n?.kind !== 'text' || n.textPath || n.instanceOrigin || n.sizing || !s ||
        (regular ? s.fontId !== 'default' : doc.fonts?.[s.fontId]?.postscript !== face.style) ||
        s.lineBoxBaseline !== 'sketch-font-leading' || s.weight !== 400 || s.italic || s.variations?.length ||
        !s.wrap || s.verticalAlign !== 'center' || s.writingMode === 'vertical' || s.fallbacks.length ||
        !s.lineHeightPixels || n.height >= s.lineHeightPixels || s.paragraphIndent || s.letterSpacing ||
        !(regular ? /^(?:[\u4e00-\u9fff]+|[A-Za-z]+)$/u : /^\d+(?:[.,]\d+)?[°%]?$/u).test(n.text) ||
        !run || n.textRuns?.length !== 1 || run.start !== 0 || run.end !== n.text.length ||
        (run.fontId ?? s.fontId) !== s.fontId || (run.fontSize ?? n.fontSize) !== n.fontSize ||
        run.italic || run.weight != null || run.variations?.length || run.baselineOffset || run.lineHeight ||
        run.letterSpacing || !run.paragraph || run.paragraph.indent ||
        run.paragraph.minimumLineHeight !== run.paragraph.maximumLineHeight ||
        Math.abs(run.paragraph.minimumLineHeight - s.lineHeightPixels) > 1e-4) continue
    n.textStyle = { ...s, lineBoxBaseline: 'figma-pixel-leading' }
    changed = true
  }
  return changed
}

// A portable FIG copy can retain the old Sketch weight and paragraph
// alongside a new, explicit Black face. Match the built-in variable font
// without embedding it or letting the platform pick an unrelated fallback.
function matchPortableHeadings(doc: DesignDocument) {
  let changed = false
  for (const [id, face] of Object.entries(doc.designSystem?.fontSources ?? {})) {
    if (face.style !== 'Noto Sans SC Black' || face.digest || face.resolved?.length ||
        Object.keys(face.runDigests ?? {}).length ||
        Object.values(face.runs ?? {}).some(name => name !== face.style)) continue
    const n = doc.nodes[id], s = n?.textStyle, run = n?.textRuns?.[0]
    if (n?.kind !== 'text' || n.textPath || n.instanceOrigin || s?.fontId !== 'default' ||
        (s.lineBoxBaseline !== 'sketch-fixed-advance' && !(s.lineBoxBaseline === 'figma-pixel-leading' && s.weight === 900)) ||
        !s.lineHeightPixels || s.fallbacks.length ||
        s.italic || s.variations?.length || (s.weight !== 400 && s.weight !== 900) ||
        s.writingMode === 'vertical' || Math.ceil(s.lineHeightPixels) !== n.height ||
        !/^(?:[\u4e00-\u9fff]+|[0-9][0-9,]*)$/u.test(n.text) ||
        !run || n.textRuns?.length !== 1 || run.start !== 0 || run.end !== n.text.length ||
        (run.fontId ?? s.fontId) !== s.fontId || (run.fontSize ?? n.fontSize) !== n.fontSize ||
        run.italic || run.weight != null || run.variations?.length || run.baselineOffset || run.lineHeight ||
        !run.paragraph || run.paragraph.minimumLineHeight !== run.paragraph.maximumLineHeight ||
        Math.abs(run.paragraph.minimumLineHeight - s.lineHeightPixels) > 1e-4) continue
    n.textStyle = { ...s, weight: 900, lineBoxBaseline: 'figma-pixel-leading' }
    face.resolved = [face.style]
    changed = true
  }
  return changed
}

/** Shared post-import FIG font matching & warning finalization used by both
 * file import (`import-worker.ts`) and clipboard Figma paste (`editor-commands.ts`). */
export async function applyBundledFigFonts<T extends { document: DesignDocument; warnings: string[]; droppedOccurrences?: number }>(
  fig: T,
  instanceTextLayouts: readonly FigInstanceTextLayout[] | undefined,
  retainTextBoxes: (document: DesignDocument) => void,
): Promise<T> {
  const headings = matchPortableHeadings(fig.document)
  const fonts = await matchBundledImportFonts(fig.document, undefined, instanceTextLayouts)
  const captions = matchPortableCaptions(fig.document)
  if (fonts.changed || headings || captions) {
    fitFallbackHanLabels(fig.document)
    retainTextBoxes(fig.document)
  }
  const warnings = retainedFontWarnings(fig.warnings, fonts)
  for (const item of fonts.digestMismatches) {
    const message = fontDigestDiagnostic(item.name, item.digest)
    if (!warnings.includes(message)) warnings.push(message)
  }
  for (const item of fonts.substitutions) {
    const message = `字体 ${item.from} 没有同名文件，已用 ${item.face} 显示`
    if (!warnings.includes(message)) warnings.push(message)
  }
  for (const name of fonts.missing) {
    if (fonts.digestMismatches.some(item => item.name === name)) continue
    const specific = abeezeeLineBreakDiagnostic(name)
    const link = fontDownloadFor(name)
    const message = specific ?? (link
      ? `字体 ${name} 未捆绑。许可 ${link.license}，下载：${link.url}`
      : `字体 ${name} 未捆绑，文字已保留，显示用当前回退。`)
    if (!warnings.includes(message)) warnings.push(message)
  }
  const report = finalizeFigWarnings(warnings, fig.droppedOccurrences ?? 0)
  fig.warnings = report.warnings
  if (report.droppedOccurrences) fig.droppedOccurrences = report.droppedOccurrences
  else delete fig.droppedOccurrences
  return fig
}
