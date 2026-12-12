import asyncio
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urljoin

from playwright.async_api import async_playwright


ROOT = Path(__file__).resolve().parent.parent
ORIGIN = (sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8794').rstrip('/')
CATALOG = json.loads(subprocess.check_output([
    'node', '--input-type=module', '-e',
    'import {catalog} from "./cloudflare/assets.mjs"; console.log(JSON.stringify(catalog));',
], cwd=ROOT))

MEDIA_STATE = '''a => ({
    time: a.currentTime, duration: a.duration, paused: a.paused, seeking: a.seeking,
    volume: a.volume, loop: a.loop, ready: a.readyState, source: a.currentSrc,
})'''
HOME_STATE = f'() => currentAudio() ? ({MEDIA_STATE})(currentAudio()) : null'


async def awaiting_state(probe, predicate, description):
    for _ in range(100):
        state = await probe()
        if state and predicate(state):
            return state
        await asyncio.sleep(0.05)
    raise AssertionError(f'{description}: {state}')


async def home_play(page, slug):
    await page.goto(f'{ORIGIN}/', wait_until='domcontentloaded')
    row = page.locator(f'.track[id="{slug}"]')
    await row.locator('.play-btn').evaluate('button => button.click()')
    state = await awaiting_state(
        lambda: page.evaluate(HOME_STATE),
        lambda audio: audio['time'] > 0.05 and not audio['paused'],
        'homepage audio did not start',
    )
    download_url = await row.locator('.track-dl').get_attribute('href')
    assert state['source'] == urljoin(f'{ORIGIN}/', download_url), state
    return row


async def home_seek(page, fraction):
    await page.locator('#pb-scrub').evaluate('''(bar, fraction) => {
        bar.value = Math.round(fraction * 1000);
        bar.dispatchEvent(new Event('input'));
        bar.dispatchEvent(new Event('change'));
    }''', fraction)
    return await awaiting_state(
        lambda: page.evaluate(HOME_STATE),
        lambda audio: not audio['seeking'] and abs(audio['time'] - audio['duration'] * fraction) < 2,
        f'homepage seek to {fraction:.0%}',
    )


async def transfer(page, row, playing):
    previous = await page.evaluate(HOME_STATE)
    async with page.expect_navigation(wait_until='domcontentloaded'):
        await row.locator('.track-title-link').evaluate('link => link.click()')
    audio = page.locator('#beat-audio')
    await awaiting_state(
        lambda: audio.evaluate(MEDIA_STATE),
        lambda state: state['ready'] >= 2 and not state['seeking'] and state['paused'] != playing
        and abs(state['time'] - previous['time']) < 2 and abs(state['volume'] - previous['volume']) < 0.001,
        f'playback transfer from {previous}',
    )
    return audio


async def check_beat(page, slug):
    row = await home_play(page, slug)
    for position in (0.22, 0.71, 0.41):
        await home_seek(page, position)

    homepage_loop = page.locator('#pb-loop')
    await homepage_loop.evaluate('button => button.click()')
    assert (await page.evaluate(HOME_STATE))['loop']
    await homepage_loop.evaluate('button => button.click()')
    assert await homepage_loop.get_attribute('data-mode') == 'section'
    start, end = await page.evaluate('''() => [regionStart, regionEnd].map(fraction => (
        fraction * currentAudio().duration
    ))''')
    for _ in range(2):
        # Advance close to the boundary so the real timeupdate handler wraps in under a second.
        await page.evaluate('end => { currentAudio().currentTime = end - 0.4; }', end)
        assert (await page.evaluate(HOME_STATE))['time'] > end - 1
        await awaiting_state(
            lambda: page.evaluate(HOME_STATE),
            lambda state: not state['seeking'] and start - 0.1 <= state['time'] < start + 2,
            'homepage section loop did not wrap',
        )
    await homepage_loop.evaluate('button => button.click()')
    audio = await transfer(page, row, playing=True)

    scrubber = page.locator('#bp-scrub')
    box = await scrubber.bounding_box()
    for position in (0.18, 0.82, 0.32):
        await scrubber.click(position={'x': box['width'] * position, 'y': box['height'] / 2})
        await awaiting_state(
            lambda: audio.evaluate(MEDIA_STATE),
            lambda state: not state['seeking'] and abs(state['time'] / state['duration'] - position) < 0.035,
            f'beat-page seek to {position:.0%}',
        )

    await page.locator('#bp-loop').click()
    assert (await audio.evaluate(MEDIA_STATE))['loop']
    await audio.evaluate('a => { a.currentTime = a.duration - 0.4; }')
    await awaiting_state(
        lambda: audio.evaluate(MEDIA_STATE),
        lambda state: not state['seeking'] and not state['paused'] and state['time'] < 2,
        'beat-page full loop did not wrap',
    )

    link = page.locator('a[download]')
    filename = await link.get_attribute('download')
    async with page.expect_download() as pending:
        await link.click()
    download = await pending.value
    assert download.suggested_filename == filename
    actual = hashlib.sha256((await download.path()).read_bytes()).digest()
    expected = hashlib.sha256((ROOT / f'{slug}.mp3').read_bytes()).digest()
    assert actual == expected, 'browser download integrity'
    await download.delete()

    row = await home_play(page, slug)
    await home_seek(page, 0.27)
    await page.locator('#pb-toggle').evaluate('button => button.click()')
    assert (await page.evaluate(HOME_STATE))['paused']
    audio = await transfer(page, row, playing=False)
    await page.locator('#resume-transfer-button').click()
    await awaiting_state(
        lambda: audio.evaluate(MEDIA_STATE),
        lambda state: not state['paused'] and state['time'] >= state['duration'] * 0.26,
        'transferred paused audio did not resume',
    )


async def test_group(browser, slugs):
    context = await browser.new_context(reduced_motion='reduce', accept_downloads=True)
    page = await context.new_page()
    page.set_default_timeout(8000)
    failures = []
    try:
        for slug in slugs:
            try:
                await check_beat(page, slug)
                print(f'{slug}: repeated seeks, section/full loops, playing/paused transfer and download passed', flush=True)
            except Exception as error:
                failures.append((slug, str(error)))
                print(f'{slug}: {error}', flush=True)
    finally:
        await context.close()
    return failures


async def check_browser_cache(browser):
    page = await browser.new_page()
    try:
        await page.goto(f'{ORIGIN}/', wait_until='domcontentloaded')
        requests = await page.evaluate('''async () => {
            const url = new URL('/airtime.mp3?browser-cache-test=1', location.href).href;
            for (let i = 0; i < 2; i++) {
                const response = await fetch(url);
                if (!response.ok) throw new Error(`Audio response ${response.status}`);
                await response.arrayBuffer();
            }
            return performance.getEntriesByName(url).map(entry => ({
                transferred: entry.transferSize,
                decoded: entry.decodedBodySize,
            }));
        }''')
        size = (ROOT / 'airtime.mp3').stat().st_size
        assert [request['decoded'] for request in requests] == [size, size], requests
        assert requests[0]['transferred'] >= size and requests[1]['transferred'] == 0, requests
        print('Chromium reused the cached full MP3 without a second network transfer.')
    finally:
        await page.close()


async def main():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(
            executable_path=os.environ.get('CHROMIUM_PATH'),
            args=['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
        )
        try:
            groups = await asyncio.gather(*(test_group(browser, CATALOG[index::4]) for index in range(4)))
            await check_browser_cache(browser)
        finally:
            await browser.close()
    failures = [failure for group in groups for failure in group]
    if failures:
        raise SystemExit(f'{len(failures)} beat browser checks failed')
    print(f'Passed Chromium checks for all {len(CATALOG)} catalog beats.')


if __name__ == '__main__':
    asyncio.run(main())
