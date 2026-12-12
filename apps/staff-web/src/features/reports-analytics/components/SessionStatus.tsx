import { Badge } from '@staff-web/components/ui/badge'
import { cn } from '@staff-web/lib/utils'

/** A small coloured dot and a word: "Completed" and "Answered" are green, "In progress" and "Unanswered" are amber. */
export function StatusBadge({ done, label }: { done: boolean; label: string }) {
  return (
    <Badge variant="outline" className="gap-1.5 font-normal text-foreground">
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', done ? 'bg-success' : 'bg-gold')} />
      {label}
    </Badge>
  )
}
