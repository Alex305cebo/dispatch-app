'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/session'
import { updateLeadStatus } from '@/lib/leads'
import { LEAD_STATUSES, type LeadStatus } from '@/lib/leads-core'

export async function setLeadStatus(id: number, status: LeadStatus): Promise<{ error: string } | void> {
  await requireAdmin()
  if (!Number.isInteger(id) || !LEAD_STATUSES.includes(status)) return { error: 'bad input' }
  await updateLeadStatus(id, status)
  revalidatePath('/leads')
}
