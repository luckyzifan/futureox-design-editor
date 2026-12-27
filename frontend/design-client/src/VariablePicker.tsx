import { SketchSelect } from './SketchSelect'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isPlainKey } from './modal-keyboard'

export type VariableChoice = { id: string; name: string; keywords?: string; collectionId: string; collectionName: string }

/** Searchable variable list. Arrow keys move, Enter applies, Escape cancels. */
export function VariablePicker({ variables, selectedId, searchLabel, filterLabel, allLabel, listLabel, emptyLabel, onSelect, onCancel }: {
  variables: VariableChoice[]
  selectedId?: string
  searchLabel: string
  filterLabel: string
  allLabel: string
  listLabel: string
  emptyLabel: string
  onSelect: (id: string) => void
  onCancel: () => void
}) {
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [collection, setCollection] = useState('')
  const collections = useMemo(() => {
    const names = new Map<string, string>()
    for (const variable of variables) names.set(variable.collectionId, variable.collectionName)
    return [...names]
  }, [variables])
  const matches = useMemo(() => {
    const searchNeedle = query.trim().toLocaleLowerCase()
    return variables.filter(variable =>
      (!collection || variable.collectionId === collection) &&
      (variable.name+' '+(variable.keywords??'')).toLocaleLowerCase().includes(searchNeedle)
    )
  }, [variables, collection, query])
  const [active, setActive] = useState(() => Math.max(0, variables.findIndex(variable => variable.id === selectedId)))
  const effectiveActive = matches.length ? Math.max(0, Math.min(active, matches.length - 1)) : -1
  useLayoutEffect(() => { search.current?.focus() }, [])
  const choose = (index: number) => {
    const item = matches[index]
    if (item) onSelect(item.id)
  }
  return <div className="variable-picker" onKeyDown={event => {
    if (!isPlainKey(event)) return
    if ((event.target as Element).closest('select, [role="combobox"], .app-select-menu')) return
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); onCancel(); return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); event.stopPropagation()
      if (!matches.length) return
      setActive(index => {
        const current = Math.max(0, Math.min(index, matches.length - 1))
        const next = event.key === 'ArrowDown' ? current + 1 : current - 1
        return (next + matches.length) % matches.length
      })
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation(); choose(effectiveActive)
    }
  }}>
    <input ref={search} type="search" aria-label={searchLabel} value={query}
      onChange={event => { setQuery(event.target.value); setActive(0) }} />
    <SketchSelect aria-label={filterLabel} value={collection} onChange={event => { setCollection(event.target.value); setActive(0) }}>
      <option value="">{allLabel}</option>
      {collections.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </SketchSelect>
    <div role="listbox" aria-label={listLabel}>
      {matches.map((variable, index) => <button type="button" role="option" key={variable.id}
        aria-selected={index === effectiveActive} data-active={index === effectiveActive ? 'true' : 'false'}
        data-bound={variable.id === selectedId ? 'true' : undefined} data-variable-id={variable.id}
        onMouseEnter={() => setActive(index)} onClick={() => onSelect(variable.id)}>
        {variable.collectionName} / {variable.name}
      </button>)}
      {!matches.length && <p>{emptyLabel}</p>}
    </div>
  </div>
}
