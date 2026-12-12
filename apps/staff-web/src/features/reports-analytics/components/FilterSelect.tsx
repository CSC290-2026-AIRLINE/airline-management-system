import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@staff-web/components/ui/select'

export interface FilterSelectOption {
  value: string
  label: string
}

interface FilterSelectProps {
  /** Accessible name of the dropdown. */
  label: string
  value: string
  options: FilterSelectOption[]
  onChange: (value: string) => void
}

/** A filter dropdown: the shared shadcn Select with the options the screen gives it. */
export function FilterSelect({ label, value, options, onChange }: FilterSelectProps) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="w-full sm:w-44">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
