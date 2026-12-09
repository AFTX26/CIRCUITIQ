# The field app with no signal, in a real browser: the app's files come from the service worker, the last data from
# the phone, and a clock-in made offline is sent when the signal is back.
# usage: python3 qa/visual/offline.py <employee email> <outdir>
import asyncio, sys
from playwright.async_api import async_playwright
email, out = sys.argv[1], sys.argv[2]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        pg = await ctx.new_page()
        await pg.goto(f'http://localhost:4188/?as={email}', wait_until='networkidle'); await pg.goto('http://localhost:4188/field', wait_until='networkidle')
        await pg.wait_for_function("document.body.innerText.includes('Not clocked in')", timeout=15000)
        # on the real site the app registers this itself; on localhost it is left off, so do it here
        await pg.evaluate("navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready)")
        await pg.wait_for_function("navigator.serviceWorker.controller !== null || true"); await pg.wait_for_timeout(2500)
        await pg.reload(wait_until='networkidle'); assert await pg.evaluate("!!navigator.serviceWorker.controller"), 'the service worker took the page'
        n = await pg.evaluate("caches.keys().then(async (ks) => (await (await caches.open(ks[0])).keys()).length)"); assert n > 20, f'only {n} files kept'
        # the stand-in sign-in used by these tests keeps nothing on the device; the real one does. Put its marker there.
        await pg.evaluate("(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('ciq-session-')); localStorage.setItem('sb-test-auth-token', JSON.stringify({ user: { id: k.slice(12) } })) })()")
        await ctx.set_offline(True)
        await pg.reload(wait_until='domcontentloaded')
        await pg.wait_for_function("document.body.innerText.includes('No connection') && document.body.innerText.includes('Not clocked in')", timeout=15000)
        txt = await pg.inner_text('body'); assert 'Here’s your day' in txt, 'the day opens from what was last loaded'
        await pg.get_by_role('button', name='Clock in').click(); await pg.wait_for_selector('[role=dialog] select')
        await pg.select_option('[role=dialog] select >> nth=0', index=1); await pg.locator('[role=dialog]').get_by_role('button', name='Clock in').click()
        await pg.wait_for_function("document.body.innerText.includes('waiting to send')", timeout=10000)
        await pg.screenshot(path=f'{out}/field-offline-390.png', full_page=True)
        await ctx.set_offline(False)
        await pg.wait_for_function("document.body.innerText.includes('Clocked in') && !document.body.innerText.includes('waiting to send') && !document.body.innerText.includes('No connection')", timeout=20000)
        await pg.get_by_role('button', name='Clock out').click(); await pg.wait_for_function("document.body.innerText.includes('Not clocked in')", timeout=10000)
        await b.close(); print('FIELD APP WITH NO SIGNAL OK')
asyncio.run(main())
