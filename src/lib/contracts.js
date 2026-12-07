// Contract wording. A template is plain text with blanks in double braces; making a contract for a job fills in
// the ones the app knows. Any blank left over shows in the draft and has to be filled before it can be sent.
import { money2 } from './format'

export const BLANKS = { company: 'your company name', company_address: 'your company address', license: 'your license number', customer: 'the customer', job: 'the job name',
  address: 'the job address', plan: 'the plan name', contract_amount: 'the job’s contract amount', date: 'today’s date' }

export function fillContract(body, { company, job }) {
  const v = { company: company?.name, company_address: company?.address, license: company?.license_no, customer: job?.customer_name, job: job?.name,
    address: [job?.address, job?.city].filter(Boolean).join(', '), plan: job?.plan_name, contract_amount: Number(job?.contract_amount) > 0 ? money2(job.contract_amount) : '',
    date: new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) }
  return String(body || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (all, k) => (v[k] ? v[k] : all))
}
export const blanksLeft = (body) => [...new Set((String(body || '').match(/\{\{[a-z_ ]+\}\}/g) || []))]

// A starting point only. It is general wording, not legal advice: have an attorney review it for Texas before use.
export const STARTER = { name: 'Electrical work agreement (starter)', body: `# Electrical work agreement

This agreement is made on {{date}} between {{company}} ("Contractor"), license {{license}}, and {{customer}} ("Customer") for electrical work at {{address}} ("the Job": {{job}}).

# 1. Work
Contractor will furnish the labor, material and equipment for the electrical work described in the signed proposal for the Job and in any signed change order. Work not described there is not included.

# 2. Price
The price for the work is {{contract_amount}}, plus the amount of any signed change order.

# 3. Payment
Contractor will invoice as the work progresses. Each invoice is due within 10 days of its date. Contractor may stop work while an invoice is past due.

# 4. Changes
A change to the work, and its price, is agreed in a written change order signed by Customer before the changed work is done.

# 5. Schedule and access
Contractor will perform each phase when the Job is ready for it. Customer will provide access to the Job and a place to store material.

# 6. Permits and inspections
Contractor will obtain the electrical permit and call for the required electrical inspections unless the proposal says otherwise.

# 7. Warranty
Contractor warrants its workmanship for one year from completion. Fixtures and equipment carry their manufacturer's warranty only. Damage by others is not covered.

# 8. Insurance
Contractor will carry general liability insurance and will provide a certificate on request.

# 9. Entire agreement
This agreement, the signed proposal and any signed change orders are the whole agreement between the parties. It is governed by the laws of the State of Texas.` }
