"""Exercise representative audio and contact flows in desktop and mobile layouts."""

import asyncio
import hashlib
from pathlib import Path
import re
import sys

from playwright.async_api import TimeoutError as PlaywrightTimeout, async_playwright, expect


ROOT = Path(__file__).resolve().parent.parent
SLUG = 'airtime'


async def wait_for_state(page, predicate, description, arg=None):
    for _ in range(100):
        if await page.evaluate(predicate, arg):
            return
        await asyncio.sleep(0.1)
    raise AssertionError(description)


async def check(engine, name, settings, origin):
    browser = await engine.launch()
    try:
        context = await browser.new_context(
            **{key: value for key, value in settings.items() if key != 'default_browser_type'},
            accept_downloads=True,
            reduced_motion='reduce',
        )
        page = await context.new_page()
        touch = settings.get('has_touch', False)
        media_failures = []
        def record_response(response):
            if '.mp3' in response.url and response.status >= 400:
                media_failures.append((response.status, response.url))
        page.on('response', record_response)

        async def activate(locator):
            await locator.evaluate("element => element.scrollIntoView({block:'center', behavior:'instant'})")
            if touch:
                await locator.tap()
            else:
                await locator.click()

        if touch:
            # Test normal motion, since reduced motion already bypassed scroll reveals.
            await page.emulate_media(reduced_motion='no-preference')
            await page.goto(origin + '/', wait_until='load')
            await wait_for_state(page, '''() => {
                const sections = [...document.querySelectorAll('.reveal')];
                const rows = [...document.querySelectorAll('.track:not(.hidden)')];
                return window.scrollY === 0 && sections.length > 0 && rows.length > 0 &&
                    sections.every(el => getComputedStyle(el).opacity === '1') &&
                    rows.every(el => getComputedStyle(el).opacity === '1' &&
                        !el.classList.contains('pending'));
            }''', 'mobile catalog was hidden before scrolling')
            await page.emulate_media(reduced_motion='reduce')
            # A same-document hash navigation does not run the startup deep-link handler.
            await page.goto('about:blank')

        await page.goto(f'{origin}/#{SLUG}', wait_until='domcontentloaded')
        assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'horizontal overflow'
        row = page.locator(f'.track[id="{SLUG}"]')
        assert 'hidden' not in (await row.get_attribute('class')).split(), 'shared track is still paginated out'
        await page.locator(f'.track[id="{SLUG}"].highlight').wait_for()
        await activate(row.locator('.play-btn'))
        await wait_for_state(page, 'currentAudio() && !currentAudio().paused && currentAudio().currentTime > 0.1',
                             'homepage audio did not start')

        for fraction in (0.19, 0.65, 0.36):
            box = await page.locator('#pb-scrub').bounding_box()
            point = (box['x'] + box['width'] * fraction, box['y'] + box['height'] / 2)
            if touch:
                await page.touchscreen.tap(*point)
            else:
                await page.mouse.click(*point)
            try:
                await wait_for_state(page, '''fraction => !currentAudio().seeking &&
                    Math.abs(currentAudio().currentTime / currentAudio().duration - fraction) < 0.04''',
                    f'homepage seek to {fraction:.0%} did not settle', fraction)
            except AssertionError:
                print('SEEK_DIAGNOSTICS', await page.evaluate('''() => {
                    const a = currentAudio();
                    return { slider: document.querySelector('#pb-scrub').value,
                        time: a.currentTime, duration: a.duration, seeking: a.seeking,
                        paused: a.paused, readyState: a.readyState,
                        networkState: a.networkState, error: a.error?.code ?? null,
                        seekable: Array.from({length: a.seekable.length}, (_, i) =>
                            [a.seekable.start(i), a.seekable.end(i)]) };
                }'''), 'media failures:', media_failures, flush=True)
                raise

        await activate(page.locator('#pb-loop'))
        await activate(page.locator('#pb-loop'))
        assert await page.locator('#pb-loop').get_attribute('data-mode') == 'section'
        await page.evaluate('currentAudio().currentTime = regionEnd * currentAudio().duration - 0.4')
        await wait_for_state(page, '''!currentAudio().seeking &&
            Math.abs(currentAudio().currentTime - regionStart * currentAudio().duration) < 2''',
            'homepage section loop did not wrap')
        await activate(page.locator('#pb-loop'))

        old_time = await page.evaluate('currentAudio().currentTime')
        await activate(row.locator('.track-title-link'))
        await page.wait_for_url(f'{origin}/beats/{SLUG}/')
        audio = page.locator('#beat-audio')
        await wait_for_state(page, '''() => {
            const audio = document.querySelector('#beat-audio');
            const resume = document.querySelector('#resume-transfer-button');
            return !audio.seeking && (!audio.paused || resume.getClientRects().length > 0);
        }''', 'transferred player did not play or offer a resume control')
        assert abs(await audio.evaluate('a => a.currentTime') - old_time) < 3
        resume = page.locator('#resume-transfer-button')
        if await resume.is_visible():
            await activate(resume)
        await wait_for_state(page, '!document.querySelector("#beat-audio").paused', 'transferred audio did not resume')

        await audio.evaluate('''a => {
            window.loopEvents = [];
            for (const type of ['play','playing','pause','seeking','seeked','waiting','stalled','ended','error','timeupdate']) {
                a.addEventListener(type, () => {
                    window.loopEvents.push({type, time:a.currentTime, duration:a.duration,
                        paused:a.paused, seeking:a.seeking, ended:a.ended, ready:a.readyState,
                        network:a.networkState, error:a.error?.code ?? null});
                    if (window.loopEvents.length > 100) window.loopEvents.shift();
                });
            }
        }''')
        await activate(page.locator('#bp-loop'))
        await audio.evaluate('a => { a.currentTime = a.duration - 0.4; }')
        try:
            await wait_for_state(page, '''() => {
                const audio = document.querySelector('#beat-audio');
                return audio.loop && !audio.seeking && !audio.paused && audio.currentTime < 2;
            }''', 'beat page full loop did not wrap')
        except AssertionError:
            print('LOOP_DIAGNOSTICS', await page.evaluate('window.loopEvents'),
                  'media failures:', media_failures, flush=True)
            raise
        # Pausing with looping enabled must not start playback again.
        await activate(page.locator('#bp-play'))
        await wait_for_state(page, 'document.querySelector("#beat-audio").paused',
                             'looping player did not pause')
        await asyncio.sleep(1.8)
        assert await audio.evaluate('a => a.paused'), 'loop recovery restarted a paused track'
        link = page.locator('a[download]')
        async with page.expect_download() as pending:
            await activate(link)
        download = await pending.value
        assert download.suggested_filename == await link.get_attribute('download')
        assert hashlib.sha256((await download.path()).read_bytes()).digest() == hashlib.sha256((ROOT / f'{SLUG}.mp3').read_bytes()).digest()

        await activate(page.locator(f'a[href="/?beat={SLUG}#contact"]'))
        await page.wait_for_url(f'{origin}/?beat={SLUG}#contact')
        await expect(page.locator('form[name="contact"] [name="beat"]')).to_have_value(SLUG)
        if touch:
            contact_field = page.locator('form[name="contact"] [name="email"]')
            assert await contact_field.evaluate('input => parseInt(getComputedStyle(input).fontSize, 10)') >= 16
        print(f'{name}: layout, seeking, loops, transfer, exact download and contact prefill passed.', flush=True)
    finally:
        await browser.close()


async def main(origin):
    assert re.fullmatch(r'https://[a-f0-9]{8}\.nevere-audio-check-10ab549\.pages\.dev', origin)
    async with async_playwright() as playwright:
        failures = []
        for engine, name, settings in (
            (playwright.webkit, 'Desktop WebKit', {}),
            (playwright.webkit, 'iPhone 13 emulation', playwright.devices['iPhone 13']),
            (playwright.chromium, 'Pixel 7 emulation', playwright.devices['Pixel 7']),
        ):
            try:
                await check(engine, name, settings, origin)
            except (AssertionError, PlaywrightTimeout) as error:
                import traceback
                traceback.print_exc()
                failures.append(name)
                print(f'{name} failed: {error}', flush=True)
        assert not failures, ', '.join(failures)


if __name__ == '__main__':
    asyncio.run(main(sys.argv[1]))
