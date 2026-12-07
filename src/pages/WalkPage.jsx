// The walkthrough inside the crew and field apps. A crew lead comes in from a work order; an employee from a job.
import { useParams, useLocation } from 'react-router-dom'
import { db, q, useLoad } from '../lib/db'
import { Loading } from '../components/forms'
import { Walkthrough } from './Walkthrough'

export function WalkPage() {
  const { id } = useParams(); const crew = useLocation().pathname.startsWith('/crew/')
  const { data, loading, error } = useLoad(async () => (crew ? q(db('work_orders').select('id, job_id').eq('id', id).maybeSingle()) : { job_id: id }), [id])
  if (loading || error) return <Loading error={error} />
  if (!data?.job_id) return <div className="empty"><h2>Work order not found</h2></div>
  return <Walkthrough jobId={data.job_id} workOrderId={crew ? id : undefined} back={crew ? `/crew/work-orders/${id}` : `/field/jobs/${id}`} />
}
