import type { InterfaceLocale } from './interface-preference'

/** Message table for hiddenFromPublishing controls; keeps locale copy out of JSX branches. */
type PublishCopy = {
  hideFromPublishing: string
  hideStyleTitle: string
  hideStyleLabel: (name: string) => string
  hideCollectionTitle: string
  hideCollectionLabel: (name: string) => string
  hideVariableTitle: string
  hideVariableLabel: (name: string) => string
  offset: (axis: string) => string
  scrollOffset: (axis: string) => string
}

const COPY: Record<InterfaceLocale, PublishCopy> = {
  en: {
    hideFromPublishing: 'Hide from publishing',
    hideStyleTitle: 'Hide this style from published libraries',
    hideStyleLabel: name => `Hide style ${name} from publishing`,
    hideCollectionTitle: 'Hide collection from published libraries',
    hideCollectionLabel: name => `Hide collection ${name} from publishing`,
    hideVariableTitle: 'Hide this variable from published libraries',
    hideVariableLabel: name => `Hide variable ${name} from publishing`,
    offset: axis => `Offset ${axis}`,
    scrollOffset: axis => `Scroll offset ${axis}`,
  },
  'zh-CN': {
    hideFromPublishing: '发布时隐藏',
    hideStyleTitle: '在发布的组件库中隐藏此样式',
    hideStyleLabel: name => `隐藏样式 ${name} 的发布`,
    hideCollectionTitle: '在发布的组件库中隐藏此集合',
    hideCollectionLabel: name => `隐藏集合 ${name} 的发布`,
    hideVariableTitle: '在发布的组件库中隐藏此变量',
    hideVariableLabel: name => `隐藏变量 ${name} 的发布`,
    offset: axis => `偏移 ${axis}`,
    scrollOffset: axis => `滚动偏移 ${axis}`,
  },
}

export function publishingCopy(locale: InterfaceLocale): PublishCopy {
  return COPY[locale]
}
