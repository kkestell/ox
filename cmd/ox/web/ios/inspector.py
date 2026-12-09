"""One Simulator Safari page over webinspectord's length-prefixed binary plists."""
import asyncio
import json
import os
import plistlib
import struct
import uuid


async def run(*args):
    p = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.PIPE,
                                             stderr=asyncio.subprocess.PIPE)
    out, err = await p.communicate()
    if p.returncode:
        raise RuntimeError(f'{args[0]}: {err.decode().strip()}')
    return out.decode().strip()


class Inspector:
    def __init__(self, on_event):
        self.on_event = on_event
        self.keys = {'WIRConnectionIdentifierKey': str(uuid.uuid4()).upper()}
        self.pending = {}
        self.sequence = 0
        self.target = None
        self.ready = asyncio.Event()
        self.writer = None

    async def open(self, url, document_ready=None):
        self.url = url
        self.target = None
        self.ready.clear()
        udid = os.environ['OX_IOS_UDID']
        socket = await run('xcrun', 'simctl', 'getenv', udid, 'RWI_LISTEN_SOCKET')
        await run('xcrun', 'simctl', 'openurl', udid, url)
        if document_ready:
            await asyncio.wait_for(document_ready.wait(), 10)
        if not self.writer:
            self.reader, self.writer = await asyncio.open_unix_connection(socket)
            self.loop = asyncio.create_task(self.receive())
            self.send('reportIdentifier')
        else:
            self.send('forwardGetListing')
        try:
            await asyncio.wait_for(self.ready.wait(), 10)
        except TimeoutError:
            raise RuntimeError(f'inspector attach timed out: {url}, page={self.keys.get("WIRPageIdentifierKey")}, app={self.keys.get("WIRApplicationIdentifierKey")}') from None
        await self.outer('Target.setPauseOnStart', {'pauseOnStart': True})

    def send(self, selector, **args):
        data = plistlib.dumps(dict(__selector=f'_rpc_{selector}:', __argument=self.keys | args),
                              fmt=plistlib.FMT_BINARY)
        self.writer.write(struct.pack('>I', len(data)) + data)

    def detach(self):
        if 'WIRPageIdentifierKey' in self.keys:
            self.send('forwardDidClose')
            del self.keys['WIRPageIdentifierKey'], self.keys['WIRSenderKey']
        self.url = None

    def close(self):
        self.detach()
        self.loop.cancel()
        self.writer.close()
        for f in self.pending.values():
            f.cancel()

    async def receive(self):
        while True:
            size, = struct.unpack('>I', await self.reader.readexactly(4))
            p = plistlib.loads(await self.reader.readexactly(size))
            s, a = p['__selector'], p['__argument']
            if s in ('_rpc_reportConnectedApplicationList:', '_rpc_applicationConnected:'):
                apps = a['WIRApplicationDictionaryKey'] if s.startswith('_rpc_report') else {a['WIRApplicationIdentifierKey']: a}
                for app, info in apps.items():
                    if info.get('WIRApplicationBundleIdentifierKey') == 'com.apple.mobilesafari' and app != self.keys.get('WIRApplicationIdentifierKey'):
                        self.keys['WIRApplicationIdentifierKey'] = app
                        self.send('forwardGetListing')
            elif s == '_rpc_applicationSentListing:' and 'WIRPageIdentifierKey' not in self.keys:
                if not self.url or a['WIRApplicationIdentifierKey'] != self.keys.get('WIRApplicationIdentifierKey'):
                    continue
                for page in a['WIRListingKey'].values():
                    if page.get('WIRURLKey') == self.url:
                        self.keys.update(WIRPageIdentifierKey=page['WIRPageIdentifierKey'],
                                         WIRSenderKey=str(uuid.uuid4()).upper())
                        self.send('forwardSocketSetup', WIRMessageDataTypeChunkSupportedKey=0)
                        break
            elif s == '_rpc_applicationSentData:':
                if a.get('WIRDestinationKey') != self.keys.get('WIRSenderKey'):
                    continue
                msg = json.loads(a['WIRMessageDataKey'])
                target = None
                if msg.get('method') == 'Target.dispatchMessageFromTarget':
                    target = msg['params']['targetId']
                    msg = json.loads(msg['params']['message'])
                if 'id' in msg:
                    f = self.pending.pop(msg['id'])
                    if not f.cancelled():
                        if 'error' in msg:
                            f.set_exception(RuntimeError(msg['error']['message']))
                        else:
                            f.set_result(msg['result'])
                elif msg.get('method') == 'Target.targetCreated' and self.target is None:
                    self.target = msg['params']['targetInfo']['targetId']
                    self.ready.set()
                else:
                    self.on_event(target, msg)

    def request(self, method, params):
        self.sequence += 1
        f = asyncio.get_running_loop().create_future()
        self.pending[self.sequence] = f
        return dict(id=self.sequence, method=method, params=params), f

    async def outer(self, method, params):
        msg, f = self.request(method, params)
        self.send('forwardSocketData', WIRSocketDataKey=json.dumps(msg).encode())
        return await f

    async def call(self, method, params=None, target=None):
        msg, f = self.request(method, params or {})
        await self.outer('Target.sendMessageToTarget', dict(targetId=target or self.target,
                                                             message=json.dumps(msg)))
        return await f


async def http_page(body, hits, document_ready=None):
    async def serve(reader, writer):
        try:
            request = await reader.readuntil(b'\r\n\r\n')
            path = request.split(b' ')[1].decode()
            hits.append(path)
            if document_ready and path == '/ready':
                document_ready.set()
            writer.write(b'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n'
                         + f'Content-Length: {len(body)}\r\n\r\n'.encode() + body)
            await writer.drain()
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            writer.close()
    server = await asyncio.start_server(serve, '127.0.0.1', 0)
    return server, f'http://127.0.0.1:{server.sockets[0].getsockname()[1]}/'
