"""Exercise the local check-in with a synthetic Auth0 session and fixture database responses."""
import os
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

output = Path(os.environ.get("SCREENSHOT_DIR", "/tmp/performance-screenshots"))
output.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory() as work, socket.socket() as port_socket:
    port_socket.bind(("127.0.0.1", 0))
    port = port_socket.getsockname()[1]
    port_socket.close()
    origin = f"http://localhost:{port}"
    mode = Path(work) / "mode"
    mode.write_text("complete")
    env = dict(PATH=os.environ["PATH"], HOME=work, AUTH0_DOMAIN="tenant.invalid", AUTH0_CLIENT_ID="synthetic",
               AUTH0_SECRET="ab"*32, AUTH0_CLIENT_SECRET="synthetic", APP_BASE_URL=origin, STUNNA_LOCAL_CHECKIN="true",
               AUTH0_ALLOWED_SUB="synthetic-owner", STUNNA_ENABLED="true", GARMIN_MCP_ENABLED="true", NEXT_TELEMETRY_DISABLED="1",
               UPSTASH_REDIS_KV_REST_API_URL="https://redis.invalid", UPSTASH_REDIS_KV_REST_API_TOKEN="synthetic",
               DASHBOARD_FIXTURE_MODE=str(mode), DATABASE_URL="postgresql://localhost/synthetic")
    env["NODE_OPTIONS"]="--require="+str(Path("tests/fixtures/performance-pg.cjs").resolve())
    server = subprocess.Popen(["node",
                               "node_modules/next/dist/bin/next", "dev", "-H", "127.0.0.1", "-p", str(port)], env=env)
    try:
        for retry in range(300):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
                break
            except OSError:
                time.sleep(.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ["CHROMIUM_BIN"], args=["--no-sandbox"])
            page = browser.new_page(viewport={"width":402, "height":874})
            page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
            def visit(url):
                response = page.goto(url,timeout=90000)
                assert response.ok, response.status
            for subject in ["synthetic-owner"]:
                cookie = subprocess.check_output(["node", "--input-type=module", "-e", """
import {generateSessionCookie} from '@auth0/nextjs-auth0/testing';
const now=Math.floor(Date.now()/1000);
console.log(await generateSessionCookie({user:{sub:process.argv[1]},tokenSet:{accessToken:'synthetic',expiresAt:now+3600},internal:{sid:'fixture',createdAt:now}},{secret:process.env.AUTH0_SECRET}));
""", subject], env=env, text=True).strip()
                page.context.add_cookies([{"name":"__session","value":cookie,"url":origin}])
            page.set_default_timeout(20000)
            page.on('pageerror',lambda e:print(str(e)[:160],flush=True))
            visit(origin + '/app/performance?view=body')
            panel=page.get_by_role('region',name='Body check-in')
            def tap(label):
                panel.get_by_role('button',name=label,exact=True).click()
            def check(text):
                panel.get_by_text(text,exact=True).wait_for()
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            panel.get_by_label('Waist (in)').fill('32.25')
            tap('Find weigh-in')
            check('Simulate iPhone approval')
            page.reload()
            check('Simulate iPhone approval')
            tap('Deny')
            check('Access declined. Your waist entry is still here.')
            tap('Retry')
            panel.get_by_label('Shortcut example').select_option('multiple')
            tap('Allow simulated return')
            check('Choose a weigh-in')
            panel.get_by_role('button',name='168.4 lb').click()
            check('137.1 lb')
            check('22.7')
            check('18.6%')
            assert '32.25 in' in panel.inner_text()
            panel.screenshot(path=str(output/'checkin-402.png'))
            tap('Retry')
            panel.get_by_label('Shortcut example').select_option('empty')
            tap('Allow simulated return')
            check('No Weight Gurus reading on this date.')
            tap('Review waist only')
            check('Waist-only review')
            tap('Back to check-in')
            tap('Find weigh-in')
            tap('Cancel')
            panel.get_by_label("Waist (in)").wait_for()
            assert panel.get_by_label('Waist (in)').input_value()=='32.25'
            assert page.url==origin+'/app/performance?view=body'
            print('Local check-in passed at 402px')
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=20)
