// A screen that throws while drawing: the fallback takes its place, what is around it stays, the error reaches the
// database with addresses scrubbed, and going to another screen clears it.
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'

vi.mock('../../src/lib/supabase', async () => await import('./fakeSupabase.js'))
import { ScreenBoundary } from '../../src/components/ScreenBoundary'
import { admin, pool, signInAs } from './fakeSupabase.js'

afterEach(cleanup)
afterAll(async () => { await admin("delete from client_errors where message like 'Boundary test:%'"); await pool.end() })

const Boom = () => { throw new Error('Boundary test: the screen broke for bo@builder.test') }
const Menu = () => { const go = useNavigate(); return <nav><button onClick={() => go('/fine')}>Menu: another screen</button></nav> }

it('a screen that throws shows the fallback, keeps the menu, is reported, and clears on the next screen', async () => {
  signInAs(null)
  await admin("delete from client_errors where message like 'Boundary test:%'")
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const view = render(
    <MemoryRouter initialEntries={['/broken']}>
      <Menu />
      <ScreenBoundary><Routes><Route path="/broken" element={<Boom />} /><Route path="/fine" element={<p>Fine screen</p>} /></Routes></ScreenBoundary>
    </MemoryRouter>,
  )
  expect(view.getByRole('alert').textContent).toMatch(/This screen hit a problem.*Reload to carry on/)
  expect(view.getByText('Reload')).toBeTruthy()
  expect(view.getByText('Menu: another screen')).toBeTruthy()
  await waitFor(async () => {
    const rows = await admin("select kind, message, release, count from client_errors where message like 'Boundary test:%'")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'render', message: 'Boundary test: the screen broke for :email', release: 'test' })
  }, { timeout: 5000 })
  fireEvent.click(view.getByText('Menu: another screen'))
  await waitFor(() => expect(view.getByText('Fine screen')).toBeTruthy())
  expect(view.queryByRole('alert')).toBeNull()
})
