# The walkthrough in a real browser: open a job's plan (a real PDF), drop symbols, add a priced change item with a
# location, build the change order, then close it out: approve, finished photo from the plan, mark complete, report. Screenshots go to the folder given.
# usage: python3 qa/visual/walk.py <owner email> <job id> <outdir>
import asyncio, sys
from playwright.async_api import async_playwright
email, job, out = sys.argv[1], sys.argv[2], sys.argv[3]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': 1366, 'height': 900}); errs = []
        pg.on('console', lambda m: errs.append(m.text[:300]) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text else None)
        pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
        await pg.goto(f'http://localhost:4188/?as={email}', wait_until='networkidle')
        await pg.goto(f'http://localhost:4188/jobs/{job}?tab=walk', wait_until='networkidle')
        await pg.wait_for_selector('.sheet canvas', timeout=20000); await pg.wait_for_timeout(1200)
        box = await pg.locator('.sheet').bounding_box()
        at = lambda fx, fy: (box['x'] + box['width'] * fx, box['y'] + box['height'] * fy)
        # the takeoff workspace: scale, an area, a count, a distance, calibrate, select
        await pg.goto(f'http://localhost:4188/takeoff/{job}', wait_until='networkidle')
        await pg.wait_for_selector('.tw-page canvas', timeout=20000); await pg.wait_for_timeout(1500)
        assert await pg.locator('.tw-sheet').count() >= 1 and 'Not measured yet' in await pg.inner_text('.tw-totals'), 'sheets on the left, items on the right'
        await pg.click('.tw-scale > button'); await pg.click('.tw-pop button:text-is("1/4\\" = 1\'-0\\"")'); await pg.wait_for_timeout(700)
        assert 'Scale: 1/4' in await pg.inner_text('.tw-scale > button')
        tb = await pg.locator('.tw-page').bounding_box(); ta = lambda fx, fy: (tb['x'] + tb['width'] * fx, tb['y'] + tb['height'] * fy)
        await pg.click('.tw-item:has-text("Living area")'); assert 'on' in (await pg.get_attribute('.tw-tool:has-text("Area")', 'class'))
        for fx, fy in ((0.10, 0.12), (0.52, 0.12), (0.52, 0.55)):
            await pg.mouse.click(*ta(fx, fy)); await pg.wait_for_timeout(120)
        assert 'SF' in await pg.inner_text('.tw-hint'), 'a running area while tracing'
        await pg.mouse.dblclick(*ta(0.10, 0.55)); await pg.wait_for_selector('.tw-shape polygon'); await pg.wait_for_timeout(400)
        await pg.click('.tw-item:has-text("Receptacles")')
        for fx, fy in ((0.20, 0.20), (0.30, 0.30), (0.40, 0.40)):
            await pg.mouse.click(*ta(fx, fy)); await pg.wait_for_timeout(350)
        assert await pg.locator('.tw-shape circle').count() == 3, 'three receptacles counted'
        await pg.click('.tw-item:has-text("Home runs")'); await pg.mouse.click(*ta(0.60, 0.20)); await pg.keyboard.down('Shift'); await pg.mouse.click(*ta(0.80, 0.22)); await pg.keyboard.up('Shift'); await pg.wait_for_selector('.tw-shape polyline', state='attached')
        tot = await pg.inner_text('.tw-totals'); import re
        m = re.search(r'Under roof\s*([\d,]+) sq ft', tot); assert m and int(m.group(1).replace(',', '')) > 100 and '3 EA' in tot and ' LF' in tot and 'Living area:' in tot, tot
        await pg.screenshot(path=f'{out}/takeoff.png')
        await pg.keyboard.press('v'); await pg.mouse.click(*ta(0.30, 0.50)); await pg.wait_for_selector('.tw-selected:has-text("Take this area out")')
        before = int(m.group(1).replace(',', ''))
        await pg.click('.tw-scale > button'); await pg.click('.tw-pop button:has-text("Calibrate from two points")'); await pg.mouse.click(*ta(0.10, 0.12)); await pg.mouse.click(*ta(0.52, 0.12))
        await pg.wait_for_selector('[role=dialog]'); await pg.fill('[role=dialog] input', "20'"); await pg.click('[role=dialog] button:has-text("Set the scale")'); await pg.wait_for_selector('[role=dialog]', state='detached'); await pg.wait_for_timeout(500)
        assert 'Calibrated' in await pg.inner_text('.tw-scale > button')
        tot = await pg.inner_text('.tw-totals'); m = re.search(r'Under roof\s*([\d,]+) sq ft', tot); after = int(m.group(1).replace(',', '')); want = 20 * 20 * (0.43 * tb['height']) / (0.42 * tb['width']); assert after != before and abs(after - want) / want < 0.03, f'calibrating 20 ft across re-measures the area: {before} -> {after}, expected about {want:.0f}'
        await pg.keyboard.press('Control+z'); await pg.wait_for_timeout(500); assert await pg.locator('.tw-shape polyline').count() == 0, 'undo takes back the last thing measured'
        # find all like this: count one fan symbol, let it find the other five, accept them
        await pg.click('.tw-item:has-text("Ceiling fan boxes")'); await pg.mouse.click(*ta(0.25, 0.60)); await pg.wait_for_timeout(500)
        await pg.keyboard.press('v'); await pg.mouse.click(*ta(0.25, 0.60)); await pg.click('.tw-selected button:has-text("Find all like this")'); await pg.wait_for_selector('.tw-find')
        await pg.click('.tw-find button:has-text("Find")'); await pg.wait_for_selector('.tw-review', timeout=30000); await pg.wait_for_timeout(300)
        n = await pg.locator('.tw-sug').count(); assert n == 5, f'the other five fan symbols are suggested, found {n}'
        tot = await pg.inner_text('.tw-totals'); assert '1 EA' in tot and 'Suggestions to review' in tot and '% sure' in tot, 'suggestions do not count yet'
        await pg.screenshot(path=f'{out}/takeoff-find.png')
        await pg.click('.tw-rev-no >> nth=0'); await pg.wait_for_timeout(400); await pg.click('.tw-review button:has-text("Accept all 4")'); await pg.wait_for_selector('.tw-review', state='detached')
        tot = await pg.inner_text('.tw-totals'); assert '5 EA' in tot, 'four accepted and one rejected leaves five fans'
        # a detail at a different scale: a distance drawn inside it measures at half the sheet's
        await pg.click('.tw-item:has-text("Home runs")'); await pg.mouse.click(*ta(0.30, 0.70)); await pg.mouse.click(*ta(0.40, 0.70)); await pg.wait_for_timeout(500)
        lf1 = re.search(r'Home runs.*?([\d.]+) LF\s*([\d.]+) LF', await pg.inner_text('.tw-totals'), re.S); assert lf1, 'a run before the detail box'
        await pg.keyboard.press('Control+z'); await pg.wait_for_timeout(400)
        await pg.click('.tw-scale > button'); await pg.click('.tw-pop button:has-text("A detail at a different scale")')
        a0 = ta(0.27, 0.64); a1 = ta(0.47, 0.78); await pg.mouse.move(*a0); await pg.mouse.down(); await pg.mouse.move(*a1, steps=6); await pg.mouse.up()
        await pg.wait_for_selector('[role=dialog]:has-text("Scale for this detail")'); await pg.select_option('[role=dialog] select', label='1" = 1\'-0"'); await pg.click('[role=dialog] button:has-text("Use this scale")'); await pg.wait_for_selector('.tw-page rect.tw-zone')
        await pg.click('.tw-item:has-text("Home runs")'); await pg.mouse.click(*ta(0.30, 0.70)); await pg.mouse.click(*ta(0.40, 0.70)); await pg.wait_for_timeout(500)
        lf2 = re.search(r'Home runs.*?([\d.]+) LF\s*([\d.]+) LF', await pg.inner_text('.tw-totals'), re.S); assert lf2 and float(lf2.group(2)) < float(lf1.group(2)) * 0.6, f'inside the detail it measures at the detail scale: {lf1.group(2)} then {lf2.group(2)}'
        async with pg.expect_download() as dl:
            await pg.click('.tw-totals button:has-text("Marked-up plans")')
        d = await dl.value; assert d.suggested_filename.endswith('.pdf') and 'takeoff' in d.suggested_filename; await d.save_as(f'{out}/marked.pdf')
        await pg.wait_for_selector('.toast:has-text("saved to the job")', timeout=20000)
        await pg.screenshot(path=f'{out}/takeoff-calibrated.png')
        # a plan revision: the marks carry to the revised sheet, the totals stay the same, the old sheet stops counting
        before = re.sub(r'\s+', ' ', await pg.inner_text('.tw-items'))
        await pg.click('.tw-sheets button:has-text("New revision of this sheet")'); await pg.wait_for_selector('[role=dialog]:has-text("it has 1 page")', timeout=20000)
        assert await pg.input_value('[role=dialog] input >> nth=1') == 'Rev B'
        await pg.click('[role=dialog] button:has-text("Carry the takeoff over")'); await pg.wait_for_selector('.toast:has-text("carried over")', timeout=20000)
        await pg.wait_for_selector('.tw-sheets .tw-rev:has-text("Rev B")', timeout=20000); await pg.wait_for_selector('.tw-revbox', timeout=20000)
        box = await pg.inner_text('.tw-revbox'); assert 'no change' in box and '→' not in box, f'nothing changed yet between the revisions: {box}'
        after = re.sub(r'\s+', ' ', await pg.inner_text('.tw-items')); assert after == before, f'the totals are the same after carrying over:\n{before}\n{after}'
        await pg.wait_for_selector('.tw-page svg polygon, .tw-page svg polyline, .tw-page svg circle', state='attached', timeout=20000)
        await pg.screenshot(path=f'{out}/takeoff-revision.png')
        await pg.select_option('.tw-sheets select', label='Electrical plan.pdf'); await pg.wait_for_selector('.tw-banner:has-text("replaced by a newer revision")', timeout=20000)
        assert await pg.locator('.tw-sheets .tw-rev.old').count() == 1 and await pg.locator('.tw-sheets button:has-text("New revision of this sheet")').count() == 0
        await pg.select_option('.tw-sheets select', label='Electrical plan Rev B.pdf'); await pg.wait_for_selector('.tw-sheets button:has-text("Take this revision back")', timeout=20000)
        await pg.goto(f'http://localhost:4188/jobs/{job}?tab=walk', wait_until='networkidle')
        await pg.wait_for_selector('.sheet canvas', timeout=20000); await pg.wait_for_timeout(1200)
        box = await pg.locator('.sheet').bounding_box()
        at = lambda fx, fy: (box['x'] + box['width'] * fx, box['y'] + box['height'] * fy)
        assert await pg.locator('a:has-text("Open the takeoff")').count() == 1
        # rooms: mark one on the plan, tap it, take its before-work photo
        await pg.click('.walk-modes .seg button:has-text("Rooms")'); await pg.mouse.click(*at(0.82, 0.20)); await pg.wait_for_selector('[role=dialog]')
        await pg.fill('[role=dialog] input', 'Garage'); await pg.click('[role=dialog] button:has-text("Add room")'); await pg.wait_for_selector('.sheet .roompin')
        await pg.click('.sheet .roompin'); await pg.wait_for_selector('[role=dialog] .roomrow')
        await pg.set_input_files('[role=dialog] .roomrow >> nth=0 >> input[type=file]', f'{out}/photo.jpg'); await pg.wait_for_selector('[role=dialog] .roomrow img', timeout=15000)
        await pg.screenshot(path=f'{out}/room.png'); await pg.click('[role=dialog] button:has-text("Done")'); await pg.wait_for_selector('[role=dialog]', state='detached')
        side = await pg.inner_text('.walk-side'); assert 'Rooms (0/1)' in side and 'Garage' in side and 'before work today' in side and 'Needs completion photo' in side, side
        await pg.click('.walk-modes .seg button:has-text("Layout")')
        await pg.click('.palette button[title="Add duplex receptacle"]')
        for fx, fy in ((0.12, 0.30), (0.30, 0.47), (0.40, 0.14)):
            await pg.mouse.click(*at(fx, fy)); await pg.wait_for_timeout(450)
        await pg.click('.palette button[title="Add recessed can"]')
        for fx, fy in ((0.20, 0.28), (0.30, 0.28)):
            await pg.mouse.click(*at(fx, fy)); await pg.wait_for_timeout(450)
        assert await pg.locator('.sheet .mark').count() == 5, 'five layout symbols on the plan'
        await pg.click('.walk-modes .seg button:has-text("Change item")')
        await pg.click('.palette button[title="Add 3-way switch"]')
        await pg.mouse.click(*at(0.58, 0.40)); await pg.wait_for_selector('[role=dialog]')
        await pg.fill('[role=dialog] input[placeholder="Kitchen, north wall"]', 'Kitchen island, both ends')
        await pg.fill('[role=dialog] input[type=number] >> nth=0', '2')
        await pg.set_input_files('[role=dialog] input[type=file]', f'{out}/photo.jpg'); await pg.wait_for_selector('[role=dialog] .photo-row img', timeout=15000)
        await pg.click('[role=dialog] button:has-text("Save")'); await pg.wait_for_selector('[role=dialog]', state='detached')
        await pg.wait_for_selector('.walk-side .wrow'); await pg.wait_for_timeout(400)
        side = await pg.inner_text('.walk-side')
        assert 'Add 3-way switch × 2' in side and '$330.00' in side and 'Kitchen island, both ends' in side, side
        # drag the first receptacle a little; it should stay put after the reload
        m = await pg.locator('.sheet .mark').first.bounding_box()
        await pg.mouse.move(m['x'] + 10, m['y'] + 10); await pg.mouse.down(); await pg.mouse.move(m['x'] + 70, m['y'] + 50, steps=6); await pg.mouse.up(); await pg.wait_for_timeout(700)
        m2 = await pg.locator('.sheet .mark').first.bounding_box(); assert abs(m2['x'] - m['x'] - 60) < 8, (m, m2)
        await pg.screenshot(path=f'{out}/walk-desk.png')
        await pg.click('.walk-side .tabs button:has-text("Layout")'); counts = await pg.inner_text('.counts')
        assert 'duplex receptacle' in counts and '3' in counts and 'recessed can' in counts, counts
        await pg.click('.walk-side .tabs button:has-text("Change items")')
        await pg.click('button:has-text("Create change order")'); await pg.wait_for_selector('[role=dialog]')
        await pg.click('[role=dialog] button:has-text("Create change order")'); await pg.wait_for_timeout(900)
        assert 'on change order' in await pg.inner_text('.walk-side'), 'the item shows its change order'
        await pg.goto(f'http://localhost:4188/jobs/{job}?tab=changes', wait_until='networkidle'); await pg.wait_for_selector('.coline')
        txt = await pg.inner_text('main'); assert 'Walkthrough changes' in txt and 'Add 3-way switch × 2' in txt and '$330.00' in txt, txt[:400]
        await pg.screenshot(path=f'{out}/walk-co.png', full_page=True)
        # close-out: the customer approves, the finished photo goes on the item from its mark on the plan, the change
        # order is marked complete, and the completion report shows before and after
        await pg.click('tr:has-text("Walkthrough changes") button:has-text("Approve")'); await pg.wait_for_selector('[role=dialog]')
        await pg.fill('[role=dialog] input', 'Bo Builder'); await pg.click('[role=dialog] button:has-text("Approve")'); await pg.wait_for_selector('[role=dialog]', state='detached')
        await pg.wait_for_function('document.querySelectorAll(".coline .ph.add").length === 2'); txt = await pg.inner_text('main'); assert txt.count('0 of 1 finished') == 2 and 'Add the finished photo' in txt, txt[:600]
        await pg.goto(f'http://localhost:4188/jobs/{job}?tab=walk', wait_until='networkidle'); await pg.wait_for_selector('.sheet canvas', timeout=20000); await pg.wait_for_timeout(1200)
        side = await pg.inner_text('.walk-side'); assert 'Close out (2)' in side and side.count('Needs its finished photo') == 2 and 'CO 2: Walkthrough changes' in side, side
        await pg.locator('.sheet .mark.k-change').click(); await pg.wait_for_selector('[role=dialog] .ba')
        assert await pg.locator('[role=dialog] .ba img').count() == 1 and await pg.locator('[role=dialog] button:has-text("Save")').is_disabled(), 'before photo only, and nothing to save yet'
        await pg.set_input_files('[role=dialog] input[type=file]', f'{out}/after.jpg'); await pg.wait_for_function('document.querySelectorAll("[role=dialog] .ba img").length === 2', timeout=15000)
        await pg.fill('[role=dialog] textarea', 'Both ends wired, trimmed and tested.'); await pg.screenshot(path=f'{out}/closeout-form.png')
        await pg.click('[role=dialog] button:has-text("Save")'); await pg.wait_for_selector('[role=dialog]', state='detached'); await pg.wait_for_selector('.sheet .mark i.fin')
        side = await pg.inner_text('.walk-side'); assert '1 of 1 finished' in side and 'Finished photo by' in side and 'Close out (1)' in side, side
        await pg.screenshot(path=f'{out}/closeout-walk.png')
        await pg.click('.walk-side button:has-text("Mark change order")'); await pg.wait_for_selector('[role=dialog]'); await pg.click('[role=dialog] button:has-text("Mark complete")'); await pg.wait_for_selector('[role=dialog]', state='detached')
        await pg.wait_for_selector('.walk-side :text("Closed out")')
        await pg.goto(f'http://localhost:4188/jobs/{job}?tab=changes', wait_until='networkidle'); await pg.wait_for_selector('button:has-text("Completion report")')
        txt = await pg.inner_text('main'); assert 'Closed out' in txt and 'Complete' in txt and 'Finished photo by' in txt, txt[:600]
        await pg.click('button:has-text("Completion report")'); await pg.wait_for_selector('input[aria-label="Completion report link"]')
        link = await pg.input_value('input[aria-label="Completion report link"]'); await pg.screenshot(path=f'{out}/closeout-co.png', full_page=True)
        for name, vp in (('desk', {'width': 1100, 'height': 900}), ('phone', {'width': 390, 'height': 844})):
            c = await b.new_context(viewport=vp, is_mobile=name == 'phone', has_touch=name == 'phone'); q = await c.new_page()   # the customer: no account
            q.on('pageerror', lambda e: errs.append(str(e)[:300]))
            await q.goto(link, wait_until='networkidle'); await q.wait_for_selector('.rline')
            txt = await q.inner_text('body'); assert 'COMPLETION REPORT' in txt.upper() and 'Add 3-way switch × 2' in txt and 'Both ends wired, trimmed and tested.' in txt and 'Approved by Bo Builder' in txt and '$330.00' in txt and 'Accept and sign' not in txt, txt[:600]
            assert await q.locator('.rline .ba img').count() == 2, 'before and after photos on the report'
            over = await q.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'); assert over <= 1, f'report on {name} scrolls sideways {over}px'
            await q.screenshot(path=f'{out}/report-{name}.png', full_page=True); await c.close()
        # the same screen on a phone and an iPad
        for name, vp in (('phone', {'width': 390, 'height': 844}), ('ipad', {'width': 1024, 'height': 768})):
            c = await b.new_context(viewport=vp, is_mobile=name == 'phone', has_touch=True); q = await c.new_page()
            await q.goto(f'http://localhost:4188/?as={email}', wait_until='networkidle'); await q.goto(f'http://localhost:4188/jobs/{job}?tab=walk', wait_until='networkidle')
            await q.wait_for_selector('.sheet canvas', timeout=20000); await q.wait_for_timeout(1200)
            over = await q.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'); assert over <= 1, f'{name} scrolls sideways {over}px'
            await q.screenshot(path=f'{out}/walk-{name}.png', full_page=name == 'phone'); await c.close()
        print('console errors:', errs[:4]) if errs else print('WALKTHROUGH OK')
        await b.close()
        if errs: sys.exit(1)
asyncio.run(main())
