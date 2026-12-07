// The product's name, in one place.
export const APP_NAME = 'CircuitIQ'
export const APP_SHORT = 'CircuitIQ'

export const ROLES = {
  owner: 'Owner / admin', estimator: 'Estimator', pm: 'Project manager', scheduler: 'Scheduler', accounting: 'Accounting',
  employee: 'Field employee', crew_lead: 'Crew lead (subcontractor)',
}
export const OFFICE = ['owner', 'estimator', 'pm', 'scheduler', 'accounting']
export const PHASES = { rough: 'Rough-in', trim: 'Trim', service: 'Service', other: 'Other' }
export const CREW_PHASES = { rough: 'Rough-in', trim: 'Trim' }
// What a work order is for. Rough-in and trim pay by the square foot from the rate table; other work pays a flat amount.
export const WO_PHASES = { ...CREW_PHASES, other: 'Other work' }

export const WO_STATUS = {
  draft: ['Draft', '#5A667B'], sent: ['Sent', '#1F6FEB'], accepted: ['Accepted', '#0E7C86'], date_proposed: ['Date proposed', '#B45309'],
  declined: ['Declined', '#B42318'], expired: ['No answer', '#B42318'], scheduled: ['Scheduled', '#6D4AD1'], complete: ['Complete', '#B45309'],
  rework: ['Rework', '#B42318'], invoiced: ['Approved, invoiced', '#16803C'], paid: ['Paid', '#16803C'], void: ['Void', '#5A667B'],
}
export const JOB_STATUS = {
  pre_construction: ['Pre-construction', '#5A667B'], rough_in: ['Rough-in', '#1F6FEB'], trim: ['Trim', '#6D4AD1'], final: ['Final', '#B45309'],
  closed: ['Closed', '#16803C'], canceled: ['Canceled', '#B42318'],
}
export const EST_STATUS = { draft: ['Draft', '#5A667B'], sent: ['Sent', '#1F6FEB'], accepted: ['Accepted', '#16803C'], declined: ['Declined', '#B42318'], superseded: ['Superseded', '#5A667B'] }
export const INV_STATUS = { draft: ['Draft', '#5A667B'], sent: ['Sent', '#1F6FEB'], paid: ['Paid', '#16803C'], void: ['Void', '#5A667B'], submitted: ['Submitted', '#1F6FEB'] }
export const CREW_INV_STATUS = {
  pending_confirm: ['Waiting for crew to confirm', '#B45309'], confirmed: ['Confirmed, ready to pay', '#1F6FEB'], scheduled: ['In a payment run', '#6D4AD1'],
  paid: ['Paid', '#16803C'], void: ['Void', '#5A667B'],
}
export const CO_STATUS = { draft: ['Draft', '#5A667B'], sent: ['Sent for signature', '#1F6FEB'], approved: ['Approved', '#16803C'], declined: ['Declined', '#B42318'], void: ['Void', '#5A667B'] }
export const DOC_KINDS = { w9: 'W-9', coi: 'Insurance certificate', license: 'License', other: 'Other' }
export const CUSTOMER_KINDS = { builder: 'Builder', general_contractor: 'General contractor', property_manager: 'Property manager', homeowner: 'Homeowner', commercial: 'Commercial owner' }
export const CREW_STATUS = { onboarding: ['Onboarding', '#B45309'], active: ['Active', '#16803C'], inactive: ['Inactive', '#5A667B'] }
