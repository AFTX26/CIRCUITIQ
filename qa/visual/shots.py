# Screenshots of the given routes at phone and desktop width, signed in as one person.
# usage: python3 qa/visual/shots.py <email> <outdir> <width> <route> [<route>...]
import asyncio, sys, re
from playwright.async_api import async_playwright
email, out, width, routes = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4:]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': width, 'height': 844 if width < 700 else 900}, device_scale_factor=1, is_mobile=width < 700, has_touch=width < 700)
        pg = await ctx.new_page(); errs = []; bad = 0
        pg.on('console', lambda m: errs.append(m.text[:200]) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text else None)
        await pg.goto(f'http://localhost:4188/?as={email}', wait_until='networkidle')
        for r in routes:
            await pg.goto(f'http://localhost:4188{r}', wait_until='networkidle'); await pg.wait_for_timeout(350)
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
