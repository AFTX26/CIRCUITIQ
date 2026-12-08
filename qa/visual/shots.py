# Screenshots of the given routes at phone and desktop width, signed in as one person.
# usage: python3 qa/visual/shots.py <email> <outdir> <width> <route> [<route>...]
import asyncio, sys, re
from playwright.async_api import async_playwright
email, out, width, routes = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4:]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        # up to 1180 wide is a phone or an iPad: fingers, so the finger-sized buttons and fields are what gets checked
        ctx = await b.new_context(viewport={'width': width, 'height': 844 if width < 700 else 1180 if width == 820 else 768 if width == 1024 else 820 if width == 1180 else 900}, device_scale_factor=1, is_mobile=width < 700, has_touch=width <= 1180)
        # the map's two outside services, answered here: a street with "Sage Meadow" in it isn't found (so it falls back to its city), anything else is
        import json, base64, urllib.parse
        async def geo(route):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(route.request.url).query).get('q', [''])[0]; h = sum(map(ord, q))
            await route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body='[]' if 'Sage Meadow' in q else json.dumps([{'lat': str(33.2 + (h % 90) / 1000), 'lon': str(-96.8 + (h % 70) / 1000)}]))
        await ctx.route('**/nominatim.openstreetmap.org/**', geo)
        px = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
        await ctx.route('**/tile.openstreetmap.org/**', lambda r: r.fulfill(status=200, content_type='image/png', body=px))
        pg = await ctx.new_page(); errs = []; bad = 0
        pg.on('console', lambda m: errs.append(m.text[:200]) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text else None)
        await pg.goto(f'http://localhost:4188/?as={email}', wait_until='networkidle')
        for r in routes:
            await pg.goto(f'http://localhost:4188{r}', wait_until='networkidle'); await pg.wait_for_timeout(350)
            if r == '/' and email.startswith('sampleowner'):   # the home page's map has to draw its pins, exact and at-the-city ones
                try: await pg.wait_for_function("document.querySelectorAll('.mywork .sitemap path.leaflet-interactive').length >= 4 && !/Finding the/.test(document.querySelector('.mywork').textContent)", timeout=60000)
                except Exception: print('/: the map drew no pins'); bad += 1
                note = await pg.evaluate("document.querySelector('.mywork').textContent")
                if 'placed at the city only' not in note: print('/: no at-the-city fallback note'); bad += 1
            name = re.sub(r'[^a-z0-9]+', '-', r.lower()).strip('-') or 'home'
            await pg.screenshot(path=f'{out}/{name}-{width}.png', full_page=True)
            over = await pg.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
            failed = await pg.evaluate("[...document.querySelectorAll('.callout.bad')].map(e => e.textContent.slice(0, 120))")
            if over > 1 or failed: bad += 1
            print(f'{r}: sideways overflow {over}px' if over > 1 else f'{r}: load error {failed}' if failed else f'{r}: fits')
        if errs: print('console errors:', errs[:5])
        await b.close()
        if bad or errs: sys.exit(1)
asyncio.run(main())
