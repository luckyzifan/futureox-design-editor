import { AppSelect } from './AppSelect'
import type { PrototypeAction, PrototypeScrollAlign } from './prototype'

export function PrototypeScrollAlignment({ action, en, disabled, onChange }: {
  action: PrototypeAction
  en: boolean
  disabled?: boolean
  onChange: (edit: (draft: PrototypeAction) => void) => void
}) {
  return <>{(['alignX', 'alignY'] as const).map(key => {
    const axis = key === 'alignX' ? 'X' : 'Y'
    const horizontal = key === 'alignX'
    return <label key={key} className="prototype-inline-field">
      <span>{en ? `Align ${axis}` : `对齐 ${axis}`}</span>
      <AppSelect<PrototypeScrollAlign>
        ariaLabel={en ? `Scroll alignment ${axis}` : `滚动对齐 ${axis}`}
        disabled={disabled}
        value={action[key] ?? 'start'}
        options={[
          { value: 'start', label: horizontal ? (en ? 'Left' : '左侧') : (en ? 'Top' : '顶部') },
          { value: 'center', label: en ? 'Center' : '居中' },
          { value: 'end', label: horizontal ? (en ? 'Right' : '右侧') : (en ? 'Bottom' : '底部') },
        ]}
        onChange={value => onChange(draft => {
          if (draft.kind !== 'scroll-to') return
          if (value === 'start') delete draft[key]
          else draft[key] = value
        })}
      />
    </label>
  })}</>
}
