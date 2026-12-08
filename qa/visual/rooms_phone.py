# Room photos on a phone, as a crew lead: the way it is really used. A touch screen, the Rooms tool, a room tapped
# onto the plan, the room tapped again, and the camera button pressed for real (the file picker has to open).
# usage: python3 qa/visual/rooms_phone.py <crew lead email> <work order id> <outdir>
import asyncio, sys
from playwright.async_api import async_playwright
email, wo, out = sys.argv[1], sys.argv[2], sys.argv[3]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        cx = await b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
        if len(sys.argv) > 4: await cx.add_init_script("window.createImageBitmap = () => Promise.reject(new Error('not on this phone'))")   # a phone whose browser can't read photos the fast way
        pg = await cx.new_page(); errs = []
        pg.on('console', lambda m: errs.append(m.text[:300]) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text else None)
        pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
        await pg.goto(f'http://localhost:4188/?as={email}', wait_until='networkidle')
        await pg.goto(f'http://localhost:4188/crew/work-orders/{wo}/walk', wait_until='networkidle')
        await pg.wait_for_selector('.sheet canvas', timeout=20000); await pg.wait_for_timeout(1200)
        await pg.tap('.walk-modes .seg button:has-text("Rooms")')
        box = await pg.locator('.sheet').bounding_box()
        await pg.touchscreen.tap(box['x'] + box['width'] * (0.25 if len(sys.argv) <= 4 else 0.75), box['y'] + box['height'] * 0.30)
        await pg.wait_for_selector('[role=dialog] input', timeout=8000); await pg.fill('[role=dialog] input', ('Great room' if len(sys.argv) <= 4 else 'Den')); await pg.tap('[role=dialog] button:has-text("Add room")')
        await pg.wait_for_selector('.sheet .roompin:has-text("' + ('Great room' if len(sys.argv) <= 4 else 'Den') + '")', timeout=8000); await pg.wait_for_selector('[role=dialog]', state='detached'); await pg.wait_for_timeout(400)
        await pg.screenshot(path=f'{out}/phone-room-pin.png')
        # tap the room on the plan: its photo dialog has to open
        pin = await pg.locator('.sheet .roompin').last.bounding_box()
        await pg.touchscreen.tap(pin['x'] + pin['width'] / 2, pin['y'] + pin['height'] / 2)
        await pg.wait_for_selector('[role=dialog] .roomrow', timeout=8000)
        # press the camera button the way a thumb does: the picker has to open, and the photo has to land in the room
        async with pg.expect_file_chooser(timeout=8000) as fc:
            await pg.tap('[role=dialog] .roomrow >> nth=0 >> .addshot')
        await (await fc.value).set_files(f'{out}/photo.jpg')
        await pg.wait_for_selector('[role=dialog] .roomrow img', timeout=15000)
        await pg.screenshot(path=f'{out}/phone-room-photo.png')
        await pg.tap('[role=dialog] button:has-text("Done")'); await pg.wait_for_selector('[role=dialog]', state='detached')
        # and from the list of rooms under the plan
        await pg.tap('.walk-side .tabs button:has-text("Rooms")'); await pg.tap('.walk-side .wrow:has-text("' + ('Great room' if len(sys.argv) <= 4 else 'Den') + '")'); await pg.wait_for_selector('[role=dialog] .roomrow', timeout=8000)
        async with pg.expect_file_chooser(timeout=8000) as fc:
            await pg.tap('[role=dialog] .roomrow >> nth=2 >> .addshot')
        await (await fc.value).set_files(f'{out}/after.jpg')
        await pg.wait_for_selector('.toast:has-text("photo saved")', timeout=15000)
        assert not errs, errs
        print('ROOM PHOTOS ON A PHONE OK' + (' (without the fast photo reader)' if len(sys.argv) > 4 else '')); await b.close()
asyncio.run(main())
