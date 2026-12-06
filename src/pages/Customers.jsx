import { useState } from 'react'
import { Crud, PageHead, cell } from '../components/forms'
import { Modal } from '../components/ui'
import { useSession } from '../lib/session'
import { CUSTOMER_KINDS } from '../lib/constants'
import { fmtPhone } from '../lib/format'

const fields = [
  { key: 'name', label: 'Name', required: true }, { key: 'kind', label: 'Type', type: 'select', options: CUSTOMER_KINDS, required: true, default: 'builder' },
  { key: 'phone', label: 'Phone', type: 'tel' }, { key: 'email', label: 'Email', type: 'email' },
  { key: 'address', label: 'Address', span2: true }, { key: 'notes', label: 'Notes', type: 'textarea' }, { key: 'active', label: 'Active', type: 'checkbox', default: true },
]
const contactFields = [{ key: 'name', label: 'Name', required: true }, { key: 'title', label: 'Title' }, { key: 'phone', label: 'Phone', type: 'tel' }, { key: 'email', label: 'Email', type: 'email' }]

export function Customers() {
  const s = useSession()
  const can = s.is('owner', 'estimator', 'pm')
  const [open, setOpen] = useState(null)
  return (
    <div className="stack">
      <PageHead title="Customers" sub="Builders, general contractors, property managers and owners you work for." />
      <Crud table="customers" order="name" asc noun="customer" addLabel="Add customer" canWrite={can} fields={fields} onRowClick={setOpen}
        columns={[{ key: 'name', label: 'Name', render: (r) => <strong>{r.name}</strong> }, { label: 'Type', render: (r) => CUSTOMER_KINDS[r.kind] }, { label: 'Phone', render: (r) => fmtPhone(r.phone) }, { key: 'email', label: 'Email' }, { label: 'Active', render: cell.yes('active') }]} />
      {open && (
        <Modal title={open.name} onClose={() => setOpen(null)} wide>
          <Crud compact title="Contacts" table="contacts" where={(b) => b.eq('customer_id', open.id)} order="name" asc noun="contact" canWrite={can} fields={contactFields} base={{ customer_id: open.id }}
            columns={[{ key: 'name', label: 'Name' }, { key: 'title', label: 'Title' }, { label: 'Phone', render: (r) => fmtPhone(r.phone) }, { key: 'email', label: 'Email' }]} />
        </Modal>
      )}
    </div>
  )
}
