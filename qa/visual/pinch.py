# Pinch-to-zoom wherever a plan opens, with real touches on a touch screen: the plan on a job's Walkthrough tab (the
# same viewer the crew and the pre-work walk use) and the takeoff page. Spreading two fingers zooms in about them,
# closing them zooms out, and the pinch never drops a symbol or opens anything.
# usage: python3 qa/visual/pinch.py <owner email> <job id>
import asyncio, sys
from playwright.async_api import async_playwright
email, job = sys.argv[1], sys.argv[2]
async def pinch(cdp, pg, cx, cy, a, b):
    pt = lambda i, off: {'x': cx + off, 'y': cy + (6 if i else -6), 'id': i, 'radiusX': 8, 'radiusY': 8, 'force': 1}
    await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [pt(0, -a), pt(1, a)]}); await pg.wait_for_timeout(60)
    for i in range(1, 11):
        o = a + (b - a) * i / 10
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [pt(0, -o), pt(1, o)]}); await pg.wait_for_timeout(45)
    await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); await pg.wait_for_timeout(600)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': 1024, 'height': 768}, has_touch=True, is_mobile=True)   # an iPad on its side
        pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)[:300])); cdp = await ctx.new_cdp_session(pg)
        await pg.goto(f'http://localhost:4188/?as={email}', wait_until='networkidle')
        # the Walkthrough tab
        await pg.goto(f'http://localhost:4188/jobs/{job}?tab=walk', wait_until='networkidle'); await pg.wait_for_selector('.sheet canvas', timeout=20000); await pg.wait_for_timeout(1200)
        await pg.locator('.sheet-wrap').scroll_into_view_if_needed(); box = await pg.locator('.sheet-wrap').bounding_box(); cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        w = lambda: pg.evaluate("document.querySelector('.sheet').getBoundingClientRect().width")
        marks = await pg.locator('.sheet .mark').count(); w0 = await w()
        await pinch(cdp, pg, cx, cy, 40, 130); w1 = await w(); assert w1 > w0 * 1.8, f'the walkthrough plan zooms in ({w0:.0f} to {w1:.0f})'
        mid = await pg.evaluate("(() => { const s = document.querySelector('.sheet').getBoundingClientRect(), b = document.querySelector('.sheet-wrap').getBoundingClientRect(); return [(b.left + b.width / 2 - s.left) / s.width, (b.top + b.height / 2 - s.top) / s.height] })()")
        assert 0.25 < mid[0] < 0.75 and 0.2 < mid[1] < 0.8, f'it zooms about the fingers, not a corner ({mid})'
        await pinch(cdp, pg, cx, cy, 130, 50); w2 = await w(); assert w2 < w1 * 0.6, f'and zooms out ({w1:.0f} to {w2:.0f})'
        assert await pg.locator('[role=dialog]').count() == 0 and await pg.locator('.sheet .mark').count() == marks, 'a pinch drops no symbol and opens nothing'
        # the takeoff page
        await pg.goto(f'http://localhost:4188/takeoff/{job}', wait_until='networkidle'); await pg.wait_for_selector('.tw-page canvas', timeout=20000); await pg.wait_for_timeout(1500)
        box = await pg.locator('.tw-canvas').bounding_box(); cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        z = lambda: pg.evaluate("parseInt(document.querySelector('.tw-zoom span').textContent)")
        z0 = await z(); await pinch(cdp, pg, cx, cy, 40, 130); z1 = await z(); assert z1 > z0 * 1.8, f'the takeoff sheet zooms in ({z0}% to {z1}%)'
        mid = await pg.evaluate("(() => { const s = document.querySelector('.tw-page').getBoundingClientRect(), b = document.querySelector('.tw-canvas').getBoundingClientRect(); return [(b.left + b.width / 2 - s.left) / s.width, (b.top + b.height / 2 - s.top) / s.height] })()")
        assert 0.3 < mid[0] < 0.7 and 0.25 < mid[1] < 0.75, f'it zooms about the fingers there too ({mid})'
        await pinch(cdp, pg, cx, cy, 130, 50); z2 = await z(); assert z2 < z1 * 0.6, f'and zooms out ({z1}% to {z2}%)'
        assert not errs, errs
        await b.close(); print('PINCH TO ZOOM ON EVERY PLAN OK')
asyncio.run(main())
