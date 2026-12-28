"""Loopback-only live WebApp host. Hugo owns rendering and live reload;
Server owns UCReg sessions, and the existing portable runtime owns browser APIs.
No website checkout, native runtime, or production credentials are required.
"""
from __future__ import annotations

import argparse
import asyncio
import errno
import importlib
from http.client import HTTPException
import json
import logging
import os
import secrets
import shutil
import subprocess
from pathlib import Path
import sys
from socketserver import ThreadingMixIn
import socket
from threading import Thread
from urllib.parse import quote, unquote, urlsplit
from wsgiref.simple_server import WSGIServer, make_server

from aiohttp.web_log import AccessLogger
from aiohttp import ClientConnectionError, ClientConnectorError, ClientSession, ClientTimeout, DummyCookieJar, WSMsgType, web

import CinterRuntime as runtime

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
SERVER = ROOT.parent / 'CinterForgeServer'
sys.path.insert(0, str(SERVER))
from cf.hosted.ucreg import LocalAPI, Registry, RegistryError, session, account_snapshot, PORT as UCREG_PORT
from cf.hosted import cloudflare_runtime

WEBAPP_PORT = 20380
HUGO_PORT = 20381
RUNTIME_PORT = 20383
CONVERTER_PORT = 20340
CRAFTMASTER_PORT = 20330
CRAFTMASTER = ROOT.parent / 'cinterforge-craftmaster'
REVISION = 'Cloudflare-Local-Integration-03'
CONVERTER = ROOT.parent / 'CinterForgeConverter'
CONVERTER_PREFIX = '/creative-suite/media-encoder/'
ASSET_PREFIX = '/assets-library/SVG/Assets/'
PUBLIC_REGISTRY_URL = 'https://regzips.ucreg.io/reg/Cards.zip'
PUBLIC_REGISTRY_LIMIT = 128 * 1024 * 1024
PUBLIC_IMAGE_LIMIT = 12 * 1024 * 1024
PUBLIC_IMAGE_HOSTS = frozenset(('ucreg.io', 'cards.scryfall.io', 'c1.scryfall.com',
                               'images.pokemontcg.io', 'images.ygoprodeck.com'))


def public_image_url(raw):
    # Only the known public card-image origins, never a generic URL proxy.
    try:
        parts = urlsplit(raw)
        if (not raw or len(raw) > 4096 or any(ord(c) < 33 for c in raw) or '\\' in raw
                or parts.scheme != 'https' or parts.hostname not in PUBLIC_IMAGE_HOSTS
                or parts.netloc != parts.hostname or parts.fragment):
            raise ValueError('invalid origin')
        if parts.hostname == 'ucreg.io':
            path = unquote(parts.path)
            prefix = '/reg/cards/'
            name = path[len(prefix):]
            if not path.startswith(prefix) or not name or '/' in name or '\\' in name or not name.lower().endswith(('.jpg','.jpeg','.png','.webp','.gif')):
                raise ValueError('not a public card path')
        return raw
    except ValueError as exc:
        raise RegistryError('Invalid public Card image URL', 400) from exc


# Keep hop-by-hop headers and private session credentials off the upstreams.
REQUEST_HEADERS = ('Accept', 'Content-Type', 'Range', 'If-Range', 'If-None-Match',
                   'If-Modified-Since', 'Origin', 'Sec-Fetch-Site', 'Host')
RESPONSE_HEADERS = ('Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges',
                    'Cache-Control', 'ETag', 'Last-Modified', 'Location', 'Content-Encoding',
                    'Content-Disposition', 'Vary', 'Content-Security-Policy', 'Access-Control-Allow-Origin')


class RuntimeServer(ThreadingMixIn, WSGIServer):
    daemon_threads = True


class LiveAccessLogger(AccessLogger):
    def log(self, request, response, time):
        # Keep normal diagnostic access logging, but never log federation proof
        # or state in a callback query. Referer is excluded by the runner format.
        if request is not None and request.path.startswith('/api/v1/auth/callback/'):
            self.logger.info('%s "%s %s" %s %s', request.remote, request.method,
                             request.path, response.status, response.body_length)
        else:
            super().log(request, response, time)


class LiveAPI(LocalAPI):
    def __init__(self, registry, *, hugo_origin=f'http://127.0.0.1:{HUGO_PORT}',
                 runtime_origin=f'http://127.0.0.1:{RUNTIME_PORT}',
                 builds=None, converter_frontend=None, converter_grant=None,
                 converter_origin=f'http://127.0.0.1:{CONVERTER_PORT}', browser_assets=None, lobby_game=None, account_policy=False, restricted_site=None, origin=None, worker_token=None):
        super().__init__(registry, None, origin=origin, strict_origin=restricted_site is not None)
        self.restricted_site = Path(restricted_site).resolve() if restricted_site else None
        if self.restricted_site is not None and (not account_policy or not origin or not (self.restricted_site/'index.html').is_file()):
            raise RuntimeError('Restricted local preview requires built site, explicit origin and real account policy')
        self.worker_token = worker_token
        if worker_token is not None and registry is not None:
            raise RuntimeError("Local Workers accounts cannot use a native account database")
        self.account_policy = account_policy
        self.runtime_owner = secrets.token_urlsafe(48) if account_policy else None
        self.hugo_origin = hugo_origin
        self.runtime_origin = runtime_origin
        self.builds = Path(builds).resolve() if builds is not None else None
        self.converter_frontend = Path(converter_frontend).resolve() if converter_frontend is not None else None
        self.converter_grant = converter_grant
        self.converter_origin = converter_origin
        self.browser_assets = Path(browser_assets).resolve() if browser_assets is not None else None
        self.lobby_game = Path(lobby_game).resolve() if lobby_game is not None else None
        self.craftmaster_process = None
        self.craftmaster_lock = asyncio.Lock()

    @web.middleware
    async def guard(self, request, handler):
        response = await super().guard(request, handler)
        if self.account_policy and not response.prepared:
            response.headers['Cache-Control'] = 'no-store'
        return response

    async def worker_account(self, request, path=None):
        headers = {name: request.headers[name] for name in ('Authorization','Cookie','Content-Type','X-CSRF-Token') if name in request.headers}
        # The trusted gateway derives this marker from the real validated Host,
        # never forwards a browser-supplied private header. Callback origin is
        # the registered localhost WebApp, not workerd's private port.
        federation = (request.path == '/api/v1/auth/providers' or request.path == '/api/v1/auth/start'
                      or request.path.startswith('/api/v1/auth/callback/'))
        if federation and self.origin == f'http://localhost:{WEBAPP_PORT}' and request.host == f'localhost:{WEBAPP_PORT}':
            headers['X-Cinter-Browser-Origin'] = self.origin
            if 'Origin' in request.headers:
                headers['Origin'] = request.headers['Origin']
        if request.path == '/api/v1/registry/bulk' and request.method == 'POST':
            if request.content_type != 'multipart/form-data':
                raise RegistryError('CSV upload required', 415)
            form = await request.post()
            upload = form.get('csv')
            if not isinstance(upload, web.FileField):
                raise RegistryError('CSV upload failed')
            try:
                content = upload.file.read(1024*1024+1)
                if len(content) > 1024*1024: raise RegistryError('CSV too large', 413)
                body = json.dumps({'type': form.get('type', 'cards'), 'csv': content.decode('utf-8-sig')}, ensure_ascii=False).encode()
            except UnicodeError as exc:
                raise RegistryError('Invalid CSV encoding or format') from exc
            finally:
                upload.file.close()
            headers['Content-Type'] = 'application/json'
        else:
            body = await request.read() if request.can_read_body else None
        try:
            status, payload, upstream_headers = await asyncio.to_thread(cloudflare_runtime.account_request,
                request.method, path or request.rel_url.raw_path_qs, self.worker_token, body, headers, port=cloudflare_runtime.ACCOUNT_PORT, response_headers=True)
        except (OSError, RuntimeError, ValueError, HTTPException) as exc:
            raise RegistryError('Local Workers account service unavailable', 503) from exc
        if (status == 200 and request.method == 'GET' and not self.account_policy
                and request.path == '/api/v1/accounts/me'
                and self.origin == f'http://localhost:{WEBAPP_PORT}'
                and request.host == f'localhost:{WEBAPP_PORT}'):
            try:
                from cf.io.CinterSteam import resolve_linked_steam_profiles
                snapshot = json.loads(payload)
                if await resolve_linked_steam_profiles(snapshot):
                    payload = json.dumps(snapshot, ensure_ascii=False).encode('utf-8')
            except (ImportError, OSError, RuntimeError, ValueError, TypeError) as exc:
                logging.getLogger(__name__).warning('Optional Steam profile lookup unavailable: %s', type(exc).__name__)
        response = web.Response(body=payload, status=status, content_type='application/json')
        if request.path == '/api/v1/accounts/me':
            response.headers['Cache-Control'] = 'no-store'
        if federation:
            response.headers['Cache-Control'] = 'no-store'
            response.headers['Referrer-Policy'] = 'no-referrer'
        for name, value in upstream_headers:
            if name.lower() == 'set-cookie':
                response.headers.add('Set-Cookie',value)
            elif name.lower() == 'location' and status == 303 and federation and value == '/?account=1':
                response.headers['Location'] = value
        return response

    @web.middleware
    async def worker_account_routes(self, request, handler):
        # Route only the canonical account and registry namespaces to the Worker.
        # Never fall back to a second account database.
        if self.worker_token and request.path.startswith(('/api/v1/auth/', '/api/v1/accounts/', '/api/v1/admin/', '/api/v1/registry/')):
            return await self.worker_account(request)
        return await handler(request)

    async def upstreams(self, app):
        # Do not store upstream cookies or follow redirects on behalf of the caller.
        async with ClientSession(cookie_jar=DummyCookieJar(), auto_decompress=False,
                                 timeout=ClientTimeout(total=None, sock_connect=5)) as client:
            self.client = client
            yield

    async def proxy(self, request, origin, *, path=None, runtime_api=False, converter=False):
        if runtime_api and self.account_policy and any(key in request.query for key in ("route", "resource")):
            raise RegistryError("Runtime route aliases are unavailable in account policy", 400)
        headers = {key: request.headers[key] for key in REQUEST_HEADERS if key in request.headers}
        if not runtime_api:
            for key in ('Host', 'Origin', 'Sec-Fetch-Site', 'If-None-Match', 'If-Modified-Since'):
                headers.pop(key, None)
        if runtime_api and self.runtime_owner:
            headers['X-Cinter-Runtime-Owner'] = self.runtime_owner
        if converter:
            headers['X-Cinter-Converter-Owner'] = self.converter_grant
        target = origin + (path if path is not None else request.rel_url.raw_path_qs)
        if request.headers.get('Upgrade', '').lower() == 'websocket':
            # Only Hugo's actual live-reload websocket is exposed.
            if runtime_api or request.path != '/livereload':
                raise RegistryError('Unsupported websocket', 404)
            if request.headers.get('Origin') not in (None, f'http://{request.host}'):
                raise RegistryError('Cross-origin live reload refused', 403)
            protocols = tuple(p.strip() for p in request.headers.get('Sec-WebSocket-Protocol', '').split(',') if p.strip())
            # Hugo was configured with the public 20380 baseURL. Preserve that
            # Host/Origin pair rather than presenting its internal 20381 origin.
            async with self.client.ws_connect(target, origin=f'http://{request.host}',
                                              headers={'Host':request.host}, protocols=protocols) as upstream:
                downstream = web.WebSocketResponse(protocols=(upstream.protocol,) if upstream.protocol else ())
                await downstream.prepare(request)

                async def pipe(source, destination):
                    async for item in source:
                        if item.type == WSMsgType.TEXT:
                            await destination.send_str(item.data)
                        elif item.type == WSMsgType.BINARY:
                            await destination.send_bytes(item.data)
                        else:
                            break

                tasks = [asyncio.create_task(pipe(downstream, upstream)),
                         asyncio.create_task(pipe(upstream, downstream))]
                try:
                    done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    for task in done:
                        task.result()
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    await downstream.close()
                return downstream
        body = await request.read() if request.can_read_body else None
        async with self.client.request(request.method, target, data=body, headers=headers,
                                       allow_redirects=False) as upstream:
            outgoing = {key: upstream.headers[key] for key in RESPONSE_HEADERS if key in upstream.headers}
            if self.account_policy and runtime_api:
                outgoing['Cache-Control'] = 'no-store'
                for header in ('ETag', 'Last-Modified'):
                    outgoing.pop(header, None)
            if converter and outgoing.get('Location') == '/assets/AssetGallery.html':
                outgoing['Location'] = ASSET_PREFIX + 'AssetGallery.html'
            if origin == self.hugo_origin:
                outgoing['Cache-Control'] = 'no-store'
                outgoing['X-Cinter-WebApp-Revision'] = REVISION
            response = web.StreamResponse(status=upstream.status, headers=outgoing)
            response.headers['X-Content-Type-Options'] = 'nosniff'
            await response.prepare(request)
            if request.method != 'HEAD':
                async for chunk in upstream.content.iter_chunked(128 * 1024):
                    await response.write(chunk)
            await response.write_eof()
            return response

    async def public_registry(self, request):
        if request.method not in ('GET', 'HEAD') or request.query:
            raise RegistryError('Unsupported public Registry request', 400)
        # Local authoring uses the actual Registry producer's complete archive,
        # not the empty account database or an invented sample dataset.
        if self.builds is not None:
            for relative in ('Registry/Output/Upload/Cards.zip', 'Registry/Upload/Cards.zip', 'Registry/Cards.zip'):
                candidate = self.builds / relative
                if not candidate.is_file() or candidate.is_symlink() or not candidate.resolve().is_relative_to(self.builds):
                    continue
                with candidate.open('rb') as stream:
                    valid = stream.read(4) == b'PK\x03\x04'
                if not valid or candidate.stat().st_size > PUBLIC_REGISTRY_LIMIT:
                    raise RegistryError(f'Invalid local Registry archive: {relative}', 503)
                return web.FileResponse(candidate, headers={'Content-Type': 'application/zip', 'Cache-Control': 'no-store'})
        # The fixed published archive needs no browser CORS permission, and
        # receives no cookies, credentials, or client-specified destination.
        try:
            async with self.client.get(PUBLIC_REGISTRY_URL, allow_redirects=False,
                                       timeout=ClientTimeout(total=90, sock_connect=10)) as upstream:
                if upstream.status != 200:
                    raise RegistryError(f'Public Registry archive HTTP {upstream.status}', 503)
                payload = bytearray()
                async for chunk in upstream.content.iter_chunked(1024 * 1024):
                    payload.extend(chunk)
                    if len(payload) > PUBLIC_REGISTRY_LIMIT:
                        raise RegistryError('Public Registry archive exceeds size limit', 503)
                if not payload.startswith(b'PK\x03\x04'):
                    raise RegistryError('Public Registry response is not a ZIP archive', 503)
                return web.Response(body=bytes(payload), content_type='application/zip')
        except (OSError, asyncio.TimeoutError) as exc:
            raise RegistryError(f'Public Registry unavailable: {exc}', 503) from exc

    async def public_image(self, request):
        if request.method != 'GET' or list(request.query) != ['url']:
            raise RegistryError('Unsupported public Card image request', 400)
        url = public_image_url(request.query['url'])
        try:
            async with self.client.get(url, allow_redirects=False,
                    headers={'Accept': 'image/jpeg,image/png,image/webp,image/gif', 'Accept-Encoding': 'identity'},
                    timeout=ClientTimeout(total=30, sock_connect=8)) as upstream:
                if upstream.status != 200:
                    raise RegistryError(f'Public Card image HTTP {upstream.status}', 502)
                mime = upstream.content_type.lower()
                if mime not in ('image/jpeg', 'image/png', 'image/webp', 'image/gif'):
                    raise RegistryError('Public Card response is not a supported image', 502)
                payload = bytearray()
                async for chunk in upstream.content.iter_chunked(128 * 1024):
                    payload.extend(chunk)
                    if len(payload) > PUBLIC_IMAGE_LIMIT:
                        raise RegistryError('Public Card image exceeds size limit', 502)
                valid = ((mime == 'image/jpeg' and payload.startswith(b'\xff\xd8\xff')) or
                         (mime == 'image/png' and payload.startswith(b'\x89PNG\r\n\x1a\n')) or
                         (mime == 'image/webp' and payload.startswith(b'RIFF') and payload[8:12] == b'WEBP') or
                         (mime == 'image/gif' and payload[:6] in (b'GIF87a', b'GIF89a')))
                if not valid:
                    raise RegistryError('Invalid public Card image bytes', 502)
                return web.Response(body=bytes(payload), content_type=mime)
        except (OSError, ClientConnectionError, asyncio.TimeoutError) as exc:
            raise RegistryError(f'Public Card image unavailable: {exc}', 502) from exc

    def converter_access(self, request):
        if request.headers.get('Sec-Fetch-Site') == 'cross-site':
            raise RegistryError('Cross-site Converter request refused', 403)
        if request.method == 'POST' and request.headers.get('Origin') != f'http://{request.host}':
            raise RegistryError('Same-origin Converter POST required', 403)

    async def converter_proxy(self, request, path=None):
        self.converter_access(request)
        if self.account_policy:
            # This owner has access to the local author's library and native
            # conversion jobs. A paid license is not permission to that data.
            capability = 'voxel' if request.path.removeprefix('/websites/dev').startswith(ASSET_PREFIX) else 'media'
            await self.require_paid(request, capability)
            raise RegistryError('Local Converter operations are not available in hosted account policy', 403)
        if not self.converter_grant:
            raise RegistryError('Local Converter service is not running', 503)
        if request.method not in ('GET', 'HEAD', 'POST'):
            raise RegistryError('Unsupported Converter method', 405)
        if request.method == 'POST':
            # Only this existing bounded upload interface may exceed the
            # UCReg account API's 1 MiB request limit.
            request = request.clone(client_max_size=runtime._CONVERTER_MAX_REQUEST)
        try:
            return await self.proxy(request, self.converter_origin, path=path, converter=True)
        except (ClientConnectionError, OSError, asyncio.TimeoutError) as exc:
            raise RegistryError(f'Local Converter unavailable: {exc}', 503) from exc

    def converter_file(self, request, relative):
        self.converter_access(request)
        if self.converter_frontend is None:
            raise RegistryError('Sibling CinterForgeConverter web source unavailable', 503)
        root = self.converter_frontend
        candidate = root / relative
        if candidate.is_dir():
            candidate = candidate / 'index.html'
        if (not candidate.is_file() or not candidate.resolve().is_relative_to(root)
                or any(part in ('.', '..') or part.startswith('.') for part in Path(relative).parts)
                or any(parent.is_symlink() for parent in (candidate, *candidate.parents) if parent != root)):
            raise RegistryError('Converter frontend file not found', 404)
        return web.FileResponse(candidate, headers={'Cache-Control': 'no-store'})

    async def craftmaster_ready(self):
        # Same identity check as Terminal's CraftMaster launch owner. Reuse
        # an already running genuine Admin service; never stop another listener.
        try:
            async with self.client.get(f'http://127.0.0.1:{CRAFTMASTER_PORT}/admin/',
                    allow_redirects=False, timeout=ClientTimeout(total=3)) as response:
                page = await response.content.read(1024 * 1024)
                if response.status != 200 or b'data-hosted data-management' not in page:
                    raise RegistryError('Port 20330 is not the CraftMaster Admin Console', 503)
                return True
        except ClientConnectorError as exc:
            if getattr(exc.os_error, 'errno', None) in (errno.ECONNREFUSED, 61, 10061):
                return False
            raise RegistryError('Cannot connect to CraftMaster Admin: ' + str(exc), 503) from exc
        except (ClientConnectionError, OSError, asyncio.TimeoutError) as exc:
            raise RegistryError('CraftMaster Admin did not respond: ' + str(exc), 503) from exc

    async def open_craftmaster(self, request):
        # This endpoint exists only on the explicit loopback developer gateway.
        # It is not a public UCReg API and accepts no command or filesystem path.
        if (request.method != 'POST' or request.headers.get('Origin') != f'http://{request.host}'
                or request.headers.get('Sec-Fetch-Site') == 'cross-site'):
            raise RegistryError('Same-origin local Publisher POST required', 403)
        if self.account_policy:
            await self.require_paid(request, 'publisher')
            raise RegistryError('Local CraftMaster administration is not available in hosted account policy', 403)
        async with self.craftmaster_lock:
            if not await self.craftmaster_ready():
                if self.craftmaster_process is None or self.craftmaster_process.returncode is not None:
                    if not (CRAFTMASTER / 'lifecycle/driver.py').is_file():
                        raise RegistryError('CraftMaster owner checkout is missing', 503)
                    # Use CraftMaster's native staged management lifecycle, not
                    # Terminal's native shell and not a duplicate web server.
                    env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1')
                    if self.builds is not None:
                        env['CINTER_BUILDS_ROOT'] = str(self.builds)
                    print('[WebApp] Starting CraftMaster owner on 127.0.0.1:20330', flush=True)
                    self.craftmaster_process = await asyncio.create_subprocess_exec(
                        sys.executable, '-B', '-u', '-c',
                        "from lifecycle.driver import start_craftmaster; start_craftmaster(bind_address='127.0.0.1')",
                        cwd=CRAFTMASTER, env=env, stdin=asyncio.subprocess.DEVNULL,
                        start_new_session=(os.name != 'nt'))
                for _ in range(180):
                    if self.craftmaster_process.returncode is not None:
                        raise RegistryError(f'CraftMaster owner exited ({self.craftmaster_process.returncode}); see its startup log', 503)
                    if await self.craftmaster_ready():
                        break
                    await asyncio.sleep(.5)
                else:
                    raise RegistryError('CraftMaster Admin has not become ready; check the owner startup log', 503)
        return web.json_response({'kind':'craftmaster-admin', 'url':f'http://127.0.0.1:{CRAFTMASTER_PORT}/admin/', 'request_id':secrets.token_hex(16)})

    async def cleanup_craftmaster(self, app):
        # Stop only a child started by this gateway. CraftMaster's SIGTERM
        # handler performs its own graceful save/stop. Never force-kill a save.
        process = self.craftmaster_process
        if process is not None and process.returncode is None:
            try:
                process.terminate()
            except ProcessLookupError:
                return
            try:
                await asyncio.wait_for(process.wait(), timeout=10)
            except asyncio.TimeoutError:
                print('[WebApp] CraftMaster is finishing its graceful shutdown.', flush=True)

    async def require_paid(self, request, capability):
        if not self.account_policy:
            return
        if self.worker_token:
            # Recheck the real Worker session for every protected owner request.
            try:
                status, payload, _ = await asyncio.to_thread(cloudflare_runtime.account_request,
                    'GET', '/api/v1/accounts/me', self.worker_token, None,
                    {'Cookie': request.headers.get('Cookie', '')}, port=cloudflare_runtime.ACCOUNT_PORT)
                if status == 401:
                    raise RegistryError('Not logged in', 401)
                if status != 200:
                    raise RegistryError('Local Workers account service unavailable', 503)
                rights = json.loads(payload)['entitlements']
                if not isinstance(rights, list):
                    raise ValueError('Invalid Worker account snapshot')
            except (OSError, RuntimeError, ValueError, KeyError, TypeError, HTTPException) as exc:
                raise RegistryError('Local Workers account service unavailable', 503) from exc
        else:
            with self.registry.transaction() as db:
                user = session(db, request)
                rights = account_snapshot(db, user['id'])['entitlements']
        if capability not in rights:
            raise RegistryError('Account entitlement required: ' + capability, 403)

    async def code_command(self, request):
        if request.method != 'POST' or request.headers.get('Sec-Fetch-Site') == 'cross-site':
            raise RegistryError('Unsupported Code request', 403)
        await self.require_paid(request, 'code')
        return await self.proxy(request, self.runtime_origin, path='/code/command', runtime_api=True)

    async def unknown_api(self, request):
        # Versioned UCReg endpoints are explicit routes in LocalAPI. Never fall
        # through to Hugo or a different implementation for missing account APIs.
        path = request.path
        if self.account_policy and any(key in request.query for key in ('route','resource')):
            # The legacy portable runtime accepts arbitrary route aliases.
            # In account mode only the canonical gateway paths are exposed.
            raise RegistryError('Use the canonical account gateway route', 400)
        if path == '/api/live/craftmaster/open':
            return await self.open_craftmaster(request)
        if self.restricted_site and path in ('/api/initialize', '/api/health', '/api/capabilities'):
            status, _, payload = runtime.dispatch(path, request.method)
            result = json.loads(payload)
            result.update(execution_mode='website', entitlement_policy='account', local_preview=False)
            return web.json_response(result,status=status)
        if self.restricted_site and path == '/api/live/identifire-template':
            await self.require_paid(request, 'identifire')
            name = request.query.get('name', '')
            from build_integrated_webapps import IDENTIFIRE_RENDERERS
            if request.method not in ('GET','HEAD') or name not in IDENTIFIRE_RENDERERS or len(request.query)!=1:
                raise RegistryError('Unknown Identifire template',404)
            return self.browser_file(self.restricted_site/'identifire/templates',name+'.jpg')
        if path == '/api/live/status':
            if self.restricted_site:
                return web.json_response({'revision':REVISION,'mode':'local-restricted','entitlement_policy':'account','local_preview':True,
                    'account_backend':'workerd' if self.worker_token else 'reference',
                    'code':(self.restricted_site/'codeoss/out/vs/code/browser/workbench/workbench.html').is_file(),
                    'components':json.loads((self.restricted_site/'cinterforge-restricted-components.json').read_text()) if (self.restricted_site/'cinterforge-restricted-components.json').is_file() else {}})
            return web.json_response({'revision':REVISION, 'webapp_port': WEBAPP_PORT,
                'account_backend': 'workerd' if self.worker_token else 'reference',
                'terminal_games': bool(self.browser_assets and (self.browser_assets / 'terminal-games/index.html').is_file()),
                'local_lobby_game': self.lobby_game is not None,
                'identifire_templates': {name: bool(self.builds and any((self.builds / folder / (name+'.jpg')).is_file() for folder in ('Templates/Output','Catalog/Templates'))) for name in ('SOURCE-Timestamp','UCREG-MAGIC','UCREG-POKEMON','UCREG-YUGIOH')},
                'local_lobby_source': bool(runtime._LOCAL_LOBBY_SOURCE and runtime._LOCAL_LOBBY_SOURCE.is_file()),
                'code': bool(self.builds and (self.builds / 'InteractiveFiction/CodeOSS/Web/out/vs/code/browser/workbench/workbench.html').is_file()),
                'blockbench': bool(self.builds and (self.builds / 'InteractiveFiction/Blockbench/Web/index.html').is_file())})
        if path == '/api/live/identifire-template':
            await self.require_paid(request, 'identifire')
            from build_integrated_webapps import IDENTIFIRE_RENDERERS
            name = request.query.get('name', '')
            if request.method not in ('GET', 'HEAD') or name not in IDENTIFIRE_RENDERERS or len(request.query) != 1:
                raise RegistryError('Unknown Identifire template', 404)
            if self.builds is not None:
                for folder in ('Templates/Output', 'Catalog/Templates'):
                    candidate = self.builds / folder / (name + '.jpg')
                    if candidate.is_file() and not candidate.is_symlink() and candidate.resolve().is_relative_to(self.builds):
                        return web.FileResponse(candidate, headers={'Cache-Control':'no-store'})
            raise RegistryError('Owner-generated template Card missing: ' + name, 503)
        if path == '/api/universe/public-image':
            return await self.public_image(request)
        if path == '/api/universe/public-registry':
            return await self.public_registry(request)
        if path == '/api/search':
            return await self.converter_proxy(request, CONVERTER_PREFIX + 'api/search' + ('?' + request.rel_url.raw_query_string if request.rel_url.raw_query_string else ''))
        if path == '/api' or path in ('/api/health', '/api/initialize', '/api/capabilities',
                '/api/packs', '/api/cards', '/api/templates', '/api/minecraft',
                '/api/gallery', '/api/application', '/api/cinter', '/api/command', '/api/search') \
                or path.startswith(('/api/packs/', '/api/assets/')):
            return await self.proxy(request, self.runtime_origin, runtime_api=True)
        return await super().unknown_api(request)

    def browser_file(self, root, relative):
        if root is None or not root.is_dir():
            if relative == 'out/vs/code/browser/workbench/workbench.html':
                raise RegistryError('Code-OSS owner build missing: refresh Terminal with ./Cinter all dev and CinterForgeCode checkout available', 503)
            raise RegistryError('Browser component not built; see WebApp startup log', 503)
        if not relative or any(part in ('.', '..') or part.startswith('.') for part in relative.split('/')) or '\\' in relative:
            raise RegistryError('Invalid browser component path', 404)
        target = root / relative
        if not target.is_file() or not target.resolve().is_relative_to(root.resolve()):
            if relative == 'out/vs/code/browser/workbench/workbench.html':
                raise RegistryError('Code-OSS owner build incomplete: refresh Terminal with ./Cinter all dev and CinterForgeCode checkout available', 503)
            raise RegistryError('Browser component file missing: ' + relative, 404)
        return web.FileResponse(target, headers={'Cache-Control': 'no-store'})

    async def static(self, request):
        # Route the existing catalogued assets and Converter APIs to their
        # actual runtime; Hugo is only the static/templating development host.
        path = request.path
        # 20350 is API-only. A page served on that port creates a different
        # Origin from Hugo's 20380 live-reload URL and can load a stale shell.
        if request.host.rsplit(':', 1)[-1] == str(UCREG_PORT):
            raise web.HTTPTemporaryRedirect(location=f'http://{request.host.rsplit(":",1)[0]}:{WEBAPP_PORT}' + request.rel_url.raw_path_qs,
                                            headers={'Cache-Control':'no-store'})
        if self.restricted_site:
            return await self.restricted_static(request)
        if path.startswith('/websites/dev/'):
            path = path[len('/websites/dev'):]
        if path.startswith('/codeoss/') and not path.startswith('/codeoss/if/'):
            # IF game assets are public; the editor, extension and workbench
            # routes are not. Gate both canonical and /websites/dev mounts.
            await self.require_paid(request, 'code')
        if path.startswith(('/blockbench/', '/terrain-atelier/')):
            await self.require_paid(request, 'voxel')
        if path.startswith('/creative-suite/media-encoder/') or path == '/formats.html':
            await self.require_paid(request, 'media')
        if path.startswith('/Blockify/'):
            await self.require_paid(request, 'voxel')
        if path.startswith('/identifire/renderers/'):
            from build_integrated_webapps import identifire_renderer
            name = path.removeprefix('/identifire/renderers/').removesuffix('.js')
            if request.method not in ('GET','HEAD') or not path.endswith('.js') or request.query:
                raise RegistryError('Unknown Identifire renderer', 404)
            try:
                source = identifire_renderer(ROOT, name)
            except (ValueError, OSError) as exc:
                raise RegistryError(str(exc), 404) from exc
            return web.FileResponse(source, headers={'Cache-Control':'no-store','Content-Type':'application/javascript'})
        if path == '/host/code-workspace':
            await self.require_paid(request, 'code')
            return web.json_response({'kind':'published-project','read_only':True},headers={'Cache-Control':'no-store'})
        if path.startswith('/code/preview/'):
            await self.require_paid(request, 'code')
            return await self.proxy(request, self.runtime_origin, path=quote(path, safe='/') + ('?' + request.rel_url.raw_query_string if request.rel_url.raw_query_string else ''), runtime_api=True)
        if path.startswith('/terminal-games/projects/'):
            relative = path[len('/terminal-games/projects/'):]
            story, sep, member = relative.partition('/')
            from cf.ifserver.data.project_paths import story_root
            if not sep or not __import__('re').fullmatch(r'STORY-[A-Za-z0-9_-]+',story):
                raise RegistryError('Unknown game',404)
            game = story_root()/story/'Game'
            try:
                manifest = json.loads((game/'manifest.json').read_text())
                if manifest.get('story_id') != story or manifest.get('kind') != 'playable-pack' or manifest.get('entry') != 'index.html' or any(p.is_symlink() for p in (game,game.parent,game/'manifest.json')):
                    raise ValueError('Not a playable owner build')
            except (OSError,ValueError): raise RegistryError('Unknown game',404)
            # Game player resources are local authoring content, not public uploads.
            response = self.browser_file(game,member)
            response.headers['Access-Control-Allow-Origin']='null'
            if member.lower().endswith(('.html','.htm')):
                response.headers['Content-Security-Policy']='sandbox allow-scripts allow-forms allow-pointer-lock allow-downloads'
            return response
        if path.startswith('/terminal-games/lobby/'):
            return self.browser_file(self.lobby_game, path[len('/terminal-games/lobby/'):])
        if self.browser_assets is not None:
            for prefix in ('/terminal-games/', '/codeoss/if/', '/terrain-atelier/', '/cinter/dialogue/'):
                if path.startswith(prefix):
                    return self.browser_file(self.browser_assets / prefix.strip('/'), path[len(prefix):])
        if self.browser_assets is not None and path.startswith('/codeoss/extensions/cinterforge-if/'):
            relative = path[len('/codeoss/extensions/cinterforge-if/'): ]
            target = self.browser_assets / 'codeoss-owner/extensions/cinterforge-if'
            # Native preview libraries are provided by the existing Code Web
            # dependency product. Every authored member, including the worker
            # and its manifest, must come from the same fresh owner stage.
            if not relative.startswith('vendor/'):
                return self.browser_file(target, relative)
            if (target / relative).is_file():
                return self.browser_file(target, relative)
        if self.builds is not None:
            for prefix, folder in (('/codeoss/', 'InteractiveFiction/CodeOSS/Web'),
                                   ('/blockbench/', 'InteractiveFiction/Blockbench/Web')):
                if path.startswith(prefix):
                    return self.browser_file(self.builds / folder, path[len(prefix):])
        if path == CONVERTER_PREFIX + 'api' or path.startswith(CONVERTER_PREFIX + 'api/'):
            query = request.rel_url.raw_query_string
            return await self.converter_proxy(request, quote(path, safe='/') + ('?' + query if query else ''))
        if path.startswith(CONVERTER_PREFIX):
            return self.converter_file(request, path[len(CONVERTER_PREFIX):])
        if path == '/formats.html' or path.startswith('/Blockify/'):
            return self.converter_file(request, path.lstrip('/'))
        if path == ASSET_PREFIX + 'VoxelGallery.html':
            return await self.converter_proxy(request, '/asset-gallery')
        if path.startswith(ASSET_PREFIX):
            relative = path[len(ASSET_PREFIX):]
            return await self.converter_proxy(request, '/assets/' + quote(relative, safe='/'))
        if path.startswith('/_builds-assets/'):
            return await self.proxy(request, self.runtime_origin, runtime_api=True)
        if request.path == '/Code/Workspaces/app_mode.json':
            return await self.proxy(request, self.runtime_origin, runtime_api=True)
        try:
            if request.path.startswith('/websites/dev/'):
                suffix = request.rel_url.raw_path_qs[len('/websites/dev'):]
                return await self.proxy(request, self.hugo_origin, path=suffix)
            return await self.proxy(request, self.hugo_origin)
        except ClientConnectorError as exc:
            raise RegistryError('Hugo is not accepting connections; check the live startup log and retry when ready.', 503) from exc

    async def restricted_static(self, request):
        if request.method not in ('GET','HEAD'):
            raise RegistryError('Unsupported restricted local operation',405)
        path = request.path
        if path.lower().startswith('/websites/dev/'):
            path = path[len('/websites/dev'):]
        if '//' in path:
            raise RegistryError('Invalid restricted local path',404)
        low = path.lower()
        if low in ('/code/workspaces/app_mode.json',):
            status, _, raw = runtime.dispatch('/api/initialize',request.method)
            result = json.loads(raw)
            result.update(execution_mode='website',entitlement_policy='account',local_preview=False)
            return web.json_response(result,status=status)
        if low == '/host/code-workspace':
            await self.require_paid(request,'code')
            return web.json_response({'kind':'published-project','read_only':True})
        if low.startswith('/code/preview/'):
            await self.require_paid(request,'code')
            if any(key in request.query for key in ('route','resource')):
                raise RegistryError('Unsupported preview route',404)
            return await self.proxy(request,self.runtime_origin,path=quote(path,safe='/'),runtime_api=True)
        if (low == '/codeoss' or low.startswith('/codeoss/')) and not low.startswith('/codeoss/if/'):
            await self.require_paid(request,'code')
        if low in ('/blockbench','/terrain-atelier','/blockify') or low.startswith(('/blockbench/','/terrain-atelier/','/blockify/')):
            await self.require_paid(request,'voxel')
        if low.startswith('/creative-suite/media-encoder/api/'):
            raise RegistryError('Native conversion unavailable in restricted local preview',403)
        if low.startswith('/creative-suite/media-encoder/') or low in ('/formats.html','/creative-suite/media-encoder'):
            await self.require_paid(request,'media')
        if low == '/identifire' or low.startswith('/identifire/'):
            await self.require_paid(request,'identifire')
        if low.startswith(('/_builds-assets/','/assets-library/','/terminal-games/projects/','/livereload','/api/','/host/','/code/command')):
            raise RegistryError('Unavailable in restricted local preview',404)
        relative = path.lstrip('/') or 'index.html'
        if any(not part or part.startswith('.') for part in relative.rstrip('/').split('/')) or '\\' in relative:
            raise RegistryError('Invalid restricted local file',404)
        candidate = self.restricted_site/relative
        if any(p.is_symlink() for p in (candidate,*candidate.parents) if p != self.restricted_site and p.is_relative_to(self.restricted_site)):
            raise RegistryError('Invalid restricted local file',404)
        if candidate.is_dir(): relative=relative.rstrip('/')+'/index.html'
        # Deny server source and credentials even if accidentally copied by a producer.
        if Path(relative).suffix.lower() in ('.py','.php','.sqlite','.sqlite3','.db','.pem','.key','.p8','.sh','.ps1','.gguf','.zip'):
            raise RegistryError('Not a browser resource',404)
        # No conditional cached response can survive revocation in restricted preview.
        return self.browser_file(self.restricted_site,relative)

    def app(self):
        app = super().app()
        if self.worker_token:
            app.middlewares.append(self.worker_account_routes)
        app.router.add_post('/code/command', self.code_command)
        app.router.add_post(CONVERTER_PREFIX + 'api/{path:.*}', self.static)
        app.router.add_post('/websites/dev' + CONVERTER_PREFIX + 'api/{path:.*}', self.static)
        app.cleanup_ctx.append(self.upstreams)
        app.on_cleanup.append(self.cleanup_craftmaster)
        return app


def port_conflict(port, owner, exc):
    if exc.errno != errno.EADDRINUSE:
        return exc
    if port == UCREG_PORT:
        hint = ('Stop the previous UCReg or WebApp development service with Ctrl-C '
                'in its original terminal, then rerun ./Cinter run local. '
                'The retired ucreg_website service must not run alongside WebApp.')
    else:
        hint = ('Stop the existing WebApp preview or other service using this port, '
                'then rerun ./Cinter run local.')
    return RuntimeError(f'{owner} cannot listen on 127.0.0.1:{port}: {exc.strerror}. {hint} '
                        'No existing process was stopped.')


def require_free_ports(*, account_policy=False):
    # Check before opening/migrating the database or launching any child process.
    # The actual listeners still handle bind races after this check.
    ports = [(WEBAPP_PORT, 'WebApp gateway'),
             (HUGO_PORT, 'Hugo'), (RUNTIME_PORT, 'WebApp runtime')]
    if not account_policy:
        ports.append((CONVERTER_PORT, 'Converter'))
    for port, owner in ports:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(('127.0.0.1', port))
                probe.listen(1)
            except OSError as exc:
                raise port_conflict(port, owner, exc) from exc


def stage_live_browser_assets(args):
    """Each optional owner build can fail independently of the WebApp shell."""
    browser_assets = args.builds / 'Intermediates/WebApps/Live/Browser'
    tools = str(ROOT / 'tools')
    if tools not in sys.path:
        sys.path.insert(0, tools)

    def producer(module, name, *values, **options):
        source = importlib.import_module(module)
        function = getattr(source, name, None)
        if not callable(function):
            raise RuntimeError(f'{getattr(source, "__file__", module)} lacks {name}; apply the current WebApp source increment')
        return function(*values, **options)

    def stage_code_extension():
        terminal = str(ROOT.parent / 'CinterForgeTerminal')
        if terminal not in sys.path: sys.path.insert(0, terminal)
        from host.codeoss.producer import _stage_cinterforge_extension
        _stage_cinterforge_extension(browser_assets / 'codeoss-owner')

    for label, destination, build in (
        ('Code owner extension', browser_assets / 'codeoss-owner', stage_code_extension),
        ('Terminal browser games', browser_assets / 'terminal-games', lambda: producer('build_integrated_webapps', 'bundle_terminal_games', ROOT, browser_assets / 'terminal-games', local=True)),
        ('approved games', browser_assets / 'codeoss/if', lambda: producer('build_integrated_webapps', 'bundle_approved_if_games', args.builds, browser_assets / 'codeoss/if')),
        ('RiveScript', browser_assets / 'cinter/dialogue', lambda: producer('build_integrated_webapps', 'bundle_browser_dialogue', args.builds, browser_assets / 'cinter/dialogue')),
        ('Terrain Atelier', browser_assets / 'terrain-atelier', lambda: producer('web_lifecycle.creative_tools', 'build_terrain', ROOT.parent, browser_assets, args.hugo_command[0])),
    ):
        try:
            if destination.exists():
                shutil.rmtree(destination)
            build()
            print(f'[WebApp] {label}: ready', flush=True)
        except (OSError, ValueError, RuntimeError, ImportError, SyntaxError, subprocess.CalledProcessError) as exc:
            if destination.exists():
                shutil.rmtree(destination)
            print(f'[WebApp] {label}: unavailable: {exc}', flush=True)
    return browser_assets


def live_asset_root(builds):
    """Select the same existing per-user Assets root as installed Terminal."""
    explicit = os.environ.get('CINTERFORGE_ASSETS_ROOT', '').strip()
    if explicit:
        root = Path(explicit).expanduser()
        if not root.is_absolute() or root.is_symlink() or (root.exists() and not root.is_dir()):
            raise ValueError(f'Invalid explicit Assets root: {root}')
        return root.resolve()
    path = ROOT.parent / 'CinterForgeTerminal/webapp/runtime/CinterForgePaths.py'
    spec = importlib.util.spec_from_file_location('cinterforge_live_native_paths', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    root = module.application_root(os.environ.get('CINTERFORGE_DESKTOP_USER_DATA_ROOT') or None) / 'Assets'
    if root.is_symlink() or (root.exists() and not root.is_dir()):
        raise ValueError(f'Invalid native Assets root: {root}')
    # Preserve legacy local authoring Builds when no native library exists.
    fallback = Path(builds).resolve() / 'Assets'
    return root if root.is_dir() or not fallback.is_dir() else fallback


async def run_live(args, worker_token=None):
    require_free_ports(account_policy=getattr(args, 'account_policy', False))
    if worker_token is None:
        raise RuntimeError('Local UCReg account authority required')
    browser_assets = stage_live_browser_assets(args)
    local_lobby_game = None
    runtime._LOCAL_LOBBY_SOURCE = None
    runtime._LOCAL_LOBBY_PROJECT = None
    try:
        from build_integrated_webapps import lobby_project, lobby_game
        project = lobby_project(ROOT)
        local_lobby_game = lobby_game(ROOT)
        if project is not None:
            runtime._LOCAL_LOBBY_PROJECT = project
            runtime._LOCAL_LOBBY_SOURCE = project / 'Source/Code/Lets All Go to the Lobby.inform/Source/story.ni'
    except (OSError, ValueError, RuntimeError, ImportError) as exc:
        print('[WebApp] Local Lobby unavailable: ' + str(exc), flush=True)
    for label, marker in (('Code', 'InteractiveFiction/CodeOSS/Web/out/vs/code/browser/workbench/workbench.html'),
                          ('Blockbench', 'InteractiveFiction/Blockbench/Web/index.html')):
        print(f'[WebApp] {label}: {"ready" if (args.builds / marker).is_file() else "owner build missing: " + marker}', flush=True)
    catalog = args.builds / runtime._BUILDS_CATALOG
    runtime._LOCAL_BUILDS = args.builds if catalog.is_file() else None
    runtime._LOCAL_SITE = ROOT / 'static'
    runtime._LOCAL_WEBSITE = None
    runtime._LOCAL_EXECUTION_MODE = 'dev'
    runtime._LOCAL_ACCOUNT_POLICY = args.account_policy
    if runtime._LOCAL_BUILDS is None:
        print('[WebApp] No Builds inventory; using existing public catalog metadata. Local Pack payloads are not available.', flush=True)
    frontend = CONVERTER / 'web'
    script = CONVERTER / 'ConverterLocalServer.py'
    if not args.account_policy and (not script.is_file() or not (frontend / 'index.html').is_file()):
        raise RuntimeError(f'Current sibling Converter source required: {CONVERTER}')
    grant = None if args.account_policy else secrets.token_urlsafe(36)
    gateway = LiveAPI(None, builds=args.builds, converter_frontend=frontend,
                      converter_grant=grant, browser_assets=browser_assets,
                      lobby_game=local_lobby_game, account_policy=args.account_policy,
                      origin=f'http://localhost:{WEBAPP_PORT}', worker_token=worker_token)
    runtime._LOCAL_ACCOUNT_OWNER = gateway.runtime_owner
    runner = web.AppRunner(gateway.app(), access_log_class=LiveAccessLogger,
                           access_log_format='%a %t "%r" %s %b')
    await runner.setup()
    hugo = None
    converter = None
    httpd = None
    thread = None
    try:
        for port, owner in ((WEBAPP_PORT, 'WebApp gateway'),):
            try:
                await web.TCPSite(runner, '127.0.0.1', port).start()
            except OSError as exc:
                raise port_conflict(port, owner, exc) from exc
        try:
            httpd = make_server('127.0.0.1', RUNTIME_PORT, runtime._local_application,
                                server_class=RuntimeServer)
        except OSError as exc:
            raise port_conflict(RUNTIME_PORT, 'WebApp runtime', exc) from exc
        thread = Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        if not args.account_policy:
            asset_root = live_asset_root(args.builds)
            print(f'[WebApp] Assets library: {asset_root} ({"available" if asset_root.is_dir() else "missing"})', flush=True)
            command = [sys.executable, '-B', '-u', str(script), '--frontend', str(frontend),
                       '--builds', str(args.builds), '--assets-root', str(asset_root), '--port', str(CONVERTER_PORT), '--owner-stdin']
            platform = 'mac' if sys.platform == 'darwin' else 'win' if sys.platform == 'win32' else 'linux'
            executable = args.builds / f'CreativeSuite/Built/cfconverter/{platform}/2026/Output' / ('Converter.exe' if platform == 'win' else 'Converter')
            if executable.is_file() and os.access(executable, os.X_OK):
                command.extend(('--cli', str(executable)))
            else:
                print('[WebApp] Converter native executable not staged; Search and frontend remain available, conversion requires the existing Converter build.', flush=True)
            converter = await asyncio.create_subprocess_exec(*command, cwd=CONVERTER,
                        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
            converter.stdin.write((grant + '\n').encode())
            await converter.stdin.drain()
            ready = await asyncio.wait_for(converter.stdout.readline(), timeout=15)
            if not ready or json.loads(ready).get('port') != CONVERTER_PORT:
                raise RuntimeError('Converter failed to report its loopback service ready')
            print(f'[WebApp] Converter owner: 127.0.0.1:{CONVERTER_PORT}', flush=True)
        else:
            print("[WebApp] Account policy: local Converter and CraftMaster administration disabled.", flush=True)
        hugo = await asyncio.create_subprocess_exec(*args.hugo_command, cwd=ROOT)
        print(f'[WebApp] Live site: http://localhost:{WEBAPP_PORT}/ (when Hugo reports ready)', flush=True)
        print(f'[WebApp] UCReg API: http://localhost:{WEBAPP_PORT}/api/v1/accounts/me', flush=True)
        rc = await hugo.wait()
        if rc:
            raise RuntimeError(f'Hugo exited with status {rc}')
    finally:
        if hugo is not None and hugo.returncode is None:
            hugo.terminate()
            try:
                await asyncio.wait_for(hugo.wait(), timeout=5)
            except asyncio.TimeoutError:
                hugo.kill()
                await hugo.wait()
        if converter is not None:
            if converter.stdin is not None:
                converter.stdin.close()
            try:
                await asyncio.wait_for(converter.wait(), timeout=5)
            except asyncio.TimeoutError:
                converter.terminate()
                await converter.wait()
        await runner.cleanup()
        if httpd is not None:
            if thread is not None:
                await asyncio.to_thread(httpd.shutdown)
                thread.join()
            httpd.server_close()


async def run_restricted(args, worker_token=None):
    if os.environ.get('CINTERFORGE_LOCAL_BUILDS'):
        raise RuntimeError('Remove CINTERFORGE_LOCAL_BUILDS before restricted preview; private Builds are not hosted')
    if not args.site or args.origin != f'http://localhost:{WEBAPP_PORT}':
        raise RuntimeError('Restricted local preview requires a built site and http://localhost:20380; Cloudflare staging is a separate deployment')
    require_free_ports(account_policy=True)
    if worker_token is None:
        raise RuntimeError('Local UCReg account authority required')
    gateway = LiveAPI(None, account_policy=True, restricted_site=args.site, origin=args.origin, worker_token=worker_token)
    runtime._LOCAL_EXECUTION_MODE = 'website'
    runtime._LOCAL_ACCOUNT_POLICY = True
    runtime._LOCAL_ACCOUNT_OWNER = gateway.runtime_owner
    runtime._LOCAL_SITE = gateway.restricted_site
    runtime._LOCAL_BUILDS = runtime._LOCAL_WEBSITE = None
    runtime._LOCAL_LOBBY_PROJECT = runtime._LOCAL_LOBBY_SOURCE = None
    runtime._LOCAL_PUBLIC_ORIGIN = args.origin
    runner = web.AppRunner(gateway.app(), access_log=None)
    await runner.setup()
    httpd = None
    thread = None
    try:
        httpd = make_server('127.0.0.1',RUNTIME_PORT,runtime._local_application,server_class=RuntimeServer)
        thread = Thread(target=httpd.serve_forever,daemon=True)
        thread.start()
        await web.TCPSite(runner,'127.0.0.1',WEBAPP_PORT).start()
        print('[WebApp] Restricted local origin: '+args.origin+' (loopback listener 20380; account owner: workerd)',flush=True)
        await asyncio.Event().wait()
    finally:
        await runner.cleanup()
        if httpd is not None:
            if thread is not None:
                await asyncio.to_thread(httpd.shutdown)
                thread.join()
            httpd.server_close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--builds', type=Path, required=True)
    parser.add_argument('--account-policy', action='store_true')
    parser.add_argument('--restricted', action='store_true')
    parser.add_argument('--site',type=Path)
    parser.add_argument('--origin')
    parser.add_argument('hugo_command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.hugo_command and args.hugo_command[0] == '--':
        args.hugo_command.pop(0)
    if not args.restricted and not args.hugo_command:
        parser.error('Hugo command required')
    try:
        # Check frontend ports before opening or migrating any account data.
        require_free_ports(account_policy=args.account_policy or args.restricted)
        with cloudflare_runtime.local_application(args.builds) as (token, process):
            async def serve():
                async def monitor():
                    while True:
                        if process is not None and process.poll() is not None:
                            raise RuntimeError('Local UCReg service exited unexpectedly')
                        await asyncio.sleep(0.5)
                application = run_restricted(args, token) if args.restricted else run_live(args, token)
                tasks = [asyncio.create_task(application), asyncio.create_task(monitor())]
                try:
                    done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    for task in done: task.result()
                finally:
                    for task in tasks: task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
            asyncio.run(serve())
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError) as exc:
        print(f'[WebApp] FAIL: {exc}', file=sys.stderr, flush=True)
        raise SystemExit(1) from None


if __name__ == '__main__':
    main()
