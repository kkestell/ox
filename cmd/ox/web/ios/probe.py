"""Test native pre-script injection and request fulfillment independent of Playwright."""
import asyncio
import json
from inspector import Inspector, http_page


async def main():
    hits = []
    server, url = await http_page(b'<script>window.first=window.fromBootstrap ?? null</script>', hits)
    events = asyncio.Queue()
    i = Inspector(lambda target, msg: events.put_nowait(msg))

    async def call(method, params=None):
        result = await i.call(method, params)
        print(method, json.dumps(params), '=>', json.dumps(result)[:500], flush=True)
        return result

    async def event(name):
        while True:
            msg = await events.get()
            if msg['method'] == name:
                print(name, json.dumps(msg['params'])[:500], flush=True)
                return msg['params']

    async with server, asyncio.timeout(30):
        await i.open(url)
        try:
            await call('Page.enable')
            await call('Network.enable')
            await call('Page.setBootstrapScript', {'source': 'window.fromBootstrap="before inline"'})
            await call('Page.reload')
            await event('Page.loadEventFired')
            assert (await call('Runtime.evaluate', {'expression': 'window.first'}))['result']['value'] == 'before inline'
            await call('Network.setInterceptionEnabled', {'enabled': True})
            await call('Network.addInterception', {'url': url+'intercept', 'stage': 'request'})
            await call('Runtime.evaluate', {'expression': 'window.answer=fetch("/intercept").then(r=>r.text());void 0'})
            req = await event('Network.requestIntercepted')
            await call('Network.interceptRequestWithResponse', dict(requestId=req['requestId'], content='from inspector',
                       base64Encoded=False, mimeType='text/plain', status=200, statusText='OK', headers={}))
            promise = (await call('Runtime.evaluate', {'expression': 'window.answer'}))['result']['objectId']
            assert (await call('Runtime.awaitPromise', dict(promiseObjectId=promise, returnByValue=True)))['result']['value'] == 'from inspector'
            print('HTTP server paths:', hits)
            assert '/intercept' not in hits
        finally:
            i.close()


if __name__ == '__main__':
    asyncio.run(main())
