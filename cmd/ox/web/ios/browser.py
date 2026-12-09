#!/usr/bin/env python3
"""Spike executablePath: Playwright's WebKit pipe on fd 3/4, one real Safari tab."""
import asyncio
import base64
import json
import os
import time
import uuid
from inspector import Inspector, http_page, run


# UITapGestureRecognizer.maximumIntervalBetweenSuccessiveTaps on the target iOS 27.2 runtime.
MULTI_TAP_WINDOW = 0.350


def log(*parts):
    if path := os.getenv('OX_IOS_LOG'):
        with open(path, 'a') as out:
            print(*parts, file=out)


class Bridge:
    def __init__(self):
        self.out = os.fdopen(4, 'wb')
        self.page = None
        self.ctx = None
        self.prefix = 'ox-ios-nav-' + uuid.uuid4().hex + ':'
        self.hook = (f'navigation.addEventListener("currententrychange", () => console.debug('
                     f'{json.dumps(self.prefix)} + location.href));\n')
        self.server = None
        self.i = Inspector(self.event)
        self.axe = os.environ['OX_IOS_AXE']
        self.udid = os.environ['OX_IOS_UDID']
        self.tap_lock = asyncio.Lock()
        self.next_single_tap = 0.0

    def send(self, msg):
        self.out.write(json.dumps(msg, separators=(',', ':')).encode() + b'\0')
        self.out.flush()

    def emit(self, target, msg):
        if target:
            msg = dict(method='Target.dispatchMessageFromTarget',
                       params=dict(targetId=target, message=json.dumps(msg)))
        self.send(msg | dict(pageProxyId=self.page))

    def navigated(self, result):
        if self.navigation and not self.navigation.done():
            self.navigation.set_result(result)

    def event(self, target, msg):
        m, p = msg['method'], msg.get('params', {})
        log('event', m, str(p)[:240])
        if m == 'Page.frameNavigated':
            self.frame = p['frame']['id']
            self.navigated(dict(loaderId=p['frame']['loaderId']))
        elif m in ('Page.loadEventFired', 'Page.domContentEventFired'):
            p['frameId'] = self.frame
        elif m == 'Console.messageAdded' and p['message']['text'].startswith(self.prefix):
            self.navigated({})
            msg = dict(method='Page.navigatedWithinDocument', params=dict(frameId=self.frame,
                       url=p['message']['text'][len(self.prefix):]))
        elif m in ('Network.requestWillBeSent', 'Network.requestIntercepted') and 'postData' in p['request']:
            p['request']['postData'] = base64.b64encode(p['request']['postData'].encode()).decode()
        elif m == 'Runtime.executionContextCreated' and p['context']['type'] == 'normal':
            self.emit(target, msg)
            msg = dict(method=m, params=dict(context=p['context'] | dict(id=-p['context']['id'],
                       type='user', name=self.world)))
        elif m == 'Target.didCommitProvisionalTarget':
            self.i.target = p['newTargetId']
        self.emit(target, msg)

    async def page_command(self, target, m, p):
        call = lambda method, params: self.i.call(method, params, target)
        if m == 'Runtime.evaluate' and p.get('contextId', 0) < 0:
            p['contextId'] *= -1
        if m == 'Page.getResourceTree':
            result = await call(m, p)
            self.frame = result['frameTree']['frame']['id']
            return result
        if m == 'Page.createUserWorld':
            if p['name'] != self.world:
                raise ValueError('only the Playwright utility world is mapped')
            return {}
        if m == 'Page.setBootstrapScript':
            p['source'] = self.hook + p.get('source', '')
        if m in ('Page.goBack', 'Page.goForward'):
            await call('Runtime.evaluate', dict(expression='history.' + ('back' if m.endswith('Back') else 'forward') + '()'))
            return {}
        if m == 'DOM.resolveNode' and 'objectId' in p:
            result = await call('Runtime.callFunctionOn', dict(objectId=p['objectId'], functionDeclaration='function(){return this}'))
            return dict(object=result['result'])
        if m in ('DOM.getContentQuads', 'DOM.scrollIntoViewIfNeeded'):
            fn = ('return Array.from(this.getClientRects(),r=>[r.left,r.top,r.right,r.top,r.right,r.bottom,r.left,r.bottom])'
                  if m == 'DOM.getContentQuads' else 'this.scrollIntoView({block:"nearest",inline:"nearest"})')
            result = await call('Runtime.callFunctionOn', dict(objectId=p['objectId'], returnByValue=True,
                                functionDeclaration='function(){'+fn+'}'))
            if result.get('wasThrown'):
                raise ValueError(result['result']['description'])
            return dict(quads=result['result']['value']) if m == 'DOM.getContentQuads' else {}
        if m == 'DOM.describeNode' and 'objectId' in p:
            return dict(ownerFrameId=self.frame)  # Single main frame only.
        # These configure patched desktop WebKit to resemble a phone. Keep real Safari instead.
        if m in ('Page.setScreenSizeOverride', 'Page.setTouchEmulationEnabled', 'Page.overrideUserAgent',
                 'Page.overrideSetting', 'Page.setForcedColors', 'Network.setEmulateOfflineState'):
            return {}
        return await call(m, p)

    async def command(self, m, p):
        if m == 'Playwright.enable':
            return {}
        if m == 'Playwright.createContext':
            if self.ctx:
                raise ValueError('one logical context at a time')
            self.ctx = uuid.uuid4().hex
            return dict(browserContextId=self.ctx)
        if m in ('Playwright.setDownloadBehavior', 'Playwright.setLanguages'):
            return {}
        if m == 'Playwright.createPage':
            if self.page:
                raise ValueError('one Safari tab at a time')
            self.page = uuid.uuid4().hex
            self.frame = self.navigation = None
            self.world = '__playwright_utility_world__'
            ready = asyncio.Event()
            self.server, url = await http_page(b'<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
                                               b'<body onpageshow="fetch(\'/ready\')">', [], ready)
            await self.i.open(url, ready)
            self.send(dict(method='Playwright.pageProxyCreated', params=dict(pageProxyId=self.page, browserContextId=self.ctx)))
            self.emit(None, dict(method='Target.targetCreated', params=dict(targetInfo=dict(type='page', targetId=self.i.target))))
            return dict(pageProxyId=self.page)
        if m in ('Playwright.closePage', 'Playwright.deleteContext'):
            if self.page:
                self.i.detach()
                self.server.close()
                # Close this Safari tab (Command+W), not just the inspector connection.
                await run(self.axe, 'key-combo', '--modifiers', '227', '--key', '26', '--udid', self.udid)
                self.send(dict(method='Playwright.pageProxyDestroyed', params=dict(pageProxyId=self.page)))
                self.page = None
            if m.endswith('deleteContext'):
                self.ctx = None
            return {}
        if m == 'Playwright.navigate':
            self.navigation = asyncio.get_running_loop().create_future()
            await self.i.call('Runtime.evaluate', dict(expression=f'location.assign({json.dumps(p["url"])})'))
            return await asyncio.wait_for(self.navigation, 12)
        if m == 'Target.resume':
            return await self.i.outer(m, p)
        if m in ('Emulation.setDeviceMetricsOverride', 'Emulation.setOrientationOverride',
                 'Dialog.enable', 'Emulation.setActiveAndFocused', 'Emulation.setAuthCredentials'):
            return {}
        if m == 'Input.dispatchMouseEvent':
            if p['button'] not in ('none', 'left') or p['modifiers'] or p.get('clickCount', 1) != 1:
                raise ValueError('only unmodified left taps supported')
            if p['type'] == 'up':
                # Measured with trusted touchstart on this portrait iPhone 17 Pro,
                # expanded bottom address bar, unzoomed page. Units: points, not pixels.
                x, y = p['x'], p['y'] + 62
                # clickCount=1 means a new gesture, not the next contact in a double tap.
                async with self.tap_lock:
                    loop = asyncio.get_running_loop()
                    remaining = self.next_single_tap - loop.time()
                    if remaining > 0:
                        await asyncio.sleep(remaining)
                    log('tap-begin', x, y, time.time_ns() // 1_000_000)
                    await run(self.axe, 'tap', '--udid', self.udid, '-x', str(x), '-y', str(y), '--tap-style', 'physical')
                    self.next_single_tap = loop.time() + MULTI_TAP_WINDOW
                    log('tap', x, y, time.time_ns() // 1_000_000)
            return {}
        raise ValueError('unsupported browser command '+m)

    async def handle(self, msg):
        m, p = msg['method'], msg.get('params', {})
        target = None
        if m == 'Playwright.close':
            os._exit(0)
        if m == 'Target.sendMessageToTarget':
            self.send(dict(id=msg['id'], pageProxyId=self.page, result={}))
            target, msg = p['targetId'], json.loads(p['message'])
            m, p = msg['method'], msg.get('params', {})
        log('command', m, str(p)[:160])
        try:
            result = await (self.page_command(target, m, p) if target else self.command(m, p))
            reply = dict(id=msg['id'], result=result)
        except Exception as e:
            log('error', m, repr(e))
            reply = dict(id=msg['id'], error=dict(message=f'{m}: {e}'))
        if target:
            self.emit(target, reply)
        else:
            self.send(reply | ({'pageProxyId': msg['pageProxyId']} if 'pageProxyId' in msg else {}))


async def main():
    bridge = Bridge()
    reader = asyncio.StreamReader(limit=16*1024*1024)
    await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), os.fdopen(3, 'rb', 0))
    async with asyncio.TaskGroup() as group:
        while True:
            try:
                msg = await reader.readuntil(b'\0')
            except asyncio.IncompleteReadError:
                return
            group.create_task(bridge.handle(json.loads(msg[:-1])))


if __name__ == '__main__':
    asyncio.run(main())
