import { useAppAuth } from '@staff-web/auth/AuthProvider'
import type {
  CaseStatus,
  Complaint,
  ComplaintFilters,
  ComplaintPage,
  DeliveryLogFilters,
  StaffChartsResponse,
  StaffComplaintCounts,
  StaffDeliveryLogResponse,
  StaffTemplateItemView,
  UpdateTemplatePayload,
} from './types'

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong'
}

/** `?a=1&b=2` from the filters that are set. */
function queryString(filters: object): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, String(value))
  const query = params.toString()
  return query ? `?${query}` : ''
}

export function useComplaintsApi() {
  const { fetchWithAuth } = useAppAuth()

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetchWithAuth(`/api/staff/complaints${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string | string[] } | null
      const message = Array.isArray(body?.message) ? body.message.join(', ') : body?.message
      throw new Error(message || `Request failed (${res.status})`)
    }
    return (await res.json()) as T
  }

  return {
    /** One page of the queue; `search` matches a case number or contact email. */
    list: (filters: ComplaintFilters = {}) => request<ComplaintPage>(queryString(filters)),
    get: (id: string) => request<Complaint>(`/${id}`),
    /** Cases per status over every case, for the counters. */
    getCounts: () => request<StaffComplaintCounts>('/counts'),
    getMe: () => request<{ id: string; name: string; roleCode: string; roleName: string; isSupervisor: boolean }>('/me'),
    getStaffMembers: () => request<{ id: string; name: string; roleCode: string }[]>('/staff-members'),
    /** Every staff member, for linking the person an employee complaint names. */
    getLinkableStaff: () => request<{ id: string; name: string; roleName: string }[]>('/linkable-staff'),
    linkStaff: (id: string, staffId: string | null) =>
      request<Complaint>(`/${id}/linked-staff`, { method: 'PATCH', body: JSON.stringify({ staffId }) }),
    assignOwner: (id: string, staffId: string) =>
      request<Complaint>(`/${id}/assign`, { method: 'PATCH', body: JSON.stringify({ staffId }) }),
    setStatus: (id: string, status: CaseStatus, resolutionNote?: string, duplicateOfCaseId?: string) =>
      request<Complaint>(`/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, resolutionNote, duplicateOfCaseId }) }),
    addNote: (id: string, note: string) => request<Complaint>(`/${id}/notes`, { method: 'POST', body: JSON.stringify({ note }) }),
    sendCompensation: (id: string, comp: { type: 'voucher' | 'refund'; amount: number; reason: string }) =>
      request<Complaint>(`/${id}/compensation`, { method: 'POST', body: JSON.stringify(comp) }),
    /** Sends a decision still waiting for payment to the payments team again. Never pays twice. */
    retryCompensation: (id: string) => request<Complaint>(`/${id}/compensation/retry`, { method: 'POST' }),
    /** `month` is `2026-11`; without it the numbers cover all time. */
    getCharts: (month?: string) => request<StaffChartsResponse>(month ? `/charts?${new URLSearchParams({ month })}` : '/charts'),
    getDeliveryLog: (filters: DeliveryLogFilters = {}) => request<StaffDeliveryLogResponse>(`/delivery-log${queryString(filters)}`),
    retryNotification: (id: string) =>
      request<{ id: string; status: string; error?: string | null }>(`/delivery-log/${id}/retry`, { method: 'POST' }),
    getTemplates: () => request<StaffTemplateItemView[]>('/templates'),
    updateTemplate: (code: string, payload: UpdateTemplatePayload) =>
      request<StaffTemplateItemView[]>(`/templates/${code}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
  }
}
