"""Exercise Performance navigation with a synthetic Auth0 session and fixture database responses."""
import json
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
    origin = f"http://127.0.0.1:{port}"
    mode = Path(work) / "mode"
    mode.write_text("complete")
    env = dict(PATH=os.environ["PATH"], HOME=work, AUTH0_DOMAIN="tenant.invalid", AUTH0_CLIENT_ID="synthetic",
               AUTH0_SECRET="ab"*32, AUTH0_CLIENT_SECRET="synthetic", APP_BASE_URL="https://dashboard.invalid",
               AUTH0_ALLOWED_SUB="synthetic-owner", STUNNA_ENABLED="true", NEXT_TELEMETRY_DISABLED="1",
               UPSTASH_REDIS_KV_REST_API_URL="https://redis.invalid", UPSTASH_REDIS_KV_REST_API_TOKEN="synthetic",
               DATABASE_URL="postgresql://localhost/synthetic")
    server = subprocess.Popen(["node", "--require", "./tests/fixtures/performance-pg.cjs",
                               "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", str(port)], env=env)
    try:
        for retry in range(100):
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
                response = page.goto(url)
                assert response.ok and "no-store" in response.headers["cache-control"]
            for subject in ["synthetic-owner"]:
                cookie = subprocess.check_output(["node", "--input-type=module", "-e", """
import {generateSessionCookie} from '@auth0/nextjs-auth0/testing';
const now=Math.floor(Date.now()/1000);
console.log(await generateSessionCookie({user:{sub:process.argv[1]},tokenSet:{accessToken:'synthetic',expiresAt:now+3600},internal:{sid:'fixture',createdAt:now}},{secret:process.env.AUTH0_SECRET}));
""", subject], env=env, text=True).strip()
                page.context.add_cookies([{"name":"__session","value":cookie,"url":origin}])
            for width in [402,390,375]:
                page.set_viewport_size({"width":width,"height":874})
                visit(origin+"/app/performance")
                page.get_by_role("heading",name="Performance",exact=True).wait_for(timeout=10000)
                page.get_by_role("link",name="Strength",exact=True).click()
                page.get_by_label("Exercise",exact=True).fill("bench-press")
                page.get_by_label("Period").select_option("all")
                page.get_by_role("button",name="Show performance").click()
                chart=page.get_by_role("img",name="Estimated 1RM",exact=False)
                chart.wait_for(timeout=10000)
                assert chart.locator("circle").count()==2
                assert page.get_by_text("251.3 lb",exact=True).is_visible()
                history=page.locator("details")
                assert not history.evaluate("el=>el.open")
                assert page.evaluate("document.documentElement.scrollWidth===innerWidth")
                page.screenshot(path=output/f"strength-{width}.png",full_page=True)
                history.locator("summary").click()
                assert page.get_by_text("Set 2",exact=False).is_visible()
                page.get_by_label("Exercise",exact=True).fill("pull-ups")
                page.get_by_role("button",name="Show performance").click()
                page.get_by_role("img",name="Completed repetitions",exact=False).wait_for()
                assert not chart.count()
                page.get_by_label("Exercise",exact=True).fill("loaded-carry")
                page.get_by_label("Period").select_option("block")
                page.get_by_role("button",name="Show performance").click()
                page.get_by_role("img",name="Recorded duration",exact=False).wait_for()
                assert page.get_by_role("img",name="Recorded distance",exact=False).is_visible()
                page.locator("details summary").click()
                assert page.get_by_text("duration 31 s",exact=False).is_visible()
                page.get_by_role("link",name="Performance",exact=True).click()
                page.get_by_role("link",name="Body composition").click()
                page.get_by_role("link",name="Current block").click()
                page.get_by_role("heading",name="Waist circumference").wait_for()
                assert page.evaluate("document.documentElement.scrollWidth===innerWidth")
                page.screenshot(path=output/f"body-{width}.png",full_page=True)
            browser.close()
    except Exception:
        print(page.url,flush=True)
        raise
    finally:
        server.terminate()
        server.wait(timeout=20)
