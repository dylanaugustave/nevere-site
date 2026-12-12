"""Submit one synthetic inquiry and track one real download on an isolated site."""

import asyncio
import hashlib
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

from playwright.async_api import async_playwright


ROOT = Path(__file__).resolve().parent.parent


async def main(origin, marker, contact_slug='airtime', download_slug='po-mans-dreams'):
    host = urlsplit(origin).hostname
    assert host and (host in ('127.0.0.1', 'localhost') or host.endswith('.pages.dev')), 'Use an isolated origin.'
    assert re.fullmatch(r'phase2-[a-z0-9-]{6,45}', marker)
    assert all(re.fullmatch(r'[a-z0-9-]+', slug) for slug in (contact_slug, download_slug))
    email = f'{marker}@example.invalid'

    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'))
        try:
            context = await browser.new_context(accept_downloads=True, reduced_motion='reduce')
            page = await context.new_page()
            await page.goto(f'{origin}/beats/{contact_slug}/')
            await page.locator(f'a[href="/?beat={contact_slug}#contact"]').click()
            form = page.locator('form[name="contact"]')
            assert await form.locator('[name="beat"]').input_value() == contact_slug
            assert (await page.locator('#contact-beat-label').inner_text()).strip()
            await form.locator('[name="name"]').fill('Phase 2 validation')
            await form.locator('[name="email"]').fill(email)
            await form.locator('[name="message"]').fill(f'Isolated migration verification {marker}')
            async with page.expect_response(lambda r: r.url == f'{origin}/api/contact' and r.request.method == 'POST') as pending:
                await form.get_by_role('button', name='send').click()
            response = await pending.value
            assert response.status == 303, response.status
            await page.wait_for_url(f'{origin}/contact-sent')
            await page.get_by_role('heading', name='message sent').wait_for(state='visible')
            print(f'Native form submission reached confirmation for {email}.', flush=True)

            await page.goto(f'{origin}/')
            link = page.locator(f'#{download_slug} .track-dl')
            expected_name = await link.get_attribute('download')
            async with page.expect_response(lambda r: r.url == f'{origin}/api/track' and r.request.method == 'POST') as tracked:
                async with page.expect_download() as downloaded:
                    await link.press('Enter')
            event = await tracked.value
            assert event.status == 200, event.status
            assert event.request.post_data_json == {'type': 'download', 'beat': download_slug}
            download = await downloaded.value
            assert download.suggested_filename == expected_name
            path = await asyncio.wait_for(download.path(), timeout=30)
            assert hashlib.sha256(path.read_bytes()).digest() == hashlib.sha256((ROOT / f'{download_slug}.mp3').read_bytes()).digest()
            print('Homepage tracking returned 200 and the native download retained its filename and exact bytes.', flush=True)
        finally:
            await browser.close()

if __name__ == '__main__':
    asyncio.run(main(sys.argv[1].rstrip('/'), *sys.argv[2:]))
