# Markup on the plans in a real browser: draw with the pen, highlight, put a note, see it all again after a reload,
# erase one, and check that once an Apple Pencil has drawn, a finger moves the sheet instead of drawing.
# usage: python3 qa/visual/ink.py <owner email> <job id> <outdir>
import asyncio, sys
from playwright.async_api import async_playwright
email, job, out = sys.argv[1], sys.argv[2], sys.argv[3]
POINTER = """([type, id, pts]) => { const c = document.querySelector('.tw-canvas'), r = document.querySelector('.tw-page').getBoundingClientRect()
  const ev = (name, [fx, fy]) => new PointerEvent(name, { bubbles: true, cancelable: true, pointerType: type, pointerId: id, isPrimary: true, buttons: name === 'pointerup' ? 0 : 1, clientX: r.left + r.width * fx, clientY: r.top + r.height * fy })
  const el = document.querySelector('.tw-page svg'); el.dispatchEvent(ev('pointerdown', pts[0])); for (const p of pts.slice(1)) el.dispatchEvent(ev('pointermove', p)); el.dispatchEvent(ev('pointerup', pts[pts.length - 1])) }"""
PINCH = """async ([from, to]) => { const c = document.querySelector('.tw-canvas'), r = c.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, el = document.querySelector('.tw-page svg') || c
  const ev = (name, id, off) => el.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: id, buttons: name === 'pointerup' ? 0 : 1, clientX: cx + off * r.width, clientY: cy }))
  const frame = () => new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f)))
  ev('pointerdown', 31, -from); ev('pointerdown', 32, from); await frame()
  for (let i = 1; i <= 8; i++) { const o = from + (to - from) * i / 8; ev('pointermove', 31, -o); ev('pointermove', 32, o); await frame() }
  ev('pointerup', 31, -to); ev('pointerup', 32, to); el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: cx, clientY: cy })) }"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': 1180, 'height': 820}); errs = []   # an iPad on its side
        pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
        await pg.goto(f'http://localhost:4188/?as={email}', wait_until='networkidle')
        await pg.goto(f'http://localhost:4188/takeoff/{job}', wait_until='networkidle')
        await pg.wait_for_selector('.tw-page canvas', timeout=20000); await pg.wait_for_timeout(1500)
        n0 = await pg.locator('.tw-ink > *').count(); p0 = await pg.locator('.tw-ink > polyline').count()
        tb = await pg.locator('.tw-page').bounding_box(); ta = lambda fx, fy: (tb['x'] + tb['width'] * fx, tb['y'] + tb['height'] * fy)
        await pg.click('.tw-tool:has-text("Pen")'); assert 'Markup doesn’t change any quantity' in await pg.inner_text('.tw-hint')
        before = await pg.inner_text('.tw-totals')
        await pg.mouse.move(*ta(0.20, 0.30)); await pg.mouse.down()
        for i in range(1, 25): await pg.mouse.move(*ta(0.20 + i * 0.012, 0.30 + (0.05 if i % 2 else -0.05)))
        await pg.mouse.up(); await pg.wait_for_function(f"document.querySelectorAll('.tw-ink > polyline').length === {p0} + 1", timeout=8000)
        await pg.click('.tw-swatches button[aria-label="Blue"]'); await pg.click('.tw-tool:has-text("Highlighter")')
        await pg.mouse.move(*ta(0.25, 0.50)); await pg.mouse.down(); await pg.mouse.move(*ta(0.40, 0.50), steps=10); await pg.mouse.up()
        await pg.wait_for_function(f"document.querySelectorAll('.tw-ink > polyline').length === {p0} + 2", timeout=8000)
        assert await pg.evaluate("[...document.querySelectorAll('.tw-ink > polyline')].pop().getAttribute('stroke')") == '#1570EF', 'the highlighter used the chosen color'
        await pg.click('.tw-tool:has-text("Note")'); await pg.mouse.click(*ta(0.55, 0.25)); await pg.fill('[role=dialog] input', 'Move the panel to this wall'); await pg.click('[role=dialog] button:has-text("Put it on the sheet")')
        await pg.wait_for_function("document.querySelector('.tw-ink')?.textContent.includes('Move the panel to this wall')", timeout=8000)
        assert await pg.inner_text('.tw-totals') == before, 'markup changes no quantity'
        await pg.screenshot(path=f'{out}/takeoff-markup-1180.png')
        # an Apple Pencil draws; after that a finger moves the sheet and leaves no mark
        await pg.click('.tw-tool:has-text("Pen")'); await pg.click('.tw-zoom button[aria-label="Zoom in"]'); await pg.click('.tw-zoom button[aria-label="Zoom in"]'); await pg.wait_for_timeout(600)
        k = await pg.locator('.tw-ink > polyline').count()
        await pg.evaluate(POINTER, ['pen', 7, [[0.30, 0.20], [0.32, 0.24], [0.35, 0.21], [0.38, 0.26]]]); await pg.wait_for_function(f"document.querySelectorAll('.tw-ink > polyline').length === {k} + 1", timeout=8000)
        s0 = await pg.evaluate("document.querySelector('.tw-canvas').scrollLeft + document.querySelector('.tw-canvas').scrollTop")
        await pg.evaluate(POINTER, ['touch', 9, [[0.40, 0.40], [0.36, 0.36], [0.30, 0.30], [0.25, 0.25]]]); await pg.wait_for_timeout(700)
        assert await pg.locator('.tw-ink > polyline').count() == k + 1, 'a resting hand or finger draws nothing once the Pencil is in use'
        assert await pg.evaluate("document.querySelector('.tw-canvas').scrollLeft + document.querySelector('.tw-canvas').scrollTop") > s0, 'the finger moved the sheet'
        # two fingers: spreading them zooms in about the pinch, closing them zooms out, and neither draws
        z0 = int((await pg.inner_text('.tw-zoom span')).rstrip('%')); k2 = await pg.locator('.tw-ink > *').count()
        await pg.evaluate(PINCH, [0.06, 0.20]); await pg.wait_for_timeout(500); z1 = int((await pg.inner_text('.tw-zoom span')).rstrip('%'))
        assert z1 > z0 * 1.8, f'spreading two fingers zooms in ({z0}% to {z1}%)'
        await pg.evaluate(PINCH, [0.20, 0.08]); await pg.wait_for_timeout(500); z2 = int((await pg.inner_text('.tw-zoom span')).rstrip('%'))
        assert z2 < z1 * 0.6, f'closing them zooms out ({z1}% to {z2}%)'
        assert await pg.locator('.tw-ink > *').count() == k2 and await pg.locator('[role=dialog]').count() == 0, 'a pinch draws nothing and opens nothing'
        await pg.reload(wait_until='networkidle'); await pg.wait_for_selector('.tw-page canvas', timeout=20000)
        await pg.wait_for_function(f"document.querySelectorAll('.tw-ink > *').length === {n0} + 4", timeout=10000)
        import os
        async with pg.expect_download(timeout=30000) as dl:
            await pg.click('.tw-totals button:has-text("Marked-up plans")')
        f = await (await dl.value).path(); assert os.path.getsize(f) > os.path.getsize('qa/visual/plan.pdf') + 300, 'the marked-up PDF carries the markup'
        await pg.click('.tw-tool:has-text("Eraser")'); await pg.locator('.tw-ink text').first.click(); await pg.wait_for_function(f"document.querySelectorAll('.tw-ink > *').length === {n0} + 3", timeout=8000)
        pg.once('dialog', lambda d: d.accept())
        await pg.click('.tw-hint button:has-text("Erase everything on this sheet")'); await pg.click('[role=alertdialog] button:has-text("Erase it all"), [role=dialog] button:has-text("Erase it all")')
        await pg.wait_for_function("document.querySelectorAll('.tw-ink > *').length === 0", timeout=8000)
        assert not errs, errs
        await b.close(); print('MARKUP ON THE PLANS OK')
asyncio.run(main())
