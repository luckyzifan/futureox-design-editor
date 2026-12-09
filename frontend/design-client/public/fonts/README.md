# 捆绑字体

这些文件是可再分发的开源字体，用来在 Fig / Sketch 导入后按家族名自动匹配，并在字体选择器中开箱即用。没有把商业或受限字体放进仓库。

| 家族 | 文件 | 许可 | 来源 |
| --- | --- | --- | --- |
| Poppins | `poppins/Poppins-{Regular,Medium,SemiBold,Bold}.ttf` 和对应的 Italic | OFL-1.1 | https://github.com/google/fonts/tree/main/ofl/poppins 。作者 Indian Type Foundry / Jonny Pinhorn。斜体包括 Italic、Medium Italic、SemiBold Italic、Bold Italic。Version 4 的 SHA-1 见 `bundled-import-fonts.ts`。 |
| Poppins 2.000 | `poppins/v2.000/Poppins-{Regular,Medium,Bold}.ttf` | OFL-1.1，许可文本同目录上一级 `OFL.txt` | https://github.com/google/fonts/tree/c93ee27fc0/ofl/poppins （2015-06-01）。FIG `fontDigest` 是这份文件的 SHA-1。和 Version 4 同名但字宽不同，摘要不一致时不能互相替代。清单和校验在 `v2.000/sources.json`。 |
| Inter | `inter/Inter-{Regular,Medium,SemiBold,Bold}.ttf` | OFL-1.1 | https://github.com/rsms/inter/releases/tag/v4.1 的 `extras/ttf`。斜体未打包，导入时改用同字重的正体并写明。 |
| Inter 3.19 | `inter/v3.19/Inter.ttf` | OFL-1.1，见同目录 `LICENSE.txt` | https://github.com/rsms/inter/releases/tag/v3.19 中的 `Inter Variable/Inter.ttf`。FIG 摘要匹配时使用这份可变字体，校验值见 `inter/sources.json`。 |
| ABeeZee | `abeezee/ABeeZee-{Regular,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/5bb28733cec313b63fbd415b574b5ae35c8aa8b8/ofl/abeezee |
| DejaVu Sans / Serif | `dejavu/DejaVu{Sans,Serif}.ttf` | Bitstream Vera + DejaVu 变更，见 `dejavu/COPYRIGHT.txt` | https://github.com/dejavu-fonts/dejavu-fonts/releases/tag/version_2_37 （发行版 `fonts-dejavu-core` 2.37 同一文件，校验见 `dejavu/sources.json`） |
| Roboto | `roboto/Roboto-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/roboto （可变字重 100–900，校验见 `roboto/sources.json`） |
| Open Sans | `opensans/OpenSans-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/opensans （可变字重 300–800，校验见 `opensans/sources.json`） |
| Montserrat | `montserrat/Montserrat-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/montserrat （可变字重 100–900，校验见 `montserrat/sources.json`） |
| Source Sans 3 | `sourcesans3/SourceSans3-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/sourcesans3 （可变字重 200–900，校验见 `sourcesans3/sources.json`） |
| DM Sans | `dmsans/DMSans-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/dmsans （可变字重 100–1000，校验见 `dmsans/sources.json`） |
| Plus Jakarta Sans | `plusjakartasans/PlusJakartaSans-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/plusjakartasans （可变字重 200–800，校验见 `plusjakartasans/sources.json`） |
| Nunito | `nunito/Nunito-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/nunito （可变字重 200–1000，校验见 `nunito/sources.json`） |
| Playfair Display | `playfairdisplay/PlayfairDisplay-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/playfairdisplay （可变字重 400–900，校验见 `playfairdisplay/sources.json`） |
| Lora | `lora/Lora-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/lora （可变字重 400–700，校验见 `lora/sources.json`） |
| JetBrains Mono | `jetbrainsmono/JetBrainsMono-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/jetbrainsmono （可变字重 100–800，校验见 `jetbrainsmono/sources.json`） |
| Roboto Mono | `robotomono/RobotoMono-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/robotomono （可变字重 100–700，校验见 `robotomono/sources.json`） |
| Oswald | `oswald/Oswald-Variable.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/oswald （可变字重 200–700，校验见 `oswald/sources.json`） |
| Work Sans | `worksans/WorkSans-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/worksans （可变字重 100–900，校验见 `worksans/sources.json`） |
| Manrope | `manrope/Manrope-Variable.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/manrope （可变字重 200–800，校验见 `manrope/sources.json`） |
| Raleway | `raleway/Raleway-{Variable,Italic}.ttf` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/raleway （可变字重 100–900，校验见 `raleway/sources.json`） |
| Barlow | `barlow/{Barlow-Regular.ttf, Barlow-Medium.ttf, Barlow-SemiBold.ttf, Barlow-Bold.ttf, Barlow-Italic.ttf, Barlow-MediumItalic.ttf, Barlow-SemiBoldItalic.ttf, Barlow-BoldItalic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/barlow （8 字重，校验见 `barlow/sources.json`） |
| IBM Plex Sans | `ibmplexsans/{IBMPlexSans-Variable.ttf, IBMPlexSans-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/ibmplexsans （可变字重 100–700，校验见 `ibmplexsans/sources.json`） |
| IBM Plex Serif | `ibmplexserif/{IBMPlexSerif-Light.ttf, IBMPlexSerif-Regular.ttf, IBMPlexSerif-Medium.ttf, IBMPlexSerif-SemiBold.ttf, IBMPlexSerif-Bold.ttf, IBMPlexSerif-Italic.ttf, IBMPlexSerif-BoldItalic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/ibmplexserif （7 字重，校验见 `ibmplexserif/sources.json`） |
| Schibsted Grotesk | `schibstedgrotesk/{SchibstedGrotesk-Variable.ttf, SchibstedGrotesk-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/schibstedgrotesk （可变字重 400–900，校验见 `schibstedgrotesk/sources.json`） |
| Cinzel | `cinzel/{Cinzel-Variable.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/cinzel （可变字重 400–900，校验见 `cinzel/sources.json`） |
| Lato | `lato/{Lato-Light.ttf, Lato-Regular.ttf, Lato-Bold.ttf, Lato-Italic.ttf, Lato-BoldItalic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/lato （5 字重，校验见 `lato/sources.json`） |
| Rubik | `rubik/{Rubik-Variable.ttf, Rubik-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/rubik （可变字重 300–900，校验见 `rubik/sources.json`） |
| Mulish | `mulish/{Mulish-Variable.ttf, Mulish-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/mulish （可变字重 200–1000，校验见 `mulish/sources.json`） |
| Karla | `karla/{Karla-Variable.ttf, Karla-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/karla （可变字重 200–800，校验见 `karla/sources.json`） |
| Fira Sans | `firasans/{FiraSans-Light.ttf, FiraSans-Regular.ttf, FiraSans-Medium.ttf, FiraSans-SemiBold.ttf, FiraSans-Bold.ttf, FiraSans-Italic.ttf, FiraSans-BoldItalic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/firasans （7 字重，校验见 `firasans/sources.json`） |
| Source Code Pro | `sourcecodepro/{SourceCodePro-Variable.ttf, SourceCodePro-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/sourcecodepro （可变字重 200–900，校验见 `sourcecodepro/sources.json`） |
| Space Grotesk | `spacegrotesk/{SpaceGrotesk-Variable.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/spacegrotesk （可变字重 300–700，校验见 `spacegrotesk/sources.json`） |
| Outfit | `outfit/{Outfit-Variable.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/outfit （可变字重 100–900，校验见 `outfit/sources.json`） |
| Figtree | `figtree/{Figtree-Variable.ttf, Figtree-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/figtree （可变字重 300–900，校验见 `figtree/sources.json`） |
| Sora | `sora/{Sora-Variable.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/sora （可变字重 100–800，校验见 `sora/sources.json`） |
| Lexend | `lexend/{Lexend-Variable.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/lexend （可变字重 100–900，校验见 `lexend/sources.json`） |
| Archivo | `archivo/{Archivo-Variable.ttf, Archivo-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/archivo （可变字重 100–900，校验见 `archivo/sources.json`） |
| Public Sans | `publicsans/{PublicSans-Variable.ttf, PublicSans-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/publicsans （可变字重 100–900，校验见 `publicsans/sources.json`） |
| PT Sans | `ptsans/{PTSans-Regular.ttf, PTSans-Bold.ttf, PTSans-Italic.ttf, PTSans-BoldItalic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/ptsans （4 字重，校验见 `ptsans/sources.json`） |
| PT Serif | `ptserif/{PTSerif-Regular.ttf, PTSerif-Bold.ttf, PTSerif-Italic.ttf, PTSerif-BoldItalic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/ptserif （4 字重，校验见 `ptserif/sources.json`） |
| Arimo | `arimo/{Arimo-Variable.ttf, Arimo-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/arimo （可变字重 400–700，Arial 度量兼容，校验见 `arimo/sources.json`） |
| Cousine | `cousine/{Cousine-Regular.ttf, Cousine-Bold.ttf, Cousine-Italic.ttf, Cousine-BoldItalic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/cousine （4 字重，Courier New 度量兼容，校验见 `cousine/sources.json`） |
| Bebas Neue | `bebasneue/{BebasNeue-Regular.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/bebasneue （1 字重，校验见 `bebasneue/sources.json`） |
| DM Mono | `dmmono/{DMMono-Light.ttf, DMMono-Regular.ttf, DMMono-Medium.ttf, DMMono-Italic.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/dmmono （4 字重，校验见 `dmmono/sources.json`） |
| Noto Sans | `notosans/{NotoSans-Variable.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/notosans （可变字重 100–900，校验见 `notosans/sources.json`） |
| Noto Serif | `notoserif/{NotoSerif-Variable.ttf}` | OFL-1.1 | https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/notoserif （可变字重 100–900，校验见 `notoserif/sources.json`） |
| Noto Sans SC | `NotoSansSC.ttf` | OFL-1.1 | 画布中文渲染已经使用。约 17MB，不复制进每一份导入文档。上游：https://github.com/notofonts/noto-cjk |
| Noto Sans TC | `notosanstc/NotoSansTC-Variable.ttf` | OFL-1.1，见同目录 `OFL.txt` | https://github.com/google/fonts/tree/main/ofl/notosanstc （可变字重 100–900，缺省实例为 Thin，与上游一致；校验见 `notosanstc/sources.json`）。缺繁体字体时按脚本首选，选用后才写入文档。 |
| Noto Sans HK | `notosanshk/NotoSansHK-Variable.ttf` | OFL-1.1，见同目录 `OFL.txt` | https://github.com/google/fonts/tree/main/ofl/notosanshk （可变字重 100–900；校验见 `notosanshk/sources.json`）。繁体请求的第二个候选。 |
| Noto Sans JP | `notosansjp/NotoSansJP-Variable.ttf` | OFL-1.1，见同目录 `OFL.txt` | https://github.com/google/fonts/tree/main/ofl/notosansjp （可变字重 100–900；校验见 `notosansjp/sources.json`）。缺日文字体时按脚本首选。 |
| Noto Sans KR | `notosanskr/NotoSansKR-Variable.ttf` | OFL-1.1，见同目录 `OFL.txt` | https://github.com/google/fonts/tree/main/ofl/notosanskr （可变字重 100–900；校验见 `notosanskr/sources.json`）。缺韩文字体时按脚本首选。 |

上述 51 套开源字体家族（46 套按需嵌入 + 4 套按脚本载入的区域 Noto Sans CJK + 1 套默认 CJK `Noto Sans SC`）均随包携带并经过 SHA-256 与 WASM 字体表校验。区域 CJK 字体每个约 9.6–11.9MB，只在缺字体替换或字体选择器选中时加入文档，不复制进每一份文档；文档字体总预算仍由内核的 24MB 上限约束。未随包携带的斜体或特定历史版本摘要（如 `Noto Sans Italic` 或其他上游发行版）仍会在导入提示中保留下载链接与原始字体身份，不会静默猜测替代。
