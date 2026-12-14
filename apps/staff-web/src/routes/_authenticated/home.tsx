import { createFileRoute } from '@tanstack/react-router'
import { HomeRedirect } from '@staff-web/features/admin-console/components/HomeRedirect'

/** `/home`: opens the first page the signed-in role can reach. */
export const Route = createFileRoute('/_authenticated/home')({
  component: HomeRedirect,
})
