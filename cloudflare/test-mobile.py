"""Exercise representative audio and contact flows in desktop and mobile layouts."""

import asyncio
import hashlib
from pathlib import Path
import re
import sys

from playwright.async_api import async_playwright


ROOT = Path(__file__).resolve().parent.parent
SLUG = 'airtime'


async def check(engine, name, settings, origin):
    browser = await engine.launch()
    try:
        context = await browser.new_context(**settings, accept_downloads=True)
        page = await context.new_page()
        await page.goto(origin, wait_until='domcontentloaded')
        assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
        row = page.locator(f'.track[id="{SLUG}"]')
        await row.locator('.play-btn').click()
        await page.wait_for_function('currentAudio() && !currentAudio().paused && currentAudio().currentTime > 0.1')

        for fraction in (0.19, 0.65, 0.36):
            await page.locator('#pb-scrub').evaluate('''(bar, fraction) => {
                bar.value = Math.round(fraction * 1000);
                bar.dispatchEvent(new Event('input'));
                bar.dispatchEvent(new Event('change'));
            }''', fraction)
            await page.wait_for_function('''fraction => !currentAudio().seeking &&
                Math.abs(currentAudio().currentTime / currentAudio().duration - fraction) < 0.04''', arg=fraction)

        await page.locator('#pb-loop').click()
        await page.locator('#pb-loop').click()
        assert await page.locator('#pb-loop').get_attribute('data-mode') == 'section'
        await page.evaluate('currentAudio().currentTime = regionEnd * currentAudio().duration - 0.4')
        await page.wait_for_function('''!currentAudio().seeking &&
            Math.abs(currentAudio().currentTime - regionStart * currentAudio().duration) < 2''')
        await page.locator('#pb-loop').click()

        old_time = await page.evaluate('currentAudio().currentTime')
        await row.locator('.track-title-link').click()
        await page.wait_for_url(f'{origin}/beats/{SLUG}/')
        audio = page.locator('#beat-audio')
        await page.wait_for_function('''() => {
            const audio = document.querySelector('#beat-audio');
            const resume = document.querySelector('#resume-transfer-button');
            return !audio.seeking && (!audio.paused || resume.getClientRects().length > 0);
        }''')
        assert abs(await audio.evaluate('a => a.currentTime') - old_time) < 3
        resume = page.locator('#resume-transfer-button')
        if await resume.is_visible():
            await resume.click()
        await page.wait_for_function('!document.querySelector("#beat-audio").paused')

        await page.locator('#bp-loop').click()
        await audio.evaluate('a => { a.currentTime = a.duration - 0.4; }')
        await page.wait_for_function('''() => {
            const audio = document.querySelector('#beat-audio');
            return audio.loop && !audio.seeking && !audio.paused && audio.currentTime < 2;
        }''')
        link = page.locator('a[download]')
        async with page.expect_download() as pending:
            await link.click()
        download = await pending.value
        assert download.suggested_filename == await link.get_attribute('download')
        assert hashlib.sha256((await download.path()).read_bytes()).digest() == hashlib.sha256((ROOT / f'{SLUG}.mp3').read_bytes()).digest()

        await page.locator(f'a[href="/?beat={SLUG}#contact"]').click()
        assert await page.locator('form[name="contact"] [name="beat"]').input_value() == SLUG
        print(f'{name}: layout, seeking, loops, transfer, exact download and contact prefill passed.', flush=True)
    finally:
        await browser.close()


async def main(origin):
    assert re.fullmatch(r'https://[a-f0-9]{8}\.nevere-audio-check-10ab549\.pages\.dev', origin)
    async with async_playwright() as playwright:
        await check(playwright.webkit, 'Desktop WebKit', {}, origin)
        await check(playwright.webkit, 'iPhone 13 emulation', playwright.devices['iPhone 13'], origin)
        await check(playwright.chromium, 'Pixel 7 emulation', playwright.devices['Pixel 7'], origin)


if __name__ == '__main__':
    asyncio.run(main(sys.argv[1]))
