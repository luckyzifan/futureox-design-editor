export const variantActionLabels = {
  en: {
    parent: 'Back to Parent',
    mixed: 'Mixed',
    up: (axis: string) => `Move variant property ${axis} up`,
    down: (axis: string) => `Move variant property ${axis} down`,
    remove: (axis: string) => `Delete variant property ${axis}`,
  },
  'zh-CN': {
    parent: '返回父组件',
    mixed: '混合',
    up: (axis: string) => `上移变体属性 ${axis}`,
    down: (axis: string) => `下移变体属性 ${axis}`,
    remove: (axis: string) => `删除变体属性 ${axis}`,
  },
}
